import { act, renderHook } from '@testing-library/react';
import { closeDanglingToolCalls, executeOnce, useChat } from './useChat';
import { api } from '../services/api';
import { personalProviders } from '../services/personalProviders';
import { ChatResponse, Message } from '../types';

jest.mock('@grafana/runtime', () => ({
  getBackendSrv: jest.fn(),
  getDataSourceSrv: () => ({ getList: () => [] }),
  isFetchError: () => false,
}));

describe('closeDanglingToolCalls', () => {
  it('answers unanswered calls of the last assistant turn', () => {
    const history: Message[] = [
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        toolCalls: [
          { id: 'a', name: 'list_dashboards', arguments: {} },
          { id: 'b', name: 'get_dashboard', arguments: { uid: 'x' } },
        ],
      },
      { role: 'tool', toolCallId: 'a', content: '[]' },
    ];
    const out = closeDanglingToolCalls(history);
    expect(out).toHaveLength(4);
    expect(out[3]).toMatchObject({ role: 'tool', toolCallId: 'b', isError: true });
  });

  it('ignores results with the same id from earlier turns', () => {
    const history: Message[] = [
      { role: 'user', content: 'q1' },
      { role: 'assistant', toolCalls: [{ id: 'call_0', name: 'list_dashboards', arguments: {} }] },
      { role: 'tool', toolCallId: 'call_0', content: '[]' },
      { role: 'assistant', content: 'done' },
      { role: 'user', content: 'q2' },
      { role: 'assistant', toolCalls: [{ id: 'call_0', name: 'list_dashboards', arguments: {} }] },
    ];
    const out = closeDanglingToolCalls(history);
    expect(out).toHaveLength(7);
    expect(out[6]).toMatchObject({ toolCallId: 'call_0', isError: true });
  });

  it('leaves complete histories unchanged', () => {
    const history: Message[] = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ];
    expect(closeDanglingToolCalls(history)).toEqual(history);
  });
});

describe('executeOnce', () => {
  it('answers a repeated call from memory and tells the model so', async () => {
    const done = new Map();
    const call = { id: '1', name: 'nope', arguments: { a: 1 }, allowed: true };
    const first = await executeOnce(call, done);
    const second = await executeOnce({ ...call, id: '2' }, done);
    expect(second.content).toContain('already made this exact call');
    expect(second.content).toContain(first.content);
    expect((await executeOnce({ ...call, arguments: { a: 2 } }, done)).content).not.toContain('already');
  });
});

describe('useChat', () => {
  // O backend rejeita campos desconhecidos (pkg/plugin/resources.go, decodeBody).
  const ACCEPTED = ['role', 'content', 'toolCalls', 'toolCallId', 'toolName', 'isError'];

  const reply = (content: string, unverifiedValues?: string[]): ChatResponse => ({
    message: { role: 'assistant', content },
    toolCalls: [],
    usage: { inputTokens: 1, outputTokens: 1 },
    toolsOffered: [],
    unverifiedValues,
  });

  afterEach(() => jest.restoreAllMocks());

  describe('with a personal provider', () => {
    const opts = { profile: 'personal:provider-1', model: 'm', useTools: true };

    it('reads what the backend sealed once per question, and sends it with every step', async () => {
      const sealedFor = jest
        .spyOn(personalProviders, 'sealedFor')
        .mockResolvedValueOnce('v1.k.first')
        .mockResolvedValueOnce('v1.k.changed in another window');
      const call = { id: 'a', name: 'nope', arguments: {}, allowed: true };
      const chat = jest
        .spyOn(api, 'chat')
        .mockResolvedValueOnce({ ...reply(''), toolCalls: [call] })
        .mockResolvedValue(reply('done'));
      const { result } = renderHook(() => useChat());
      await act(() => result.current.send('one', opts));
      await act(() => result.current.send('two', opts));
      expect(sealedFor.mock.calls).toEqual([['personal:provider-1'], ['personal:provider-1']]);
      expect(chat.mock.calls.map(([body]) => body.sealed)).toEqual([
        'v1.k.first',
        'v1.k.first',
        'v1.k.changed in another window',
      ]);
    });

    it('asks nobody when it cannot be read, and says why', async () => {
      jest.spyOn(personalProviders, 'sealedFor').mockRejectedValue(new Error('no answer'));
      const chat = jest.spyOn(api, 'chat');
      const { result } = renderHook(() => useChat());
      await act(() => result.current.send('one', opts));
      expect(chat).not.toHaveBeenCalled();
      expect(result.current).toMatchObject({ error: 'no answer', busy: false });
      expect(result.current.messages).toEqual([{ role: 'user', content: 'one' }]);
    });

    it('asks nobody when the user stops while it is being read', async () => {
      let read!: (sealed: string) => void;
      jest.spyOn(personalProviders, 'sealedFor').mockReturnValue(new Promise((resolve) => (read = resolve)));
      const chat = jest.spyOn(api, 'chat').mockResolvedValue(reply('done'));
      const { result } = renderHook(() => useChat());
      let sending!: Promise<void>;
      await act(async () => void (sending = result.current.send('one', opts)));
      act(() => result.current.cancel());
      await act(async () => {
        read('v1.k.first');
        await sending;
      });
      expect(chat).not.toHaveBeenCalled();
      expect(result.current.busy).toBe(false);
    });
  });

  it('keeps the warning on screen but does not send it back', async () => {
    const chat = jest
      .spyOn(api, 'chat')
      .mockResolvedValueOnce(reply('CPU is at 15%.', ['15%']))
      .mockResolvedValueOnce(reply('Yes.'));
    const { result } = renderHook(() => useChat());
    const opts = { profile: 'global:a', model: 'm', useTools: true };

    await act(() => result.current.send('CPU?', opts));
    expect(result.current.messages[1].unverifiedValues).toEqual(['15%']);
    await act(() => result.current.send('Sure?', opts));

    const sent = JSON.parse(JSON.stringify(chat.mock.calls[1][0].messages)) as Message[];
    expect(sent.map((m) => m.content)).toEqual(['CPU?', 'CPU is at 15%.', 'Sure?']);
    for (const m of sent) {
      expect(ACCEPTED).toEqual(expect.arrayContaining(Object.keys(m)));
    }
    expect(result.current.error).toBeUndefined();
  });
});
