// @vitest-environment jsdom
// How the plan usage loads again: when the host says it changed (cockpit:usage), and when a window resets.
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { usePlanUsage } from './plan-usage';

/** A host whose usage has one window resetting at `resetsAt`; counts the reads. */
function host(resetsAt: number | null) {
  const fetchMock = vi.fn(async (_url: string) => Response.json({
    usage: [{ subscriptionId: 'sub-a', state: 'known', asOf: 0, windows: [{ key: 'five_hour', label: '5 hours', usedPercent: 2, resetsAt, long: false, level: 'ok' }] }],
  }));
  vi.stubGlobal('fetch', fetchMock);
  return { reads: () => fetchMock.mock.calls.filter(([url]) => url === '/api/subscriptions/usage').length };
}

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('loading the plan usage again', () => {
  it('when the host says it changed', async () => {
    const h = host(null);
    const { result } = renderHook(() => usePlanUsage(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(h.reads()).toBe(1);
    act(() => { window.dispatchEvent(new CustomEvent('cockpit:usage')); });
    await waitFor(() => expect(h.reads()).toBe(2));
  });

  it('when a window resets', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const h = host(Date.now() + 5_000);
    const { result } = renderHook(() => usePlanUsage(), { wrapper: wrapper() });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.isSuccess).toBe(true);
    expect(h.reads()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(h.reads()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(h.reads()).toBe(2);
  });
});
