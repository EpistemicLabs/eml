// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

import type { Board, BoardTask } from '@/lib/task-board';
import { DEFAULT_TASK_FILTER, setTaskFilter } from '@/stores/useTaskFilterStore';

import { NowBoard } from './NowBoard';

const now = Date.parse('2026-02-01T12:00:00.000Z');
const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'rescue-acme', displayTitle: 'Rescue Acme', status: 'active', parentId: null, updatedAt: '2026-02-01T11:00:00.000Z',
  turn: 'agent_scheduled', group: 'at_time', coverage: { ok: true, how: 'at_time' }, urgency: 0, important: false, sessionIds: [], working: false,
  nextRunAt: '2026-02-01T17:00:00.000Z', hasSchedule: false, owner: 'lara', delegate: 'atlas', ...patch,
});
const board = (...tasks: BoardTask[]): Board => ({
  at: '2026-02-01T12:00:00.000Z', viewer: 'lara',
  spaces: [{ id: 'main', name: 'Main', agents: ['atlas'] }],
  projects: [{ spaceId: 'main', id: 'acme', name: 'Acme', goal: null }],
  tasks, inbox: [], snoozed: [], events: [], counts: { needsYou: 0, inbox: 0 },
});
const noop = () => {};
const show = (b: Board) => render(<NowBoard board={b} now={now} tab="mine" onOpen={noop} movedId={null} />);
const card = (name: string) => screen.getByText(name).closest('button')!;

beforeEach(() => setTaskFilter(DEFAULT_TASK_FILTER));
afterEach(cleanup);

describe('a task card', () => {
  it('shows the title, the mission, the agent and when it starts; nothing it does not need', () => {
    show(board(task({ due: '2026-02-03', priority: 'high', needsOk: true, originId: 'x' })));
    const c = within(card('Rescue Acme'));
    expect(c.getByText('Acme')).toBeTruthy();
    expect(c.getByText('Atlas')).toBeTruthy();
    expect(c.getByTitle('When the agent starts').textContent).toMatch(/\d\d:\d\d/);
    // No due or high chip, no "from …", no channel-OK line, no sentence made up from the turn.
    expect(c.queryByText(/due/)).toBeNull();
    expect(c.queryByText('high')).toBeNull();
    expect(c.queryByText(/waiting for your OK/)).toBeNull();
    expect(c.queryByText(/starts/)).toBeNull();
  });

  it('says "Command still running" while a command of its session runs after the turn ended', () => {
    show(board(task({ turn: 'needs_you', group: 'own', place: 'nobody', commands: [{ description: 'Run the tests', since: '2026-02-01T11:48:00.000Z' }] as never })));
    expect(within(screen.getByRole('region', { name: 'Running' })).getByText('Command still running')).toBeTruthy();
  });

  it('shows its own status line, last activity in one word, and the red ! when nobody owns it', () => {
    show(board(task({ owner: undefined, delegate: undefined, turn: 'needs_you', group: 'nobody', reason: 'no_owner', place: 'nobody', nextRunAt: null, statusLine: { now: 'Draft is half done.', next: null, at: '' } })));
    const c = within(card('Rescue Acme'));
    expect(c.getByText('Draft is half done.')).toBeTruthy();
    expect(c.getByText('Nobody on it')).toBeTruthy();
    expect(c.getByTitle('Last activity').textContent).toBe('1h');
  });

  it('never names the viewer as who works on it, and leaves their own unstarted task without a red !', () => {
    show(board(task({ delegate: undefined, turn: 'needs_you', group: 'own', place: 'not_started', nextRunAt: null })));
    const c = within(card('Rescue Acme'));
    expect(c.queryByText(/Lara|You/)).toBeNull();
    expect(c.queryByText('!')).toBeNull();
  });

  it('marks what waits on the viewer in orange', () => {
    show(board(task({ turn: 'needs_you', group: 'asked', waitingOn: { who: 'lara', kind: 'go' } })));
    expect(within(card('Rescue Acme')).getByText('Waiting for your OK').className).toContain('text-you-ink');
  });

  it('heads each column with its count and says what it holds as a tooltip', () => {
    show(board(task()));
    const column = screen.getByRole('region', { name: 'Scheduled' });
    expect(within(column).getByText('1')).toBeTruthy();
    expect(within(column).getByTitle(/picks it up at a set time/)).toBeTruthy();
  });
});
