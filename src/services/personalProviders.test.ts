import { config, getBackendSrv } from '@grafana/runtime';
import { PersonalInput, PersonalProfile, UserSettings } from '../types';
import { api } from './api';
import { fakeUserStorage, FakeUserStorage, fetchError } from './fakeUserStorage';
import { MAX_PROVIDERS, newProvider, personalProviders, toView } from './personalProviders';

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'default', bootData: { user: { isSignedIn: true, uid: 'u1', login: 'ana' } } },
  getBackendSrv: jest.fn(),
  isFetchError: (err: object) => 'status' in err && 'data' in err,
}));

const OBJECT = 'tooark-arkaiassistant-app.providers:u1';

let fake: FakeUserStorage;
/** O usuário que o backend vê. */
let login: string;
/** O que só o backend sabe: a chave de API dentro de cada texto selado. */
let keys: Map<string, string>;
let sealPersonal: jest.SpyInstance;

const as = (user: string) => (login = user);

beforeEach(() => {
  fake = fakeUserStorage();
  login = 'ana';
  keys = new Map();
  jest.mocked(getBackendSrv).mockReturnValue({ fetch: fake.fetch } as unknown as ReturnType<typeof getBackendSrv>);
  sealPersonal = jest.spyOn(api, 'sealPersonal').mockImplementation(async ({ apiKey, sealed: old, ...profile }) => {
    const key = apiKey ?? keys.get(old ?? '') ?? '';
    const sealed = `v1.k1.${keys.size + 1}`;
    keys.set(sealed, key);
    return { login, provider: { ...profile, hasSecret: key !== '', sealed } };
  });
  jest.spyOn(api, 'settings').mockImplementation(async () => ({ login }) as UserSettings);
});

afterEach(() => jest.restoreAllMocks());

const input = (change: Partial<PersonalInput> = {}): PersonalInput => ({
  name: 'Mine',
  kind: 'openai',
  baseUrl: '',
  defaultModel: 'm',
  apiKey: 'sk-secret',
  ...change,
});

const add = (change?: Partial<PersonalInput>) => personalProviders.save(input(change), newProvider());
const names = async () => (await personalProviders.list()).map((p) => `${p.id} ${p.name}`);
const stored = () => fake.objects.get(OBJECT)?.data ?? {};
const keyOf = (p: PersonalProfile) => keys.get(p.sealed);

/** Roda uma vez, no primeiro pedido que combina. */
function once(when: 'before' | 'after', pattern: RegExp, action: () => void) {
  fake[when] = (call) => {
    if (pattern.test(call)) {
      fake[when] = undefined;
      action();
    }
  };
}
const fail = (status: number) => () => {
  throw fetchError(status);
};

describe('save', () => {
  it('keeps every provider in one object, without the key that was typed', async () => {
    await add({ name: 'One' });
    await add({ name: 'Two', kind: 'ollama', baseUrl: 'http://10.0.0.5:11434', apiKey: '' });
    expect(fake.calls).toEqual([`GET ${OBJECT}`, `POST ${OBJECT}`, `GET ${OBJECT}`, `PATCH ${OBJECT}`]);
    expect(Object.keys(stored()).sort()).toEqual(['provider-1', 'provider-2', 'providerSeq']);
    expect(JSON.stringify([...fake.objects])).not.toContain('sk-secret');
    expect(await personalProviders.list()).toEqual([
      {
        id: 'provider-1',
        name: 'One',
        kind: 'openai',
        baseUrl: '',
        defaultModel: 'm',
        hasSecret: true,
        sealed: 'v1.k1.1',
      },
      {
        id: 'provider-2',
        name: 'Two',
        kind: 'ollama',
        baseUrl: 'http://10.0.0.5:11434',
        defaultModel: 'm',
        hasSecret: false,
        sealed: 'v1.k1.2',
      },
    ]);
  });

  it('never gives the ID of a deleted provider to a new one', async () => {
    await add({ name: 'One' });
    await add({ name: 'Two' });
    await personalProviders.remove('provider-2');
    await personalProviders.remove('provider-1');
    expect(await names()).toEqual([]);
    await add({ name: 'Three' });
    expect(await names()).toEqual(['provider-3 Three']);
  });

  it('sorts by number, and counts what it cannot read as a used number', async () => {
    fake.write(OBJECT, {
      'provider-10': 'not JSON',
      'provider-11': '{"kind":"other","name":"x","sealed":"y"}',
      x: '1',
    });
    await add({ name: 'Mine' });
    const mine = stored()['provider-12'];
    fake.write(OBJECT, { ...stored(), 'provider-2': mine });
    expect((await personalProviders.list()).map((p) => p.id)).toEqual(['provider-2', 'provider-12']);
  });

  it('changes a provider with the key that is stored now, not the one the form was opened with', async () => {
    await add();
    const [opened] = await personalProviders.list();
    await personalProviders.save(input({ apiKey: 'sk-from-another-window' }), { id: opened.id });
    await personalProviders.save(input({ name: 'Renamed', apiKey: undefined }), { id: opened.id });
    const [profile] = await personalProviders.list();
    expect(profile).toMatchObject({ id: 'provider-1', name: 'Renamed', hasSecret: true });
    expect(keyOf(profile)).toBe('sk-from-another-window');
  });

  it('keeps a key that another window added after the form was opened', async () => {
    await add({ kind: 'ollama', baseUrl: 'http://10.0.0.5:11434', apiKey: '' });
    const other = { kind: 'ollama' as const, baseUrl: 'http://10.0.0.5:11434', apiKey: undefined };
    // Nenhuma chave gravada: o backend não precisa abrir nada.
    await personalProviders.save(input(other), { id: 'provider-1' });
    expect(sealPersonal).toHaveBeenLastCalledWith(expect.objectContaining({ apiKey: '' }));
    await personalProviders.save(input({ ...other, apiKey: 'sk-new' }), { id: 'provider-1' });
    await personalProviders.save(input({ ...other, name: 'Renamed' }), { id: 'provider-1' });
    const [saved] = await personalProviders.list();
    expect([saved.name, keyOf(saved)]).toEqual(['Renamed', 'sk-new']);
  });

  it('does not bring back a provider that another window deleted', async () => {
    await add();
    await personalProviders.remove('provider-1');
    sealPersonal.mockClear();
    await expect(personalProviders.save(input(), { id: 'provider-1' })).rejects.toThrow(/no longer exists/);
    expect(sealPersonal).not.toHaveBeenCalled();
    expect(await names()).toEqual([]);
  });

  it('keeps both when two windows add one at the same time', async () => {
    const theirs = JSON.stringify({ name: 'Theirs', kind: 'openai', sealed: 'v1.k1.other' });
    once('before', /^POST/, () => fake.write(OBJECT, { 'provider-1': theirs, providerSeq: '1' }));
    await add({ name: 'Mine' });
    expect(await names()).toEqual(['provider-1 Theirs', 'provider-2 Mine']);
  });

  it.each([
    ['written, and only the answer was lost', 'after' as const],
    ['not written', 'before' as const],
  ])('adds one provider when the first attempt was %s', async (_, when) => {
    await add({ name: 'Other' });
    const target = newProvider();
    once(when, /^PATCH/, fail(504));
    await expect(personalProviders.save(input({ name: 'Typo' }), target)).rejects.toThrow(/HTTP 504/);
    await personalProviders.save(input({ name: 'Mine', apiKey: 'sk-corrected' }), target);
    expect(await names()).toEqual(['provider-1 Other', 'provider-2 Mine']);
    expect(keyOf((await personalProviders.list())[1])).toBe('sk-corrected');
  });

  it('leaves alone what another window put where a failed attempt was going to write', async () => {
    const target = newProvider();
    once('before', /^POST/, fail(504));
    await expect(personalProviders.save(input({ name: 'Mine' }), target)).rejects.toThrow();
    await add({ name: 'Theirs' });
    await personalProviders.save(input({ name: 'Mine' }), target);
    expect(await names()).toEqual(['provider-1 Theirs', 'provider-2 Mine']);
  });

  it('refuses one more than the limit, but still changes one that is there', async () => {
    for (let i = 0; i < MAX_PROVIDERS; i++) {
      await add();
    }
    sealPersonal.mockClear();
    await expect(add()).rejects.toThrow(`You already have ${MAX_PROVIDERS} providers`);
    expect(sealPersonal).not.toHaveBeenCalled();
    await personalProviders.save(input({ name: 'Renamed' }), { id: 'provider-20' });
    expect(await names()).toHaveLength(MAX_PROVIDERS);
  });

  it('stores nothing that was sealed for somebody else', async () => {
    as('bruno');
    await expect(add()).rejects.toThrow(/Another user is signed in/);
    expect(fake.objects.size).toBe(0);
  });
});

describe('sealedFor', () => {
  it('asks Grafana only for a personal provider', async () => {
    await add();
    fake.calls.length = 0;
    expect(await personalProviders.sealedFor('global:provider-1')).toBeUndefined();
    expect(fake.calls).toEqual([]);
    const view = toView((await personalProviders.list())[0]);
    expect(view).toMatchObject({ ref: 'personal:provider-1', scope: 'personal', sealed: 'v1.k1.1' });
    expect(await personalProviders.sealedFor(view.ref)).toBe('v1.k1.1');
  });

  it('says that a deleted provider is gone', async () => {
    await expect(personalProviders.sealedFor('personal:provider-1')).rejects.toThrow(/no longer exists/);
  });
});

it('removes only once, and nothing else', async () => {
  await add({ name: 'One' });
  await add({ name: 'Two' });
  await personalProviders.remove('provider-1');
  fake.calls.length = 0;
  await personalProviders.remove('provider-1');
  expect(fake.calls).toEqual([`GET ${OBJECT}`]);
  expect(await names()).toEqual(['provider-2 Two']);
});

it('removes nothing after somebody else signed in: Grafana lets its administrator delete it', async () => {
  await add();
  as('admin');
  await expect(personalProviders.remove('provider-1')).rejects.toThrow(/Another user is signed in/);
  expect(await names()).toEqual(['provider-1 Mine']);
});

it('has nothing for a visitor without a user', async () => {
  config.bootData.user.isSignedIn = false;
  await expect(personalProviders.list()).rejects.toThrow(/Sign in to Grafana with a user/);
  config.bootData.user.isSignedIn = true;
});
