import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { SaveAlerts } from './SaveAlerts';

const actions = { retrySave: jest.fn(), retryUnsaved: jest.fn(), forgetUnsaved: jest.fn() };
const refocus = jest.fn();

function show(state: { busy?: boolean; saveError?: string; savedApart?: boolean; unsaved?: string }) {
  const chat = { busy: false, saveError: undefined, savedApart: false, unsaved: undefined, ...state, ...actions };
  return render(<SaveAlerts chat={chat} refocus={refocus} />);
}

const tryAgain = () => screen.queryByRole('button', { name: 'Try again' });

beforeEach(() => jest.clearAllMocks());

it('is silent while everything is saved', () => {
  expect(show({}).container).toBeEmptyDOMElement();
});

it('says why this conversation is not saved, and tries again once the answer is there', () => {
  const { unmount } = show({ saveError: 'no answer', busy: true });
  expect(screen.getByText('This conversation is not being saved')).toBeInTheDocument();
  expect(screen.getByText('no answer')).toBeInTheDocument();
  expect(tryAgain()).toBeNull();
  unmount();

  show({ saveError: 'no answer' });
  fireEvent.click(tryAgain()!);
  expect(actions.retrySave).toHaveBeenCalledTimes(1);
  expect(refocus).toHaveBeenCalledTimes(1);
});

it('offers to save the previous conversation, also during an answer, or to give it up', () => {
  show({ unsaved: 'the history is full', busy: true });
  expect(screen.getByText('The previous conversation was not saved completely')).toBeInTheDocument();
  expect(screen.getByText('the history is full')).toBeInTheDocument();
  fireEvent.click(tryAgain()!);
  expect(actions.retryUnsaved).toHaveBeenCalledTimes(1);
  expect(actions.forgetUnsaved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Close/ }));
  expect(actions.forgetUnsaved).toHaveBeenCalledTimes(1);
  expect(refocus).toHaveBeenCalledTimes(2);
  expect(actions.retrySave).not.toHaveBeenCalled();
});

it('tells that another window changed the conversation', () => {
  show({ savedApart: true });
  expect(screen.getByText(/saved again as a second one/)).toBeInTheDocument();
  expect(tryAgain()).toBeNull();
});
