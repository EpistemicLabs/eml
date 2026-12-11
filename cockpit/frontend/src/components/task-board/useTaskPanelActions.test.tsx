// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import type { Board, BoardTask } from '@/lib/task-board';

import { useBoardNow, useTaskPanelActions } from './useTaskPanelActions';

const task = { id: 't', spaceId: 'main', title: 'demo-task', status: 'active', hasSchedule: false } as BoardTask;
const board = { viewer: 'lara', spaces: [{ id: 'main', name: 'Main', agents: ['atlas'], agent: 'atlas' }], tasks: [task] } as unknown as Board;

let posts: string[];
let answer: () => Promise<Response>;
beforeEach(() => {
  posts = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return new Response(JSON.stringify({ items: [] }));
    posts.push(url);
    return answer();
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const refusal = (code: string, message: string) => async () => new Response(JSON.stringify({ error: { code, message } }), { status: 409 });
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;

const mount = () => {
  const said: string[] = [];
  const hook = renderHook(() => useTaskPanelActions({ board, refetch: async () => {}, say: (text) => { said.push(text); }, reply: { focus: () => {}, show: () => {} }, phone: false }), { wrapper });
  return { ...hook, said };
};

describe('the board\'s clock', () => {
  it('ticks only while it is shown, and is right again when it shows', () => {
    vi.useFakeTimers({ now: 0 });
    const { result, rerender } = renderHook(({ shown }) => useBoardNow(undefined, shown), { initialProps: { shown: false } });
    act(() => { vi.advanceTimersByTime(90_000); });
    expect(result.current).toBe(0);
    rerender({ shown: true });
    expect(result.current).toBe(90_000);
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(result.current).toBe(120_000);
    vi.useRealTimers();
  });
});

describe('the task panel\'s actions', () => {
  it('queues the keep dialog when the host refuses a close because something is tied to the task', async () => {
    answer = refusal('bound_items', 'Something is tied to it.');
    const { result, said } = mount();
    expect(result.current.keepDialog).toBeNull();
    await act(async () => { result.current.panelProps.onCloseDone(task); });
    render(<>{result.current.keepDialog}</>, { wrapper });
    expect(screen.getByRole('dialog').textContent).toContain('Which stay valid?');
    expect(said).toEqual([]);
  });

  it('does nothing on a second click while the first action on the task is under way', async () => {
    let finish = (_: Response) => {};
    answer = () => new Promise<Response>((resolve) => { finish = resolve; });
    const { result } = mount();
    await act(async () => { result.current.panelProps.onCloseDone(task); });
    expect(result.current.acting.has('t')).toBe(true);
    await act(async () => { result.current.panelProps.onCloseDone(task); });
    expect(posts).toEqual(['/api/v1/tasks/t/review']);
    await act(async () => { finish(new Response(JSON.stringify({ opId: 'op', state: 'pending', undoUntil: new Date().toISOString() }), { status: 202 })); });
    expect(result.current.acting.has('t')).toBe(false);
  });

  it('answers false and says why when the host refuses a written message', async () => {
    answer = refusal('closed', 'The task is closed.');
    const { result, said } = mount();
    let sent: boolean | undefined;
    await act(async () => { sent = await result.current.panelProps.onTell(task, { how: 'message', message: 'go' }, 'op-1'); });
    expect(sent).toBe(false);
    expect(said).toEqual(['The task is closed.']);
  });
});
