// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import type { BoardTask } from '@/lib/task-board';

const calls = vi.hoisted(() => ({ log: [] as unknown[][], outcome: { kind: 'started', sessionId: 's-new' } as unknown, desks: ['d1'], activeDesk: 'd1', stopError: null as string | null }));
vi.mock('@/stores/usePaneStore', () => {
  const rec = (name: string, ret?: unknown) => (...args: unknown[]) => { calls.log.push([name, ...args]); return ret; };
  return {
    activateDesk: rec('activateDesk'),
    activatePane: rec('activatePane'),
    activateSpace: rec('activateSpace'),
    addWorkerPane: rec('addWorkerPane', 'p-worker'),
    ensureActiveDesk: () => { if (!calls.desks.includes(calls.activeDesk)) calls.desks.push(calls.activeDesk); return { id: calls.activeDesk }; },
    getActiveDeskId: () => 'd1',
    getActivePaneId: () => 'p1',
    getActiveSpaceId: () => 'eml',
    getDesks: () => calls.desks.map((id) => ({ id })),
    removeDesk: rec('removeDesk'),
  };
});
vi.mock('@/lib/task-board', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTaskSession: async (...args: unknown[]) => { calls.log.push(['startTaskSession', ...args]); return calls.outcome; },
}));
vi.mock('@/lib/session-actions', () => ({
  stopSession: async (id: string) => { calls.log.push(['stopSession', id]); return calls.stopError; },
  archiveSession: async (id: string) => { calls.log.push(['archiveSession', id]); return null; },
}));
vi.mock('@/components/task-board/MessageBox', () => ({ passDraft: (taskId: string, sessionId: string) => { calls.log.push(['passDraft', taskId, sessionId]); } }));
vi.mock('@/lib/time', () => ({ durationMs: (token: string) => (token === '--duration-toast-undo' ? 8000 : 3000) }));

const { deskOrigin, offerOnDesk, startOnDesk, useOpenTaskToast } = await import('./openTask');

const task = { id: 't1', spaceId: 'eml', title: 'phone-close-button', project: 'ui' } as BoardTask;

beforeEach(() => {
  calls.log = [];
  calls.outcome = { kind: 'started', sessionId: 's-new' };
  calls.desks = ['d1'];
  calls.activeDesk = 'd1';
  calls.stopError = null;
});

const names = () => calls.log.map((c) => c[0]);

describe('starting a task on a desk', () => {
  it('starts a session on the desk shown, bound on the host; Undo stops and archives it', async () => {
    const { result } = renderHook(() => useOpenTaskToast());
    await act(() => startOnDesk(task, deskOrigin()));
    expect(calls.log[0]).toEqual(['startTaskSession', task, expect.objectContaining({ projectId: 'bp-ui', deskId: 'd1', title: 'Phone close button' })]);
    expect(result.current[0]?.text).toBe('Started a session on Phone close button.');
    await act(async () => { result.current[0]!.action!.run(); });
    expect(names().filter((n) => n === 'stopSession' || n === 'archiveSession')).toEqual(['stopSession', 'archiveSession']);
    expect(names()).not.toContain('removeDesk');
  });

  it('keeps what was written to the task as the new chat\'s draft', async () => {
    await act(() => startOnDesk(task, deskOrigin()));
    expect(calls.log).toContainEqual(['passDraft', 't1', 's-new']);
  });

  it('makes a desk for a space that has none, and Undo removes it again', async () => {
    calls.activeDesk = 'd-new';
    const { result } = renderHook(() => useOpenTaskToast());
    await act(() => startOnDesk(task, deskOrigin()));
    await act(async () => { result.current[0]!.action!.run(); });
    expect(calls.log).toContainEqual(['removeDesk', 'd-new']);
  });

  it('says so when Undo cannot end the session, and leaves the desk as it is', async () => {
    calls.stopError = 'The cockpit host did not answer. Try again.';
    const { result } = renderHook(() => useOpenTaskToast());
    await act(() => startOnDesk(task, deskOrigin()));
    await act(async () => { result.current[0]!.action!.run(); });
    expect(names()).not.toContain('archiveSession');
    expect(names()).not.toContain('activateDesk');
    expect(result.current[0]?.text).toBe('Phone close button keeps running: The cockpit host did not answer. Try again.');
  });

  it('starts nothing when the host refuses, puts the desk back and says why', async () => {
    calls.outcome = { kind: 'refused', message: 'The task is closed.' };
    calls.activeDesk = 'd-new';
    const { result } = renderHook(() => useOpenTaskToast());
    await act(() => startOnDesk(task, deskOrigin()));
    expect(names()).not.toContain('addWorkerPane');
    expect(names()).not.toContain('passDraft');
    expect(calls.log).toContainEqual(['removeDesk', 'd-new']);
    expect(result.current[0]?.text).toBe('The task is closed.');
  });

  it('keeps the desk and warns against a second start when the host did not answer', async () => {
    calls.outcome = { kind: 'unknown' };
    calls.activeDesk = 'd-new';
    const { result } = renderHook(() => useOpenTaskToast());
    await act(() => startOnDesk(task, deskOrigin()));
    expect(names()).not.toContain('removeDesk');
    expect(names()).not.toContain('addWorkerPane');
    expect(result.current[0]?.text).toMatch(/may have started; check the task before starting it again/);
    expect(result.current[0]?.action).toBeUndefined();
  });

  it('offers no Undo when the host did not say which session it started', async () => {
    calls.outcome = { kind: 'started', sessionId: null };
    const { result } = renderHook(() => useOpenTaskToast());
    await act(() => startOnDesk(task, deskOrigin()));
    expect(result.current[0]?.text).toBe('Started a session on Phone close button.');
    expect(result.current[0]?.action).toBeUndefined();
  });

  it('starts one session when the task is picked again while it is starting', async () => {
    await Promise.all([startOnDesk(task, deskOrigin()), startOnDesk(task, deskOrigin())]);
    expect(names().filter((n) => n === 'startTaskSession')).toHaveLength(1);
  });
});

describe('the desk\'s toast', () => {
  it('shows a passing word briefly, and one with an Undo until the host\'s deadline', () => {
    const { result } = renderHook(() => useOpenTaskToast());
    act(() => offerOnDesk('Got it.'));
    expect(result.current[0]).toMatchObject({ text: 'Got it.', ms: 3000 });
    const run = vi.fn();
    act(() => offerOnDesk('Closed as done.', { label: 'Undo', run }, '2027-01-01T00:00:00Z'));
    expect(result.current[0]).toMatchObject({ text: 'Closed as done.', until: '2027-01-01T00:00:00Z', ms: 8000, action: { label: 'Undo', run } });
  });
});
