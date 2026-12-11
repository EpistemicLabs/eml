// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { Board, BoardTask } from '@/lib/task-board';
import { resetTaskBoardPage } from '@/stores/useTaskBoardPageStore';
import { DEFAULT_TASK_FILTER, setTaskFilter } from '@/stores/useTaskFilterStore';

import { setTaskOrigin } from '@/stores/useTaskViewStore';

import { NowBoard, TaskWindowList } from './NowBoard';

const now = Date.parse('2026-02-01T12:00:00.000Z');
const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'rescue-acme', displayTitle: 'Rescue Acme', status: 'active', parentId: null, updatedAt: '2026-02-01T11:00:00.000Z',
  turn: 'agent_scheduled', group: 'at_time', coverage: { ok: true, how: 'at_time' }, urgency: 0, important: false, sessionIds: [], working: false,
  nextRunAt: '2026-02-01T17:00:00.000Z', hasSchedule: false, owner: 'lara', agent: 'atlas', mode: 'autonomous', ...patch,
});
const board = (...tasks: BoardTask[]): Board => ({
  at: '2026-02-01T12:00:00.000Z', viewer: 'lara',
  spaces: [{ id: 'main', name: 'Main', agents: ['atlas'] }],
  projects: [{ spaceId: 'main', id: 'acme', name: 'Acme', goal: null }],
  tasks, inbox: [], snoozed: [], events: [], counts: { inbox: 0 },
});
const noop = () => {};
const show = (b: Board) => render(<NowBoard board={b} now={now} tab="mine" onOpen={noop} movedId={null} />);
const card = (name: string) => screen.getByText(name).closest('button')!;

beforeEach(() => { setTaskFilter(DEFAULT_TASK_FILTER); resetTaskBoardPage(); });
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

  it('puts a card under Running while a command of its session runs after the turn ended, without a status line', () => {
    show(board(task({ turn: 'needs_you', group: 'own', place: 'nobody', commands: [{ description: 'Run the tests', since: '2026-02-01T11:48:00.000Z' }] as never })));
    const running = within(screen.getByRole('region', { name: 'Running' }));
    expect(running.getByText('Rescue Acme')).toBeTruthy();
    expect(running.queryByText('Command still running')).toBeNull();
  });

  it('shows no status line, the name on up to two lines, last activity, and the red ! when nobody owns it', () => {
    show(board(task({ owner: undefined, agent: undefined, mode: 'with_you', turn: 'needs_you', group: 'nobody', reason: 'no_owner', place: 'nobody', nextRunAt: null, coverage: { ok: false, group: 'idle' }, statusLine: { now: 'Draft is half done.', next: null, at: '' } })));
    const c = within(card('Rescue Acme'));
    expect(c.queryByText('Draft is half done.')).toBeNull();
    expect(c.getByText('Rescue Acme').className).toContain('line-clamp-2');
    expect(c.getByText('No owner').getAttribute('title')).toContain('No person owns this task');
    expect(c.getByTitle('Last activity').textContent).toBe('1h ago');
  });

  it('never names the viewer as who works on it, and leaves their own unstarted task without a red !', () => {
    show(board(task({ agent: undefined, mode: 'with_you', turn: 'needs_you', group: 'own', place: 'not_started', nextRunAt: null })));
    const c = within(card('Rescue Acme'));
    expect(c.queryByText(/Lara|You/)).toBeNull();
    expect(c.queryByText('!')).toBeNull();
  });

  it('marks what waits on the viewer in green', () => {
    show(board(task({ turn: 'needs_you', group: 'asked', waitingOn: { who: 'lara', kind: 'go' } })));
    expect(within(card('Rescue Acme')).getByText('Your OK').className).toContain('text-you-ink');
  });

  it('heads each column with its count and says what it holds as a tooltip', () => {
    show(board(task()));
    const column = screen.getByRole('region', { name: 'Scheduled' });
    expect(within(column).getByText('1')).toBeTruthy();
    expect(within(column).getByTitle(/starts at a time someone set/)).toBeTruthy();
  });

  it('keeps every card its height in a long column: cards do not shrink', () => {
    show(board(...Array.from({ length: 40 }, (_, i) => task({ id: `t${i}`, displayTitle: `Task ${i}`, turn: 'needs_you', group: 'own', place: 'not_started', nextRunAt: null }))));
    expect(card('Task 39').parentElement!.className).toContain('shrink-0');
  });

  it('folds open tasks nobody touched for 4 weeks at the end of Open, counted on their own, and opens them inline', () => {
    const old = new Date(now - 30 * 86_400_000).toISOString();
    show(board(task({ id: 'fresh', displayTitle: 'Fresh', turn: 'needs_you', group: 'own', place: 'not_started', nextRunAt: null, coverage: { ok: false, group: 'idle' } }),
      task({ id: 'stale', displayTitle: 'Stale', turn: 'needs_you', group: 'own', place: 'not_started', nextRunAt: null, coverage: { ok: false, group: 'idle' }, updatedAt: old })));
    const open = within(screen.getByRole('region', { name: 'Open' }));
    expect(open.getByText('1')).toBeTruthy();
    expect(open.queryByText('Stale')).toBeNull();
    const fold = open.getByRole('button', { name: /Backlog/ });
    expect(fold.textContent).toContain('· 1');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(fold);
    expect(open.getByText('Stale')).toBeTruthy();
  });

  it('puts a task with you under Waiting while its chat is open, under Open once it is idle', () => {
    const own = { turn: 'needs_you', group: 'own', mode: 'with_you', nextRunAt: null, coverage: { ok: false, group: 'mine' } } as const;
    show(board(task({ ...own, id: 'chat', displayTitle: 'Chat open', place: 'with_you' }), task({ ...own, id: 'quiet', displayTitle: 'Chat closed', place: 'idle' })));
    const waiting = within(screen.getByRole('region', { name: 'Waiting' }));
    expect(waiting.getByText('Chat open')).toBeTruthy();
    expect(waiting.getByText('With you')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Open' })).getByText('Chat closed')).toBeTruthy();
  });

  it('puts a task with you whose chat is closed under Scheduled until its wake-up', () => {
    show(board(task({ id: 'later', displayTitle: 'Back on Friday', turn: 'agent_scheduled', group: 'mission', mode: 'with_you', nextRunAt: '2026-02-06T02:00:00.000Z', schedule: { at: '2026-02-06T02:00:00.000Z', by: 'atlas' }, coverage: { ok: true, how: 'checks_back', at: '2026-02-06T02:00:00.000Z' } })));
    expect(within(screen.getByRole('region', { name: 'Scheduled' })).getByText('Back on Friday')).toBeTruthy();
  });

  it('offers Start on an autonomous task nothing starts, apart from opening it', () => {
    const calls: string[] = [];
    render(<NowBoard board={board(task({ turn: 'needs_you', group: 'own', place: 'not_running', nextRunAt: null, coverage: { ok: false, group: 'mine' } }))} now={now} tab="mine"
      onOpen={() => calls.push('open')} onStart={(t) => calls.push(`start ${t.id}`)} movedId={null} />);
    const open = within(screen.getByRole('region', { name: 'Open' }));
    expect(open.getByText('Autonomous, not running')).toBeTruthy();
    fireEvent.click(open.getByRole('button', { name: 'Start' }));
    expect(calls).toEqual(['start t']);
    fireEvent.click(card('Rescue Acme'));
    expect(calls).toEqual(['start t', 'open']);
  });
});

describe('the state icons (decision 6112ec0e)', () => {
  const list = (b: Board, tab: 'mine' | 'team' = 'mine') => {
    setTaskFilter({ ...DEFAULT_TASK_FILTER, layout: 'list' });
    return render(<NowBoard board={b} now={now} tab={tab} onOpen={noop} movedId={null} />);
  };
  const iconOf = (name: string) => screen.getByText(name).closest('button')!.querySelector('svg[data-kind]')?.getAttribute('data-kind');

  it(`puts the state icon before a list row's name: green for the viewer's wait, quiet for another member's, no green edge`, () => {
    list(board(task({ id: 'a', displayTitle: 'Mine waits', turn: 'needs_you', group: 'asked', waitingOn: { who: 'lara', kind: 'question' } }),
      task({ id: 'b', displayTitle: 'Sam waits', owner: 'sam', turn: 'needs_you', group: 'asked', waitingOn: { who: 'sam', kind: 'question' } }),
      task({ id: 'c', displayTitle: 'Runs now', turn: 'agent_working', nextRunAt: null })), 'team');
    expect(iconOf('Mine waits')).toBe('you');
    expect(iconOf('Sam waits')).toBe('quiet');
    expect(iconOf('Runs now')).toBe('working');
    expect(document.querySelector('[data-you-edge]')).toBeNull();
    expect(screen.getByText('Mine waits').closest('button')!.querySelector('svg')!.getAttribute('aria-label')).toBe('Your move');
  });

  it(`turns a list row's red "!" into the red icon and keeps its text`, () => {
    list(board(task({ owner: undefined, agent: undefined, mode: 'with_you', turn: 'needs_you', group: 'nobody', reason: 'no_owner', place: 'nobody', nextRunAt: null, coverage: { ok: false, group: 'idle' } })));
    const row = screen.getByText('Rescue Acme').closest('button')!;
    expect(iconOf('Rescue Acme')).toBe('stopped');
    expect(within(row).getByText('No owner')).toBeTruthy();
    expect(within(row).queryByText('!')).toBeNull();
  });

  it('leaves the cards without an icon and draws the column heads as state glyphs, Scheduled and Parked as before', () => {
    show(board(task({ turn: 'needs_you', group: 'asked', waitingOn: { who: 'lara', kind: 'go' } }), task({ id: 's', displayTitle: 'Later' })));
    expect(card('Rescue Acme').querySelector('svg[data-kind]')).toBeNull();
    const head = (name: string) => screen.getByRole('region', { name }).querySelector('svg')!;
    expect(head('Waiting').getAttribute('data-kind')).toBe('you');
    expect(head('Waiting').getAttribute('class')).toContain('text-muted-foreground');
    expect(head('Running').getAttribute('data-kind')).toBe('working');
    expect(head('Running').getAttribute('class')).toContain('animate-(--animate-v2-pulse)');
    expect(head('Waiting').getAttribute('class')).not.toContain('animate-');
    expect(head('Open').getAttribute('data-kind')).toBe('planned');
    expect(head('Scheduled').getAttribute('data-kind')).toBeNull();
  });

  it(`gives the rows of the task window's left list no state icon, only its bands`, () => {
    const t = task({ turn: 'needs_you', group: 'asked', waitingOn: { who: 'lara', kind: 'go' } });
    render(<TaskWindowList board={board(t)} now={now} tab="mine" current={undefined} onOpen={noop} onBack={noop} />);
    expect(screen.getByText('Rescue Acme').closest('button')!.querySelector('svg')).toBeNull();
    expect(document.querySelector('svg[data-kind="you"]')).not.toBeNull();
  });
});

describe('the window opened from a mission', () => {
  it('names the mission, goes back to it with ‹, and forgets it once the window closes', () => {
    const calls: string[] = [];
    setTaskOrigin({ name: 'EML Code', keys: new Set(['main/acme']), back: () => calls.push('mission') });
    const t = task();
    const { unmount } = render(<TaskWindowList board={board(t)} now={now} tab="mine" current={t} onOpen={noop} onBack={() => calls.push('close')} />);
    expect(screen.getByRole('heading', { name: 'EML Code' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to EML Code' }));
    expect(calls).toEqual(['close', 'mission']);
    unmount();
    render(<TaskWindowList board={board(t)} now={now} tab="mine" current={t} onOpen={noop} onBack={noop} />);
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeTruthy();
  });
  it(`lists only the mission's tasks, everyone's and its sub-missions', with no tabs`, () => {
    // The viewer filters Tasks to their own; a mission shows everyone's.
    setTaskFilter({ ...DEFAULT_TASK_FILTER, people: ['lara'] });
    setTaskOrigin({ name: 'Acme', keys: new Set(['main/acme', 'main/acme-web']), back: noop });
    const own = task();
    const other = task({ id: 'o', displayTitle: 'Other owner', owner: 'kim' });
    const sub = task({ id: 's', project: 'acme-web', displayTitle: 'Sub-mission task' });
    const outside = task({ id: 'x', project: 'beta', displayTitle: 'Beta task' });
    render(<TaskWindowList board={board(own, other, sub, outside)} now={now} tab="mine" current={own} onOpen={noop} onBack={noop} />);
    const list = within(screen.getByRole('region', { name: 'Acme' }));
    expect(list.getByText('Rescue Acme')).toBeTruthy();
    expect(list.getByText('Other owner')).toBeTruthy();
    expect(list.getByText('Sub-mission task')).toBeTruthy();
    expect(list.queryByText('Beta task')).toBeNull();
    expect(list.queryByRole('tab')).toBeNull();
  });
});
