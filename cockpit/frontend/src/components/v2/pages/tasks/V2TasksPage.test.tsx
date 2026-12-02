// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { Board, BoardTask } from '@/lib/task-board';

const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'cart', title: 'guest-checkout', displayTitle: 'Guest checkout test', status: 'active', parentId: null, updatedAt: ago(1),
  turn: 'agent_working', coverage: { ok: true, how: 'working' }, urgency: 0, important: false, sessionIds: [], working: true,
  nextRunAt: null, hasSchedule: false, owner: 'dominik', delegate: 'nova', ...patch,
});
const fx = vi.hoisted(() => ({ board: null as Board | null, opened: [] as string[], openId: null as string | null, closed: 0 }));
const board = (): Board => ({
  at: ago(0), viewer: 'dominik', spaces: [{ id: 'main', name: 'Main', agents: ['nova', 'kit'] }, { id: 'team', name: 'Team', agents: ['atlas'] }],
  projects: [{ spaceId: 'main', id: 'cart', name: 'Cart', goal: null }],
  tasks: [
    task({ id: 'run', statusLine: { now: 'Day 9 of 14, guest checkout ahead.', next: null, at: ago(1) }, steps: { open: [{ id: 's1', name: 'S', how: 'working' }, { id: 's2', name: 'T', how: null }], covered: false } }),
    task({ id: 'ask', title: 'torn-tent', displayTitle: 'Torn tent: answer the review', turn: 'needs_you', group: 'asked', delegate: 'kit', waitingOn: { who: 'dominik', kind: 'question', since: ago(2) }, statusLine: { now: 'Refund or a new tent?', next: null, at: ago(2) } }),
    task({ id: 'nobody', title: 'hire-help', displayTitle: 'Hire seasonal support help', turn: 'needs_you', place: 'nobody', group: 'nobody', owner: undefined, delegate: undefined, working: false }),
    task({ id: 'own', title: 'loyalty', displayTitle: 'Loyalty points concept', turn: 'needs_you', place: 'not_started', group: 'own', delegate: undefined, working: false, coverage: { ok: false, group: 'mine' } }),
    task({ id: 'lasse', title: 'lasse-task', displayTitle: 'Release notes', owner: 'lasse', delegate: 'atlas', spaceId: 'team', spaceName: 'Team', project: null }),
    task({ id: 'routine', title: 'reply-reviews', displayTitle: 'Reply to new reviews', turn: 'agent_scheduled', group: 'routine', hasSchedule: true, schedule: { crons: ['0 17 * * *'] }, nextRunAt: ago(-5), delegate: 'kit' }),
  ],
  closed: [{ id: 'old', spaceId: 'main', spaceName: 'Main', project: 'cart', title: 'old-done', displayTitle: 'Shipped the cart mails', status: 'resolved', closedAt: ago(30), parentId: null, originId: null, sessionIds: [], owner: 'dominik' }],
  inbox: [], snoozed: [], events: [], counts: { needsYou: 0, inbox: 0 },
});

vi.mock('@/lib/task-board', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTaskBoard: () => ({ data: fx.board }),
}));
// The board itself is tested on its own (TaskBoard.test): here it only draws the view it is given.
vi.mock('@/components/task-board/TaskBoard', () => ({
  TaskBoard: ({ renderView }: { renderView: (api: object) => unknown }) =>
    <div data-testid="board">{renderView({
      board: fx.board!, now: NOW, openTask: (t: BoardTask) => { fx.opened.push(t.id); }, movedId: null,
      openId: fx.openId, panel: fx.openId ? <div data-testid="panel">panel {fx.openId}</div> : null, closeTask: () => { fx.closed++; },
    }) as never}</div>,
}));

import { DEFAULT_TASK_FILTER, setTaskFilter } from '@/stores/useTaskFilterStore';
import { resetV2TasksForTests } from '@/stores/useV2TasksStore';

import { V2TasksPage } from './V2TasksPage';

beforeEach(() => { fx.board = board(); fx.opened = []; fx.openId = null; fx.closed = 0; localStorage.clear(); resetV2TasksForTests(); setTaskFilter(DEFAULT_TASK_FILTER); });
afterEach(() => cleanup());

const column = (name: string) => screen.getByRole('region', { name });

describe('the Tasks page header', () => {
  it('is one row: title, Mine · Team · Routines, the space filter, Show done and the view switch', () => {
    render(<V2TasksPage />);
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeTruthy();
    expect(within(screen.getByRole('tablist', { name: 'Tasks' })).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Mine', 'Team', 'Routines']);
    expect(screen.getByRole('tab', { name: 'Mine' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: 'Space: All spaces' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^People/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show done' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Board' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('Mine on the board', () => {
  it('shows five columns, the viewer\'s tasks and those nobody owns, no routine', () => {
    render(<V2TasksPage />);
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Waiting', 'Running', 'Scheduled', 'Open', 'Parked']);
    expect(within(column('Running')).getByText('Guest checkout test')).toBeTruthy();
    expect(within(column('Open')).getByText('Hire seasonal support help')).toBeTruthy();
    expect(screen.queryByText('Release notes')).toBeNull();
    expect(screen.queryByText('Reply to new reviews')).toBeNull();
  });

  it('draws a card with its waiting line, status line, steps, mission, worker and the red "!" where it is stuck', () => {
    render(<V2TasksPage />);
    const ask = within(column('Waiting'));
    expect(ask.getByText('Waiting · question')).toBeTruthy();
    expect(ask.getByText('Refund or a new tent?')).toBeTruthy();
    expect(ask.getByTitle('Agent: Kit')).toBeTruthy();
    const run = within(column('Running'));
    expect(run.getByText('Day 9 of 14, guest checkout ahead.')).toBeTruthy();
    expect(run.getByText('2 steps open')).toBeTruthy();
    expect(run.getByLabelText('An agent is working')).toBeTruthy();
    expect(run.getByTitle('Mission: Cart')).toBeTruthy();
    // Under a column's heading, as alpha's Now: what it holds.
    expect(run.getByText('An agent session works on it right now, or a command it started still runs.')).toBeTruthy();
    const open = within(column('Open'));
    expect(open.getByText('Nobody on it')).toBeTruthy();
    // The viewer's own unstarted task: no red note and no chip of their own.
    const own = open.getByText('Loyalty points concept').closest('button')!;
    expect(within(own).queryByText('!')).toBeNull();
    expect(within(own).queryByTitle(/^Person:/)).toBeNull();
  });

  it('opens a task in the board\'s panel', () => {
    render(<V2TasksPage />);
    fireEvent.click(screen.getByText('Guest checkout test'));
    expect(fx.opened).toEqual(['run']);
  });

  it('brings back the Done column (the last 7 days) with Show done, and remembers it', () => {
    const { unmount } = render(<V2TasksPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Show done' }));
    expect(within(column('Done')).getByText('Shipped the cart mails')).toBeTruthy();
    unmount();
    resetV2TasksForTests();
    render(<V2TasksPage />);
    expect(screen.getByRole('button', { name: 'Show done' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('Team', () => {
  it('shows everyone\'s tasks, narrowed by the space and the people filter', () => {
    render(<V2TasksPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'Team' }));
    expect(within(column('Running')).getByText('Release notes')).toBeTruthy();
    expect(within(column('Running')).getByTitle('Person: Lasse')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'People: Everyone' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Atlas' }));
    expect(screen.getByRole('button', { name: 'People: Atlas' })).toBeTruthy();
    expect(screen.queryByText('Guest checkout test')).toBeNull();
    expect(screen.getByText('Release notes')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Everyone' }));
    expect(screen.getByText('Guest checkout test')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Space: All spaces' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Main' }));
    expect(screen.queryByText('Release notes')).toBeNull();
    expect(screen.getByRole('button', { name: 'Space: Main' })).toBeTruthy();
  });
});

describe('the List', () => {
  it('has the same sections, one line per task with the waiting text or red note first', () => {
    render(<V2TasksPage />);
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(screen.queryByRole('region', { name: 'Scheduled' })).toBeNull();
    const row = within(column('Waiting')).getByText('Torn tent: answer the review').closest('button')!;
    expect(within(row).getByText('Waiting · question')).toBeTruthy();
    const stuck = within(column('Open')).getByText('Hire seasonal support help').closest('button')!;
    expect(within(stuck).getByText('Nobody on it')).toBeTruthy();
  });
});

describe('Routines', () => {
  it('is one table by the next run, with the people filter and no view switch', () => {
    render(<V2TasksPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'Routines' }));
    const table = screen.getByRole('table', { name: 'Routines' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Next run', 'Routine', 'Repeats', 'Last run', 'Mission', 'Who']);
    expect(within(table).getByText('Reply to new reviews')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'People: Everyone' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Board' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show done' })).toBeNull();
    fireEvent.click(within(table).getByText('Reply to new reviews'));
    expect(fx.opened).toEqual(['routine']);
  });
});

describe('an open task', () => {
  it('shows the tab\'s list, then the task panel, each with its own header and no page header', () => {
    fx.openId = 'ask';
    render(<V2TasksPage />);
    expect(screen.queryByRole('heading', { name: 'Tasks', level: 1 })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Space:/ })).toBeNull();
    const side = screen.getByRole('navigation', { name: 'Tasks list' });
    expect(within(side).getByRole('tab', { name: 'Mine' }).getAttribute('aria-selected')).toBe('true');
    expect(within(side).getByText('Torn tent: answer the review').closest('button')!.getAttribute('aria-current')).toBe('true');
    expect(within(side).getByText('question')).toBeTruthy();
    expect(screen.getByTestId('panel').textContent).toBe('panel ask');
    expect(screen.queryByRole('region', { name: 'Scheduled' })).toBeNull();
    fireEvent.click(within(side).getByText('Guest checkout test'));
    expect(fx.opened).toEqual(['run']);
  });

  it('closes with ‹ or Escape, but not while typing', () => {
    fx.openId = 'run';
    render(<><V2TasksPage /><input aria-label="draft" /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Back to the board' }));
    expect(fx.closed).toBe(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(fx.closed).toBe(2);
    screen.getByLabelText('draft').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(fx.closed).toBe(2);
  });

  it('switches the tab from the list\'s header; on Routines it lists the routines', () => {
    fx.openId = 'routine';
    render(<V2TasksPage />);
    const side = () => screen.getByRole('navigation', { name: 'Tasks list' });
    fireEvent.click(within(side()).getByRole('tab', { name: 'Routines' }));
    expect(within(side()).getByText('Reply to new reviews').closest('button')!.getAttribute('aria-current')).toBe('true');
  });
});
