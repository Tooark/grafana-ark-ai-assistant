import { act, renderHook, waitFor } from '@testing-library/react';
import { config } from '@grafana/runtime';
import { api, ApiError } from '../services/api';
import { ConversationChanged, conversations, StoredConversation } from '../services/conversations';
import * as dashboards from '../services/dashboards';
import { sessions } from '../services/saving';
import { executeTool } from '../tools/grafanaTools';
import { ChatResponse, ConversationHeader, Message, UserSettings } from '../types';
import { useConversation } from './useConversation';

const mockPublish = jest.fn();

jest.mock('@grafana/runtime', () => ({
  config: { bootData: { user: { isSignedIn: true } } },
  getAppEvents: () => ({ publish: mockPublish }),
  getBackendSrv: jest.fn(),
  getDataSourceSrv: () => ({ getList: () => [] }),
  hasPermission: () => true,
  isFetchError: () => false,
}));

jest.mock('../services/dashboards', () => ({
  readDashboardState: jest.fn(),
  saveDraft: jest.fn(),
  saveChange: jest.fn(),
  deleteDashboard: jest.fn(),
}));

jest.mock('../tools/grafanaTools', () => ({ executeTool: jest.fn() }));

const OPTIONS = { profile: 'global:x', model: 'm', useTools: false };
const DRAFT = { title: 'Mine', from: 'now-6h', to: 'now', panels: [] };
const LINK = { uid: 'd1', title: 'Mine', version: 1 };

const header = (id: string, extra: Partial<ConversationHeader> = {}): ConversationHeader => ({
  id,
  title: 't',
  updatedAt: '',
  dashboards: 0,
  ...extra,
});

const spies = {
  save: jest.spyOn(conversations, 'save'),
  open: jest.spyOn(conversations, 'open'),
  removeConversation: jest.spyOn(conversations, 'remove'),
  chat: jest.spyOn(api, 'chat'),
  state: jest.mocked(dashboards.readDashboardState),
  saveDraft: jest.mocked(dashboards.saveDraft),
  saveChange: jest.mocked(dashboards.saveChange),
  remove: jest.mocked(dashboards.deleteDashboard),
};

/** O que chegou a ser gravado, pelo ID da conversa. */
let saved: Record<string, Message[]>;

/** Como o serviço: uma conversa recebe o ID na primeira gravação. */
const store = async (stored: StoredConversation, title: string, messages: Message[]) => {
  stored.id ??= 'abc'[Object.keys(saved).length];
  stored.header = header(stored.id, { title });
  saved[stored.id] = messages;
};

const answer = (content: string) =>
  ({ message: { role: 'assistant', content }, toolCalls: [], toolsOffered: [] }) as unknown as ChatResponse;

function settings(change: Partial<UserSettings>) {
  jest.spyOn(api, 'settings').mockResolvedValue({ tools: [], ...change } as unknown as UserSettings);
}

/** Uma promessa que o teste resolve quando quiser. */
function held<T = void>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (release = resolve));
  return { promise, release };
}

/** Começa algo que ainda não termina, e devolve como esperar por ele. */
async function begin(action: () => Promise<void>) {
  let running!: Promise<void>;
  await act(async () => void (running = action()));
  return (release: () => void) =>
    act(async () => {
      release();
      await running;
    });
}

async function start() {
  const hook = renderHook(({ visible }) => useConversation(visible), { initialProps: { visible: true } });
  await waitFor(() => expect(hook.result.current.settings).toBeDefined());
  const ask = (text: string) => act(() => hook.result.current.send(text, OPTIONS));
  const keep = () => act(() => hook.result.current.keep());
  const open = (id: string) => act(() => hook.result.current.open(header(id)));
  return { ...hook, ask, keep, open };
}

/** Uma conversa salva, com o ID "a". */
async function startSaved() {
  const hook = await start();
  hook.keep();
  await hook.ask('one');
  await waitFor(() => expect(hook.result.current.currentId).toBe('a'));
  expect(saved.a).toHaveLength(2);
  spies.save.mockClear();
  return hook;
}

/** A próxima gravação espera pelo teste. */
function holdSave() {
  const hold = held();
  spies.save.mockImplementationOnce(async (...args) => {
    await hold.promise;
    await store(...args);
  });
  return hold;
}

/** A próxima gravação espera pelo teste, e falha. */
function holdFailure() {
  const hold = held();
  spies.save.mockImplementationOnce(async () => {
    await hold.promise;
    throw new ApiError('no answer');
  });
  return hold;
}

/** Faz uma pergunta que ainda não tem resposta. */
async function askSlowly({ result }: Awaited<ReturnType<typeof start>>, text: string) {
  const asking = held<ChatResponse>();
  spies.chat.mockReturnValueOnce(asking.promise);
  const answered = await begin(() => result.current.send(text, OPTIONS));
  return (content: string) => answered(() => asking.release(answer(content)));
}

/** Faz uma pergunta que fica à espera de uma ferramenta: o modelo ainda não tem o resultado dela. */
async function askWithATool({ result }: Awaited<ReturnType<typeof start>>, text: string) {
  const call = { id: '1', name: 'list_dashboards', arguments: {} };
  jest.mocked(executeTool).mockReturnValue(new Promise(() => undefined));
  spies.chat.mockResolvedValueOnce({
    ...answer('looking'),
    message: { role: 'assistant', content: 'looking', toolCalls: [call] },
    toolCalls: [call],
  } as unknown as ChatResponse);
  await act(async () => void result.current.send(text, OPTIONS));
}

const contents = (messages: Message[]) => messages.map((m) => m.content);

const opens = (messages: Message[]) =>
  spies.open.mockImplementation(async ({ id }) => {
    saved[id] = messages;
    return { messages, stored: { id, header: header(id), version: '1', sent: [] } };
  });

beforeEach(() => {
  Object.values(spies).forEach((s) => s.mockReset());
  mockPublish.mockReset();
  sessions.clear();
  saved = {};
  config.bootData.user.isSignedIn = true;
  settings({ historyEnabled: true, storageReady: true });
  spies.chat.mockResolvedValue(answer('hello'));
  spies.save.mockImplementation(store);
});

describe('saving', () => {
  it('saves once per answer, always the same conversation', async () => {
    const { result, ask } = await startSaved();
    await ask('two');
    await ask('three');
    await waitFor(() => expect(saved.a).toHaveLength(6));
    expect(saved).toEqual({ a: result.current.messages });
    expect(spies.save.mock.calls.map(([, title, messages]) => [title, messages.length])).toEqual([
      ['one', 4],
      ['one', 6],
    ]);
  });

  it('stores the question the first time, because a closed tab saves nothing more', async () => {
    const hook = await start();
    hook.keep();
    const answered = await askSlowly(hook, 'one');
    await waitFor(() => expect(contents(saved.a)).toEqual(['one']));
    await answered('hello');
    await waitFor(() => expect(contents(saved.a)).toEqual(['one', 'hello']));
    // Depois disso, espera cada resposta.
    spies.save.mockClear();
    const answeredAgain = await askSlowly(hook, 'two');
    expect(spies.save).not.toHaveBeenCalled();
    await answeredAgain('there');
    await waitFor(() => expect(saved.a).toHaveLength(4));
  });

  it('stores a conversation that can go on, also when saving is turned on while a tool runs', async () => {
    const hook = await start();
    await askWithATool(hook, 'one');
    hook.keep();
    await waitFor(() => expect(saved.a).toHaveLength(3));
    expect(saved.a[2]).toMatchObject({ role: 'tool', toolCallId: '1', isError: true });
    expect(hook.result.current.messages).toHaveLength(2);
  });

  it('saves nothing when the administrator does not allow it, and still shows the history', async () => {
    settings({ historyEnabled: false, storageReady: true });
    const { result, ask, keep } = await start();
    keep();
    await ask('one');
    expect(result.current).toMatchObject({ saving: false, canSave: false, historyOn: true });
    expect(spies.save).not.toHaveBeenCalled();
  });

  it('has no history without a storage key, or for a visitor who is not signed in', async () => {
    settings({ historyEnabled: true, storageReady: false });
    expect((await start()).result.current).toMatchObject({ canSave: false, historyOn: false });
    settings({ historyEnabled: true, storageReady: true });
    config.bootData.user.isSignedIn = false;
    expect((await start()).result.current).toMatchObject({ canSave: false, historyOn: false });
  });

  it('keeps both versions when another window changed the conversation, and says so', async () => {
    const { result, ask } = await startSaved();
    expect(result.current.savedApart).toBe(false);
    spies.save.mockRejectedValueOnce(new ConversationChanged());
    await ask('two');
    await waitFor(() => expect(result.current.currentId).toBe('b'));
    expect(result.current.savedApart).toBe(true);
    await ask('three');
    await waitFor(() => expect(saved.b).toHaveLength(6));
    expect(saved.a).toHaveLength(2);
    expect(spies.save.mock.calls.map(([, title]) => title)).toEqual(['one', 'one', 'one']);
    act(() => result.current.reset());
    expect(result.current.savedApart).toBe(false);
  });

  it('says so only once the second version is saved', async () => {
    const { result, ask } = await startSaved();
    spies.save.mockRejectedValueOnce(new ConversationChanged()).mockRejectedValueOnce(new ApiError('no answer'));
    await ask('two');
    await waitFor(() => expect(result.current.saveError).toBe('no answer'));
    expect(result.current.savedApart).toBe(false);
    act(() => result.current.retrySave());
    await waitFor(() => expect(result.current.savedApart).toBe(true));
    expect(contents(saved.b)).toEqual(['one', 'hello', 'two', 'hello']);
  });

  it('says so when a conversation cannot be saved, and tries again when asked to', async () => {
    const { result, ask } = await startSaved();
    spies.save.mockRejectedValueOnce(new ApiError('the history is full', 507));
    await ask('two');
    await waitFor(() => expect(result.current.saveError).toBe('the history is full'));
    expect(saved.a).toHaveLength(2);
    act(() => result.current.retrySave());
    expect(result.current.saveError).toBeUndefined();
    await waitFor(() => expect(saved.a).toHaveLength(4));
  });

  it('also tries again with the next answer', async () => {
    const { result, ask, keep } = await start();
    keep();
    spies.save.mockRejectedValueOnce(new ApiError('no answer'));
    await ask('one');
    await waitFor(() => expect(result.current.saveError).toBe('no answer'));
    await ask('two');
    await waitFor(() => expect(result.current.saveError).toBeUndefined());
    expect(saved.a).toHaveLength(4);
  });

  it('leaves out a save when a newer one is already waiting', async () => {
    const { result, ask } = await startSaved();
    const first = holdSave();
    await ask('two');
    await ask('three');
    await ask('four');
    await act(async () => first.release());
    await waitFor(() => expect(saved.a).toBe(result.current.messages));
    expect(spies.save.mock.calls.map(([, , messages]) => messages.length)).toEqual([4, 8]);
  });

  it('saves the newer version also when the older one fails while it waits', async () => {
    const { result, ask } = await startSaved();
    const first = holdFailure();
    await ask('two');
    await ask('three');
    await act(async () => first.release());
    await waitFor(() => expect(saved.a).toBe(result.current.messages));
    expect(result.current.saveError).toBeUndefined();
  });

  it('starts a conversation of its own after "New conversation"', async () => {
    const { result, ask, keep } = await startSaved();
    act(() => result.current.reset());
    expect(result.current.currentId).toBeUndefined();
    keep();
    await ask('two');
    await waitFor(() => expect(result.current.currentId).toBe('b'));
    expect(saved.a).toHaveLength(2);
  });
});

describe('leaving a conversation', () => {
  it.each<[string, (hook: Awaited<ReturnType<typeof start>>) => void | Promise<void>]>([
    ['for a new one', ({ result }) => act(() => result.current.reset())],
    ['for another one', ({ open }) => open('z')],
    ['for another page', ({ unmount }) => unmount()],
  ])('%s keeps what is there, also with an answer on its way', async (_, leave) => {
    opens([{ role: 'user', content: 'old' }]);
    const hook = await startSaved();
    await askWithATool(hook, 'two');
    expect(saved.a).toHaveLength(2);
    await leave(hook);
    // Sem um resultado para cada chamada, a conversa não poderia continuar.
    await waitFor(() => expect(saved.a).toHaveLength(5));
    expect(saved.a[4]).toMatchObject({ role: 'tool', toolCallId: '1', isError: true });
  });

  it('stores nothing in the next conversation when the screen changes twice at once', async () => {
    const { result } = await startSaved();
    await act(async () => {
      result.current.reset();
      result.current.reset();
    });
    expect(spies.save).not.toHaveBeenCalled();
    expect(sessions.size).toBe(1);
  });

  it('does not store a temporary conversation', async () => {
    const { result, ask, unmount } = await start();
    await ask('one');
    act(() => result.current.reset());
    await ask('two');
    unmount();
    expect(spies.save).not.toHaveBeenCalled();
  });

  it('tells what could not be saved, and tries again when asked to, without touching the screen', async () => {
    const { result, ask } = await startSaved();
    const saving = holdFailure();
    await ask('two');
    act(() => result.current.reset());
    expect(result.current.unsaved).toBeUndefined();
    await act(async () => saving.release());
    expect(result.current).toMatchObject({ unsaved: 'no answer', messages: [], saveError: undefined });
    await ask('something else');
    act(() => result.current.retryUnsaved());
    await waitFor(() => expect(saved.a).toHaveLength(4));
    expect(result.current).toMatchObject({ unsaved: undefined, currentId: undefined, saving: false });
    expect(contents(result.current.messages)).toEqual(['something else', 'hello']);
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it.each([
    ['and the user waits', false],
    ['and the user tries again in the meantime', true],
  ])('takes the warning back when what Grafana does later is saved, %s', async (_, triesAgain) => {
    const { result, ask } = await startSaved();
    act(() => result.current.patch(result.current.messages[1], { draft: DRAFT }));
    await waitFor(() => expect(saved.a[1].draft).toEqual(DRAFT));
    const saving = holdFailure();
    await ask('two');
    const creating = held<typeof LINK>();
    spies.saveDraft.mockReturnValue(creating.promise);
    const created = await begin(() => result.current.createDashboard(result.current.messages[1]));
    act(() => result.current.reset());
    await act(async () => saving.release());
    expect(result.current.unsaved).toBe('no answer');
    const later = holdSave();
    await created(() => creating.release(LINK));
    if (triesAgain) {
      act(() => result.current.retryUnsaved());
    }
    await act(async () => later.release());
    await waitFor(() => expect(result.current.unsaved).toBeUndefined());
    await waitFor(() => expect(sessions.size).toBe(1));
    expect(saved.a).toHaveLength(4);
    expect(saved.a[1].created).toEqual(LINK);
  });

  it('forgets what could not be saved when the user closes the warning, or opens it again', async () => {
    const { result, ask, open } = await startSaved();
    const fail = async () => {
      spies.save.mockRejectedValueOnce(new ApiError('no answer')).mockRejectedValueOnce(new ApiError('still not'));
      await ask('two');
      await waitFor(() => expect(result.current.saveError).toBe('no answer'));
      act(() => result.current.reset());
      await waitFor(() => expect(result.current.unsaved).toBe('still not'));
    };
    await fail();
    act(() => result.current.forgetUnsaved());
    expect(result.current.unsaved).toBeUndefined();
    // Vem da memória, porque a cópia salva não tem a última resposta, e é salva de novo.
    expect(saved.a).toHaveLength(2);
    await open('a');
    expect(spies.open).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ saving: true, currentId: 'a' });
    expect(result.current.messages).toHaveLength(4);
    await waitFor(() => expect(saved.a).toBe(result.current.messages));
    await fail();
    await open('a');
    expect(result.current.unsaved).toBeUndefined();
    await ask('three');
    await waitFor(() => expect(saved).toEqual({ a: result.current.messages }));
  });

  it('warns through Grafana when the page of the plugin was left too', async () => {
    const { ask, unmount } = await startSaved();
    spies.save.mockRejectedValueOnce(new ApiError('no answer')).mockRejectedValueOnce(new ApiError('still not'));
    await ask('two');
    expect(mockPublish).not.toHaveBeenCalled();
    unmount();
    await waitFor(() =>
      expect(mockPublish).toHaveBeenCalledWith({
        type: 'alert-warning',
        payload: ['The assistant could not save your last conversation completely', 'still not'],
      })
    );
  });

  it('warns through Grafana while the window is closed, and shows it when the window opens again', async () => {
    const { result, ask, rerender } = await startSaved();
    rerender({ visible: false });
    spies.save.mockRejectedValueOnce(new ApiError('no answer'));
    await ask('two');
    await waitFor(() => expect(mockPublish).toHaveBeenCalledTimes(1));
    expect(mockPublish.mock.calls[0][0].payload[1]).toBe('no answer');
    rerender({ visible: true });
    expect(result.current.saveError).toBe('no answer');
    spies.save.mockRejectedValueOnce(new ApiError('still not'));
    await ask('three');
    await waitFor(() => expect(result.current.saveError).toBe('still not'));
    expect(mockPublish).toHaveBeenCalledTimes(1);
  });

  it('goes on as one conversation when it is opened again while its last save still runs', async () => {
    const { result, ask, open } = await startSaved();
    const saving = holdSave();
    await ask('two');
    act(() => result.current.reset());
    await open('a');
    expect(spies.open).not.toHaveBeenCalled();
    expect(result.current.messages).toHaveLength(4);
    await act(async () => saving.release());
    await ask('three');
    await waitFor(() => expect(saved).toEqual({ a: result.current.messages }));
    expect(result.current.messages).toHaveLength(6);
  });
});

describe('temporary conversations', () => {
  it('stores nothing until the user saves, and then the whole conversation with its dashboards', async () => {
    const { result, ask, keep } = await start();
    await ask('one');
    await ask('two');
    act(() => result.current.patch(result.current.messages[1], { created: LINK }));
    expect(result.current.saving).toBe(false);
    expect(spies.save).not.toHaveBeenCalled();
    keep();
    await waitFor(() => expect(result.current.currentId).toBe('a'));
    expect(saved.a).toHaveLength(4);
    expect(saved.a[1].created).toEqual(LINK);
  });

  it('asks about the saved copy, and keeps the conversation on screen without it', async () => {
    const { result, ask } = await startSaved();
    act(() => result.current.patch(result.current.messages[1], { created: LINK }));
    await waitFor(() => expect(saved.a[1].created).toEqual(LINK));
    spies.save.mockClear();
    await act(() => result.current.stopSaving());
    // Enquanto a cópia existe, a tela diz que a conversa está salva.
    expect(result.current).toMatchObject({ saving: true, currentId: 'a', unsaving: { id: 'a', title: 'one' } });
    act(() => result.current.dashboardDeleted('d1'));
    expect(result.current.messages[1].created).toBeUndefined();
    act(() => result.current.makeTemporary());
    expect(result.current).toMatchObject({ saving: false, currentId: undefined, unsaving: undefined });
    await ask('two');
    expect(result.current.messages).toHaveLength(4);
    expect(spies.save).not.toHaveBeenCalled();
  });

  it('also asks about a copy that Grafana never confirmed, and about none when nothing was sent', async () => {
    const { result, ask, keep } = await start();
    keep();
    await act(() => result.current.stopSaving());
    expect(result.current).toMatchObject({ saving: false, unsaving: undefined });
    keep();
    spies.save.mockImplementation(async (stored) => {
      stored.id = 'a';
      throw new ApiError('no answer');
    });
    await ask('one');
    await waitFor(() => expect(result.current.saveError).toBe('no answer'));
    await act(() => result.current.stopSaving());
    expect(result.current.unsaving).toMatchObject({ id: 'a', title: 'one' });
  });

  it('saves nothing while it asks, and goes on when the user changes their mind', async () => {
    const { result, ask, keep } = await startSaved();
    await act(() => result.current.stopSaving());
    await ask('two');
    expect(spies.save).not.toHaveBeenCalled();
    keep();
    expect(result.current.unsaving).toBeUndefined();
    await waitFor(() => expect(saved).toEqual({ a: result.current.messages }));
  });

  it('waits for the running save before it asks, and does not ask about a conversation that was left', async () => {
    const { result, ask } = await startSaved();
    let saving = holdSave();
    await ask('two');
    const asked = await begin(() => result.current.stopSaving());
    expect(result.current).toMatchObject({ saving: true, unsaving: undefined });
    // Também pela que entrou na fila durante a espera.
    const next = holdSave();
    await ask('and');
    await act(async () => saving.release());
    expect(result.current.unsaving).toBeUndefined();
    await asked(next.release);
    expect(result.current.unsaving?.id).toBe('a');
    act(() => result.current.keep());

    saving = holdSave();
    await ask('three');
    const askedLate = await begin(() => result.current.stopSaving());
    act(() => result.current.reset());
    await askedLate(saving.release);
    expect(result.current).toMatchObject({ saving: false, unsaving: undefined });
    expect(saved.a).toHaveLength(8);
  });

  it('saves what failed before when the user turns saving off and on again', async () => {
    const { result, ask, keep } = await startSaved();
    spies.save.mockRejectedValueOnce(new ApiError('no answer'));
    await ask('two');
    await waitFor(() => expect(result.current.saveError).toBe('no answer'));
    await act(() => result.current.stopSaving());
    keep();
    await waitFor(() => expect(saved.a).toHaveLength(4));
  });

  it('starts temporary again after a saved one', async () => {
    const { result, ask } = await startSaved();
    act(() => result.current.reset());
    await ask('two');
    expect(result.current.saving).toBe(false);
    expect(spies.save).not.toHaveBeenCalled();
  });
});

describe('opening and deleting', () => {
  it('goes on saving a conversation that was opened from the history', async () => {
    opens([{ role: 'user', content: 'old' }]);
    const { result, ask, open } = await start();
    await open('a');
    expect(result.current).toMatchObject({ saving: true, currentId: 'a' });
    expect(spies.save).not.toHaveBeenCalled();
    await ask('two');
    await waitFor(() => expect(saved.a).toHaveLength(3));
    // O título é o da conversa, e não a primeira pergunta de novo.
    expect(spies.save.mock.calls[0][1]).toBe('t');
  });

  it('leaves the conversation on screen as it is when the user picks it in the history', async () => {
    const hook = await startSaved();
    const answered = await askSlowly(hook, 'two');
    await hook.open('a');
    expect(spies.open).not.toHaveBeenCalled();
    expect(hook.result.current.busy).toBe(true);
    await answered('late answer');
    expect(contents(hook.result.current.messages)).toEqual(['one', 'hello', 'two', 'late answer']);
    await waitFor(() => expect(saved.a).toHaveLength(4));
  });

  it('does not take the screen when the user chose something else while it was opening', async () => {
    const { result, ask } = await startSaved();
    const opening = held();
    spies.open.mockImplementation(async ({ id }) => {
      await opening.promise;
      return { messages: [], stored: { id, sent: [] } };
    });
    const chosen = new AbortController();
    const opened = await begin(() => result.current.open(header('z'), chosen.signal));
    chosen.abort();
    await opened(opening.release);
    expect(result.current).toMatchObject({ currentId: 'a', saving: true });
    await ask('two');
    await waitFor(() => expect(saved).toEqual({ a: result.current.messages }));
  });

  it('waits for the running save before it deletes a conversation', async () => {
    const { result, ask } = await startSaved();
    const running = holdSave();
    await ask('two');
    const removed = await begin(() => result.current.remove('a'));
    expect(spies.removeConversation).not.toHaveBeenCalled();
    // Quem já pediu a exclusão não é perguntado de novo pelo interruptor.
    await act(async () => void result.current.stopSaving());
    await removed(running.release);
    expect(spies.removeConversation).toHaveBeenCalledWith('a');
    expect(result.current.unsaving).toBeUndefined();
  });

  it('also deletes the copy that the running save made under another ID', async () => {
    const { result, ask, keep } = await start();
    keep();
    spies.save.mockImplementationOnce(async (stored) => {
      stored.id = 'a';
      throw new ApiError('no answer');
    });
    await ask('one');
    await waitFor(() => expect(result.current.saveError).toBe('no answer'));
    const again = held();
    spies.save.mockImplementationOnce(async (stored) => {
      await again.promise;
      stored.id = 'b';
    });
    await act(async () => result.current.retrySave());
    const removed = await begin(() => result.current.remove('a'));
    await removed(again.release);
    expect(spies.removeConversation.mock.calls).toEqual([['a'], ['b']]);
  });

  it('never saves again what this window deleted', async () => {
    const { result, ask } = await startSaved();
    const running = held();
    spies.save.mockImplementationOnce(async () => {
      await running.promise;
      throw new ConversationChanged();
    });
    await ask('two');
    await ask('three');
    const removed = await begin(() => result.current.remove('a'));
    await removed(running.release);
    act(() => result.current.deleted('a'));
    expect(spies.save).toHaveBeenCalledTimes(1);
    expect(result.current.messages).toEqual([]);
    expect(result.current.saveError).toBeUndefined();
  });

  it('does not bring back a conversation that was left with a save or a new dashboard on its way', async () => {
    const { result, ask } = await startSaved();
    act(() => result.current.patch(result.current.messages[1], { draft: DRAFT }));
    const creating = held<typeof LINK>();
    spies.saveDraft.mockReturnValue(creating.promise);
    const created = await begin(() => result.current.createDashboard(result.current.messages[1]));
    await ask('two');
    act(() => result.current.reset());
    const removed = await begin(() => result.current.remove('a'));
    spies.save.mockClear();
    await created(() => creating.release(LINK));
    await removed(() => undefined);
    expect(spies.removeConversation).toHaveBeenCalledWith('a');
    expect(spies.save).not.toHaveBeenCalled();
    expect(result.current.unsaved).toBeUndefined();
  });

  it('forgets what could not be saved of a conversation when the user deletes it', async () => {
    const { result, ask } = await startSaved();
    spies.save.mockRejectedValueOnce(new ApiError('no answer')).mockRejectedValueOnce(new ApiError('still not'));
    await ask('two');
    act(() => result.current.reset());
    await waitFor(() => expect(result.current.unsaved).toBe('still not'));
    await act(() => result.current.remove('a'));
    expect(result.current.unsaved).toBeUndefined();
    expect(sessions.size).toBe(1);
  });

  it('saves a conversation again when it could not be deleted, with what came in the meantime', async () => {
    const hook = await startSaved();
    const { result, ask } = hook;
    const answered = await askSlowly(hook, 'two');
    const removing = held();
    spies.removeConversation.mockImplementationOnce(async () => {
      // As mensagens saem antes do índice, então uma falha pode deixar só a linha.
      saved = {};
      await removing.promise;
      throw new ApiError('no answer');
    });
    const removed = await begin(() => expect(result.current.remove('a')).rejects.toThrow('no answer'));
    await answered('late answer');
    expect(saved).toEqual({});
    await removed(removing.release);
    await waitFor(() => expect(saved.a).toHaveLength(4));
    expect(contents(saved.a)).toEqual(['one', 'hello', 'two', 'late answer']);
    await ask('three');
    await waitFor(() => expect(saved.a).toHaveLength(6));
  });

  it('makes it temporary on the other screen of the same tab, where its question goes on', async () => {
    const window = await startSaved();
    const answered = await askSlowly(window, 'two');
    const page = await start();
    spies.save.mockClear();
    await act(() => page.result.current.remove('a'));
    expect(window.result.current).toMatchObject({ saving: false, currentId: undefined, busy: true });
    await answered('late answer');
    expect(contents(window.result.current.messages)).toEqual(['one', 'hello', 'two', 'late answer']);
    window.unmount();
    expect(spies.save).not.toHaveBeenCalled();
  });

  it('reads a conversation of the other screen only after its save ended', async () => {
    const window = await startSaved();
    const saving = holdSave();
    await window.ask('two');
    const page = await start();
    opens([{ role: 'user', content: 'old' }]);
    const opened = await begin(() => page.result.current.open(header('a')));
    expect(spies.open).not.toHaveBeenCalled();
    await opened(saving.release);
    expect(page.result.current).toMatchObject({ currentId: 'a', saving: true });
    expect(spies.open).toHaveBeenCalledTimes(1);
    expect(window.result.current.currentId).toBe('a');
  });

  it('leaves the conversation on screen alone when another one is deleted', async () => {
    const { result, ask } = await startSaved();
    await act(() => result.current.remove('z'));
    act(() => result.current.deleted('z'));
    await ask('two');
    await waitFor(() => expect(saved.a).toHaveLength(4));
  });
});

describe('dashboards', () => {
  const prepared: Message[] = [
    { role: 'user', content: 'create it' },
    { role: 'assistant', toolCalls: [{ id: '1', name: 'create_dashboard', arguments: {} }] },
    { role: 'tool', toolCallId: '1', content: 'NOT CREATED YET', draft: DRAFT },
    { role: 'assistant', content: 'press Create' },
  ];
  const withDashboard = prepared.map((m) => (m.draft ? { ...m, created: LINK } : m));

  it('creates and deletes only when asked to, and keeps the saved copy and the model up to date', async () => {
    opens(prepared);
    spies.saveDraft.mockResolvedValue(LINK);
    const { result, open } = await start();
    await open('a');
    expect(spies.saveDraft).not.toHaveBeenCalled();

    await act(() => result.current.createDashboard(result.current.messages[2]));
    expect(result.current.messages[2]).toMatchObject({ created: LINK, content: expect.stringContaining('/d/d1') });
    await waitFor(() => expect(saved.a[2].created).toEqual(LINK));

    await act(() => result.current.removeDashboard(result.current.messages[2]));
    expect(spies.remove).toHaveBeenCalledWith(LINK);
    expect(result.current.messages[2].created).toBeUndefined();
    await waitFor(() => expect(saved.a[2].created).toBeUndefined());
    const told = result.current.messages[2].content ?? '';
    expect(told).not.toContain('/d/d1');
    // O rascunho continua no cartão: o modelo não pode negar o botão dele,
    // nem ler isto como "o usuário o criou".
    expect(result.current.messages[2].draft).toEqual(DRAFT);
    expect(told).toContain("the button 'Create dashboard'");
    expect(told).not.toMatch(/^The user pressed Create\.|created/);
  });

  it('keeps the mark of a dashboard that was created while a question was running', async () => {
    opens(prepared);
    const creating = held<typeof LINK>();
    const asking = held<ChatResponse>();
    spies.saveDraft.mockReturnValue(creating.promise);
    spies.chat.mockReturnValue(asking.promise);
    const { result, open } = await start();
    await open('a');
    const created = await begin(() => result.current.createDashboard(result.current.messages[2]));
    const answered = await begin(() => result.current.send('and now?', OPTIONS));
    await created(() => creating.release(LINK));
    await answered(() => asking.release(answer('done')));
    expect(result.current.messages).toHaveLength(6);
    expect(result.current.messages[2].created).toEqual(LINK);
    await waitFor(() => expect(saved.a).toBe(result.current.messages));
  });

  it.each([
    ['the conversation', false],
    ['the page', true],
  ])('records a dashboard in the conversation it came from, also when the user has left %s', async (_, page) => {
    opens(prepared);
    const creating = held<typeof LINK>();
    spies.saveDraft.mockReturnValue(creating.promise);
    const { result, open, unmount } = await start();
    await open('a');
    const created = await begin(() => result.current.createDashboard(result.current.messages[2]));
    if (page) {
      unmount();
    } else {
      act(() => result.current.reset());
      expect(result.current).toMatchObject({ messages: [], currentId: undefined });
    }
    await created(() => creating.release(LINK));
    await waitFor(() => expect(saved.a[2].created).toEqual(LINK));
    await waitFor(() => expect(sessions.size).toBe(page ? 0 : 1));
  });

  it('asks about the saved copy only when the dashboard it creates is there', async () => {
    opens(prepared);
    const creating = held<typeof LINK>();
    spies.saveDraft.mockReturnValue(creating.promise);
    const { result, open } = await start();
    await open('a');
    const created = await begin(() => result.current.createDashboard(result.current.messages[2]));
    const asked = await begin(() => result.current.stopSaving());
    expect(result.current.unsaving).toBeUndefined();
    await created(() => creating.release(LINK));
    await asked(() => undefined);
    expect(result.current.unsaving?.id).toBe('a');
    expect(await result.current.dashboardsOf(header('a'))).toEqual([LINK]);
  });

  it('changes an existing dashboard only when asked to, and never offers to delete it', async () => {
    const change = {
      kind: 'edit' as const,
      dashboard: { uid: 'lab', title: 'Homelab', version: 4 },
      from: 'now-6h',
      to: 'now',
      panelId: 2,
      panelTitle: 'CPU',
      edit: { title: 'Processor' },
      changes: [{ field: 'title' as const, from: 'CPU', to: 'Processor' }],
    };
    opens([
      { role: 'user', content: 'rename it' },
      { role: 'assistant', toolCalls: [{ id: '1', name: 'edit_panel', arguments: {} }] },
      { role: 'tool', toolCallId: '1', toolName: 'edit_panel', content: 'NOT CHANGED YET', change },
      { role: 'assistant', content: 'press Apply' },
    ]);
    spies.saveChange.mockResolvedValue({ uid: 'lab', title: 'Homelab', version: 5 });
    const { result, open } = await start();
    await open('a');
    expect(spies.saveChange).not.toHaveBeenCalled();

    await act(() => result.current.applyChange(result.current.messages[2]));
    expect(spies.saveChange).toHaveBeenCalledWith(change);
    const told = result.current.messages[2];
    expect(told.applied).toEqual({ uid: 'lab', title: 'Homelab', version: 5 });
    // O backend procura esta frase antes de deixar o modelo dizer "alterado".
    expect(told.content).toMatch(/^The user pressed Apply\. The dashboard was changed: /);
    expect(told.content).toContain('the panel \\"CPU\\"');
    // Não é um dashboard do assistente: excluir a conversa nunca pode oferecer excluí-lo.
    expect(await result.current.dashboardsOf(header('a'))).toEqual([]);

    // Um segundo clique não faz nada.
    await act(() => result.current.applyChange(result.current.messages[2]));
    expect(spies.saveChange).toHaveBeenCalledTimes(1);
  });

  it('leaves the preview as it was when the change could not be saved', async () => {
    const change = {
      kind: 'add' as const,
      dashboard: { uid: 'lab', title: 'Homelab', version: 4 },
      from: '',
      to: '',
      panels: [],
    };
    opens([
      { role: 'user', content: 'add it' },
      { role: 'tool', toolCallId: '1', toolName: 'add_to_dashboard', content: 'NOT CHANGED YET', change },
    ]);
    spies.saveChange.mockRejectedValue(new Error('was changed'));
    const { result, open } = await start();
    await open('a');
    await expect(act(() => result.current.applyChange(result.current.messages[1]))).rejects.toThrow('was changed');
    expect(result.current.messages[1]).toMatchObject({ content: 'NOT CHANGED YET', change });
    expect(result.current.messages[1].applied).toBeUndefined();
  });

  it('keeps the mark when the dashboard could not be deleted', async () => {
    opens(withDashboard);
    spies.state.mockResolvedValue({ ...LINK, state: 'ok' });
    spies.remove.mockRejectedValue(new Error('forbidden'));
    const { result, open } = await start();
    await open('a');
    await act(() => expect(result.current.removeDashboard(result.current.messages[2])).rejects.toThrow('forbidden'));
    expect(result.current.messages[2].created).toEqual(LINK);
    expect(spies.save).not.toHaveBeenCalled();
  });

  it('forgets a dashboard that was deleted in Grafana, but not one it cannot see', async () => {
    const other = { uid: 'd2', title: 'Hidden' };
    opens([...withDashboard, { ...withDashboard[2], created: other }]);
    spies.state.mockImplementation(async (d) => ({ ...d, state: d.uid === 'd1' ? 'gone' : 'unknown' }));
    const { result, open, ask } = await start();
    await open('a');
    expect(result.current.messages[2].created).toBeUndefined();
    expect(await result.current.dashboardsOf(header('a'))).toEqual([other]);
    // Abrir não grava nada: em outra janela, a conversa pode estar na tela.
    expect(spies.save).not.toHaveBeenCalled();
    await ask('and now?');
    await waitFor(() => expect(saved.a).toHaveLength(7));
    expect(saved.a[2].created).toBeUndefined();
  });

  it('lists the dashboards of the conversation on screen as they are there, and reads another one', async () => {
    const { result } = await startSaved();
    act(() => result.current.patch(result.current.messages[1], { created: LINK }));
    expect(await result.current.dashboardsOf(header('a'))).toEqual([LINK]);
    expect(spies.open).not.toHaveBeenCalled();
    await waitFor(() => expect(saved.a[1].created).toEqual(LINK));
    opens([{ role: 'tool', created: { uid: 'd2', title: 'Theirs' } }]);
    expect(await result.current.dashboardsOf(header('z'))).toEqual([{ uid: 'd2', title: 'Theirs' }]);
  });
});
