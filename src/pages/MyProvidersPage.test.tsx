import React from 'react';
import { getBackendSrv } from '@grafana/runtime';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { testIds } from '../components/testIds';
import { api } from '../services/api';
import { fakeUserStorage, FakeUserStorage, fetchError } from '../services/fakeUserStorage';
import { PersonalProfile, UserSettings } from '../types';
import MyProvidersPage from './MyProvidersPage';

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'default', bootData: { user: { isSignedIn: true, uid: 'u1', login: 'ana' } } },
  getBackendSrv: jest.fn(),
  isFetchError: (err: object) => 'status' in err && 'data' in err,
  PluginPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const OBJECT = 'tooark-arkaiassistant-app.providers:u1';
const ids = testIds.providers;

let fake: FakeUserStorage;
let sealPersonal: jest.SpyInstance;
let testPersonal: jest.SpyInstance;
let previewPersonal: jest.SpyInstance;

const profile = (change: Partial<PersonalProfile> = {}): PersonalProfile => ({
  id: 'provider-1',
  name: 'Mine',
  kind: 'openai',
  defaultModel: 'gpt',
  hasSecret: true,
  sealed: 'v1.now.abc',
  ...change,
});

function settings(change: Partial<UserSettings> = {}) {
  const all = { login: 'ana', personalProvidersEnabled: true, storageReady: true, storageKeyId: 'now', ...change };
  jest.spyOn(api, 'settings').mockResolvedValue(all as UserSettings);
}

beforeEach(() => {
  fake = fakeUserStorage();
  jest.mocked(getBackendSrv).mockReturnValue({ fetch: fake.fetch } as unknown as ReturnType<typeof getBackendSrv>);
  settings();
  sealPersonal = jest.spyOn(api, 'sealPersonal').mockImplementation(async ({ apiKey, sealed: _, ...input }) => ({
    login: 'ana',
    provider: { ...input, hasSecret: apiKey !== '', sealed: 'v1.now.new' },
  }));
  testPersonal = jest.spyOn(api, 'testPersonal').mockResolvedValue({ ok: true, modelCount: 2 });
  previewPersonal = jest.spyOn(api, 'previewPersonal').mockResolvedValue([]);
});

afterEach(() => jest.restoreAllMocks());

const stored = () => Object.keys(fake.objects.get(OBJECT)?.data ?? {}).filter((key) => key !== 'providerSeq');

async function open(...profiles: PersonalProfile[]) {
  if (profiles.length) {
    fake.write(OBJECT, Object.fromEntries(profiles.map((p) => [p.id, JSON.stringify(p)])));
  }
  render(<MyProvidersPage />);
  await waitFor(() => expect(screen.getByTestId(ids.add)).toBeEnabled());
}

const card = (index = 0) => within(screen.getAllByTestId(ids.provider)[index]);
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });

it('adds a provider, and never shows the key that was typed', async () => {
  await open();
  fireEvent.click(screen.getByTestId(ids.add));
  type(ids.name, 'Mine');
  type(ids.apiKey, 'sk-secret');
  fireEvent.click(screen.getByTestId(ids.save));
  expect(await screen.findByText('Mine')).toBeInTheDocument();
  expect(sealPersonal).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'provider-1', name: 'Mine', kind: 'anthropic', apiKey: 'sk-secret' })
  );
  expect(stored()).toEqual(['provider-1']);
  expect(document.body.innerHTML + JSON.stringify([...fake.objects])).not.toContain('sk-secret');
});

it('keeps the form open with the reason, and a second attempt adds only one provider', async () => {
  await open();
  fireEvent.click(screen.getByTestId(ids.add));
  type(ids.name, 'Mine');
  type(ids.apiKey, 'sk-secret');
  fake.after = (call) => {
    if (call.startsWith('POST')) {
      fake.after = undefined;
      throw fetchError(504);
    }
  };
  fireEvent.click(screen.getByTestId(ids.save));
  expect(await screen.findByText(/HTTP 504/)).toBeInTheDocument();
  fireEvent.click(screen.getByTestId(ids.save));
  await waitFor(() => expect(screen.queryByTestId(ids.name)).toBeNull());
  expect(stored()).toEqual(['provider-1']);
});

it('keeps the stored key when only something else changes, and forgets the last test', async () => {
  await open(profile());
  fireEvent.click(card().getByTestId(ids.test));
  expect(await screen.findByText(/OK: 2/)).toBeInTheDocument();
  expect(testPersonal).toHaveBeenCalledWith('provider-1', 'v1.now.abc');
  fireEvent.click(card().getByTestId(ids.edit));
  // Só mostra que há uma chave.
  expect(screen.getByTestId(ids.apiKey)).toBeDisabled();
  type(ids.name, 'Renamed');
  fireEvent.click(screen.getByTestId(ids.save));
  expect(await screen.findByText('Renamed')).toBeInTheDocument();
  const [sent] = sealPersonal.mock.calls[0];
  expect(sent).toMatchObject({ id: 'provider-1', sealed: 'v1.now.abc' });
  expect(sent.apiKey).toBeUndefined();
  expect(screen.queryByText(/OK: 2/)).toBeNull();
});

it('sends an empty key for a provider without one, so that nothing has to be opened', async () => {
  await open(profile({ kind: 'ollama', baseUrl: 'http://10.0.0.5:11434', hasSecret: false }));
  fireEvent.click(card().getByTestId(ids.edit));
  fireEvent.click(screen.getByTestId(ids.save));
  await waitFor(() => expect(sealPersonal).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '' })));
});

it('never sends a typed key to another service', async () => {
  await open();
  fireEvent.click(screen.getByTestId(ids.add));
  type(ids.apiKey, 'sk-ant');
  await waitFor(() => expect(previewPersonal).toHaveBeenCalledTimes(1), { timeout: 3000 });
  const kind = screen.getAllByRole('combobox')[0];
  fireEvent.click(kind);
  fireEvent.change(kind, { target: { value: 'openai' } });
  // Sem tamanho na tela, o Combobox não desenha as opções, mas o teclado as escolhe.
  fireEvent.keyDown(kind, { key: 'ArrowDown' });
  fireEvent.keyDown(kind, { key: 'Enter' });
  await waitFor(() => expect(kind).toHaveValue('OpenAI'));
  expect(screen.getByTestId(ids.apiKey)).toHaveValue('');
  type(ids.apiKey, 'sk-openai');
  await waitFor(() => expect(previewPersonal).toHaveBeenCalledTimes(2), { timeout: 3000 });
  expect(previewPersonal.mock.calls.map(([{ kind, apiKey }]) => [kind, apiKey])).toEqual([
    ['anthropic', 'sk-ant'],
    ['openai', 'sk-openai'],
  ]);
});

it('warns about an address without encryption', async () => {
  await open(profile({ kind: 'ollama', baseUrl: 'http://10.0.0.5:11434' }));
  fireEvent.click(card().getByTestId(ids.edit));
  expect(screen.getByText(/travel without encryption/)).toBeInTheDocument();
  fireEvent.change(screen.getByDisplayValue('http://10.0.0.5:11434'), { target: { value: 'https://10.0.0.5' } });
  expect(screen.queryByText(/travel without encryption/)).toBeNull();
});

it('stays open while it is saving, so that the result is seen', async () => {
  await open();
  let answer!: () => void;
  sealPersonal.mockImplementationOnce(
    ({ apiKey: _, ...input }) =>
      new Promise((resolve) => {
        answer = () => resolve({ login: 'ana', provider: { ...input, hasSecret: true, sealed: 'v1.now.x' } });
      })
  );
  fireEvent.click(screen.getByTestId(ids.add));
  type(ids.name, 'Mine');
  type(ids.apiKey, 'sk-secret');
  fireEvent.click(screen.getByTestId(ids.save));
  await waitFor(() => expect(answer).toBeDefined());
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByTestId(ids.name)).toBeInTheDocument();
  await act(async () => answer());
  await waitFor(() => expect(screen.queryByTestId(ids.name)).toBeNull());
  expect(stored()).toEqual(['provider-1']);
});

it('asks for the API key again after the storage key was replaced', async () => {
  await open(profile({ name: 'Old', sealed: 'v1.old.abc' }), profile({ id: 'provider-2', name: 'Good' }));
  expect(card(0).getByText(/storage key of the plugin was replaced/)).toBeInTheDocument();
  expect(card(0).getByTestId(ids.test)).toBeDisabled();
  expect(card(1).queryByText(/storage key of the plugin was replaced/)).toBeNull();
  expect(card(1).getByTestId(ids.test)).toBeEnabled();
  fireEvent.click(card(0).getByTestId(ids.edit));
  expect(screen.getByTestId(ids.apiKey)).toBeEnabled();
  type(ids.apiKey, 'sk-again');
  fireEvent.click(screen.getByTestId(ids.save));
  await waitFor(() => expect(card(0).getByTestId(ids.test)).toBeEnabled());
  expect(sealPersonal).toHaveBeenCalledWith(expect.objectContaining({ id: 'provider-1', apiKey: 'sk-again' }));
});

it('deletes only after a question that says what happens to the key', async () => {
  await open(profile());
  fireEvent.click(card().getByTestId(ids.delete));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/Delete "Mine"/)).toBeInTheDocument();
  expect(dialog.getByText(/revoke it at the AI service/)).toBeInTheDocument();
  expect(stored()).toEqual(['provider-1']);
  fireEvent.click(dialog.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByTestId(ids.provider)).toBeNull());
  expect(stored()).toEqual([]);
});

it.each([
  ['did not reach Grafana', 'before' as const, 1],
  ['was done, and only the answer was lost', 'after' as const, 0],
])('shows the providers as they are when a deletion %s', async (_, when, left) => {
  await open(profile());
  fake[when] = (call) => {
    if (call.startsWith('PATCH')) {
      throw fetchError(500);
    }
  };
  fireEvent.click(card().getByTestId(ids.delete));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText('The deletion did not finish')).toBeInTheDocument();
  expect(screen.getByText(/HTTP 500/)).toBeInTheDocument();
  await waitFor(() => expect(screen.queryAllByTestId(ids.provider)).toHaveLength(left));
});

it('keeps what is on the screen when Grafana stops answering during a deletion', async () => {
  await open(profile());
  fake.before = () => {
    throw fetchError(504);
  };
  fireEvent.click(card().getByTestId(ids.delete));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText('The deletion did not finish')).toBeInTheDocument();
  expect(screen.getByTestId(ids.provider)).toBeInTheDocument();
});

it('says why a test failed in the words of the provider, or in the language of the user', async () => {
  await open(profile());
  testPersonal.mockResolvedValueOnce({ ok: false, error: 'HTTP 401: invalid x-api-key' });
  fireEvent.click(card().getByTestId(ids.test));
  expect(await screen.findByText('Failed: HTTP 401: invalid x-api-key')).toBeInTheDocument();
  testPersonal.mockResolvedValueOnce({ ok: false, error: 'internal error' });
  fireEvent.click(card().getByTestId(ids.test));
  expect(await screen.findByText(/Failed: The assistant failed\. An administrator/)).toBeInTheDocument();
});

it.each([
  ['the administrator does not allow them', { personalProvidersEnabled: false }, /are disabled/],
  ['there is no storage key', { storageReady: false }, /The storage of the plugin is not ready\. Ask an administrator/],
  [
    'an administrator has to look for the storage key',
    { storageReady: false, storageError: 'storage key is not configured' },
    /look for "Failed to decrypt"/,
  ],
])('only lets the user delete when %s', async (_, change, text) => {
  settings(change);
  fake.write(OBJECT, { 'provider-1': JSON.stringify(profile({ sealed: 'v1.old.abc' })) });
  render(<MyProvidersPage />);
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(screen.getByText(/still stored\. You can delete it here/)).toBeInTheDocument();
  for (const id of [ids.add, ids.edit, ids.test]) {
    expect(screen.queryByTestId(id)).toBeNull();
  }
  expect(screen.queryByText(/enter its API key again/)).toBeNull();
  fireEvent.click(card().getByTestId(ids.delete));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByTestId(ids.provider)).toBeNull());
  expect(stored()).toEqual([]);
  expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.queryByText(/still stored/)).toBeNull();
});

it('says only that they are off when Grafana cannot read what is left', async () => {
  settings({ personalProvidersEnabled: false });
  fake.before = () => {
    throw fetchError(500);
  };
  render(<MyProvidersPage />);
  expect(await screen.findByText(/are disabled/)).toBeInTheDocument();
  expect(screen.queryByText(/HTTP 500/)).toBeNull();
});
