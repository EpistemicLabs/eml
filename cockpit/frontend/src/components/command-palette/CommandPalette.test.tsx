// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

import type { Board, BoardTask } from '@/lib/task-board';

// cmdk measures its list; jsdom has no ResizeObserver or scrollIntoView.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
const scrolled: Element[] = [];
Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };

const live = vi.hoisted(() => ({
  board: undefined as unknown, error: null as Error | null, refetched: 0, sessions: [] as unknown[],
  pane: [] as unknown[][], engram: null as string | null, started: [] as unknown[][], startOutcome: { kind: 'started', sessionId: 's-new' } as unknown,
}));
vi.mock('@/lib/task-board', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTaskBoard: () => ({ data: live.board, error: live.error, refetch: async () => { live.refetched += 1; } }),
  startTaskSession: async (...args: unknown[]) => { live.started.push(args); return live.startOutcome; },
}));
vi.mock('@/components/sidebar/useAllSessions', () => ({ useAllSessions: () => ({ sessions: live.sessions, queued: [], refresh: () => {} }) }));
vi.mock('@/components/ui/session-chat', () => ({ SessionChat: ({ sessionId }: { sessionId: string }) => <textarea aria-label={`Message ${sessionId}`} /> }));
vi.mock('@/components/task-sections', () => ({ TaskJournal: () => null, TaskHubBlocks: () => null, useTaskHub: () => ({ parentId: null, children: [], decisions: [], notes: [], rest: [] }) }));
vi.mock('@/components/media/MediaView', () => ({ MediaView: ({ file }: { file: { name: string } }) => <div data-testid="media">{file.name}</div> }));
vi.mock('@/contexts/ThemeContext', () => ({ LIGHT_ONLY: false, useTheme: () => ({ toggleDarkMode: () => {} }) }));
vi.mock('@/lib/pane-views', () => ({ useViewEnabled: () => () => true }));
vi.mock('@/lib/providers', () => ({ useProviders: () => ({ data: [] }) }));
vi.mock('@/lib/queries', () => ({ useList: () => ({ data: undefined, isFetching: false }), useEngram: () => ({ data: undefined }) }));
vi.mock('@/lib/engram-panel', () => ({ useEngramPanel: () => ({ openedId: live.engram, open: () => {}, go: () => {}, hrefFor: (id: string) => `?engram=${id}` }) }));
vi.mock('@/stores/useSpaceStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSpaces: () => [{ id: 'main', name: 'Main', main: true, agent: null, upgrade: null }, { id: 'atlas', name: 'Atlas', main: false, agent: null, upgrade: null }],
}));
const fallback = vi.hoisted(() => ({ on: false, inFallback: false, opened: [] as string[], closed: [] as string[] }));
vi.mock('@/lib/terminal-fallback', () => ({ useTerminalFallback: () => fallback.on }));
vi.mock('@/stores/usePaneStore', async (importOriginal) => {
  const rec = (name: string, ret?: unknown) => (...args: unknown[]) => { live.pane.push([name, ...args]); return ret; };
  return {
    ...(await importOriginal<object>()),
    useDesks: () => [{ id: 'd1', name: 'Desk 1', spaceId: null, panes: [] }],
    useActiveDeskId: () => 'd1',
    useActiveSpaceId: () => null,
    useActivePane: () => ({ id: 'p1', paneView: 'chat', sessionId: 's-here', projectId: 'p', ...(fallback.inFallback ? { terminalFallback: true } : {}) }),
    getActiveSpaceId: () => null,
    getActiveDeskId: () => 'd1',
    getActivePaneId: () => 'p1',
    getDesks: () => [{ id: 'd1' }],
    ensureActiveDesk: rec('ensureActiveDesk', { id: 'd1', name: 'Desk 1' }),
    addPaneToDesk: rec('addPaneToDesk', 'p-new'),
    openInPane: rec('openInPane', 'p-new'),
    activatePane: rec('activatePane'),
    activateDesk: rec('activateDesk'),
    activateSpace: rec('activateSpace'),
    showSpace: rec('showSpace'),
    removeDesk: rec('removeDesk'),
    removePane: rec('removePane'),
    openTerminalFallback: (id: string) => { fallback.opened.push(id); },
    closeTerminalFallback: (id: string) => { fallback.closed.push(id); },
  };
});
vi.mock('@/components/media/files', () => ({
  useRecentFiles: () => ({ data: [
    { ref: 'out/a.csv', path: '/w/out/a.csv', name: 'a.csv', kind: 'csv', size: 10, modifiedAt: '', sessionId: 's-rescue', sessionTitle: 'Rescue chat', projectId: 'bp-northwind', spaceId: 'main', seenAt: '' },
    { ref: 'notes.md', path: '/x/notes.md', name: 'notes.md', kind: 'markdown', size: 10, modifiedAt: '', sessionId: 's-other', sessionTitle: 'Loose chat', projectId: 'folder', spaceId: 'main', seenAt: '' },
  ] }),
}));

const { default: CommandPalette } = await import('./CommandPalette');
const { openTaskSearch } = await import('./openTask');
const { OpenTaskToast } = await import('./OpenTaskToast');
const { resetSearchModal } = await import('@/stores/useSearchModalStore');
const { getTopView, setTopView } = await import('@/stores/useTopViewStore');

const NOW = new Date().toISOString();
const task = (id: string, patch: Partial<BoardTask> = {}): BoardTask => ({
  id, spaceId: 'main', spaceName: 'Main', project: 'ui', title: id, status: 'active', parentId: null, updatedAt: NOW, owner: 'lara',
  turn: 'waiting_on_others', coverage: { ok: true, how: 'working' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, ...patch,
});
const makeBoard = (): Board => ({
  at: NOW, viewer: 'lara', spaces: [{ id: 'main', name: 'Main', agents: ['atlas'] }, { id: 'atlas', name: 'Atlas', agents: [] }],
  projects: [{ spaceId: 'main', id: 'ui', name: 'EML UI', goal: null }, { spaceId: 'main', id: 'northwind', name: 'Northwind', goal: null }],
  tasks: [
    task('phone-close-button', { turn: 'needs_you', group: 'own', sessionIds: ['s-phone'] }),
    task('cockpit-media-viewer', { status: 'planned', turn: null }),
    task('northwind-rescue', { project: 'northwind', sessionIds: ['s-rescue'] }),
    task('northwind-follow-up', { project: 'northwind', parentId: 'northwind-rescue' }),
    task('far-away', { spaceId: 'atlas', spaceName: 'Atlas', project: null }),
  ],
  closed: [{ id: 'old-audit', spaceId: 'main', spaceName: 'Main', project: 'ui', title: 'old-audit', status: 'resolved', closedAt: '2026-11-01T10:00:00Z', parentId: null, originId: null, sessionIds: [] }],
  inbox: [], snoozed: [], events: [], counts: { inbox: 0 },
});
const session = (id: string) => ({ id, spaceId: 'main', __projectId: 'bp-ui', projectId: 'bp-ui', lastActivity: NOW, summary: id });

let posts: string[];
let postAnswer: () => Response;
beforeEach(() => {
  live.board = makeBoard();
  live.error = null;
  live.refetched = 0;
  live.sessions = [session('s-phone'), session('s-rescue')];
  live.pane = [];
  live.engram = null;
  live.started = [];
  live.startOutcome = { kind: 'started', sessionId: 's-new' };
  scrolled.length = 0;
  posts = [];
  postAnswer = () => new Response(JSON.stringify({ opId: 'op', state: 'pending', undoUntil: new Date(Date.now() + 8000).toISOString() }), { status: 202 });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return new Response(JSON.stringify({ items: [] }));
    posts.push(url);
    return postAnswer();
  }));
  document.documentElement.style.setProperty('--duration-toast', '5s');
  document.documentElement.style.setProperty('--duration-toast-undo', '8s');
  setTopView('desks');
});
afterEach(() => {
  cleanup();
  resetSearchModal();
  vi.useRealTimers();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const palette = () => (
  <MemoryRouter><QueryClientProvider client={client}>
    <CommandPalette onOpenSettings={() => {}} />
    <OpenTaskToast />
  </QueryClientProvider></MemoryRouter>
);
const pressK = (extra: object = {}) => fireEvent.keyDown(document, { key: 'k', metaKey: true, ctrlKey: true, ...extra });
const mount = () => { const view = render(palette()); pressK(); return view; };
const input = () => screen.getByRole('combobox');
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const options = () => screen.queryAllByRole('option').map((o) => o.textContent ?? '');
const row = (text: string) => screen.getAllByRole('option').find((o) => (o.textContent ?? '').includes(text))!;
const pick = (text: string) => fireEvent.click(row(text));
const title = () => document.getElementById('search-task-title')?.textContent ?? null;
const headings = () => [...document.querySelectorAll('[cmdk-group-heading]')].map((h) => h.textContent);
const dialog = () => screen.queryByRole('dialog', { name: 'Search' });
const escape = () => fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' });
/** The cursor lands in the picked task's chat a moment after the pick; what a person clicks comes after that. */
const replyFocused = () => waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message s-phone' })));
const paneChanges = () => live.pane.map((c) => c[0]).filter((n) => n !== 'showSpace');

describe('the search window', () => {
  it('lists tasks first, then missions, files, actions, views and settings', () => {
    mount();
    expect(headings()).toEqual(expect.arrayContaining(['Your move', 'Other open tasks', 'Missions', 'Files', 'Actions', 'Navigate', 'Settings']));
    const order = ['Your move', 'Other open tasks', 'Missions', 'Files', 'Actions', 'Navigate', 'Settings'].map((h) => headings().indexOf(h));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(row('Phone close button').textContent).toContain('EML UI · Your move');
    expect(row('Northwind').textContent).toBeTruthy();
    expect(screen.queryByText(/open in a new desk/)).toBeNull();
    expect(screen.queryByText(/Open here/)).toBeNull();
  });

  it('offers no sessions to open or start, and ⌘⇧K does nothing', () => {
    mount();
    expect(headings()).not.toContain('Sessions');
    expect(headings()).not.toContain('Projects');
    expect(screen.queryByText(/New .*session in/)).toBeNull();
    type('s-phone');
    expect(options()).toEqual([]);
    pressK();
    pressK({ shiftKey: true });
    expect(dialog()).toBeNull();
  });

  it('says that nothing is selected until a task is picked', () => {
    mount();
    expect(screen.getByText('No task selected')).toBeTruthy();
    expect(screen.getByText('Pick one on the left to see the task and its chat here.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('shows the task picked with Enter or a click beside the list, and moves no pane', async () => {
    mount();
    type('media');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(title()).toBe('Cockpit media viewer');
    type('');
    pick('Phone close button');
    expect(title()).toBe('Phone close button');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message s-phone' })));
    expect(dialog()).toBeTruthy();
    expect(paneChanges()).toEqual([]);
  });

  it('opens a task picked in the task tree, and marks and shows its row', () => {
    mount();
    type('northwind');
    pick('Northwind rescue');
    fireEvent.click(within(screen.getByRole('tree', { name: 'Task tree' })).getByText('Northwind follow up'));
    expect(title()).toBe('Northwind follow up');
    const current = row('Northwind follow up');
    expect(current.getAttribute('aria-current')).toBe('true');
    expect(current.getAttribute('data-selected')).toBe('true');
    expect(row('Northwind rescue').getAttribute('aria-current')).toBeNull();
    expect(scrolled).toContain(current);
  });

  it('narrows to a mission\'s tasks and files without starting anything; ✕ and Backspace widen again', () => {
    mount();
    const mission = () => document.querySelector<HTMLElement>('[data-value="mission main northwind"]')!;
    expect(mission().textContent).toBe('Northwind2 open tasks');
    fireEvent.click(mission());
    expect(headings()).toEqual(['Other open tasks', 'Files']);
    expect(options()).toHaveLength(3);
    expect(options().join('|')).not.toContain('Phone close button');
    expect(options().join('|')).toContain('a.csv');
    expect(live.started).toEqual([]);
    expect(paneChanges()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove filter Northwind' }));
    expect(headings()).toContain('Actions');
    fireEvent.click(mission());
    fireEvent.keyDown(input(), { key: 'Backspace' });
    expect(headings()).toContain('Actions');
  });

  it('keeps ✕ for the keyboard: Enter on it removes the filter and picks no row', () => {
    mount();
    act(() => openTaskSearch('northwind'));
    const remove = screen.getByRole('button', { name: 'Remove filter Northwind' });
    fireEvent.keyDown(remove, { key: 'Enter' });
    expect(title()).toBeNull();
  });

  it('previews a picked file; Show task opens its task, and a file without a task has no button', () => {
    mount();
    pick('a.csv');
    expect(screen.getByTestId('media').textContent).toBe('a.csv');
    expect(screen.getByRole('region', { name: 'From' }).textContent).toContain('Northwind rescue');
    fireEvent.click(screen.getByRole('button', { name: 'Show task' }));
    expect(title()).toBe('Northwind rescue');
    pick('notes.md');
    expect(screen.getByRole('region', { name: 'From' }).textContent).toContain('Loose chat');
    expect(screen.getByRole('region', { name: 'From' }).textContent).toContain('no task');
    expect(screen.queryByRole('button', { name: 'Show task' })).toBeNull();
    expect(paneChanges()).toEqual([]);
  });

  it('keeps what was typed and the pick across Esc and ⌘K, with the cursor in the search', async () => {
    mount();
    pick('Cockpit media viewer');
    const box = () => within(screen.getByRole('group', { name: 'Write to the task' })).getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: 'first thoughts' } });
    box().focus();
    escape();
    expect(dialog()).toBeNull();
    pressK();
    expect(title()).toBe('Cockpit media viewer');
    expect(box().value).toBe('first thoughts');
    await waitFor(() => expect(document.activeElement).toBe(input()));
    expect(row('Cockpit media viewer').getAttribute('data-selected')).toBe('true');
    expect(posts).toEqual([]);
  });

  it('shows the placeholder once the picked task has left the board', () => {
    const view = mount();
    pick('Cockpit media viewer');
    live.board = { ...makeBoard(), tasks: [], closed: [] };
    view.rerender(palette());
    expect(screen.getByText('No task selected')).toBeTruthy();
  });

  it('puts the session on the desk shown and closes', () => {
    setTopView('tasks');
    mount();
    pick('Phone close button');
    fireEvent.click(screen.getByRole('button', { name: 'Open on desk' }));
    expect(live.pane).toContainEqual(['addPaneToDesk', 'd1', { sessionId: 's-phone', projectId: 'bp-ui', paneView: 'chat' }]);
    expect(dialog()).toBeNull();
    expect(getTopView()).toBe('desks');
    expect(screen.getByRole('status').textContent).toContain('The chat is on desk Desk 1 too.');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(live.pane).toContainEqual(['removePane', 'p-new']);
  });

  it('starts a task without a session on the desk shown and closes', async () => {
    mount();
    pick('Cockpit media viewer');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start on desk' })); });
    expect(live.started).toEqual([[expect.objectContaining({ id: 'cockpit-media-viewer' }), expect.objectContaining({ deskId: 'd1' })]]);
    expect(dialog()).toBeNull();
    expect(getTopView()).toBe('desks');
  });

  it('says on the desk why a start was refused, with no pane', async () => {
    live.startOutcome = { kind: 'refused', message: 'The task is closed.' };
    mount();
    pick('Cockpit media viewer');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start on desk' })); });
    expect(screen.getByRole('status').textContent).toContain('The task is closed.');
    expect(live.pane.map((c) => c[0])).not.toContain('addPaneToDesk');
  });

  it('leaves arrows, Enter and Esc in the chat to the window: no row is picked, and no agent is stopped', async () => {
    mount();
    pick('Phone close button');
    await replyFocused();
    const chat = screen.getByRole('textbox', { name: 'Message s-phone' });
    fireEvent.keyDown(chat, { key: 'ArrowDown' });
    fireEvent.keyDown(chat, { key: 'Enter' });
    expect(title()).toBe('Phone close button');
    expect(row('Phone close button').getAttribute('data-selected')).toBe('true');
    // A running agent is stopped by an Esc that reaches the window (useChatShortcuts).
    const reached = vi.fn();
    window.addEventListener('keydown', reached);
    fireEvent.keyDown(chat, { key: 'Escape' });
    window.removeEventListener('keydown', reached);
    expect(reached).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it('closes only an open menu with Esc', async () => {
    mount();
    pick('Phone close button');
    await replyFocused();
    fireEvent.click(screen.getByRole('button', { name: 'More task actions' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    escape();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(dialog()).toBeTruthy();
  });

  it('closes only the keep question with Esc', async () => {
    postAnswer = () => new Response(JSON.stringify({ error: { code: 'bound_items', message: 'Something is tied to it.' } }), { status: 409 });
    mount();
    pick('Phone close button');
    await replyFocused();
    fireEvent.click(screen.getByRole('button', { name: 'More task actions' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Close as done' })); });
    const keep = await screen.findByRole('dialog', { name: 'Which stay valid?' });
    await waitFor(() => expect(keep.contains(document.activeElement)).toBe(true));
    escape();
    expect(screen.queryByRole('dialog', { name: 'Which stay valid?' })).toBeNull();
    expect(dialog()).toBeTruthy();
  });

  it('closes when an engram is opened from it, as its drawer lies under it', () => {
    const view = mount();
    pick('Phone close button');
    live.engram = 'some-engram';
    view.rerender(palette());
    expect(dialog()).toBeNull();
  });

  it('shows the space of a task of another space, and nothing else changes', () => {
    mount();
    pick('Far away');
    expect([...new Set(live.pane.map((c) => c[0]))]).toEqual(['showSpace']);
  });

  it('opens on all tasks from Search tasks, and on a mission from the tasks card\'s more link', () => {
    render(palette());
    act(() => openTaskSearch());
    expect(screen.getByRole('button', { name: 'Remove filter Tasks' })).toBeTruthy();
    expect(headings()).toEqual(['Your move', 'Other open tasks', 'Files']);
    cleanup();
    render(palette());
    act(() => openTaskSearch('northwind'));
    expect(screen.getByRole('button', { name: 'Remove filter Northwind' })).toBeTruthy();
    expect(options().join('|')).not.toContain('Phone close button');
  });

  it('offers all tasks once there are more than it lists', () => {
    live.board = { ...makeBoard(), tasks: Array.from({ length: 7 }, (_, i) => task(`step-${i}`)) };
    mount();
    pick('All 7 tasks…');
    expect(options().filter((o) => o.includes('Step ')).length).toBe(7);
  });

  it('opens a closed task here, never on the Tasks page', () => {
    mount();
    type('old audit');
    pick('Old audit');
    expect(title()).toBe('Old audit');
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeTruthy();
    expect(getTopView()).toBe('desks');
  });

  it('on a narrow screen shows the list, then the task over it with ‹ Search back', () => {
    const media = (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} });
    window.matchMedia = media as never;
    mount();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(screen.queryByText('No task selected')).toBeNull();
    pick('Phone close button');
    expect(title()).toBe('Phone close button');
    const search = () => screen.getByRole('combobox', { hidden: true });
    expect(search().closest('[inert]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(title()).toBeNull();
    expect(input().closest('[inert]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(dialog()).toBeNull();
  });

  it('on a narrow screen takes the focus into the picked task when it opens again, so Esc closes it', async () => {
    const media = (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} });
    window.matchMedia = media as never;
    mount();
    pick('Phone close button');
    await waitFor(() => expect(dialog()!.contains(document.activeElement)).toBe(true));
    escape();
    expect(dialog()).toBeNull();
    pressK();
    expect(title()).toBe('Phone close button');
    await waitFor(() => expect(dialog()!.contains(document.activeElement)).toBe(true));
    escape();
    expect(dialog()).toBeNull();
  });

  it('says why the board did not load, with a way to try again', () => {
    live.board = undefined;
    live.error = new Error('The cockpit did not answer.');
    mount();
    expect(screen.getByText('The cockpit did not answer.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(live.refetched).toBe(1);
  });
});

describe('the terminal fallback in ⌘K', () => {
  afterEach(() => { fallback.on = false; fallback.inFallback = false; fallback.opened = []; fallback.closed = []; });

  it('offers Toggle theme now that the cockpit has dark mode again', () => {
    mount();
    type('theme');
    expect(screen.getByText('Toggle theme')).toBeTruthy();
  });

  it('is not offered while the switch is off', () => {
    mount();
    type('terminal');
    expect(screen.queryByText('Open in terminal (fallback)')).toBeNull();
  });

  it('opens the current session in the terminal while the switch is on, and goes back to the chat from there', () => {
    fallback.on = true;
    mount();
    type('fallback');
    fireEvent.click(screen.getByText('Open in terminal (fallback)'));
    expect(fallback.opened).toEqual(['p1']);
    cleanup();

    fallback.inFallback = true;
    mount();
    type('back to chat');
    fireEvent.click(screen.getByText('Back to chat'));
    expect(fallback.closed).toEqual(['p1']);
  });
});
