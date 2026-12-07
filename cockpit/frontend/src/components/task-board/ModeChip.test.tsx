// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { Board, BoardTask } from '@/lib/task-board';

// Only the board is faked: the actions go through the page's real calls to the host (fetch).
const live = vi.hoisted(() => ({ board: undefined as unknown }));
vi.mock('@/lib/task-board', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/task-board')>();
  return { ...real, useTaskBoard: () => ({ data: live.board, refetch: async () => {} }) };
});

import { NEW_TASK_EVENT, type NewTaskPrefill } from '@/lib/new-task';

import { ModeChip, modeAction } from './ModeChip';

const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'fix-sync', status: 'active', parentId: null, updatedAt: null,
  turn: 'needs_you', group: 'own', coverage: { ok: false, group: 'mine' }, urgency: 0, important: false, sessionIds: ['s1'], working: false, nextRunAt: null, hasSchedule: false, owner: 'lara', ...patch,
});
const boardOf = (t: BoardTask, space: Partial<Board['spaces'][number]> = {}): Board => ({
  at: new Date().toISOString(), viewer: 'lara', spaces: [{ id: 'main', name: 'Main', agents: ['atlas'], ...space }], projects: [],
  tasks: [t], inbox: [], snoozed: [], events: [], counts: { needsYou: 0, inbox: 0 },
});
const own = { sessionId: 's1', continues: true };

let calls: Array<{ url: string; body: Record<string, unknown> }> = [];
let refuse: { code: string; message: string } | null = null;
beforeEach(() => {
  // jsdom has no stylesheet: a message without a deadline stays as long as the token says.
  document.documentElement.style.setProperty('--duration-toast', '5s');
  calls = [];
  refuse = null;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
    calls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
    if (refuse) return new Response(JSON.stringify({ error: { ...refuse, retry: false } }), { status: 409 });
    return new Response(JSON.stringify({ opId: 'op-1', state: 'pending', undoUntil: new Date(Date.now() + 8000).toISOString() }), { status: 202 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the mode chip', () => {
  it('offers the one switch: Switch to with you on an autonomous task, Switch to autonomous… on a task with you that has a name', () => {
    expect(modeAction(task({ agent: 'atlas', mode: 'autonomous', ownSession: own }), 'atlas')?.label).toBe('Switch to with you');
    // from any session on the task: the switch is the task's, not the session's
    expect(modeAction(task({ agent: 'atlas', mode: 'autonomous' }), 'atlas')?.label).toBe('Switch to with you');
    expect(modeAction(task({ agent: 'atlas', mode: 'with_you' }), 'atlas')?.label).toBe('Switch to autonomous…');
    // a goal it lacks is given in the dialog
    expect(modeAction(task(), 'atlas')?.label).toBe('Switch to autonomous…');
    expect(modeAction(task({ title: 'session-2026-11-25-2ee4035f' }), 'atlas')).toBeNull();
  });

  it('says who finishes the turn when it switches to with you', () => {
    const action = modeAction(task({ agent: 'atlas', mode: 'autonomous' }), 'motti');
    expect(action && 'done' in action ? action.done : null).toBe('With you: Atlas finishes the turn it is in, then the session is yours.');
  });

  it('switches to with you from the header, and Undo puts it back', async () => {
    live.board = boardOf(task({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after', ownSession: own }));
    render(<ModeChip taskId="t" sessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Atlas · autonomous: change' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch to with you' }));
    await vi.waitFor(() => expect(screen.getByText('With you: Atlas finishes the turn it is in, then the session is yours.')).toBeTruthy());
    expect(calls[0]).toMatchObject({ url: '/api/v1/tasks/t/mode', body: { spaceId: 'main', mode: 'with_you' } });
    expect(calls[0].body).not.toHaveProperty('desk');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await vi.waitFor(() => expect(calls[1]?.url).toBe('/api/v1/commands/op-1/undo'));
    await vi.waitFor(() => expect(screen.getByText('Undone. The task is back as it was.')).toBeTruthy());
  });

  it('shows why when the host refuses the switch', async () => {
    live.board = boardOf(task({ agent: 'atlas', mode: 'autonomous', ownSession: own }));
    render(<ModeChip taskId="t" sessionId="s1" />);
    refuse = { code: 'not_owner', message: 'Only its owner switches the mode.' };
    fireEvent.click(screen.getByRole('button', { name: 'Atlas · autonomous: change' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch to with you' }));
    await vi.waitFor(() => expect(screen.getByText('Only its owner switches the mode.')).toBeTruthy());
  });

  it('opens the Autonomous dialog (the New task window on the task) for Switch to autonomous…, and sends nothing', () => {
    const opened: NewTaskPrefill[] = [];
    const listen = (e: Event) => opened.push((e as CustomEvent<NewTaskPrefill>).detail);
    window.addEventListener(NEW_TASK_EVENT, listen);
    live.board = boardOf(task({ agent: 'atlas', mode: 'with_you', ownSession: own }));
    render(<ModeChip taskId="t" sessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Atlas · with you: change' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch to autonomous…' }));
    window.removeEventListener(NEW_TASK_EVENT, listen);
    expect(opened[0]?.existing).toMatchObject({ taskId: 't', spaceId: 'main', mode: 'alone' });
    expect(calls).toEqual([]);
  });

  it('names the home\'s own agent in a shared space whose first agent is another member\'s', () => {
    live.board = boardOf(task({ ownSession: own }), { agents: ['atlas', 'motti'], agent: 'motti' });
    render(<ModeChip taskId="t" sessionId="s1" />);
    expect(screen.getByRole('button', { name: 'Motti · with you: change' })).toBeTruthy();
  });

  it('reads "agent · <mode>" in the task window, the mode alone on a desk pane and in the panel\'s top row, with its menu in each', () => {
    live.board = boardOf(task({ agent: 'atlas', mode: 'autonomous', ownSession: own }));
    render(<ModeChip taskId="t" sessionId="s1" />);
    expect(screen.getByRole('button', { name: 'Atlas · autonomous: change' }).textContent).toBe('agent · autonomous');
    cleanup();
    render(<ModeChip taskId="t" sessionId="s1" withAgent />);
    expect(screen.getByRole('button', { name: 'Atlas · autonomous: change' }).textContent).toBe('autonomous');
    cleanup();
    render(<ModeChip taskId="t" sessionId="s1" bare />);
    expect(screen.getByRole('button', { name: 'Atlas · autonomous: change' }).textContent).toBe('autonomous');
  });

  it('shows the mode only where no action fits, and nothing for a closed or unknown task', () => {
    live.board = boardOf(task({ title: 'session-2026-11-25-2ee4035f', ownSession: own }));
    render(<ModeChip taskId="t" sessionId="s1" />);
    expect(screen.getByText('agent · with you')).toBeTruthy();
    expect(screen.getByTitle('Atlas · with you')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    live.board = boardOf(task({ status: 'resolved' }));
    const { container } = render(<ModeChip taskId="t" sessionId="s1" />);
    expect(container.textContent).toBe('');
  });
});
