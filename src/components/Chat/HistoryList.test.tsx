import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Conversation } from '../../hooks/useConversation';
import { conversations } from '../../services/conversations';
import { ConversationHeader } from '../../types';
import { testIds } from '../testIds';
import { HistoryList } from './HistoryList';

jest.mock('@grafana/runtime', () => ({
  config: { bootData: { user: { isSignedIn: true } } },
  getBackendSrv: jest.fn(),
  isFetchError: () => false,
}));

const header = (id: string, title: string): ConversationHeader => ({ id, title, updatedAt: '', dashboards: 0 });
const DISKS = header('1-a', 'Disks');
const LOGS = header('2-b', 'Logs');
const LOCKED: ConversationHeader = { ...header('3-c', ''), unreadable: true };

let list: jest.SpyInstance;
const openConversation = jest.fn();
const deleted = jest.fn();
const onClose = jest.fn();

const chatWith = (state: Partial<Conversation>) =>
  ({
    canSave: true,
    open: openConversation,
    deleted,
    dashboardsOf: async () => [],
    remove: async () => {},
    ...state,
  }) as unknown as Conversation;

async function show(state: Partial<Conversation> = {}) {
  const view = render(<HistoryList chat={chatWith(state)} onClose={onClose} />);
  await act(async () => {});
  const change = (next: Partial<Conversation>) =>
    act(async () => view.rerender(<HistoryList chat={chatWith({ ...state, ...next })} onClose={onClose} />));
  return { ...view, change };
}

const rows = () => screen.queryAllByTestId(testIds.chat.conversation);
const click = (title: string) => fireEvent.click(screen.getByText(title));
/** Como com o mouse ou o teclado, o botão recebe o foco, e some junto com a linha dele. */
function trash(row: number) {
  const button = within(rows()[row]).getByTestId(testIds.chat.deleteConversation);
  act(() => button.focus());
  fireEvent.click(button);
}
const back = () => screen.getByRole('button', { name: 'Back to the conversation' });

/** Apaga a primeira conversa da lista. O Grafana passa a responder só com a segunda. */
async function deleteFirst() {
  trash(0);
  await waitFor(() => expect(screen.getByTestId(testIds.chat.confirmDelete)).toBeEnabled());
  list.mockResolvedValue([LOGS]);
  await act(async () => void fireEvent.click(screen.getByTestId(testIds.chat.confirmDelete)));
}

beforeEach(() => {
  jest.resetAllMocks();
  list = jest.spyOn(conversations, 'list').mockResolvedValue([DISKS, LOGS]);
});

afterEach(() => jest.restoreAllMocks());

it('opens a conversation and goes back to the chat', async () => {
  await show({ currentId: '2-b' });
  expect(rows().map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true']);
  expect(back()).toHaveFocus();
  await act(async () => click('Disks'));
  expect(openConversation).toHaveBeenCalledWith(DISKS, expect.any(AbortSignal));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('says what failed: the list, or one conversation', async () => {
  list.mockRejectedValueOnce(new Error('no answer'));
  const { change } = await show();
  expect(screen.getByText('The history could not be read')).toBeInTheDocument();
  expect(screen.getByText('no answer')).toBeInTheDocument();

  // Lida de novo, por exemplo quando a conversa da tela termina de ser salva.
  await change({ currentId: '1-a' });
  expect(rows()).toHaveLength(2);
  expect(screen.queryByText('no answer')).toBeNull();

  openConversation.mockRejectedValue(new Error('it is gone'));
  await act(async () => click('Disks'));
  expect(screen.getByText('The conversation could not be opened')).toBeInTheDocument();
  expect(screen.getByText('it is gone')).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();

  // Não fica ali enquanto outra é aberta.
  openConversation.mockReturnValueOnce(new Promise(() => {}));
  await act(async () => click('Logs'));
  expect(screen.queryByText('it is gone')).toBeNull();
  await act(async () => click('Disks'));
  expect(screen.getByText('it is gone')).toBeInTheDocument();

  // O erro era da conversa que saiu da lista.
  await deleteFirst();
  expect(rows()).toHaveLength(1);
  expect(screen.queryByText('it is gone')).toBeNull();
});

it('tells the chat about a deleted conversation, reads the list again and keeps the keyboard', async () => {
  await show();
  await deleteFirst();
  expect(deleted.mock.calls).toEqual([['1-a']]);
  expect(rows()).toHaveLength(1);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(back()).toHaveFocus();
});

it('offers only the deletion of a conversation that the backend cannot open', async () => {
  list.mockResolvedValue([LOCKED]);
  await show();
  expect(within(rows()[0]).queryByTestId(testIds.chat.openConversation)).toBeNull();
  trash(0);
  expect(screen.getByText(/can no longer be opened\. Delete it\?/)).toBeInTheDocument();
});

describe('a conversation that takes long to open', () => {
  let arrive!: () => void;
  const signal = (call = 0): AbortSignal => openConversation.mock.calls[call][1];

  beforeEach(() => {
    openConversation.mockReturnValueOnce(new Promise<void>((resolve) => (arrive = resolve)));
  });

  it.each<[string, (view: Awaited<ReturnType<typeof show>>) => unknown]>([
    ['goes back to the chat', ({ unmount }) => unmount()],
    ['asks to delete one', () => trash(1)],
    ['is asked about the saved copy of the one on screen', ({ change }) => change({ unsaving: LOGS })],
  ])('does not take the screen after the user %s', async (_, act_) => {
    const view = await show();
    click('Disks');
    expect(signal().aborted).toBe(false);
    await act_(view);
    expect(signal().aborted).toBe(true);
    await act(async () => arrive());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('gives way to another one, and its failure is not shown', async () => {
    await show();
    click('Disks');
    let fail!: (err: Error) => void;
    openConversation.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    click('Logs');
    expect([signal(0).aborted, signal(1).aborted]).toEqual([true, false]);
    await act(async () => arrive());
    expect(onClose).not.toHaveBeenCalled();
    openConversation.mockResolvedValueOnce(undefined);
    await act(async () => click('Disks'));
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error('too late')));
    expect(screen.queryByText('too late')).toBeNull();
  });
});

it.each([
  [true, 'No saved conversations yet'],
  [false, 'You have no saved conversations.'],
])('explains an empty history (saving allowed: %s)', async (canSave, text) => {
  list.mockResolvedValue([]);
  await show({ canSave });
  expect(screen.getByText(new RegExp(text))).toBeInTheDocument();
  expect(Boolean(screen.queryByText(/turned off saving/))).toBe(!canSave);
});
