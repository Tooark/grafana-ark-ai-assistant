import { of, throwError } from 'rxjs';
import { config, getBackendSrv } from '@grafana/runtime';
import { fakeUserStorage, FakeUserStorage, fetchError } from './fakeUserStorage';
import { StorageConflict, userStorage } from './userStorage';

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'org-2', bootData: { user: { isSignedIn: true, uid: 'u1' } } },
  getBackendSrv: jest.fn(),
  isFetchError: (err: object) => 'status' in err && 'data' in err,
}));

const NAME = 'tooark-arkaiassistant-app.index:u1';

let fake: FakeUserStorage;
const stored = () => fake.objects.get(NAME)?.data;

beforeEach(() => {
  fake = fakeUserStorage('org-2');
  jest.mocked(getBackendSrv).mockReturnValue({ fetch: fake.fetch } as unknown as ReturnType<typeof getBackendSrv>);
  config.bootData.user.isSignedIn = true;
});

describe('change', () => {
  it('creates the object with the first key, then changes only the keys it names', async () => {
    await userStorage.change('index', async () => ({ a: '1', b: '2', gone: null }));
    expect(stored()).toEqual({ a: '1', b: '2' });
    await userStorage.change('index', async (data) => ({ a: null, c: `${data.b}!` }));
    expect(stored()).toEqual({ b: '2', c: '2!' });
    expect(fake.calls).toEqual([`GET ${NAME}`, `POST ${NAME}`, `GET ${NAME}`, `PATCH ${NAME}`]);
  });

  it('writes nothing when there is nothing to change', async () => {
    await userStorage.change('index', async () => undefined);
    expect(fake.calls).toEqual([`GET ${NAME}`]);
  });

  it.each([
    ['creates the object', undefined],
    ['changes the object', { mine: 'old' }],
  ])('computes again on what another window wrote in between: it %s', async (_, before) => {
    if (before) {
      fake.write(NAME, before);
    }
    fake.before = (call) => {
      if (/^(POST|PATCH)/.test(call)) {
        fake.before = undefined;
        fake.write(NAME, { ...before, other: 'x' });
      }
    };
    const seen: string[][] = [];
    await userStorage.change('index', async (data) => {
      seen.push(Object.keys(data));
      return { mine: `after ${Object.keys(data).length}` };
    });
    expect(seen).toHaveLength(2);
    expect(stored()).toEqual({ other: 'x', mine: before ? 'after 2' : 'after 1' });
  });

  it('tries again when Grafana says "already exists" about an object that does not', async () => {
    fake.before = (call) => {
      if (call.startsWith('POST')) {
        fake.before = undefined;
        throw fetchError(409, { reason: 'AlreadyExists' });
      }
    };
    await userStorage.change('index', async () => ({ a: '1' }));
    expect(stored()).toEqual({ a: '1' });
  });

  it('starts again when the object was deleted in between', async () => {
    fake.write(NAME, { a: '1' });
    fake.before = (call) => void (call.startsWith('PATCH') && fake.objects.delete(NAME));
    await userStorage.change('index', async () => ({ b: '2' }));
    expect(stored()).toEqual({ b: '2' });
  });

  it('gives up when every attempt meets another change, and says so', async () => {
    fake.write(NAME, { n: '0' });
    fake.before = (call) => void (call.startsWith('PATCH') && fake.write(NAME, { n: String(fake.calls.length) }));
    const compute = jest.fn(async () => ({ mine: 'x' }));
    await expect(userStorage.change('index', compute)).rejects.toThrow(StorageConflict);
    expect(compute).toHaveBeenCalledTimes(5);
    expect(stored()).not.toHaveProperty('mine');
  });

  it('does not write when the computation fails', async () => {
    fake.write(NAME, { a: '1' });
    await expect(userStorage.change('index', () => Promise.reject(new Error('full')))).rejects.toThrow('full');
    expect(fake.calls).toEqual([`GET ${NAME}`]);
  });
});

describe('create, replace and remove', () => {
  it('gives the version for the next write, and marks every object of the plugin', async () => {
    const first = await userStorage.create('index', { a: '1' });
    const second = await userStorage.replace('index', { b: '2' }, first);
    expect(await userStorage.read('index')).toEqual({ data: { b: '2' }, version: second });
    const written = fake.fetch.mock.calls.map(([options]) => options.data?.metadata).filter(Boolean);
    expect(written).toHaveLength(2);
    for (const metadata of written) {
      expect(metadata).toMatchObject({ name: NAME, labels: { user: 'u1', service: 'tooark-arkaiassistant-app' } });
    }
  });

  it('never overwrites what it does not know', async () => {
    const old = await userStorage.create('index', { a: '1' });
    fake.write(NAME, { a: 'other window' });
    await expect(userStorage.create('index', { a: '2' })).rejects.toThrow(StorageConflict);
    await expect(userStorage.replace('index', { a: '2' }, old)).rejects.toThrow(StorageConflict);
    await expect(userStorage.remove('index', old)).rejects.toThrow(StorageConflict);
    expect(stored()).toEqual({ a: 'other window' });
    fake.objects.clear();
    await expect(userStorage.replace('index', { a: '2' }, old)).rejects.toThrow(StorageConflict);
  });

  it('removes the version it has read, and does not mind a missing object', async () => {
    const version = await userStorage.create('index', { a: '1' });
    await userStorage.remove('index', version);
    expect(fake.objects.size).toBe(0);
    await userStorage.remove('index', version);
  });
});

describe('failures', () => {
  it('tells a missing object from a missing API', async () => {
    expect(await userStorage.read('index')).toBeUndefined();
    fake.before = () => {
      throw fetchError(404, { message: 'Not found' });
    };
    await expect(userStorage.read('index')).rejects.toMatchObject({ status: 404 });
  });

  it('never repeats the message of the API, which can hold the whole object', async () => {
    for (const status of [400, 401, 403, 409, 413, 422, 500]) {
      fake.before = () => {
        throw fetchError(status, { reason: 'Invalid', message: 'spec.data: {"secret":"value"}' });
      };
      const error: Error = await userStorage.replace('index', {}, '1').catch((err) => err);
      expect(error.message).not.toMatch(/secret|spec/);
      expect(error).toMatchObject({ status });
    }
  });

  it.each([
    ['the connection is lost', throwError(() => new TypeError('Failed to fetch'))],
    ['a proxy answers with its sign-in page', of({ status: 200, data: '<html>Sign in</html>' })],
  ])('says that Grafana did not answer when %s', async (_, answer) => {
    fake.fetch.mockReturnValue(answer);
    await expect(userStorage.read('index')).rejects.toThrow(/^Grafana did not answer/);
    await expect(userStorage.create('index', {})).rejects.toThrow(/^Grafana did not answer/);
    await expect(userStorage.remove('index', '1')).rejects.toThrow(/^Grafana did not answer/);
  });

  it('asks nothing for a visitor without a user, because all visitors share one storage', async () => {
    config.bootData.user.isSignedIn = false;
    await expect(userStorage.read('index')).rejects.toThrow('Sign in');
    await expect(userStorage.create('index', {})).rejects.toThrow('Sign in');
    await expect(userStorage.replace('index', {}, '1')).rejects.toThrow('Sign in');
    await expect(userStorage.change('index', async () => ({}))).rejects.toThrow('Sign in');
    await expect(userStorage.remove('index', '1')).rejects.toThrow('Sign in');
    expect(fake.fetch).not.toHaveBeenCalled();
  });
});
