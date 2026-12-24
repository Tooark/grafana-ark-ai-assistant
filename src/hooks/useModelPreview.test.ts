import { renderHook, waitFor } from '@testing-library/react';
import { ModelPreviewInput } from '../services/api';
import { useModelPreview } from './useModelPreview';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('useModelPreview', () => {
  it('does not fetch until the form has a URL or key', async () => {
    const fetcher = jest.fn();
    const { result } = renderHook(() => useModelPreview(undefined, fetcher));
    await sleep(800);
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.current).toEqual({ ready: false, idle: false, loading: false, models: [], error: undefined });
  });

  it('debounces typing and only fetches the last input', async () => {
    const fetcher = jest.fn().mockResolvedValue([{ id: 'llama3' }]);
    const { result, rerender } = renderHook(({ input }) => useModelPreview(input, fetcher), {
      initialProps: { input: { kind: 'openai', apiKey: 's' } as ModelPreviewInput },
    });
    expect(result.current.loading).toBe(true);
    rerender({ input: { kind: 'openai', apiKey: 'sk' } });
    rerender({ input: { kind: 'openai', apiKey: 'sk-1' } });
    await waitFor(() => expect(result.current.loading).toBe(false), { timeout: 2000 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toEqual({ kind: 'openai', apiKey: 'sk-1' });
    expect(result.current).toEqual({
      ready: true,
      idle: false,
      loading: false,
      models: [{ id: 'llama3' }],
      error: undefined,
    });
  });

  it('waits for activation when inactive', async () => {
    const fetcher = jest.fn().mockResolvedValue([{ id: 'm' }]);
    const input: ModelPreviewInput = { kind: 'openai', id: 'saved' };
    const { result, rerender } = renderHook(({ active }) => useModelPreview(input, fetcher, active), {
      initialProps: { active: false },
    });
    await sleep(800);
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ ready: true, idle: true, loading: false });
    rerender({ active: true });
    await waitFor(() => expect(result.current.models).toEqual([{ id: 'm' }]), { timeout: 2000 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reports errors', async () => {
    const fetcher = jest.fn().mockRejectedValue(new Error('invalid key'));
    const input: ModelPreviewInput = { kind: 'gemini', apiKey: 'x' };
    const { result } = renderHook(() => useModelPreview(input, fetcher));
    await waitFor(() => expect(result.current.error).toBe('invalid key'), { timeout: 2000 });
    expect(result.current.models).toEqual([]);
  });
});
