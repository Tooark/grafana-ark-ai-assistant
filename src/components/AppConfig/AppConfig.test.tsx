import React from 'react';
import { NEVER, of } from 'rxjs';
import { AppPluginMeta, PluginType } from '@grafana/data';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { api } from '../../services/api';
import { AppSettings, UserSettings } from '../../types';
import { testIds } from '../testIds';
import AppConfig, { AppConfigProps } from './AppConfig';

const fetchMock = jest.fn();

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getBackendSrv: () => ({ fetch: fetchMock }),
}));

/** Se o Grafana tem uma chave de armazenamento quando a página salva. */
let keyOnServer = false;

function open(jsonData: AppSettings, secureJsonFields: Record<string, boolean> = {}, enabled = false) {
  const meta = { id: 'app', type: PluginType.app, enabled, jsonData, secureJsonFields };
  const plugin = { meta: meta as unknown as AppPluginMeta<AppSettings> } as AppConfigProps['plugin'];
  render(<AppConfig plugin={plugin} query={{}} />);
}

/** O que a página salvou. O POST nunca é respondido, porque a página recarrega depois dele. */
async function save() {
  fireEvent.click(screen.getByTestId(testIds.appConfig.submit));
  const saved = () => fetchMock.mock.calls.map(([request]) => request).find((r) => r.method === 'POST');
  await waitFor(() => expect(saved()).toBeDefined());
  return saved().data as { jsonData: AppSettings; secureJsonData?: { storageKey?: string } };
}

beforeEach(() => {
  keyOnServer = false;
  fetchMock.mockReset();
  fetchMock.mockImplementation(({ method }) =>
    method === 'POST' ? NEVER : of({ data: { secureJsonFields: { storageKey: keyOnServer } } })
  );
});

it('never keeps the API key of a provider for another service', async () => {
  const provider = { id: 'provider-1', name: 'Company', kind: 'anthropic' as const, enabled: true };
  open({ providers: [provider] }, { storageKey: true, 'providerKey_provider-1': true });
  const kind = screen.getByDisplayValue('Anthropic Claude');
  fireEvent.click(kind);
  fireEvent.change(kind, { target: { value: 'openai' } });
  fireEvent.keyDown(kind, { key: 'ArrowDown' });
  fireEvent.keyDown(kind, { key: 'Enter' });
  await waitFor(() => expect(kind).toHaveValue('OpenAI'));
  const { jsonData, secureJsonData } = await save();
  expect(jsonData.providers?.[0].kind).toBe('openai');
  expect(secureJsonData).toEqual({ 'providerKey_provider-1': '' });
});

it('warns about the provider whose address has no encryption', () => {
  const provider = { name: 'Company', kind: 'openai' as const, enabled: true };
  const providers = ['https://a.example/v1', 'http://b.example/v1'].map((baseUrl, i) => ({
    ...provider,
    id: `provider-${i + 1}`,
    baseUrl,
  }));
  open({ providers });
  const [safe, plain] = screen.getAllByTestId(testIds.appConfig.provider);
  expect(within(plain).getByText(/travel without encryption/)).toBeInTheDocument();
  expect(within(safe).queryByText(/travel without encryption/)).toBeNull();
});

it('saves how many conversations a user may keep, and leaves the default to the backend', async () => {
  open({ limits: { maxToolRounds: 5 } });
  const field = screen.getByLabelText(/Saved conversations/);
  expect(field).toHaveValue(null);
  fireEvent.change(field, { target: { value: '250' } });
  expect((await save()).jsonData.limits).toEqual({ maxToolRounds: 5, maxSavedConversations: 250 });
});

describe('the storage key', () => {
  it.each([
    ['a new installation', {}],
    ['one provisioned without a key', { savedConversations: true }],
  ])('is generated with the first save of %s', async (_, settings) => {
    open(settings);
    const { jsonData, secureJsonData } = await save();
    expect(jsonData).toMatchObject({ savedConversations: true, storageKeyCreated: true });
    expect(atob(secureJsonData?.storageKey ?? '')).toHaveLength(32);
  });

  const allowPersonal = () => fireEvent.click(screen.getByLabelText(/^Allow users to add their own providers/));

  it('is generated when personal providers are the first thing that needs it', async () => {
    open({ savedConversations: false, ollamaAllowedHosts: ['10.0.0.5:11434'] });
    allowPersonal();
    const { jsonData, secureJsonData } = await save();
    expect(jsonData).toMatchObject({
      personalProvidersEnabled: true,
      ollamaAllowedHosts: ['10.0.0.5:11434'],
      storageKeyCreated: true,
    });
    expect(atob(secureJsonData?.storageKey ?? '')).toHaveLength(32);
  });

  it('is not generated when nobody may store anything', async () => {
    open({ savedConversations: false });
    const { jsonData, secureJsonData } = await save();
    expect(secureJsonData).toBeUndefined();
    expect(jsonData.storageKeyCreated).toBeUndefined();
  });

  it('is not generated when there is one, which the settings remember', async () => {
    open({}, { storageKey: true });
    const { jsonData, secureJsonData } = await save();
    expect(secureJsonData).toBeUndefined();
    expect(jsonData.storageKeyCreated).toBe(true);
  });

  describe('that there was, and is missing now, because Grafana may be unable to read it only for now', () => {
    it('is not replaced in silence', async () => {
      open({ savedConversations: true, storageKeyCreated: true });
      const { jsonData, secureJsonData } = await save();
      expect(secureJsonData).toBeUndefined();
      expect(jsonData.storageKeyCreated).toBe(true);
    });

    it('is not replaced in silence when saving is turned on again', async () => {
      open({ savedConversations: false, storageKeyCreated: true });
      fireEvent.click(screen.getByLabelText(/^Let users save conversations/));
      const { jsonData, secureJsonData } = await save();
      expect(jsonData.savedConversations).toBe(true);
      expect(secureJsonData).toBeUndefined();
    });

    it('is not replaced in silence when personal providers are turned on', async () => {
      open({ savedConversations: false, storageKeyCreated: true });
      allowPersonal();
      const { jsonData, secureJsonData } = await save();
      expect(jsonData.personalProvidersEnabled).toBe(true);
      expect(secureJsonData).toBeUndefined();
    });

    it('is replaced when the administrator asks for it', async () => {
      open({ savedConversations: true, storageKeyCreated: true });
      fireEvent.click(screen.getByTestId(testIds.appConfig.generateKey));
      expect((await save()).secureJsonData?.storageKey).toBeTruthy();
    });
  });

  it('never takes the place of one that another administrator saved in the meantime', async () => {
    open({});
    fireEvent.click(screen.getByTestId(testIds.appConfig.generateKey));
    keyOnServer = true;
    expect((await save()).secureJsonData).toBeUndefined();
  });

  /** Pede a troca da chave e a confirma. */
  function replaceKey() {
    keyOnServer = true;
    open({}, { storageKey: true });
    fireEvent.click(screen.getByTestId(testIds.appConfig.generateKey));
    fireEvent.click(screen.getAllByRole('button', { name: 'Replace key' })[0]);
    expect(screen.getByText(/New key generated/)).toBeInTheDocument();
  }

  it('is replaced when the administrator confirms it', async () => {
    replaceKey();
    expect((await save()).secureJsonData?.storageKey).toBeTruthy();
  });

  it('stays when the administrator confirms it and then thinks again', async () => {
    replaceKey();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/New key generated/)).toBeNull();
    expect((await save()).secureJsonData).toBeUndefined();
  });

  const missing = 'storage key is not configured';
  it.each([
    ['is not valid', 'storage key must be 32 bytes, base64 encoded', {}, { storageKey: true }, /32 bytes in base64/],
    ['was never created', missing, { savedConversations: true }, {}, /"Failed to decrypt"/],
    ['is missing for personal providers', missing, { personalProvidersEnabled: true }, {}, /"Failed to decrypt"/],
    ['cannot be read', missing, { savedConversations: false, storageKeyCreated: true }, {}, /"Failed to decrypt"/],
  ])('comes with what to do when it %s', async (_, storageError, settings, fields, text) => {
    jest.spyOn(api, 'settings').mockResolvedValue({ tools: [], storageError } as unknown as UserSettings);
    open(settings, fields, true);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('is not missed before the first save', async () => {
    const settings = { tools: [], storageError: missing } as unknown as UserSettings;
    jest.spyOn(api, 'settings').mockResolvedValue(settings);
    open({}, {}, true);
    await waitFor(() => expect(api.settings).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText('Storage not ready')).toBeNull();
  });
});
