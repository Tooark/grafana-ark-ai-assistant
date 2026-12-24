import React from 'react';
import { config } from '@grafana/runtime';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Conversation } from '../../hooks/useConversation';
import { api, ApiError } from '../../services/api';
import { conversations } from '../../services/conversations';
import { personalProviders } from '../../services/personalProviders';
import { ConversationHeader, PersonalProfile, ProfileView, UserSettings } from '../../types';
import { testIds } from '../testIds';
import { ChatView } from './ChatView';

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'default', bootData: { user: { isSignedIn: true, uid: 'u1' } } },
  getBackendSrv: jest.fn(),
  getDataSourceSrv: () => ({ getList: () => [] }),
  hasPermission: () => true,
  isFetchError: () => false,
}));

const GLOBAL: ProfileView = {
  ref: 'global:claude',
  scope: 'global',
  name: 'Company',
  kind: 'anthropic',
  defaultModel: 'model-g',
};
const OWN: PersonalProfile = {
  id: 'provider-1',
  name: 'My own',
  kind: 'openai',
  defaultModel: 'model-p',
  hasSecret: true,
  sealed: 'v1.k.own',
};
const COPY: ConversationHeader = { id: '1-a', title: 'Disks', updatedAt: '', dashboards: 0 };

const actions = {
  send: jest.fn(),
  keep: jest.fn(),
  stopSaving: jest.fn(),
  makeTemporary: jest.fn(),
  dashboardsOf: jest.fn(),
  remove: jest.fn(),
};
let ownProviders: jest.SpyInstance;
let models: jest.SpyInstance;

/** Espera o que ainda está em andamento. */
const settle = () => act(async () => {});

async function show(
  state: Partial<Conversation> = {},
  settings: Partial<UserSettings> = {},
  props: Partial<React.ComponentProps<typeof ChatView>> = {}
) {
  const chat = {
    settings: { personalProvidersEnabled: true, storageReady: true, tools: [], ...settings },
    messages: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    historyOn: true,
    canSave: true,
    saving: false,
    ...actions,
    ...state,
  } as unknown as Conversation;
  render(<ChatView chat={chat} showHistory={false} onShowHistory={jest.fn()} {...props} />);
  await settle();
}

beforeEach(() => {
  window.localStorage.clear();
  jest.clearAllMocks();
  config.bootData.user.isSignedIn = true;
  actions.dashboardsOf.mockResolvedValue([]);
  jest.spyOn(api, 'providers').mockResolvedValue([GLOBAL]);
  models = jest.spyOn(api, 'models').mockResolvedValue([]);
  ownProviders = jest.spyOn(personalProviders, 'list').mockResolvedValue([OWN]);
  jest.spyOn(conversations, 'list').mockResolvedValue([COPY]);
});

afterEach(() => jest.restoreAllMocks());

describe('the switch that saves the conversation', () => {
  it.each([
    ['off', false, actions.keep, actions.stopSaving],
    ['on', true, actions.stopSaving, actions.keep],
  ])('asks for the other state when it is %s', async (_, saving, asked, other) => {
    await show({ saving });
    fireEvent.click(screen.getByTestId(testIds.chat.save));
    expect(asked).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it.each([
    ['a saved conversation says so', '1-a'],
    ['a new one says nothing', undefined],
  ])('is not offered when the administrator turned saving off: %s', async (_, currentId) => {
    await show({ canSave: false, currentId });
    expect(screen.queryByTestId(testIds.chat.save)).toBeNull();
    expect(Boolean(screen.queryByText(/what you add to this conversation is not kept/))).toBe(Boolean(currentId));
  });
});

describe.each([
  ['chat', false],
  ['history', true],
])('the question about the saved copy, over the %s', (_, showHistory) => {
  beforeEach(() => show({ saving: true, currentId: '1-a', unsaving: COPY }, {}, { showHistory }));

  it('keeps the copy when the user cancels', async () => {
    expect(screen.getByText('Delete "Disks" from your history?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(actions.keep).toHaveBeenCalledTimes(1);
    expect(actions.remove).not.toHaveBeenCalled();
  });

  it('leaves a temporary conversation when the copy is deleted', async () => {
    fireEvent.click(screen.getByTestId(testIds.chat.confirmDelete));
    await waitFor(() => expect(actions.makeTemporary).toHaveBeenCalledTimes(1));
    expect(actions.remove).toHaveBeenCalledWith('1-a');
    expect(actions.keep).not.toHaveBeenCalled();
  });
});

describe('the provider that answers', () => {
  const chosen = (profile: string, model?: string) =>
    window.localStorage.setItem(
      'tooark-arkaiassistant-app.lastSelection.default.u1',
      JSON.stringify({ profile, model, useTools: false })
    );
  const write = () => fireEvent.change(screen.getByTestId(testIds.chat.input), { target: { value: 'hi' } });

  /** Escreve uma pergunta e devolve o provider para onde ela foi. */
  async function ask() {
    write();
    await waitFor(() => expect(screen.getByTestId(testIds.chat.send)).toBeEnabled());
    fireEvent.click(screen.getByTestId(testIds.chat.send));
    return actions.send.mock.calls[0][1];
  }

  async function expectNone() {
    write();
    await settle();
    expect(screen.getByTestId(testIds.chat.send)).toBeDisabled();
    expect(models).not.toHaveBeenCalled();
  }

  it('is the personal one that was chosen last, and its models are listed with what the backend sealed', async () => {
    chosen('personal:provider-1');
    await show();
    expect(await ask()).toMatchObject({ profile: 'personal:provider-1', model: 'model-p' });
    expect(models.mock.calls).toEqual([['personal:provider-1', 'v1.k.own']]);
  });

  it('is not settled before the personal ones are known', async () => {
    let found!: (list: PersonalProfile[]) => void;
    ownProviders.mockReturnValue(new Promise((resolve) => (found = resolve)));
    chosen('personal:provider-1');
    await show();
    await expectNone();
    expect(screen.queryByText(/used last is not available/)).toBeNull();
    await act(async () => found([OWN]));
    expect(await ask()).toMatchObject({ profile: 'personal:provider-1' });
  });

  it('is not one that another user of this browser chose, or the same user in another organization', async () => {
    chosen('personal:provider-1');
    const [value] = Object.values(window.localStorage);
    window.localStorage.clear();
    window.localStorage.setItem('tooark-arkaiassistant-app.lastSelection.default.u2', value);
    window.localStorage.setItem('tooark-arkaiassistant-app.lastSelection.org-2.u1', value);
    await show();
    expect(await ask()).toMatchObject({ profile: 'global:claude' });
  });

  it('stays the same for the next question, also when nobody chose it', async () => {
    const globals = jest.spyOn(api, 'providers').mockResolvedValue([]);
    await show();
    expect(await ask()).toMatchObject({ profile: 'personal:provider-1', model: 'model-p' });
    cleanup();
    // O administrador cadastra um provider para todos.
    globals.mockResolvedValue([GLOBAL]);
    ownProviders.mockResolvedValue([{ ...OWN, defaultModel: 'model-q' }]);
    actions.send.mockClear();
    await show();
    expect(await ask()).toMatchObject({ profile: 'personal:provider-1', model: 'model-q' });
  });

  it('is not a personal one in the place of the global one that was chosen', async () => {
    jest.spyOn(api, 'providers').mockResolvedValue([]);
    chosen('global:old', 'model-g');
    await show();
    expect(screen.getByText(/used last is not available/)).toBeInTheDocument();
    await expectNone();
  });

  it.each([
    ['nothing was chosen', undefined],
    ['the global one that was chosen is gone', 'global:old'],
  ])('is the first global one when %s', async (_, profile) => {
    if (profile) {
      chosen(profile);
    }
    await show();
    expect(await ask()).toMatchObject({ profile: 'global:claude', model: 'model-g' });
    expect(models.mock.calls).toEqual([['global:claude', undefined]]);
  });

  describe('when the personal ones cannot be read', () => {
    beforeEach(() => void ownProviders.mockRejectedValueOnce(new ApiError('no answer')));

    it('can still be a global one', async () => {
      chosen('global:claude');
      await show();
      expect(screen.getByText('no answer')).toBeInTheDocument();
      expect(await ask()).toMatchObject({ profile: 'global:claude' });
    });

    it('is not a global one in the place of the personal one that was chosen', async () => {
      chosen('personal:provider-1', 'model-p');
      await show({}, {}, { compact: true, showSettings: false });
      expect(screen.getByText('no answer')).toBeInTheDocument();
      expect(screen.queryByText(/used last is not available/)).toBeNull();
      await expectNone();
      // A janela mostra os campos, para que o usuário possa escolher outro.
      expect(screen.getByPlaceholderText('Choose a provider')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await ask()).toMatchObject({ profile: 'personal:provider-1', model: 'model-p' });
      expect(screen.queryByText('no answer')).toBeNull();
    });

    it('is not said to be missing', async () => {
      jest.spyOn(api, 'providers').mockResolvedValue([]);
      await show();
      expect(screen.getByText('no answer')).toBeInTheDocument();
      expect(screen.queryByTestId(testIds.chat.empty)).toBeNull();
    });
  });

  it.each([
    ['the administrator does not allow them', { personalProvidersEnabled: false }, true],
    ['there is no storage key', { storageReady: false }, true],
    ['nobody is signed in', {}, false],
  ])('is never a personal one when %s, and the user chooses another', async (_, change, isSignedIn) => {
    config.bootData.user.isSignedIn = isSignedIn;
    chosen('personal:provider-1', 'model-p');
    await show({}, change, { compact: true, showSettings: false });
    expect(screen.getByText(/used last is not available/)).toBeInTheDocument();
    expect(ownProviders).not.toHaveBeenCalled();
    await expectNone();
    expect(screen.getByPlaceholderText('Choose a provider')).toBeInTheDocument();
  });

  it('is chosen by the user after the personal one was deleted', async () => {
    ownProviders.mockResolvedValue([]);
    chosen('personal:provider-1', 'model-p');
    await show();
    expect(screen.getByText(/used last is not available/)).toBeInTheDocument();
    // Um modelo sem provider deixaria a escolha para o chat.
    expect(screen.getByTestId(testIds.chat.model)).toBeDisabled();
    await expectNone();
  });
});

it.each([
  ['can have one', {}, true],
  ['cannot', { storageReady: false }, false],
])('offers to add a provider to a user who %s', async (_, change, offered) => {
  jest.spyOn(api, 'providers').mockResolvedValue([]);
  ownProviders.mockResolvedValue([]);
  await show({}, change);
  expect(screen.getByTestId(testIds.chat.empty)).toBeInTheDocument();
  const link = screen.queryByRole('link', { name: /Add my provider/ });
  expect(link?.getAttribute('href')).toBe(offered ? '/a/tooark-arkaiassistant-app/providers' : undefined);
});
