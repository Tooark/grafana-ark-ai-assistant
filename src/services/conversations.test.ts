import { config, getBackendSrv } from '@grafana/runtime';
import { Message, UserSettings } from '../types';
import { api, ApiError } from './api';
import { ConversationChanged, conversations, newStoredConversation, StoredConversation } from './conversations';
import { fakeUserStorage, FakeUserStorage, fetchError } from './fakeUserStorage';

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'default', bootData: { user: { isSignedIn: true, uid: 'u1', login: 'ana' } } },
  getBackendSrv: jest.fn(),
  isFetchError: (err: object) => 'status' in err && 'data' in err,
}));

const INDEX = 'tooark-arkaiassistant-app.conversations:u1';
const slot = (n: number) => `tooark-arkaiassistant-app.conversation-${n}:u1`;
const say = (...texts: string[]): Message[] => texts.map((content) => ({ role: 'user', content }));

let fake: FakeUserStorage;
/** O usuário que o backend vê. */
let login: string;
/** O limite que o administrador escolheu. */
let limit: number | undefined;
let seals: number;

/** Como no backend, os primeiros 32 caracteres de um texto selado não se repetem. */
const seal = (value: unknown) => String(++seals).padStart(32, '0') + JSON.stringify(value);
const unseal = (sealed: string) => JSON.parse(sealed.slice(32));

beforeEach(() => {
  fake = fakeUserStorage();
  login = 'ana';
  limit = undefined;
  seals = 0;
  jest.mocked(getBackendSrv).mockReturnValue({ fetch: fake.fetch } as unknown as ReturnType<typeof getBackendSrv>);
  config.bootData.user.isSignedIn = true;
  jest.spyOn(api, 'sealConversation').mockImplementation(async ({ id, title, dashboards, messages }) => {
    const header = { id, title, updatedAt: `t${seals}`, dashboards };
    return { login, header, sealedHeader: seal(header), sealedMessages: seal(messages) };
  });
  jest.spyOn(api, 'openHeaders').mockImplementation(async (headers) => ({
    login,
    conversations: Object.values(headers).map(unseal),
  }));
  jest
    .spyOn(api, 'settings')
    .mockImplementation(async () => ({ login, limits: { maxSavedConversations: limit } }) as UserSettings);
  jest.spyOn(api, 'openMessages').mockImplementation(async (_, sealed) => unseal(sealed));
});

afterEach(() => jest.restoreAllMocks());

/** Uma conversa já salva, e o que a janela que a salvou sabe dela. */
async function saved(...texts: string[]): Promise<StoredConversation> {
  const stored = newStoredConversation();
  await conversations.save(stored, texts[0], say(...texts));
  fake.calls.length = 0;
  return stored;
}

/** Tudo o que está gravado, pelo título. */
async function everything() {
  const out: Record<string, Message[]> = {};
  for (const header of await conversations.list()) {
    out[header.title] = (await conversations.open(header)).messages;
  }
  return out;
}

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
  it('writes a new conversation to the index first, then its messages', async () => {
    const stored = newStoredConversation();
    await conversations.save(stored, 'one', [{ ...say('one')[0], created: { uid: 'd', title: 'D' } }]);
    expect(fake.calls).toEqual([`GET ${INDEX}`, `POST ${INDEX}`, `POST ${slot(1)}`, `GET ${INDEX}`]);
    expect(stored.header).toEqual({ id: stored.id, title: 'one', updatedAt: 't0', dashboards: 1 });
    expect(stored.id).toMatch(/^1-[0-9a-f]{16}$/);
    expect(Object.keys(fake.objects.get(INDEX)?.data ?? {})).toEqual([stored.id]);
    expect(await conversations.list()).toEqual([stored.header]);
  });

  it('replaces the messages of a known conversation, then its row in the index', async () => {
    const stored = await saved('one');
    const { id } = stored;
    await conversations.save(stored, 'one', say('one', 'two'));
    expect(fake.calls).toEqual([`PUT ${slot(1)}`, `GET ${INDEX}`, `PATCH ${INDEX}`]);
    expect(stored.id).toBe(id);
    expect(await everything()).toEqual({ one: say('one', 'two') });
  });

  it('takes the lowest free slot, and a new ID for a slot that was used before', async () => {
    const [first] = [await saved('a'), await saved('b'), await saved('c')];
    fake.write(INDEX, { ...fake.objects.get(INDEX)?.data, 'not-an-id': 'x', '4-zz': 'x' });
    await conversations.remove(first.id!);
    const next = await saved('d');
    expect(next.id).toMatch(/^1-/);
    expect(next.id).not.toBe(first.id);
    expect(Object.keys(await everything()).sort()).toEqual(['b', 'c', 'd']);
  });

  it('takes another slot when a second window reserved it in between', async () => {
    const other = '1-00000000000000aa';
    once('before', /^POST .*conversations:/, () =>
      fake.write(INDEX, { [other]: seal({ id: other, title: 'theirs' }) })
    );
    const stored = await saved('mine');
    expect(stored.id).toMatch(/^2-/);
    expect((await conversations.list()).map((c) => c.title)).toEqual(['theirs', 'mine']);
  });

  it('keeps the ID of a first save that never reached Grafana', async () => {
    const stored = newStoredConversation();
    once('before', /^POST .*conversations:/, fail(503));
    await expect(conversations.save(stored, 'one', say('one'))).rejects.toThrow(/HTTP 503/);
    const { id } = stored;
    await conversations.save(stored, 'one', say('one'));
    expect(stored.id).toBe(id);
  });

  it('is not done while nobody knows if the conversation was deleted in the meantime', async () => {
    const stored = newStoredConversation();
    once('after', /^POST .*conversation-1:/, () => once('before', /^GET/, fail(500)));
    await expect(conversations.save(stored, 'one', say('one'))).rejects.toThrow(/HTTP 500/);
    await conversations.save(stored, 'one', say('one'));
    expect(await everything()).toEqual({ one: say('one') });
  });

  const rows = (total: number) =>
    Object.fromEntries(Array.from({ length: total }, (_, i) => [`${i + 1}-00000000000000aa`, 'x']));

  it.each([
    ['the default limit', undefined, 100],
    ['a lower limit', 3, 3],
    ['a higher limit', 1000, 1000],
  ])('refuses one more than %s, and stores nothing of it', async (_, configured, total) => {
    limit = configured;
    fake.write(INDEX, { ...rows(total - 1), 'not-an-id': 'x' });
    expect((await saved('the last one')).id?.split('-')[0]).toBe(String(total));
    fake.write(INDEX, rows(total));
    const stored = newStoredConversation();
    await expect(conversations.save(stored, 'one', say('one'))).rejects.toThrow(`limit: ${total}`);
    expect(stored.id).toBeUndefined();
    expect(fake.calls).toEqual([`GET ${INDEX}`]);
  });

  it('keeps what was saved before the administrator lowered the limit', async () => {
    const first = await saved('one');
    await saved('two');
    limit = 1;
    await expect(saved('three')).rejects.toThrow('limit: 1');
    await conversations.save(first, 'one', say('one', 'more'));
    expect(await everything()).toEqual({ one: say('one', 'more'), two: say('two') });
  });

  it('stores nothing that was sealed for somebody else', async () => {
    login = 'bruno';
    await expect(conversations.save(newStoredConversation(), 'one', say('one'))).rejects.toThrow(/another user/);
    expect(fake.objects.size).toBe(0);
    await expect(saved('one')).rejects.toThrow(/another user/);
  });
});

it('is done in one attempt when Grafana wrongly says that the messages already exist', async () => {
  once('before', /^POST .*conversation-1:/, fail(409));
  await saved('one');
  expect(await everything()).toEqual({ one: say('one') });
});

it('counts as saved when only the row in the index could not be written', async () => {
  const stored = await saved('one');
  once('before', /^PATCH/, fail(500));
  await conversations.save(stored, 'one', [...say('one'), { ...say('two')[0], created: { uid: 'd', title: 'D' } }]);
  expect(stored.header?.dashboards).toBe(1);
  expect((await conversations.list())[0].dashboards).toBe(0);
  await conversations.save(stored, 'one', say('one', 'two'));
  expect((await conversations.list())[0].updatedAt).toBe(stored.header?.updatedAt);
});

/** Cada gravação de uma conversa nova e, depois, de uma já salva. */
const WRITES: Array<[string, string[], RegExp]> = [
  ['the first save, index', [], /^POST .*conversations:/],
  ['the first save, messages', [], /^POST .*conversation-1:/],
  ['a later save, messages', ['one'], /^PUT/],
  ['a later save, index', ['one'], /^PATCH/],
];

describe.each(WRITES)('when a write fails: %s', (_, before, write) => {
  it.each([
    ['its answer is lost', 'after', 504],
    ['it never arrives', 'before', 503],
    ['Grafana refuses it for no reason', 'before', 409],
  ] as const)('ends with one conversation and its last messages: %s', async (_name, when, status) => {
    const stored = before.length ? await saved(...before) : newStoredConversation();
    once(when, write, fail(status));
    // Uma falha pode chegar a quem chamou, ou já ter sido resolvida ali.
    await conversations.save(stored, 'one', say('one', 'two')).catch(() => undefined);
    await conversations.save(stored, 'one', say('one', 'two', 'three'));
    expect(await everything()).toEqual({ one: say('one', 'two', 'three') });
    expect(fake.objects.size).toBe(2);
    // E o que esta janela sabe serve para a próxima gravação.
    await conversations.save(stored, 'one', say('four'));
    expect(await everything()).toEqual({ one: say('four') });
  });
});

describe('two windows', () => {
  /** Uma segunda janela com a mesma conversa. */
  const openToo = async (stored: StoredConversation) => (await conversations.open(stored.header!)).stored;

  it('does not write over what the other one saved', async () => {
    const mine = await saved('one');
    const theirs = await openToo(mine);
    await conversations.save(theirs, 'one', say('one', 'theirs'));
    await expect(conversations.save(mine, 'one', say('one', 'mine'))).rejects.toThrow(ConversationChanged);
    expect(await everything()).toEqual({ one: say('one', 'theirs') });
  });

  it('does not write over what the other one added to a first save whose answer was lost', async () => {
    const mine = newStoredConversation();
    once('after', /^POST .*conversation-1:/, fail(504));
    await expect(conversations.save(mine, 'one', say('one'))).rejects.toThrow(/HTTP 504/);
    const [header] = await conversations.list();
    const theirs = (await conversations.open(header)).stored;
    await conversations.save(theirs, 'one', say('one', 'theirs'));
    await expect(conversations.save(mine, 'one', say('one', 'mine'))).rejects.toThrow(ConversationChanged);
    expect(await everything()).toEqual({ one: say('one', 'theirs') });
  });

  it('does not write over an old copy that was put back', async () => {
    const mine = await saved('one');
    const old = fake.objects.get(slot(1))!.data;
    await conversations.save(mine, 'one', say('one', 'two'));
    fake.write(slot(1), old);
    await expect(conversations.save(mine, 'one', say('one', 'two', 'three'))).rejects.toThrow(ConversationChanged);
  });

  it('does not bring back what the other one deleted', async () => {
    const mine = await saved('one');
    await conversations.remove(mine.id!);
    await expect(conversations.save(mine, 'one', say('one', 'mine'))).rejects.toThrow(ConversationChanged);
    expect(await everything()).toEqual({});
  });

  it('notices a deletion while the first messages are on their way', async () => {
    const stored = newStoredConversation();
    once('before', /^POST .*conversation-1:/, () => fake.write(INDEX, {}));
    await expect(conversations.save(stored, 'one', say('one'))).rejects.toThrow(ConversationChanged);
    expect(await everything()).toEqual({});
    // O que sobrou na vaga não atrapalha a próxima conversa.
    await saved('next');
    expect(await everything()).toEqual({ next: say('next') });
  });

  it('leaves the conversation that took the slot in the meantime alone', async () => {
    const stored = newStoredConversation();
    const taken = '1-00000000000000aa';
    once('before', /^POST .*conversation-1:/, () => {
      fake.write(INDEX, { [taken]: seal({ id: taken, title: 'theirs' }) });
      fake.write(slot(1), { id: taken, messages: seal(say('theirs')) });
    });
    await expect(conversations.save(stored, 'one', say('one'))).rejects.toThrow(ConversationChanged);
    expect(await everything()).toEqual({ theirs: say('theirs') });
  });
});

describe('open', () => {
  it.each([
    ['the messages are missing', () => fake.objects.delete(slot(1))],
    ['the slot belongs to another conversation', () => fake.write(slot(1), { id: 'x', messages: seal(say('x')) })],
  ])('says that a conversation is gone when %s', async (_, change) => {
    const { header } = await saved('one');
    change();
    await expect(conversations.open(header!)).rejects.toThrow(/deleted, or it was never saved completely/);
    expect(api.openMessages).not.toHaveBeenCalled();
  });
});

describe('list', () => {
  it('does not ask the backend about an empty history', async () => {
    expect(await conversations.list()).toEqual([]);
    fake.write(INDEX, { 'not-an-id': 'x' });
    expect(await conversations.list()).toEqual([]);
    expect(api.openHeaders).not.toHaveBeenCalled();
  });

  it('shows nothing after a sign-in as somebody else', async () => {
    await saved('one');
    login = 'bruno';
    await expect(conversations.list()).rejects.toThrow(/another user/);
  });
});

describe('remove', () => {
  it('takes away the messages, then the row', async () => {
    const { id } = await saved('one');
    await saved('two');
    await conversations.remove(id!);
    expect(fake.calls).toEqual([`GET ${slot(1)}`, `DELETE ${slot(1)}`, `GET ${INDEX}`, `PATCH ${INDEX}`]);
    expect(fake.objects.has(slot(1))).toBe(false);
    expect(await everything()).toEqual({ two: say('two') });
    // De novo, como a segunda janela que ainda mostra a linha.
    await conversations.remove(id!);
    expect(await everything()).toEqual({ two: say('two') });
  });

  it('takes away only the row when the slot belongs to another conversation', async () => {
    const { id } = await saved('one');
    fake.write(slot(1), { id: '1-00000000000000aa', messages: 'x' });
    await conversations.remove(id!);
    expect(fake.objects.has(slot(1))).toBe(true);
    expect(await conversations.list()).toEqual([]);
  });

  it('also deletes what another window saved in between', async () => {
    const stored = await saved('one');
    once('before', /^DELETE/, () => fake.write(slot(1), { id: stored.id!, messages: seal(say('newer')) }));
    await conversations.remove(stored.id!);
    expect(fake.objects.has(slot(1))).toBe(false);
  });

  it('lets the conversation be saved again with the same ID when it stopped halfway', async () => {
    const stored = await saved('one');
    const { id } = stored;
    once('before', /^PATCH/, fail(500));
    await expect(conversations.remove(id!)).rejects.toThrow(/HTTP 500/);
    expect(fake.objects.has(slot(1))).toBe(false);
    await conversations.save(stored, 'one', say('one', 'two'));
    expect(stored.id).toBe(id);
    expect(await everything()).toEqual({ one: say('one', 'two') });
  });

  it('keeps the row while the messages could not be deleted', async () => {
    const { id } = await saved('one');
    once('before', /^DELETE/, fail(500));
    await expect(conversations.remove(id!)).rejects.toThrow(/HTTP 500/);
    expect(await conversations.list()).toHaveLength(1);
  });
});

describe('after a sign-in as the server administrator, who can read and delete what others stored', () => {
  it('does not call an intact conversation unreadable', async () => {
    const { header } = await saved('one');
    jest.mocked(api.openMessages).mockRejectedValue(new ApiError('cannot be opened'));
    login = 'admin';
    await expect(conversations.open(header!)).rejects.toThrow(/another user/);
    login = 'ana';
    await expect(conversations.open(header!)).rejects.toThrow('cannot be opened');
  });

  it('deletes nothing', async () => {
    const { id } = await saved('one');
    login = 'admin';
    await expect(conversations.remove(id!)).rejects.toThrow(/another user/);
    expect(fake.calls).toEqual([]);
  });
});
