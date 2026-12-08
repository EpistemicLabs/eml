// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

import type { Board, BoardTask } from '@/lib/task-board';

const live = vi.hoisted(() => ({ sessions: [] as unknown[], seen: [] as string[][] }));
vi.mock('@/components/sidebar/useAllSessions', () => ({ useAllSessions: () => ({ sessions: live.sessions, queued: [], refresh: () => {} }) }));
vi.mock('@/components/ui/session-chat', () => ({ SessionChat: ({ sessionId, composer }: { sessionId: string; composer?: React.ReactNode }) => <div data-testid="session-chat">{sessionId}{composer}</div> }));
vi.mock('@/stores/useTurnStateStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTurnStore: () => ({ turns: { s1: { state: 'done', since: 'x' } }, seen: {} }),
  markSeen: (ids: string[]) => { live.seen.push(ids); },
}));
vi.mock('@/lib/queries', () => ({ useEngram: () => ({ data: undefined }) }));

import { resetTaskBoardPage, setDonePanel } from '@/stores/useTaskBoardPageStore';
import { resetInboxSeen } from '@/stores/useInboxSeenStore';
import { setTaskView } from '@/stores/useTaskViewStore';
import { DEFAULT_TASK_FILTER, getTaskFilter, setTaskFilter } from '@/stores/useTaskFilterStore';
import { PageNav } from '@/components/sidebar/nav/SidebarNav';
import { TasksPageHeader } from './TasksPageHeader';
import { useCockpitShortcuts } from '@/components/top-bar/useCockpitShortcuts';

import { TaskBoard } from './TaskBoard';
import { NewTaskWindow } from '@/components/new-task/NewTaskWindow';

const NOW = new Date();
const DAY = 24 * 60 * 60_000;
const iso = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
const task = (patch: Partial<BoardTask>): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'task', status: 'active', parentId: null, updatedAt: iso(30),
  turn: 'needs_you', group: 'own', coverage: { ok: false, group: 'mine' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, owner: 'lara', ...patch,
});
const board = (): Board => ({
  at: NOW.toISOString(), viewer: 'lara',
  spaces: [{ id: 'main', name: 'Main', agents: ['atlas'] }, { id: 'ebisu', name: 'Ebisu', agents: [] }],
  projects: [{ spaceId: 'main', id: 'acme', name: 'Acme', goal: null }],
  tasks: [
    task({ id: 'asked', title: 'acme-cancellation-rescue', group: 'asked', agent: 'atlas', mode: 'autonomous', goal: 'Acme stays', waitingOn: { who: 'lara', kind: 'question', why: 'One last check on Thursday?', since: iso(5) } }),
    task({ id: 'mine', title: 'demo-meeting-prep' }),
    task({ id: 'running', title: 'kit-v4-rollout', turn: 'agent_working', group: undefined, agent: 'atlas', mode: 'autonomous', working: true }),
    task({ id: 'theirs', title: 'dominik-release-notes', owner: 'dominik' }),
    task({ id: 'ebisu', title: 'ebisu-onboarding', spaceId: 'ebisu', spaceName: 'Ebisu', project: null }),
  ],
  inbox: [{ key: 'task:asked@x', kind: 'question', space: 'main', title: 'acme-cancellation-rescue', text: 'One last check on Thursday?', since: iso(5), taskId: 'asked' }],
  snoozed: [], events: [], counts: { needsYou: 2, inbox: 1 },
});

let posts: Array<{ url: string; body: Record<string, unknown> }>;
beforeEach(() => {
  // A toast without an Undo stays for --duration-toast, which jsdom does not set.
  document.documentElement.style.setProperty('--duration-toast', '5s');
  posts = [];
  live.sessions = [];
  live.seen = [];
  setTaskView('mine');
  resetTaskBoardPage();
  setTaskFilter(DEFAULT_TASK_FILTER);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/v1/tasks/board') return new Response(JSON.stringify(board()), { status: 200 });
    if (init?.method === 'POST') {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      if (url.includes('/undo')) return new Response(JSON.stringify({ state: 'undone' }), { status: 200 });
      return new Response(JSON.stringify({ opId: 'op-1', state: 'pending', undoUntil: new Date(Date.now() + 8000).toISOString(), carriedQuestion: url.includes('/asked/') ? 'One last check on Thursday?' : undefined }), { status: 202 });
    }
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.documentElement.style.removeProperty('--duration-toast'); });

// The board with the sidebar's pages, the Tasks header and the app's shortcuts, as the cockpit mounts them.
function WithBar() {
  useCockpitShortcuts(() => {});
  return <><PageNav /><TasksPageHeader /><TaskBoard /><NewTaskWindow /></>;
}
/** The open task: on a wide screen the window's task and chat, beside the tab's list. */
const opened = () => waitFor(() => {
  const el = document.querySelector<HTMLElement>('section[aria-labelledby="task-board-title"]');
  if (!el) throw new Error('no task open');
  return el;
});
const isClosed = () => expect(document.querySelector('section[aria-labelledby="task-board-title"]')).toBeNull();
const mount = () => render(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><WithBar /></QueryClientProvider></MemoryRouter>);

describe('the task board', () => {
  it('sorts the cards into Waiting · Running · Scheduled · Open · Parked; Show done slides Done in as a panel', async () => {
    mount();
    const waiting = await screen.findByRole('region', { name: 'Waiting' });
    expect(within(waiting).getByText('Acme cancellation rescue')).toBeTruthy();
    // The question is the viewer's: the Waiting line says so, in green.
    expect(within(waiting).getByText('Question').className).toContain('text-you-ink');
    expect(within(screen.getByRole('region', { name: 'Running' })).getByText('Kit v4 rollout')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Open' })).getByText('Demo meeting prep')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Scheduled' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Parked' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Done' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show done' }));
    // No sixth column: a panel from the right, Escape or × closes it.
    const done = await screen.findByRole('dialog', { name: 'Done in the last 7 days' });
    expect(screen.queryByRole('region', { name: 'Done' })).toBeNull();
    expect(within(done).getByText('Nothing done in the last 7 days.')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Done in the last 7 days' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Show done' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Done in the last 7 days' })).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Done in the last 7 days' })).toBeNull());
  });

  it('shows the loading task column on the first load; Try again after the slow duration fetches the board again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // jsdom has no stylesheet: the token's value is set here.
    document.documentElement.style.setProperty('--duration-loading-slow', '10000ms');
    const fetch = vi.fn((_url: string) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetch);
    const boardFetches = () => fetch.mock.calls.filter(([url]) => url === '/api/v1/tasks/board').length;
    try {
      mount();
      expect((await screen.findByRole('status')).textContent).toBe('Loading the task…');
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      await act(async () => { vi.advanceTimersByTime(10_000); });
      const before = boardFetches();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(boardFetches()).toBe(before + 1));
      expect(screen.getByRole('status').textContent).toBe('Loading the task…');
    } finally {
      vi.useRealTimers();
      document.documentElement.style.removeProperty('--duration-loading-slow');
    }
  });

  it('shows the green edge of what waits on the viewer in Team only, not in Mine', async () => {
    mount();
    const edge = async () => within(await screen.findByRole('region', { name: 'Waiting' })).getByText('Acme cancellation rescue').closest('button')!.querySelector('[data-you-edge]');
    expect(await edge()).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Team' }));
    await waitFor(async () => expect(await edge()).not.toBeNull());
  });

  it('follows the tab picked in the header, with 1 / 2 / 3 or G then K / I; V switches Board and List; the Inbox row shows its count', async () => {
    mount();
    await screen.findByRole('region', { name: 'Waiting' });
    expect((await screen.findByRole('button', { name: /^Inbox/ })).textContent).toContain('1');
    fireEvent.click(screen.getByRole('tab', { name: 'Routines' }));
    expect(await screen.findByText('No routines.')).toBeTruthy();
    const filterLayout = getTaskFilter().layout;
    fireEvent.keyDown(document, { key: 'v' });
    expect(getTaskFilter().layout).toBe(filterLayout);
    fireEvent.keyDown(document, { key: '2' });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Team' }).getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(document, { key: 'v' });
    expect(getTaskFilter().layout).not.toBe(filterLayout);
    fireEvent.keyDown(document, { key: 'v' });
    expect(getTaskFilter().layout).toBe(filterLayout);
    fireEvent.keyDown(document, { key: '1' });
    expect(await screen.findByRole('region', { name: 'Waiting' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Mine' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(document, { key: 'g' });
    fireEvent.keyDown(document, { key: 'i' });
    const list = await screen.findByRole('navigation', { name: 'Inbox list' });
    expect(within(list).getByText('One last check on Thursday?')).toBeTruthy();
    fireEvent.keyDown(document, { key: '3' });
    expect(screen.getByRole('navigation', { name: 'Inbox list' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'g' });
    fireEvent.keyDown(document, { key: 'k' });
    expect(await screen.findByRole('region', { name: 'Waiting' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Mine' }).getAttribute('aria-selected')).toBe('true');
  });

  it('Mine holds the viewer\'s tasks, Team everyone\'s; Space and people narrow every column, and the picks stay', async () => {
    mount();
    const open = () => screen.getByRole('region', { name: 'Open' });
    await screen.findByRole('region', { name: 'Open' });
    expect(within(open()).queryByText('Dominik release notes')).toBeNull();
    expect(screen.queryByRole('button', { name: /^People/ })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Team' }));
    expect(within(open()).getByText('Dominik release notes')).toBeTruthy();
    // People: only what involves Dominik.
    fireEvent.click(screen.getByRole('button', { name: 'People: Everyone' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Dominik' }));
    expect(within(open()).getByText('Dominik release notes')).toBeTruthy();
    expect(within(open()).queryByText('Demo meeting prep')).toBeNull();
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Everyone' }));
    // Space: only Ebisu.
    fireEvent.click(screen.getByRole('button', { name: 'Space: All spaces' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Ebisu' }));
    expect(within(open()).getByText('Ebisu onboarding')).toBeTruthy();
    expect(within(open()).queryByText('Demo meeting prep')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Running' })).queryByText('Kit v4 rollout')).toBeNull();
    // Away to the Inbox and back: the space is still picked, on Mine too. The Inbox shares it: Ebisu asks nothing.
    fireEvent.click(screen.getByRole('button', { name: /^Inbox/ }));
    const list = await screen.findByRole('navigation', { name: 'Inbox list' });
    expect(within(list).getByText('Nothing waits for you')).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'Space: Ebisu' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Tasks/ }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Mine' }));
    expect(within(await screen.findByRole('region', { name: 'Open' })).getByText('Ebisu onboarding')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Space: Ebisu' })).toBeTruthy();
  });

  it('shows All spaces when the remembered space is gone', async () => {
    setTaskFilter({ spaceId: 'gone' });
    mount();
    expect(within(await screen.findByRole('region', { name: 'Waiting' })).getByText('Acme cancellation rescue')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Space: All spaces' })).toBeTruthy();
  });

  it('shows the board as a list, one line per task, grouped by state', async () => {
    mount();
    await screen.findByRole('region', { name: 'Waiting' });
    // One button that shows only the other view.
    expect(screen.queryByRole('button', { name: 'Show as board' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show as list' }));
    const waiting = await screen.findByRole('region', { name: 'Waiting' });
    const row = within(waiting).getByText('Acme cancellation rescue').closest('button')!;
    expect(row.textContent).toContain('Question');
    expect(screen.queryByRole('button', { name: 'Show as list' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show as board' })).toBeTruthy();
  });

  it('opens a card as a window: the tab\'s list, the task and its chat, no page header; Escape closes it', async () => {
    mount();
    fireEvent.click(await screen.findByText('Acme cancellation rescue'));
    const panel = await opened();
    await waitFor(() => expect(document.activeElement?.id).toBe('task-board-title'));
    // No page header: the tabs sit in the head of the window's list column.
    const list = screen.getByRole('region', { name: 'Mine' });
    expect(within(list).getByRole('tab', { name: 'Mine' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getAllByRole('tablist', { name: 'Tasks view' })).toHaveLength(1);
    expect(within(list).getByText('Acme cancellation rescue').closest('button')?.getAttribute('aria-current')).toBe('true');
    // No glyph before a row: the state's glyph sits only on the grey section band.
    for (const r of list.querySelectorAll('button[data-task]')) expect(r.querySelector('svg')).toBeNull();
    // The question is the red activity box; with no session on it in this fixture, the panel says how to answer.
    expect(within(within(panel).getByRole('region', { name: 'Activity' })).getByText('Waiting for your answer')).toBeTruthy();
    expect(within(panel).getByRole('textbox', { name: 'Answer Atlas…' })).toBeTruthy();
    // The task's header: its mission; the chat's: who it is with.
    expect(within(panel).getByRole('navigation', { name: 'Mission' }).textContent).toContain('Acme');
    fireEvent.click(within(list).getByText('Demo meeting prep'));
    expect(await screen.findByRole('heading', { name: 'Demo meeting prep' })).toBeTruthy();
    // The Tasks page's 1 / 2 / 3 and V rest while a task window is open.
    const layout = getTaskFilter().layout;
    fireEvent.keyDown(document, { key: '2' });
    fireEvent.keyDown(document, { key: 'v' });
    expect(within(list).getByRole('tab', { name: 'Mine' }).getAttribute('aria-selected')).toBe('true');
    expect(getTaskFilter().layout).toBe(layout);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(isClosed);
    expect(screen.getByRole('tablist', { name: 'Tasks view' })).toBeTruthy();
  });

  it('switches the window\'s list with its tabs and keeps the task open; a tab in the page header closes it', async () => {
    mount();
    fireEvent.click(await screen.findByText('Acme cancellation rescue'));
    await opened();
    fireEvent.click(within(screen.getByRole('region', { name: 'Mine' })).getByRole('tab', { name: 'Team' }));
    const team = await screen.findByRole('region', { name: 'Team' });
    expect(within(team).getByRole('tab', { name: 'Team' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Acme cancellation rescue' })).toBeTruthy();
    fireEvent.click(within(team).getByRole('tab', { name: 'Routines' }));
    await screen.findByRole('region', { name: 'Routines' });
    expect(screen.getByRole('heading', { name: 'Acme cancellation rescue' })).toBeTruthy();
    // Only ‹ goes back; then the page header's tabs are picks again and close what is open.
    fireEvent.click(screen.getByRole('button', { name: 'Back to Routines' }));
    await waitFor(isClosed);
    fireEvent.click(screen.getByRole('tab', { name: 'Mine' }));
    fireEvent.click(await screen.findByText('Acme cancellation rescue'));
    await opened();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(isClosed);
  });

  it('closes with the chat header\'s × and with ‹ back to the tab', async () => {
    mount();
    fireEvent.click(await screen.findByText('Acme cancellation rescue'));
    const panel = await opened();
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    await waitFor(isClosed);
    fireEvent.click(await screen.findByText('Acme cancellation rescue'));
    await opened();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Mine' }));
    await waitFor(isClosed);
  });

  it('hands over with the open question carried, and offers Undo', async () => {
    mount();
    fireEvent.click(await screen.findByText('Acme cancellation rescue'));
    const sheet = await opened();
    fireEvent.click(within(sheet).getByRole('button', { name: 'More task actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Autonomous…' }));
    // The New task window opens on the task, Autonomous, with the open question named.
    const dialog = await screen.findByText(/asked you something that is still open/);
    expect(dialog).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Start task' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Switch to autonomous' }));
    await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/tasks/asked/mode'));
    expect(posts[0].body).toMatchObject({ spaceId: 'main', mode: 'autonomous', agent: 'atlas', checkpoint: 'after' });
    const status = await waitFor(() => screen.getAllByRole('status').find((s) => s.textContent?.includes('The open question went with it.'))!);
    await act(async () => { fireEvent.click(within(status).getByRole('button', { name: 'Undo' })); });
    await waitFor(() => expect(posts.at(-1)?.url).toBe('/api/v1/commands/op-1/undo'));
  });

  it('handing over a task without a goal asks for it first and sends it along', async () => {
    mount();
    fireEvent.click(await screen.findByText('Demo meeting prep'));
    fireEvent.click(within(await opened()).getByRole('button', { name: 'More task actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Autonomous…' }));
    const go = await screen.findByRole('button', { name: 'Switch to autonomous' });
    expect((go as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Done when' }), { target: { value: 'The deck is ready.' } });
    fireEvent.click(go);
    await waitFor(() => expect(posts[0]?.body).toMatchObject({ mode: 'autonomous', agent: 'atlas', goal: 'The deck is ready.' }));
  });

  it('schedules an agent once (a wake-up), or as a routine (a repeating time); how a run goes on is the model\'s, not asked', async () => {
    const withGoal = (): Board => ({ ...board(), tasks: board().tasks.map((t) => (t.id === 'mine' ? { ...t, goal: 'The meeting deck is ready' } : t)) });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify(withGoal()), { status: 200 });
      if (init?.method === 'POST') posts.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ opId: 'op-1', state: 'pending', undoUntil: new Date(Date.now() + 8000).toISOString() }), { status: 202 });
    }));
    mount();
    fireEvent.click(await screen.findByText('Demo meeting prep'));
    const sheet = await opened();
    const schedule = async (pick: string) => {
      fireEvent.click(within((await opened())).getByRole('button', { name: 'More task actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Autonomous…' }));
      const when = await screen.findByRole('combobox', { name: 'When' }) as HTMLSelectElement;
      expect(when.value).toBe('now');
      // "Until the goal is reached" is the same as Now: not offered.
      expect(within(when).queryByRole('option', { name: 'Until the goal is reached' })).toBeNull();
      fireEvent.change(when, { target: { value: pick } });
    };
    expect(sheet).toBeTruthy();
    await schedule('tomorrow');
    // A wake-up: no "Each run" (that is for a repeating time only).
    expect(screen.queryByRole('combobox', { name: 'Each run' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Schedule for Atlas' }));
    await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/tasks/mine/mode'));
    expect(Object.keys((posts[0].body as { schedule: Record<string, unknown> }).schedule).sort()).toEqual(['at', 'timeZone']);
    expect((posts[0].body as { schedule: { at: string } }).schedule.at).toMatch(/T09:00$/);

    // a routine: Repeat… adds a repeating time, no goal
    await schedule('weekdays');
    expect((screen.getByRole('combobox', { name: 'Each run' }) as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('starts fresh');
    fireEvent.click(screen.getByRole('button', { name: 'Schedule for Atlas' }));
    await waitFor(() => expect((posts[1]?.body as { schedule?: unknown } | undefined)?.schedule).toEqual({ cron: '0 9 * * 1-5', timeZone: expect.any(String) }));
  });

  it('keeps a stale working card in Running, with no group headings', async () => {
    const withStale = (): Board => ({ ...board(), tasks: [...board().tasks, task({ id: 'quiet', title: 'help-center-migration', turn: 'agent_working', group: 'stale', agent: 'atlas', mode: 'autonomous' })] });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/v1/tasks/board' ? new Response(JSON.stringify(withStale()), { status: 200 }) : new Response('{}', { status: 404 }))));
    mount();
    const column = await screen.findByRole('region', { name: 'Running' });
    expect(within(column).getByText('Kit v4 rollout')).toBeTruthy();
    expect(within(column).getByText('Help center migration')).toBeTruthy();
    expect(column.textContent).not.toContain('Stale: no activity');
  });

  describe('take over', () => {
    const withOwn = (more: Partial<BoardTask> = {}): Board => ({
      ...board(),
      tasks: board().tasks.map((t) => (t.id === 'running' ? { ...t, checkpoint: 'after', goal: 'Rolled out', sessionIds: ['s1'], ownSession: { sessionId: 's1', continues: true }, ...more } : t)),
    });
    const serve = (answer: (url: string, body: Record<string, unknown>) => Response, more: Partial<BoardTask> = {}) => vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify(withOwn(more)), { status: 200 });
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posts.push({ url, body });
        return answer(url, body);
      }
      return new Response('{}', { status: 404 });
    }));
    const pending = (more: Record<string, unknown> = {}) => new Response(JSON.stringify({ opId: 'op-1', state: 'applied', undoUntil: new Date(Date.now() + 8000).toISOString(), ...more }), { status: 202 });

    it('from the dialog, opens the task\'s own session in the chosen desk, and Undo closes that pane', async () => {
      const { getDesks } = await import('@/stores/usePaneStore');
      // waiting for its next step (not in a turn): the ⋯ menu has Autonomous…, whose dialog has the With you tab
      serve((url) => (url.includes('/undo') ? new Response(JSON.stringify({ state: 'undone' }), { status: 200 }) : pending({ sessionId: 's1' })), { turn: 'needs_you', group: 'own', working: false })
      mount();
      fireEvent.click(await screen.findByText('Kit v4 rollout'));
      fireEvent.click(within(await opened()).getByRole('button', { name: 'More task actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Autonomous…' }));
      fireEvent.click(await screen.findByRole('radio', { name: 'With you' }));
      fireEvent.click(screen.getByRole('button', { name: 'Switch to with you' }));
      await waitFor(() => expect(posts[0]?.body).toMatchObject({ mode: 'with_you' }));
      const panes = () => getDesks().flatMap((d) => d.panes).filter((p) => p.sessionId === 's1');
      await waitFor(() => expect(panes()).toHaveLength(1));
      expect(panes()[0].paneView).toBe('chat');
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(panes()).toHaveLength(0));
    });
  });

  it('switches a task to autonomous with its own agent chosen', async () => {
    const released = (): Board => ({
      ...board(),
      spaces: [{ id: 'main', name: 'Main', agents: ['motti', 'atlas'] }, { id: 'ebisu', name: 'Ebisu', agents: [] }],
      tasks: board().tasks.map((t) => (t.id === 'mine' ? { ...t, agent: 'atlas', goal: 'Deck ready' } : t)),
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify(released()), { status: 200 });
      if (init?.method === 'POST') posts.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ opId: 'op-1', state: 'pending', undoUntil: new Date(Date.now() + 8000).toISOString() }), { status: 202 });
    }));
    mount();
    fireEvent.click(await screen.findByText('Demo meeting prep'));
    const sheet = await opened();
    fireEvent.click(within(sheet).getByRole('button', { name: 'More task actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Autonomous…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Switch to autonomous' }));
    await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/tasks/mine/mode'));
    expect(posts[0].body).toMatchObject({ mode: 'autonomous', agent: 'atlas' });
  });

  it('shows a put-off stalled step under Tasks › Parked with when it comes back; opened there, it offers Bring back', async () => {
    const snoozed = [
      { key: 'stall:mine@x', kind: 'stalled', space: 'main', title: 'demo-meeting-prep', text: 'Step demo-meeting-prep stalled', since: iso(5), taskId: 'mine', until: 'open' },
      { key: 'stall:theirs@y', kind: 'stalled', space: 'main', title: 'dominik-release-notes', text: 'Step stalled', since: iso(5), taskId: 'theirs', until: iso(-600) },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify({ ...board(), snoozed }), { status: 200 });
      if (init?.method === 'POST') { posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : {} }); return new Response('{}', { status: 200 }); }
      return new Response('{}', { status: 404 });
    }));
    setTaskView('team');
    mount();
    const parked = await screen.findByRole('region', { name: 'Parked' });
    expect(within(parked).getByText('Demo meeting prep')).toBeTruthy();
    expect(within(parked).getByText('no date')).toBeTruthy();
    expect(within(parked).getByText(/^back /)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Open' })).queryByText('Demo meeting prep')).toBeNull();
    fireEvent.click(within(parked).getByText('Demo meeting prep'));
    fireEvent.click(await screen.findByRole('button', { name: 'Bring back' }));
    await waitFor(() => expect(posts[0]?.body).toMatchObject({ key: 'stall:mine@x', until: 'now' }));
  });

  it('lists a stopped agent in the Inbox as a kind of its own, counted and opened like a question', async () => {
    const stopped = { key: 'task:running@x', kind: 'stopped' as const, space: 'main', title: 'kit-v4-rollout', text: 'No activity for 1 h', since: iso(3), taskId: 'running' };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify({ ...board(), inbox: [...board().inbox, stopped], counts: { needsYou: 3, inbox: 2 } }), { status: 200 });
      return new Response('{}', { status: 404 });
    }));
    setTaskView('inbox');
    mount();
    const row = (await screen.findByText('Look at why the agent stopped')).closest('button')!;
    expect(row.textContent).toContain('!');
    expect(screen.getByRole('button', { name: /^Inbox/ }).textContent).toContain('2');
    fireEvent.click(row);
    // Beside the list, as a question opens.
    await waitFor(() => expect(document.getElementById('task-board-title')?.textContent).toContain('Kit v4 rollout'));
  });

  it('shows an Inbox item of a kind this build does not know as a question: it is the viewer\'s turn either way', async () => {
    const newer = { key: 'task:running@x', kind: 'handover', space: 'main', title: 'kit-v4-rollout', text: 'Take over the rollout', since: iso(3), taskId: 'running' };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify({ ...board(), inbox: [...board().inbox, newer], counts: { needsYou: 3, inbox: 2 } }), { status: 200 });
      return new Response('{}', { status: 404 });
    }));
    setTaskView('inbox');
    mount();
    const row = (await screen.findByText('Take over the rollout')).closest('button')!;
    expect(row.textContent).toContain('?');
    expect(row.textContent).not.toMatch(/handover/i);
    fireEvent.click(row);
    await waitFor(() => expect(document.getElementById('task-board-title')?.textContent).toContain('Kit v4 rollout'));
  });

  it('opens a new contact beside the list, its row marked; Ignore closes it and reads the board again', async () => {
    const REF = 'whatsapp-1:491701234567@s.whatsapp.net';
    const contact = { key: `contact:${REF}@x`, kind: 'contact', space: 'main', title: '+491701234567', text: '1 new message on WhatsApp', since: iso(1), contact: { ref: REF, count: 1 } };
    let boards = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/tasks/board') { boards += 1; return new Response(JSON.stringify({ ...board(), inbox: [contact, ...board().inbox], counts: { needsYou: 2, inbox: 2 } }), { status: 200 }); }
      if (url.startsWith(`/api/v1/contacts/${encodeURIComponent(REF)}?`)) return new Response(JSON.stringify({ ref: REF, address: '+491701234567', name: 'Kim', earlierTaskId: null, handled: false, messages: [{ id: 'm1', from: 'contact', text: 'Hello', receivedAt: iso(1), files: [] }] }), { status: 200 });
      if (init?.method === 'POST' && url.endsWith('/ignore')) return new Response(JSON.stringify({ ignored: 1 }), { status: 200 });
      return new Response('{}', { status: 404 });
    }));
    setTaskView('inbox');
    mount();
    const row = (await screen.findByText('Create a task, add it to one or ignore it')).closest('button')!;
    fireEvent.click(row);
    expect(await screen.findByRole('heading', { name: '+491701234567' })).toBeTruthy();
    expect(row.getAttribute('aria-current')).toBe('true');
    const before = boards;
    fireEvent.click(await screen.findByRole('button', { name: 'Ignore' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'New contact' })).toBeNull());
    await waitFor(() => expect(boards).toBeGreaterThan(before));
  });

  it('counts a session shown in the task panel as seen, as on its desk', async () => {
    live.sessions = [{ id: 's1', spaceId: 'main', __projectId: 'acme', lastActivity: iso(1) }];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify({ ...board(), tasks: board().tasks.map((t) => (t.id === 'mine' ? { ...t, sessionIds: ['s1'] } : t)) }), { status: 200 });
      return new Response('{}', { status: 404 });
    }));
    mount();
    fireEvent.click(await screen.findByText('Demo meeting prep'));
    expect(await screen.findByTestId('session-chat')).toBeTruthy();
    expect(live.seen).toContainEqual(['s1']);
  });

});

describe('the Inbox window', () => {
  const two = () => {
    const b = board();
    b.inbox = [
      { key: 'task:ebisu@x', kind: 'question', space: 'ebisu', title: 'ebisu-onboarding', text: 'Which plan for Ebisu?', since: iso(2), taskId: 'ebisu' },
      ...b.inbox,
    ];
    b.counts = { needsYou: 2, inbox: 2 };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/v1/tasks/board' ? new Response(JSON.stringify(b), { status: 200 }) : new Response('{}', { status: 404 }))));
  };
  const title = () => document.getElementById('task-board-title')?.textContent ?? '';

  it('has no page header: "Inbox" and its space filter head the list column', async () => {
    setTaskView('inbox');
    mount();
    const list = await screen.findByRole('navigation', { name: 'Inbox list' });
    expect(within(list).getByRole('heading', { name: 'Inbox' })).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'Space: All spaces' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Mine' })).toBeNull();
  });

  it('All schedules in the Next runs band opens Tasks › Routines', async () => {
    setTaskView('inbox');
    mount();
    const next = await screen.findByRole('complementary', { name: 'Next runs' });
    fireEvent.click(within(next).getByRole('button', { name: /All schedules/ }));
    expect(await screen.findByText('No routines.')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Routines' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('navigation', { name: 'Inbox list' })).toBeNull();
  });

  it('a pick opens the newest item, without the cursor in its reply box; × leaves the middle empty and Escape does nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      two();
      mount();
      await screen.findByRole('region', { name: 'Waiting' });
      act(() => setTaskView('inbox'));
      await waitFor(() => expect(title()).toContain('Ebisu onboarding'));
      const list = screen.getByRole('navigation', { name: 'Inbox list' });
      expect(within(list).getByText('Which plan for Ebisu?').closest('button')!.getAttribute('aria-current')).toBe('true');
      await act(async () => { vi.advanceTimersByTime(500); });
      expect(document.activeElement?.tagName).not.toBe('TEXTAREA');
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(title()).toContain('Ebisu onboarding');
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      isClosed();
      expect(screen.getByRole('region', { name: 'Nothing open' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('coming back from a desk is no pick: what was open stays, and so does an empty middle', async () => {
    two();
    setTaskView('inbox');
    const { unmount } = mount();
    await waitFor(() => expect(title()).toContain('Ebisu onboarding'));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Inbox list' })).getByText('One last check on Thursday?'));
    await waitFor(() => expect(title()).toContain('Acme cancellation rescue'));
    unmount();
    mount();
    await waitFor(() => expect(title()).toContain('Acme cancellation rescue'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    cleanup();
    mount();
    await screen.findByRole('navigation', { name: 'Inbox list' });
    isClosed();
    // A pick again, the same view too: the newest opens.
    act(() => setTaskView('inbox'));
    await waitFor(() => expect(title()).toContain('Ebisu onboarding'));
  });

  it('picking a space opens its newest item, unless the open one is in it', async () => {
    two();
    setTaskView('inbox');
    mount();
    await waitFor(() => expect(title()).toContain('Ebisu onboarding'));
    fireEvent.click(screen.getByRole('button', { name: 'Space: All spaces' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Main' }));
    await waitFor(() => expect(title()).toContain('Acme cancellation rescue'));
    expect(within(screen.getByRole('navigation', { name: 'Inbox list' })).queryByText('Which plan for Ebisu?')).toBeNull();
    // Back to All spaces: the open item is in it and stays.
    fireEvent.click(screen.getByRole('button', { name: 'Space: Main' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'All spaces' }));
    await screen.findByText('Which plan for Ebisu?');
    expect(title()).toContain('Acme cancellation rescue');
  });

  it('keeps what was never open marked (data-new): opening, also by itself, takes the mark away', async () => {
    resetInboxSeen();
    two();
    setTaskView('inbox');
    mount();
    await waitFor(() => expect(title()).toContain('Ebisu onboarding'));
    const list = screen.getByRole('navigation', { name: 'Inbox list' });
    await waitFor(() => expect(within(list).getByText('Which plan for Ebisu?').closest('button')!.getAttribute('data-new')).toBeNull());
    expect(within(list).getByText('One last check on Thursday?').closest('button')!.getAttribute('data-new')).toBe('true');
    fireEvent.click(within(list).getByText('One last check on Thursday?'));
    await waitFor(() => expect(within(list).getByText('One last check on Thursday?').closest('button')!.getAttribute('data-new')).toBeNull());
  });

  it('an empty Inbox leaves the middle empty', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/v1/tasks/board' ? new Response(JSON.stringify({ ...board(), inbox: [], counts: { needsYou: 0, inbox: 0 } }), { status: 200 }) : new Response('{}', { status: 404 }))));
    setTaskView('inbox');
    mount();
    expect(await screen.findByText('Nothing waits for you')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Nothing open' })).toBeTruthy();
    isClosed();
  });

  it('opens nothing by itself where the list and the task do not fit side by side', async () => {
    const media = (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} });
    window.matchMedia = media as never;
    try {
      setTaskView('inbox');
      mount();
      const list = await screen.findByRole('navigation', { name: 'Inbox list' });
      isClosed();
      fireEvent.click(within(list).getByText('One last check on Thursday?'));
      await waitFor(() => expect(title()).toContain('Acme cancellation rescue'));
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });
});

describe('Working now', () => {
  const withRunning = () => vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/v1/tasks/board') {
      const b = board();
      b.tasks = b.tasks.map((t) => (t.id === 'running' ? { ...t, sessionIds: ['w1'], statusLine: { now: 'Rolling out to the second shop', next: null, at: iso(1) } } : t));
      b.tasks.push(task({ id: 'later', title: 'weekly-report', turn: 'agent_scheduled', agent: 'atlas', mode: 'autonomous', nextRunAt: iso(-120) }));
      return new Response(JSON.stringify(b), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }));

  it('pins Running under the Inbox list on every space, without next runs, and opens a row beside the list', async () => {
    live.sessions = [{ id: 'w1', spaceId: 'main', summary: 'w1', state: 'running', turnState: 'working', turnSince: iso(4), worker: true, taskId: 'running' }];
    withRunning();
    setTaskView('inbox');
    mount();
    const list = await screen.findByRole('navigation', { name: 'Inbox list' });
    const column = within(list).getByRole('complementary', { name: 'Running' });
    expect(within(column).getByText('Kit v4 rollout')).toBeTruthy();
    expect(within(column).getByText('Kit v4 rollout').closest('button')!.textContent).not.toContain('Rolling out to the second shop');
    expect(within(column).getByText('Kit v4 rollout').closest('button')!.title).toMatch(/worker$/);
    expect(within(column).queryByText('Weekly report')).toBeNull();
    fireEvent.click(within(column).getByText('Kit v4 rollout'));
    await waitFor(() => expect(screen.getByTestId('session-chat').textContent).toContain('w1'));
    expect(document.getElementById('task-board-title')?.textContent).toContain('Kit v4 rollout');
    expect(within(column).getByText('Kit v4 rollout').closest('button')!.getAttribute('aria-current')).toBe('true');
  });

  it('sits under the Unread answers and is always in view', async () => {
    live.sessions = [
      { id: 'w1', spaceId: 'main', summary: 'w1', state: 'running', turnState: 'working', turnSince: iso(4), worker: true, taskId: 'running' },
      { id: 'u1', spaceId: 'main', __projectId: 'bp-acme', state: 'ended', summary: 'Session u1', createdAt: iso(90), lastActivity: iso(5), attention: { kind: 'done', reason: 'Answer of u1', at: iso(5) }, readAt: null, resultAt: null },
    ];
    withRunning();
    setTaskView('inbox');
    mount();
    const box = await screen.findByRole('complementary', { name: 'Running' });
    expect(screen.getByRole('button', { name: /Unread answers/ }).compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(box).getByText('Kit v4 rollout')).toBeTruthy();
    expect(within(box).getByText('1')).toBeTruthy();
    expect(within(box).queryByRole('button', { name: /^(Hide|Show) running$/ })).toBeNull();
  });

  it('shows only the picked space\'s running sessions and next runs', async () => {
    live.sessions = [{ id: 'w1', spaceId: 'main', summary: 'w1', state: 'running', turnState: 'working', turnSince: iso(4), worker: true, taskId: 'running' }];
    withRunning();
    setTaskFilter({ spaceId: 'ebisu' });
    setTaskView('inbox');
    mount();
    const column = await screen.findByRole('complementary', { name: 'Running' });
    expect(within(column).getByText('No agent is working')).toBeTruthy();
    const next = screen.getByRole('complementary', { name: 'Next runs' });
    expect(within(next).getByText('Nothing scheduled')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Space: Ebisu' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Main' }));
    expect(await within(column).findByText('Kit v4 rollout')).toBeTruthy();
    expect(within(next).getByText('Weekly report')).toBeTruthy();
  });

  it('says so when no agent is working, and keeps the next runs in their own fold', async () => {
    withRunning();
    setTaskView('inbox');
    mount();
    const column = await screen.findByRole('complementary', { name: 'Running' });
    expect(within(column).getByText('No agent is working')).toBeTruthy();
    expect(within(column).queryByText(/Next run/)).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Next runs' })).toBeTruthy();
  });
});

describe('opening a session of a space with no desk (an unread answer, a Running row)', () => {
  const spaceList = [{ id: 'main', name: 'Main', main: true }, { id: 'ebisu', name: 'Ebisu', main: false }];
  const serveSpaces = (list: unknown[]) => vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/v1/tasks/board') return new Response(JSON.stringify({ ...board(), inbox: [], counts: { needsYou: 0, inbox: 0 } }), { status: 200 });
    if (url === '/api/spaces') return new Response(JSON.stringify({ spaces: list }), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
  beforeEach(async () => {
    const { loadSpaces } = await import('@/stores/useSpaceStore');
    serveSpaces(spaceList);
    await loadSpaces();
  });
  afterEach(async () => {
    const { loadSpaces } = await import('@/stores/useSpaceStore');
    const { activateSpace } = await import('@/stores/usePaneStore');
    activateSpace(null);
    serveSpaces([]);
    await loadSpaces();
  });

  it.each([
    ['an unread answer', { attention: { kind: 'done', reason: 'Answer of e1', at: iso(3) }, readAt: null, resultAt: null, state: 'ended' }, 'Answer of e1'],
    ['a Running row', { state: 'running', turnState: 'working', turnSince: iso(4) }, 'Ebisu run'],
  ])('%s shows the space without making it an empty desk', async (_label, fields, text) => {
    const { getActiveSpaceId, getDesks } = await import('@/stores/usePaneStore');
    live.sessions = [{ id: 'e1', spaceId: 'ebisu', summary: 'Ebisu run', createdAt: iso(90), lastActivity: iso(3), ...fields }];
    const desks = getDesks().map((d) => d.id);
    expect(getDesks().some((d) => d.spaceId === 'ebisu')).toBe(false);
    setTaskView('inbox');
    mount();
    fireEvent.click(await screen.findByText(text));
    expect((await screen.findByTestId('session-chat')).textContent).toBe('e1');
    expect(getActiveSpaceId()).toBe('ebisu');
    expect(getDesks().map((d) => d.id)).toEqual(desks);
  });
});

describe('the Unread fold', () => {
  const answer = (id: string, minutesAgo: number, fields: Record<string, unknown> = {}) => ({
    id, spaceId: 'main', __projectId: 'bp-acme', state: 'ended', summary: `Session ${id}`, createdAt: iso(90), lastActivity: iso(minutesAgo),
    attention: { kind: 'done', reason: `Answer of ${id}`, at: iso(minutesAgo) }, readAt: null, resultAt: null, ...fields,
  });
  const withBoard = (patch: Partial<Board>) => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify({ ...board(), ...patch }), { status: 200 });
      if (init?.method === 'POST') { posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : {} }); return new Response('{}', { status: 200 }); }
      return new Response('{}', { status: 404 });
    }));
  };
  const navDot = () => screen.queryByRole('img', { name: /unread answers?, nothing to do/ });

  it('is folded while the Inbox has items, and the Inbox count stays the actionable ones', async () => {
    live.sessions = [answer('s2', 3), answer('s3', 10)];
    withBoard({});
    setTaskView('inbox');
    mount();
    const toggle = await screen.findByRole('button', { name: /^Unread answers/, expanded: false });
    expect(screen.getByRole('button', { name: /^Unread answers/ }).textContent).toBe('Unread answers2');
    expect(screen.queryByText('Answer of s2')).toBeNull();
    expect(screen.getByLabelText('1 waiting for you').textContent).toBe('1');
    // One marker per row (decision sidebar-one-marker-per-row): the count wins over the unread dot.
    expect(navDot()).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('Answer of s2')).toBeTruthy();
  });

  it('opens by itself when nothing needs you, and leaves out a session the Inbox lists', async () => {
    live.sessions = [answer('s2', 3), answer('listed', 4, { taskId: 'asked' })];
    withBoard({ inbox: [], snoozed: [{ key: 'task:asked@x', kind: 'question', space: 'main', title: 'acme-cancellation-rescue', text: '', since: iso(5), taskId: 'asked', until: iso(-600) }], counts: { needsYou: 0, inbox: 0 } });
    setTaskView('inbox');
    mount();
    expect(await screen.findByText('Nothing waits for you')).toBeTruthy();
    expect(screen.getByText(/1 session answered since you last looked\./)).toBeTruthy();
    expect(screen.getByText('Answer of s2')).toBeTruthy();
    expect(screen.queryByText('Answer of listed')).toBeNull();
    // One line: the name, the answer and the time; no letter, desk or task line.
    expect(screen.getByText('Answer of s2').closest('button')!.textContent).toMatch(/^Session s2Answer of s2/);
    expect(screen.queryByText('no task')).toBeNull();
  });

  it('holds only the picked space\'s answers, counts them, and opens by itself when that space\'s Inbox is empty', async () => {
    live.sessions = [answer('s2', 3), answer('e1', 4, { spaceId: 'ebisu', __projectId: undefined }), answer('e2', 6, { spaceId: 'ebisu', __projectId: undefined })];
    withBoard({});
    setTaskFilter({ spaceId: 'ebisu' });
    setTaskView('inbox');
    mount();
    expect(await screen.findByRole('button', { name: /^Unread answers/, expanded: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Unread answers/ }).textContent).toBe('Unread answers2');
    expect(screen.getByText('Answer of e1')).toBeTruthy();
    expect(screen.queryByText('Answer of s2')).toBeNull();
    // Main has an item waiting: its fold is folded, with its one answer.
    fireEvent.click(screen.getByRole('button', { name: 'Space: Ebisu' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Main' }));
    expect(await screen.findByRole('button', { name: /^Unread answers/, expanded: false })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Unread answers/ }).textContent).toBe('Unread answers1');
  });

  it('Mark all read reads only the answers of the picked space', async () => {
    live.sessions = [answer('s2', 3), answer('e1', 4, { spaceId: 'ebisu', __projectId: undefined })];
    withBoard({ inbox: [], counts: { needsYou: 0, inbox: 0 } });
    setTaskFilter({ spaceId: 'ebisu' });
    setTaskView('inbox');
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all read' }));
    await waitFor(() => expect(posts.filter((p) => p.url.endsWith('/read'))).toHaveLength(1));
    expect(posts.filter((p) => p.url.endsWith('/read')).map((p) => p.url)).toEqual(['/api/sessions/e1/read']);
  });

  it('opening a row reads it: the row leaves and the host is told', async () => {
    live.sessions = [answer('s2', 3), answer('s3', 10)];
    withBoard({ inbox: [], counts: { needsYou: 0, inbox: 0 } });
    setTaskView('inbox');
    mount();
    fireEvent.click(await screen.findByText('Answer of s2'));
    await waitFor(() => expect(posts.map((p) => p.url)).toContain('/api/sessions/s2/read'));
    expect(screen.queryByText('Answer of s2')).toBeNull();
    expect(screen.getByRole('button', { name: /^Unread answers/ }).textContent).toBe('Unread answers1');
  });

  it('a row without a task opens beside the list with its chat, not on its desk', async () => {
    live.sessions = [answer('s2', 3), answer('s3', 10)];
    withBoard({ inbox: [], counts: { needsYou: 0, inbox: 0 } });
    setTaskView('inbox');
    mount();
    fireEvent.click(await screen.findByText('Answer of s2'));
    expect((await screen.findByTestId('session-chat')).textContent).toBe('s2');
    expect(document.getElementById('task-board-title')?.textContent).toBe('Session s2');
    // The flat frame: one header row with where it sits, Open on desk and ×.
    expect(screen.getByText('no task')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open on desk' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('session-chat')).toBeNull();
    expect(screen.getByRole('region', { name: 'Nothing open' })).toBeTruthy();
    expect(screen.getByText('Answer of s3')).toBeTruthy();
    expect(live.seen).toContainEqual(['s2']);
  });

  it('leaving the board and coming back finds the fold and the open session as they were', async () => {
    live.sessions = [answer('s2', 3), answer('s3', 10)];
    withBoard({});
    setTaskView('inbox');
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^Unread answers/, expanded: false }));
    fireEvent.click(screen.getByText('Answer of s2'));
    expect((await screen.findByTestId('session-chat')).textContent).toBe('s2');
    cleanup();
    mount();
    expect((await screen.findByTestId('session-chat')).textContent).toBe('s2');
    expect(screen.getByRole('button', { name: /^Unread answers/, expanded: true })).toBeTruthy();
  });

  it('Mark all read empties it, and Undo puts back what each session had', async () => {
    const result = iso(10);
    live.sessions = [answer('s2', 3), answer('s3', 10, { attention: null, resultAt: result })];
    withBoard({ inbox: [], counts: { needsYou: 0, inbox: 0 } });
    setTaskView('inbox');
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all read' }));
    await waitFor(() => expect(posts.map((p) => p.url).sort()).toEqual(['/api/sessions/s2/read', '/api/sessions/s3/read']));
    expect(screen.queryByRole('button', { name: /^Unread answers/ })).toBeNull();
    const status = await screen.findByRole('status');
    await waitFor(() => expect(status.textContent).toContain('2 marked read.'));
    await act(async () => { fireEvent.click(within(status).getByRole('button', { name: 'Undo' })); });
    await waitFor(() => expect(posts.filter((p) => p.url.endsWith('/unread'))).toHaveLength(2));
    expect(posts.find((p) => p.url === '/api/sessions/s3/unread')?.body).toEqual({ id: 's3', readAt: null, resultAt: result });
    expect((await screen.findByRole('button', { name: /^Unread answers/ })).textContent).toBe('Unread answers2');
  });

  it('on a phone the Tasks tabs\' Inbox tab shows the grey dot, not a number, for unread answers', async () => {
    const media = (query: string) => ({ matches: !query.includes('pointer'), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} });
    vi.stubGlobal('matchMedia', media);
    window.matchMedia = media as never;
    try {
      live.sessions = [answer('s2', 3)];
      withBoard({ inbox: [], counts: { needsYou: 0, inbox: 0 } });
      setTaskView('mine');
      mount();
      const tab = await screen.findByRole('tab', { name: /Inbox/ });
      expect(within(tab).getByRole('img', { name: '1 unread answer, nothing to do' })).toBeTruthy();
      expect(tab.textContent).toBe('Inbox');
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });

  it('on a phone (mockup v4): a row opens full screen; Answer in chat shows the chat with the cursor in it; ‹ back to the task, ‹ Inbox back to the list', async () => {
    const media = (query: string) => ({ matches: !query.includes('pointer'), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} });
    vi.stubGlobal('matchMedia', media);
    window.matchMedia = media as never;
    try {
      setTaskView('inbox');
      mount();
      // The list: its own header row with ☰ and the count, the Running bar pinned under it, no Tasks tabs.
      expect(await screen.findByRole('button', { name: 'Open the sidebar' })).toBeTruthy();
      expect(screen.queryByRole('tablist', { name: 'Views' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Show running and next runs$/ }));
      const sheet = await screen.findByRole('dialog', { name: 'Running' });
      expect(within(sheet).getByRole('complementary', { name: 'Next runs' })).toBeTruthy();
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Running' })).toBeNull());
      fireEvent.click(screen.getByText('Acme cancellation rescue'));
      // The task, full screen over the list: ‹ Inbox, the question's one filled button, the chat bar at the bottom.
      const back = await screen.findByRole('button', { name: 'Inbox' });
      expect(screen.queryByRole('button', { name: 'Open the sidebar' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Open the chat with Atlas' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Answer in chat' }));
      const chat = document.getElementById('task-board-chat')!;
      expect(chat.closest('[inert]')).toBeNull();
      expect(chat.contains(document.activeElement) && document.activeElement?.tagName).toBe('TEXTAREA');
      fireEvent.click(screen.getByRole('button', { name: 'Back to the task' }));
      expect(chat.closest('[inert]')).toBeTruthy();
      // Hand over… › Answer first goes to the chat the same way.
      fireEvent.click(screen.getByRole('button', { name: 'More task actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Autonomous…' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Answer first' }));
      expect(chat.closest('[inert]')).toBeNull();
      expect(chat.contains(document.activeElement) && document.activeElement?.tagName).toBe('TEXTAREA');
      fireEvent.click(screen.getByRole('button', { name: 'Back to the task' }));
      fireEvent.click(back);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Open the sidebar' })).toBeTruthy());
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });

  it('on a phone an unread answer opens as the shared phone chat, ‹ Inbox back to the list where the fold is last', async () => {
    const media = (query: string) => ({ matches: !query.includes('pointer'), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} });
    vi.stubGlobal('matchMedia', media);
    window.matchMedia = media as never;
    try {
      live.sessions = [answer('s2', 3)];
      withBoard({});
      setTaskView('inbox');
      mount();
      fireEvent.click(await screen.findByRole('button', { name: /^Unread answers/, expanded: false }));
      fireEvent.click(await screen.findByText('Answer of s2'));
      expect((await screen.findByTestId('session-chat')).textContent).toBe('s2');
      const chat = screen.getByRole('region', { name: 'Session' });
      expect(within(chat).getByText('Session s2')).toBeTruthy();
      fireEvent.click(within(chat).getByRole('button', { name: 'Inbox' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Open the sidebar' })).toBeTruthy());
      expect(screen.queryByTestId('session-chat')).toBeNull();
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });

  describe('a done task\'s chat', () => {
    const doneBoard = (extra: BoardTask[] = []): Board => ({ ...board(), tasks: [...board().tasks, task({ id: 'done', title: 'build-unread-fold', status: 'resolved', turn: 'done', group: undefined, sessionIds: ['s1'] }), ...extra] });
    const serve = (current: () => Board, undoUntil: () => string) => vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify(current()), { status: 200 });
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        if (url.includes('/undo')) return new Response(JSON.stringify({ state: 'undone' }), { status: 200 });
        return new Response(JSON.stringify({ opId: 'op-1', state: 'pending', undoUntil: undoUntil() }), { status: 202 });
      }
      return new Response('{}', { status: 404 });
    }));
    // A done task shows in Done, which Show done brings back.
    beforeEach(() => { live.sessions = [{ id: 's1', spaceId: 'main', __projectId: 'acme', lastActivity: iso(1) }]; setDonePanel(true); });

    it('Send reopens it with the message and offers Undo, which puts the text back', async () => {
      serve(() => doneBoard(), () => new Date(Date.now() + 8000).toISOString());
      mount();
      fireEvent.click(await screen.findByText('Build unread fold'));
      const box = await screen.findByRole('textbox', { name: 'Write to reopen it…' });
      fireEvent.change(box, { target: { value: 'One more fix' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      await waitFor(() => expect(posts[0]).toEqual({ url: '/api/v1/tasks/done/reopen', body: expect.objectContaining({ spaceId: 'main', message: 'One more fix' }) }));
      const status = await screen.findByRole('status');
      await waitFor(() => expect(status.textContent).toContain('Reopened: its session gets your message once Undo is over.'));
      await act(async () => { fireEvent.click(within(status).getByRole('button', { name: 'Undo' })); });
      await waitFor(() => expect(posts.at(-1)?.url).toBe('/api/v1/commands/op-1/undo'));
      await waitFor(() => expect((screen.getByRole('textbox', { name: 'Write to reopen it…' }) as HTMLTextAreaElement).value).toBe('One more fix'));
    });

    it('As follow-up opens the New task window: spun off from this task, the message its text', async () => {
      serve(() => doneBoard([]), () => new Date(Date.now() + 8000).toISOString());
      mount();
      fireEvent.click(await screen.findByText('Build unread fold'));
      const box = await screen.findByRole('textbox', { name: 'Write to reopen it…' });
      fireEvent.change(box, { target: { value: 'Now the phone layout' } });
      fireEvent.keyDown(box, { key: 'Enter', altKey: true });
      const text = await screen.findByRole('textbox', { name: 'Task' });
      expect((text as HTMLTextAreaElement).value).toBe('Now the phone layout');
      expect(screen.getByText('spun off from Build unread fold')).toBeTruthy();
      fireEvent.click(screen.getByRole('radio', { name: 'Only create' }));
      await waitFor(() => expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      await waitFor(() => expect(posts[0]).toEqual({ url: '/api/v1/tasks', body: expect.objectContaining({ text: 'Now the phone layout', mode: 'only', partOf: { taskId: 'done', relation: 'spun' } }) }));
    });

    it('the ⋯ menu\'s Not needed closes an open task with Undo', async () => {
      serve(() => board(), () => new Date(Date.now() + 8000).toISOString());
      mount();
      fireEvent.click(await screen.findByText('Demo meeting prep'));
      fireEvent.click(await screen.findByRole('button', { name: 'More task actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Not needed' }));
      await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/tasks/mine/close'));
      const status = await screen.findByRole('status');
      await waitFor(() => expect(status.textContent).toContain('Closed: not needed.'));
    });
  });

  describe('a task whose schedule is still on', () => {
    const next = () => new Date(Date.now() + 86_400_000).toISOString();
    const routine = (patch: Partial<BoardTask> = {}) => task({ id: 'daily', title: 'daily-brief', turn: 'agent_scheduled', group: 'routine', agent: 'atlas', mode: 'autonomous', nextRunAt: next(), hasSchedule: true, schedule: { crons: ['0 8 * * 1-5', '0 18 * * *'] }, ...patch });
    const serve = (current: Board, refuse?: { code: string; message: string }) => vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify(current), { status: 200 });
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        if (url.includes('/undo')) return new Response(JSON.stringify({ state: 'undone' }), { status: 200 });
        if (refuse) return new Response(JSON.stringify({ error: { ...refuse, retry: false } }), { status: 409 });
        return new Response(JSON.stringify({ opId: 'op-1', state: 'pending', undoUntil: new Date(Date.now() + 8000).toISOString() }), { status: 202 });
      }
      return new Response('{}', { status: 404 });
    }));
    const look = async (entry: string) => { fireEvent.click(await screen.findByRole('button', { name: 'Change next look' })); fireEvent.click(screen.getByRole('menuitem', { name: entry })); };
    const withRoutine = (patch: Partial<BoardTask> = {}): Board => ({ ...board(), tasks: [...board().tasks, routine(patch)] });
    // A routine is on no board: it opens from the Routines tab.
    beforeEach(() => setTaskView('routines'));

    it('shows in Routines by its next run, and on no board', async () => {
      serve(withRoutine());
      mount();
      const row = (await screen.findByText('Daily brief')).closest('button')!;
      expect(row.textContent).toMatch(/weekday/i);
      expect(row.textContent).toContain('Acme');
      expect(row.textContent).toContain('Atlas');
      fireEvent.click(screen.getByRole('tab', { name: 'Mine' }));
      await screen.findByRole('region', { name: 'Scheduled' });
      expect(screen.queryByText('Daily brief')).toBeNull();
    });

    it('the ⋯ menu ends its schedule and closes it, with Undo', async () => {
      serve(withRoutine());
      mount();
      fireEvent.click(await screen.findByText('Daily brief'));
      fireEvent.click(await screen.findByRole('button', { name: 'More task actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Close as done' }));
      await waitFor(() => expect(posts[0]).toEqual({ url: '/api/v1/tasks/daily/end-schedule', body: { opId: expect.any(String), spaceId: 'main' } }));
      const status = await screen.findByRole('status');
      await waitFor(() => expect(status.textContent).toContain('Schedule ended, task closed.'));
      await act(async () => { fireEvent.click(within(status).getByRole('button', { name: 'Undo' })); });
      await waitFor(() => expect(posts.at(-1)?.url).toBe('/api/v1/commands/op-1/undo'));
    });

    it('says why when the host refuses to end the schedule', async () => {
      serve(withRoutine(), { code: 'open_steps', message: 'Two steps are still open.' });
      mount();
      fireEvent.click(await screen.findByText('Daily brief'));
      fireEvent.click(await screen.findByRole('button', { name: 'More task actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Close as done' }));
      const status = await screen.findByRole('status');
      await waitFor(() => expect(status.textContent).toContain('Two steps are still open.'));
      expect(within(status).queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('its controls apply at once: the page says what happened and offers no Undo', async () => {
      serve(withRoutine());
      mount();
      fireEvent.click(await screen.findByText('Daily brief'));
      const section = within(await screen.findByRole('region', { name: 'Schedule' }));
      await look('Pause');
      await waitFor(() => expect(posts[0]).toEqual({ url: '/api/v1/tasks/daily/pause-schedule', body: { opId: expect.any(String), spaceId: 'main' } }));
      const status = await screen.findByRole('status');
      await waitFor(() => expect(status.textContent).toContain('Schedule paused: nothing runs until you resume it.'));
      expect(within(status).queryByRole('button', { name: 'Undo' })).toBeNull();
      await waitFor(() => expect((section.getByRole('button', { name: 'Remove the time: Every day at 18:00' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(section.getByRole('button', { name: 'Remove the time: Every day at 18:00' }));
      await waitFor(() => expect(posts[1]).toEqual({ url: '/api/v1/tasks/daily/remove-time', body: { opId: expect.any(String), spaceId: 'main', cron: '0 18 * * *' } }));
      await waitFor(() => expect(status.textContent).toContain('Time removed.'));
      expect(within(status).queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('Remove and Reschedule of the wake-up post to their routes and apply at once, without Undo', async () => {
      const at = new Date(Date.now() + 2 * 24 * 3600_000).toISOString();
      serve(withRoutine({ schedule: { crons: ['0 8 * * 1-5'], at, by: 'atlas' } }));
      mount();
      fireEvent.click(await screen.findByText('Daily brief'));
      await look('No more looks');
      await waitFor(() => expect(posts[0]).toEqual({ url: '/api/v1/tasks/daily/remove-wake', body: { opId: expect.any(String), spaceId: 'main' } }));
      const status = await screen.findByRole('status');
      await waitFor(() => expect(status.textContent).toContain('Wake-up removed.'));
      expect(within(status).queryByRole('button', { name: 'Undo' })).toBeNull();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Change next look' })).toBeTruthy());
      await look('Pick a date…');
      const form = within(screen.getByRole('group', { name: 'Next look: pick a date' }));
      fireEvent.click(form.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(posts[1]).toEqual({ url: '/api/v1/tasks/daily/reschedule-wake', body: { opId: expect.any(String), spaceId: 'main', at: expect.any(String) } }));
      // the form starts at the wake-up's own time, to the minute
      expect(Math.abs(Date.parse(posts[1].body.at as string) - Date.parse(at))).toBeLessThan(60_000);
      await waitFor(() => expect(status.textContent).toContain('Wake-up moved to'));
    });

    it('a paused schedule resumes from the same place', async () => {
      serve(withRoutine({ nextRunAt: null, schedule: { crons: ['0 8 * * 1-5'], paused: true } }));
      mount();
      fireEvent.click(await screen.findByText('Daily brief'));
      await look('Resume');
      await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/tasks/daily/resume-schedule'));
      await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Schedule resumed.'));
    });

    it('says in the host\'s words why Run now was refused', async () => {
      serve(withRoutine(), { code: 'task_working', message: 'A session of the task is working right now: nothing is started beside it.' });
      mount();
      fireEvent.click(await screen.findByText('Daily brief'));
      await look('Look now');
      await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/tasks/daily/run-now'));
      const status = await screen.findByRole('status');
      await waitFor(() => expect(status.textContent).toContain('A session of the task is working right now: nothing is started beside it.'));
      expect(within(status).queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('a run that cannot start is said as a refusal, not as "Run started": the task has no project to run in', async () => {
      serve(withRoutine(), { code: 'no_project', message: 'The task has no project to run in: move it into a project first.' });
      mount();
      fireEvent.click(await screen.findByText('Daily brief'));
      await look('Look now');
      const status = await screen.findByRole('status');
      await waitFor(() => expect(status.textContent).toContain('The task has no project to run in: move it into a project first.'));
      expect(status.textContent).not.toContain('Run started');
    });

    it('End routine and close sits at its next look: it closes the task, with Undo', async () => {
      serve(withRoutine());
      mount();
      fireEvent.click(await screen.findByText('Daily brief'));
      fireEvent.click(await screen.findByRole('button', { name: 'Change next look' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'End routine and close' }));
      await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/tasks/daily/end-schedule'));
      const status = await screen.findByRole('status');
      expect(await within(status).findByRole('button', { name: 'Undo' })).toBeTruthy();
    });

    it('shows the host\'s refusal when Not needed reaches a scheduled task after all', async () => {
      serve(board(), { code: 'scheduled', message: 'Its schedule is still on: use End schedule and close.' });
      setTaskView('mine');
      mount();
      fireEvent.click(await screen.findByText('Demo meeting prep'));
      fireEvent.click(await screen.findByRole('button', { name: 'More task actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Not needed' }));
      const status = await screen.findByRole('status');
      await waitFor(() => expect(status.textContent).toContain('Its schedule is still on: use End schedule and close.'));
    });
  });
});
