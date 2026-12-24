import { NEVER, Observable, of, throwError } from 'rxjs';
import { getBackendSrv } from '@grafana/runtime';
import { api } from './api';

jest.mock('@grafana/runtime', () => ({
  getBackendSrv: jest.fn(),
  isFetchError: (err: object) => 'status' in err && 'data' in err,
}));

const answer = (result: Observable<unknown>) =>
  jest.mocked(getBackendSrv).mockReturnValue({ fetch: () => result } as unknown as ReturnType<typeof getBackendSrv>);

/** Uma recusa, como getBackendSrv() a entrega. */
const refuse = (status: number, data: object) =>
  answer(throwError(() => ({ status, statusText: 'Status text', config: { url: '' }, data })));

/** A página de um proxy: o corpo não é JSON, e o Grafana o repete em três campos. */
const refuseWithPage = (status: number) =>
  refuse(status, { message: '<html>nginx</html>', error: 'Status text', response: '<html>nginx</html>' });

it.each([
  ['Chrome', 'Failed to fetch'],
  ['Firefox', 'NetworkError when attempting to fetch resource.'],
  ['Safari', 'Load failed'],
])('says that Grafana did not answer when the connection is lost in %s', async (_, message) => {
  answer(throwError(() => new TypeError(message)));
  await expect(api.providers()).rejects.toThrow(/^Grafana did not answer/);
});

it('takes the sign-in page of a proxy for no answer', async () => {
  answer(of({ status: 200, data: '<html>Sign in</html>' }));
  await expect(api.openHeaders({})).rejects.toThrow(/^Grafana did not answer/);
});

it.each([
  [413, /^This conversation is too long to be sent/],
  [502, /^Grafana did not answer/],
  [503, /^Grafana did not answer/],
  [504, /^Grafana did not answer/],
  [500, /^Status text$/],
])('explains the page that a proxy sends with HTTP %i', async (status, text) => {
  refuseWithPage(status);
  await expect(api.providers()).rejects.toMatchObject({ status, message: expect.stringMatching(text) });
});

it.each([
  [413, 'the conversation is too long to be saved: start a new one', /^This conversation is too long to be saved/],
  [502, 'provider error: model overloaded', /answered with an error: model overloaded$/],
  [503, 'overloaded', /^overloaded$/],
])('keeps what the plugin itself says with HTTP %i', async (status, error, text) => {
  refuse(status, { error });
  await expect(api.providers()).rejects.toMatchObject({ status, message: expect.stringMatching(text) });
});

it('stops waiting when the request is cancelled', async () => {
  answer(NEVER);
  const abort = new AbortController();
  const asking = api.chat({ profile: 'p', model: 'm', messages: [], useTools: false }, abort.signal);
  abort.abort();
  await expect(asking).rejects.toThrow('cancelled');
});
