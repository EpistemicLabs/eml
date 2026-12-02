// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { Board, BoardTask, InboxItem } from '@/lib/task-board';
import type { WorkingRow } from '@/lib/working-now';

const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const task = (id: string, spaceId = 'main'): BoardTask => ({
  id, spaceId, spaceName: spaceId, project: null, title: id, status: 'active', parentId: null, updatedAt: ago(1),
  turn: 'needs_you', coverage: { ok: true, how: 'working' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, owner: 'dominik',
});
const item = (key: string, patch: Partial<InboxItem>): InboxItem => ({ key, kind: 'question', space: 'main', title: key, text: '', since: ago(1), taskId: key, ...patch });

type Open = { taskId: string; ask?: string } | null;
const fx = vi.hoisted(() => ({
  board: null as Board | null, open: null as Open, opened: [] as string[], unread: [] as Array<{ id: string; summary: string; spaceId: string }>,
  unreadOpen: false, unreadToggled: 0, unreadOpened: [] as string[], markedAll: 0,
  working: [] as WorkingRow[], runningOpen: true, runningToggled: 0, workingOpened: [] as string[],
}));
const board = (inbox: InboxItem[]): Board => ({
  at: ago(0), viewer: 'dominik', spaces: [{ id: 'main', name: 'Main', agents: ['nova'] }, { id: 'team', name: 'Team', agents: ['atlas'] }],
  projects: [], tasks: inbox.filter((i) => i.taskId).map((i) => task(i.taskId!, i.space)), closed: [], inbox,
  snoozed: [item('parked', { until: 'open' })], events: [], counts: { needsYou: 0, inbox: inbox.length },
});
const ITEMS = [
  item('cart', { kind: 'review', title: 'abandoned-cart-emails', text: 'Review: three reminder mails built.', since: ago(1), due: '2026-12-03' }),
  item('tent', { kind: 'question', title: 'torn-tent', text: 'Refund €340, or send a new tent?', since: ago(2), space: 'team' }),
  item('feed', { kind: 'stopped', title: 'sync-stock', text: 'Stopped while fetching stock: API timeout.', since: ago(3) }),
  item('step', { kind: 'stalled', title: 'guest-checkout', text: 'Step "Run the test" quiet since Mon.', since: ago(30) }),
  item('budget', { kind: 'do', title: 'shift-budget', text: 'Confirm the new split.', since: ago(40) }),
];

// The board is tested on its own (TaskBoard.test): here it holds what is open, closes it on every pick of the view as
// the real one does, and draws the Inbox it is given.
vi.mock('@/components/task-board/TaskBoard', async () => {
  const React = await import('react');
  const { useTaskView } = await import('@/stores/useTaskViewStore');
  return {
    TaskBoard: ({ renderInbox }: { renderInbox: (api: object) => React.ReactNode }) => {
      const [open, setOpen] = React.useState<Open>(fx.open);
      const { picks } = useTaskView();
      const seen = React.useRef(picks);
      React.useEffect(() => { if (picks !== seen.current) { seen.current = picks; setOpen(null); } }, [picks]);
      return (
        <div data-testid="board">{renderInbox({
          board: fx.board!, now: NOW, movedId: null, openTask: () => {}, openId: open?.taskId ?? null, openAsk: open?.ask ?? null, openSessionId: null,
          panel: open ? <div><span data-testid="panel">{open.taskId}</span><button type="button" aria-label="Close" onClick={() => setOpen(null)}>×</button></div> : null, closeTask: () => setOpen(null),
          openItem: (i: InboxItem) => { fx.opened.push(i.key); setOpen({ taskId: i.taskId!, ask: i.waitId ?? i.key }); },
          unread: { sessions: fx.unread, spaces: [], open: fx.unreadOpen, onToggle: () => { fx.unreadToggled++; }, onOpen: (s: { id: string }) => { fx.unreadOpened.push(s.id); }, onMarkAllRead: () => { fx.markedAll++; } },
          working: fx.working, openWorking: (r: WorkingRow) => { fx.workingOpened.push(r.key); }, currentWorking: null,
          runningOpen: fx.runningOpen, onToggleRunning: () => { fx.runningToggled++; },
        })}</div>
      );
    },
  };
});

import { setTaskView } from '@/stores/useTaskViewStore';
import { DEFAULT_TASK_FILTER, setTaskFilter, useTaskFilter } from '@/stores/useTaskFilterStore';

import { resetInboxPicksForTests, V2InboxPage } from './V2InboxPage';

beforeEach(() => {
  fx.board = board(ITEMS); fx.open = null; fx.opened = []; fx.unread = []; fx.unreadOpen = false; fx.unreadToggled = 0; fx.unreadOpened = []; fx.markedAll = 0;
  fx.working = []; fx.runningOpen = true; fx.runningToggled = 0; fx.workingOpened = [];
  localStorage.clear(); resetInboxPicksForTests(); setTaskFilter(DEFAULT_TASK_FILTER); setTaskView('inbox');
});
afterEach(() => cleanup());

/** What the Tasks page reads as its space filter. */
function TasksFilter() { return <output data-testid="tasks-filter">{useTaskFilter().spaceId ?? 'all'}</output>; }
const list = () => screen.getByRole('navigation', { name: 'Inbox list' });
const rowOf = (title: string) => within(list()).getByText(title).closest('button')!;

describe('the Inbox window', () => {
  it('has no page header: the list column\'s header holds "Inbox" and the space filter, all spaces by default', () => {
    render(<V2InboxPage />);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Inbox']);
    expect(within(list()).getByRole('button', { name: 'Space: All spaces' })).toBeTruthy();
  });

  it('shows one row per item: the kind word, title, time and the ask on one line; no due, day headings, FYI or Parked', () => {
    render(<V2InboxPage />);
    const rows = within(list()).getAllByRole('button').filter((b) => b.hasAttribute('aria-current'));
    expect(rows.map((r) => r.querySelector('span > span')?.textContent)).toEqual(['review', 'question', 'stopped', 'step stalled', 'Your move']);
    const cart = rowOf('Abandoned cart emails');
    expect(cart.textContent).toContain('three reminder mails built.');
    expect(cart.textContent).not.toContain('Review:');
    expect(cart.querySelector('time')).toBeTruthy();
    expect(screen.queryByText(/Dec 3|due/i)).toBeNull();
    expect(screen.queryByText(/^(Today|Yesterday)$/)).toBeNull();
    expect(screen.queryByText(/FYI|Parked/)).toBeNull();
  });

  it('opens the newest item on its own and marks it; a click opens another', () => {
    render(<V2InboxPage />);
    expect(fx.opened).toEqual(['cart']);
    expect(screen.getByTestId('panel').textContent).toBe('cart');
    expect(rowOf('Abandoned cart emails').getAttribute('aria-current')).toBe('true');
    fireEvent.click(rowOf('Sync stock'));
    expect(screen.getByTestId('panel').textContent).toBe('feed');
    expect(rowOf('Sync stock').getAttribute('aria-current')).toBe('true');
    expect(rowOf('Abandoned cart emails').getAttribute('aria-current')).toBe('false');
  });

  it('leaves the middle column empty after ×, and opens the newest again on the next pick of the Inbox', () => {
    render(<V2InboxPage />);
    fx.opened = [];
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('panel')).toBeNull();
    expect(screen.getByRole('region', { name: 'Nothing open' })).toBeTruthy();
    expect(fx.opened).toEqual([]);
    act(() => setTaskView('inbox'));
    expect(fx.opened).toEqual(['cart']);
    expect(screen.getByTestId('panel').textContent).toBe('cart');
  });

  it('a pick of the Inbox opens the newest item even while another is open', () => {
    render(<V2InboxPage />);
    fireEvent.click(rowOf('Sync stock'));
    act(() => setTaskView('inbox'));
    expect(screen.getByTestId('panel').textContent).toBe('cart');
  });

  it('coming back without a pick keeps what was open', () => {
    render(<V2InboxPage />);
    cleanup();
    fx.opened = [];
    fx.open = { taskId: 'feed', ask: 'feed' };
    render(<V2InboxPage />);
    expect(fx.opened).toEqual([]);
    expect(screen.getByTestId('panel').textContent).toBe('feed');
  });

  it('filters by the space shared with the Tasks page, and opens that space\'s newest item', () => {
    render(<><V2InboxPage /><TasksFilter /></>);
    fireEvent.click(within(list()).getByRole('button', { name: 'Space: All spaces' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Team' }));
    expect(screen.getByTestId('tasks-filter').textContent).toBe('team');
    expect(within(list()).getByRole('button', { name: 'Space: Team' })).toBeTruthy();
    expect(within(list()).getAllByRole('button').filter((b) => b.hasAttribute('aria-current')).map((b) => b.textContent)).toEqual([expect.stringContaining('Torn tent')]);
    expect(screen.getByTestId('panel').textContent).toBe('tent');
  });

  it('with nothing waiting: "Nothing needs you", an empty middle column, Unread open as the board says', () => {
    fx.board = board([]);
    fx.unread = [{ id: 's1', summary: 'Session one', spaceId: 'main' }];
    fx.unreadOpen = true;
    render(<V2InboxPage />);
    expect(within(list()).getByText('Nothing needs you')).toBeTruthy();
    expect(within(list()).getByText('1 session answered since you last looked.')).toBeTruthy();
    expect(screen.queryByTestId('panel')).toBeNull();
    expect(screen.getByRole('region', { name: 'Nothing open' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Session one/ })).toBeTruthy();
  });
});

describe('Unread answers', () => {
  it('is a fold at the end of the list: toggles, opens a row and marks all read', () => {
    fx.unread = [{ id: 's1', summary: 'Session one', spaceId: 'main' }, { id: 's2', summary: 'Session two', spaceId: 'team' }];
    const { rerender } = render(<V2InboxPage />);
    const fold = screen.getByRole('button', { name: /Unread answers/ });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(fold.textContent).toContain('2');
    expect(screen.queryByRole('button', { name: /Session one/ })).toBeNull();
    fireEvent.click(fold);
    expect(fx.unreadToggled).toBe(1);
    fx.unreadOpen = true;
    rerender(<V2InboxPage />);
    fireEvent.click(screen.getByRole('button', { name: /Session two/ }));
    expect(fx.unreadOpened).toEqual(['s2']);
    fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
    expect(fx.markedAll).toBe(1);
    const buttons = within(list()).getAllByRole('button');
    expect(buttons.indexOf(screen.getByRole('button', { name: /Unread answers/ }))).toBeGreaterThan(buttons.indexOf(rowOf('Shift budget')));
  });
});

describe('Running', () => {
  const run = (patch: Partial<WorkingRow>): WorkingRow => ({ key: 'r', sessionId: 's', task: undefined, letter: 'N', agent: 'Nova', name: 'Guest checkout test', where: 'Main', kind: 'desk', since: null, step: null, waiting: null, command: null, ...patch });

  it('is pinned under the list, headed "Running" without a dot, with who, how long and the status or command line', () => {
    fx.working = [
      run({ key: 'a', since: ago(0.5), step: 'Day 9 of 14' }),
      run({ key: 'b', name: 'Release notes', kind: 'member', member: 'Lasse', since: ago(2) }),
      run({ key: 'c', name: 'Re-index feed', agent: 'Otto', command: { label: 'Waiting for a command', description: 'pnpm build', since: ago(0.25) } }),
    ];
    render(<V2InboxPage />);
    const box = screen.getByRole('complementary', { name: 'Running' });
    expect(list().contains(box)).toBe(true);
    expect(box.closest('.overflow-y-auto')).toBeNull();
    expect(within(box).getByRole('heading', { name: 'Running' })).toBeTruthy();
    expect(within(box).getByText('2 working · 1 waiting for a command')).toBeTruthy();
    const rows = within(box).getAllByRole('button').filter((b) => b.hasAttribute('aria-current'));
    expect(rows[0].textContent).toContain('Nova');
    expect(rows[0].textContent).toContain('30 min');
    expect(rows[0].textContent).toContain('Now: Day 9 of 14');
    expect(rows[1].textContent).toContain("on Lasse's cockpit");
    expect(rows[1].textContent).toContain('No status line yet');
    expect(rows[2].textContent).toContain('Waiting for a command · pnpm build · 15 min');
    fireEvent.click(rows[1]);
    expect(fx.workingOpened).toEqual(['b']);
  });

  it('says when no agent works, and can be hidden', () => {
    const { rerender } = render(<V2InboxPage />);
    const box = screen.getByRole('complementary', { name: 'Running' });
    expect(within(box).getByText('No agent is working')).toBeTruthy();
    fireEvent.click(within(box).getByRole('button', { name: 'Hide running' }));
    expect(fx.runningToggled).toBe(1);
    fx.runningOpen = false;
    rerender(<V2InboxPage />);
    expect(screen.queryByText('No agent is working')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show running' })).toBeTruthy();
  });
});
