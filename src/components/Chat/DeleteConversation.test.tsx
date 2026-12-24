import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as dashboards from '../../services/dashboards';
import { ConversationHeader } from '../../types';
import { DeleteConversation } from './DeleteConversation';

jest.mock('../../services/dashboards', () => ({ readDashboardState: jest.fn(), deleteDashboard: jest.fn() }));

const CONVERSATION: ConversationHeader = { id: '1-a', title: 'Disks', updatedAt: '', dashboards: 0 };
const dashboardsOf = jest.fn();
const dashboardDeleted = jest.fn();
const remove = jest.fn();
const onDismiss = jest.fn();
const onDeleted = jest.fn();
const deleteButton = () => screen.getByRole('button', { name: /^Delete conversation/ });

function ask(conversation = CONVERSATION) {
  const props = { chat: { dashboardsOf, dashboardDeleted, remove }, conversation, onDismiss, onDeleted };
  return render(<DeleteConversation {...props} />);
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(dashboards.readDashboardState).mockImplementation(async (d) => ({
    ...d,
    state: d.uid === 'gone' ? 'gone' : 'ok',
  }));
});

it('offers the dashboards that still exist, and deletes only the chosen ones', async () => {
  dashboardsOf.mockResolvedValue([
    { uid: 'd1', title: 'First' },
    { uid: 'd2', title: 'Second' },
    { uid: 'gone', title: 'Third' },
  ]);
  ask();
  expect(deleteButton()).toBeDisabled();
  fireEvent.click(await screen.findByRole('checkbox', { name: /Second/ }));
  expect(screen.queryByText(/Third/)).toBeNull();
  fireEvent.click(deleteButton());
  await waitFor(() => expect(onDeleted).toHaveBeenCalled());
  expect(jest.mocked(dashboards.deleteDashboard).mock.calls).toEqual([[expect.objectContaining({ uid: 'd2' })]]);
  expect(dashboardDeleted.mock.calls).toEqual([['d2']]);
  expect(remove).toHaveBeenCalledWith('1-a');
});

it.each([
  ['its messages cannot be read', CONVERSATION],
  ['the backend no longer opens it', { ...CONVERSATION, unreadable: true }],
])('can still delete a conversation when %s, and says what stays', async (_, conversation) => {
  dashboardsOf.mockRejectedValue(new Error('gone'));
  ask(conversation);
  expect(await screen.findByText(/They stay in Grafana/)).toBeInTheDocument();
  expect(dashboardsOf).toHaveBeenCalledTimes(conversation.unreadable ? 0 : 1);
  fireEvent.click(deleteButton());
  await waitFor(() => expect(onDeleted).toHaveBeenCalled());
});

it('keeps the conversation, which still leads to a dashboard that could not be deleted', async () => {
  dashboardsOf.mockResolvedValue([{ uid: 'd1', title: 'First' }]);
  jest.mocked(dashboards.deleteDashboard).mockRejectedValue(new Error('You may not'));
  ask();
  fireEvent.click(await screen.findByRole('checkbox', { name: /First/ }));
  fireEvent.click(deleteButton());
  expect(await screen.findByText('You may not')).toBeInTheDocument();
  expect(dashboardDeleted).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it('stays open until the end, and says what went wrong and what is already gone', async () => {
  dashboardsOf.mockResolvedValue([{ uid: 'd1', title: 'First' }]);
  let fail!: (err: Error) => void;
  remove.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  ask();
  fireEvent.click(await screen.findByRole('checkbox', { name: /First/ }));
  fireEvent.click(deleteButton());
  await waitFor(() => expect(remove).toHaveBeenCalled());
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(onDismiss).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();

  await act(async () => fail(new Error('no answer')));
  expect(screen.getByText('The deletion did not finish')).toBeInTheDocument();
  expect(screen.getByText('no answer')).toBeInTheDocument();
  expect(onDeleted).not.toHaveBeenCalled();
  expect(dashboardDeleted.mock.calls).toEqual([['d1']]);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(deleteButton()).toBeEnabled();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(onDismiss).toHaveBeenCalled();
});
