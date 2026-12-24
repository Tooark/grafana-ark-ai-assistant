import React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { openAssistant, toggleAssistant } from './mount';
import { assistantStore } from './store';

let mockMessages: object[] = [];
let mockUnsaved: string | undefined;

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getAppEvents: () => ({ getStream: () => ({ subscribe: () => ({ unsubscribe: jest.fn() }) }) }),
}));

jest.mock('../hooks/useConversation', () => ({
  useConversation: () => ({ messages: mockMessages, busy: false, unsaved: mockUnsaved }),
}));

jest.mock('../components/Chat/ChatView', () => ({
  ChatView: ({ draft, onDraft }: { draft: string; onDraft: (text: string) => void }) => (
    <textarea value={draft} onChange={(e) => onDraft(e.target.value)} />
  ),
}));

const elements = () => document.body.childElementCount;
const input = () => screen.findByRole('textbox');
const close = () => act(() => assistantStore.close());

afterEach(async () => {
  mockMessages = [];
  mockUnsaved = undefined;
  if (elements()) {
    act(() => openAssistant());
    fireEvent.change(await input(), { target: { value: '' } });
    close();
    await waitFor(() => expect(elements()).toBe(0));
  }
});

it('adds one element to the page when it opens, and takes it away when it closes empty', async () => {
  expect(elements()).toBe(0);
  act(() => toggleAssistant());
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  act(() => openAssistant());
  expect(elements()).toBe(1);
  act(() => toggleAssistant());
  await waitFor(() => expect(elements()).toBe(0));
});

it('keeps a message written halfway for the next time', async () => {
  act(() => openAssistant());
  fireEvent.change(await input(), { target: { value: 'why is' } });
  close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole('dialog')).toBeNull();
  act(() => openAssistant());
  expect(await input()).toHaveValue('why is');
  expect(elements()).toBe(1);
});

it('keeps a conversation, which can still be running', async () => {
  mockMessages = [{ role: 'user', content: 'hello' }];
  act(() => openAssistant());
  await input();
  close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(elements()).toBe(1);
});

it('keeps the notice about a conversation that could not be saved', async () => {
  mockUnsaved = 'no connection';
  act(() => openAssistant());
  await input();
  close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(elements()).toBe(1);
});

it('opens the next time with the width that was chosen', async () => {
  act(() => openAssistant());
  fireEvent.click(await screen.findByRole('button', { name: 'Make wider' }));
  close();
  await waitFor(() => expect(elements()).toBe(0));
  act(() => openAssistant());
  fireEvent.click(await screen.findByRole('button', { name: 'Make narrower' }));
  expect(await screen.findByRole('button', { name: 'Make wider' })).toBeInTheDocument();
});

it('stays when it is opened again right after it closed', async () => {
  act(() => openAssistant());
  await input();
  act(() => assistantStore.close());
  act(() => openAssistant());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
});
