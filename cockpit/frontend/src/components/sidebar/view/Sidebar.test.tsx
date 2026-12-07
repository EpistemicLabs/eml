// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// The sidebar: Missions · Tasks · Brain · Inbox, then every desk in one list with its space tag
// and ⌘ number, one marker per row, desks folding open to their chat sessions.

const fx = vi.hoisted(() => ({
  activated: [] as string[],
  panes: [] as string[],
  created: [] as Array<{ name: string; spaceId: string | null | undefined }>,
  sessions: [] as Array<{ id: string; summary?: string; attention?: { kind: string } }>,
  turns: {} as Record<string, { state: string; since: string }>,
}));

vi.mock('@/stores/usePaneStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDesks: () => [
    { id: 'd1', name: 'Growth', spaceId: null, activePaneId: 'p1', panes: [
      { id: 'p1', paneView: 'chat', sessionId: 's-work' },
      { id: 'p2', paneView: 'chat', sessionId: 's-asks' },
      { id: 'p3', paneView: 'shell', sessionId: null },
    ] },
    { id: 'd2', name: 'Support', spaceId: 'eml', activePaneId: 'p4', panes: [{ id: 'p4', paneView: 'chat', sessionId: 's-failed' }] },
    { id: 'd3', name: 'Ideas', spaceId: null, activePaneId: 'p5', panes: [{ id: 'p5', paneView: 'chat', sessionId: 's-new' }] },
    { id: 'd4', name: 'Pricing', spaceId: null, activePaneId: 'p6', panes: [{ id: 'p6', paneView: 'chat', sessionId: 's-question' }] },
  ],
  useActiveDeskId: () => 'd1',
  useActiveSpaceId: () => null,
  activateDesk: (id: string) => { fx.activated.push(id); },
  activatePane: (id: string) => { fx.panes.push(id); },
  activateSpace: () => {},
  createDesk: (opts: { name: string; spaceId?: string | null }) => { fx.created.push({ name: opts.name, spaceId: opts.spaceId }); return 'new-desk'; },
}));
vi.mock('@/stores/useSpaceStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSpaces: () => [{ id: 'main', name: 'Main', main: true }, { id: 'eml', name: 'EML', main: false }],
  loadSpaces: async () => [],
}));
vi.mock('@/components/sidebar/useAllSessions', () => ({ useAllSessions: () => ({ sessions: fx.sessions, queued: [], refresh: () => {} }) }));
vi.mock('@/stores/useTurnStateStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTurnStore: () => ({ turns: fx.turns, seen: {} }),
}));
vi.mock('@/lib/task-board', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTaskBoard: () => ({ data: { counts: { inbox: 4 }, spaces: [{ id: 'main', name: 'Main', agents: ['atlas'] }], projects: [], tasks: [] } }),
}));
vi.mock('@/hooks/useUnreadAnswers', () => ({ useUnreadAnswers: () => [] }));
vi.mock('@/hooks/useAboutInfo', () => ({ useAboutInfo: () => ({ info: { version: '0.25.1', runMode: 'dev' }, failed: false }) }));
vi.mock('@/lib/useReviewCounts', () => ({
  useReviewCounts: () => ({ bySpace: new Map([['main', 2], ['eml', 1]]), total: 3, spaces: [] }),
}));

import { MOD } from '@/components/top-bar/shortcuts';
import { getTaskView } from '@/stores/useTaskViewStore';
import { getTopView, setTopView } from '@/stores/useTopViewStore';

import Sidebar from './Sidebar';

const mod = MOD === '⌘' ? { metaKey: true } : { ctrlKey: true };
const mount = (drawer?: { open: boolean; onClose: () => void }) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Sidebar onShowSettings={() => {}} drawer={drawer} />
  </QueryClientProvider>,
);
const panel = () => screen.getByRole('navigation', { name: 'Cockpit' });

beforeEach(() => {
  fx.activated = []; fx.panes = []; fx.created = [];
  fx.sessions = [
    { id: 's-work', summary: 'Guest checkout test' },
    { id: 's-asks', summary: 'Abandoned-cart emails' },
    { id: 's-failed', summary: 'Nightly report', attention: { kind: 'failed' } },
    { id: 's-new', summary: 'Idea list' },
    { id: 's-question', summary: 'Pricing question', attention: { kind: 'question' } },
  ];
  fx.turns = {
    's-work': { state: 'working', since: 'a' },
    's-asks': { state: 'waiting', since: 'b' },
    's-failed': { state: 'done', since: 'c' },
    's-new': { state: 'done', since: 'd' },
    's-question': { state: 'done', since: 'e' },
  };
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
  try { localStorage.clear(); } catch { /* no storage */ }
  localStorage.setItem('cockpit-sidebar-pinned', '1');
  setTopView('desks');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the sidebar', () => {
  it('lists Missions · Tasks · Brain · Inbox in that order, Brain and Inbox with their green counts', () => {
    mount();
    const rows = within(panel()).getAllByRole('button').map((b) => b.textContent ?? '');
    const nav = rows.filter((t) => /^(Missions|Tasks|Brain|Inbox)/.test(t));
    expect(nav).toEqual(['Missions', 'Tasks', 'Brain3', 'Inbox4']);
    expect(within(panel()).getByLabelText('3 to review')).toBeTruthy();
    expect(within(panel()).getByLabelText('4 waiting for you')).toBeTruthy();
  });

  it('draws no line above Settings', () => {
    mount();
    const foot = within(panel()).getByTitle(/^Settings/).parentElement;
    expect(foot?.className).not.toMatch(/border-t/);
  });

  it('opens the pages: Inbox and Tasks are the task board, Missions its own view', () => {
    mount();
    fireEvent.click(within(panel()).getByRole('button', { name: /^Inbox/ }));
    expect([getTopView(), getTaskView()]).toEqual(['tasks', 'inbox']);
    fireEvent.click(within(panel()).getByRole('button', { name: /^Tasks/ }));
    expect(getTopView()).toBe('tasks');
    expect(['mine', 'team', 'routines']).toContain(getTaskView());
    expect(['mine', 'team', 'routines']).toContain(localStorage.getItem('cockpit-task-board-view'));
    fireEvent.click(within(panel()).getByRole('button', { name: /^Missions/ }));
    expect(getTopView()).toBe('missions');
  });

  it('lists every desk in one list with its space tag and ⌘ number, and the DEV label', () => {
    mount();
    const desks = within(panel()).getByRole('group', { name: 'Desks' });
    const names = within(desks).getAllByTitle(/double-click to rename/).map((b) => b.textContent);
    expect(names).toEqual(['Growth', 'Support', 'Ideas', 'Pricing']);
    // The space tag stands right, next to the shortcut.
    expect(within(desks).getAllByText('Main')).toHaveLength(3);
    expect(within(desks).getByText('EML')).toBeTruthy();
    expect(within(desks).getByText(`${MOD}1`)).toBeTruthy();
    expect(within(desks).getByText(`${MOD}3`)).toBeTruthy();
    expect(within(panel()).getByText('DEV')).toBeTruthy();
  });

  it('shows one marker per closed desk, the strongest of its sessions', () => {
    mount();
    const desks = within(panel()).getByRole('group', { name: 'Desks' });
    expect(within(desks).getAllByLabelText('1 session asks you')).toHaveLength(2); // Growth: asks beats working; Pricing: ended with a question
    expect(within(desks).getByLabelText('A session stopped with an error')).toBeTruthy(); // Support
    expect(within(desks).getByLabelText('Finished, not looked at yet')).toBeTruthy(); // Ideas
  });

  it('folds a desk open to its chat sessions, each with its own marker, and hides the desk\'s', () => {
    mount();
    const desks = within(panel()).getByRole('group', { name: 'Desks' });
    fireEvent.click(within(desks).getByRole('button', { name: 'Show the sessions of Growth' }));
    expect(within(panel()).getByRole('button', { name: /Guest checkout test/ })).toBeTruthy();
    expect(within(panel()).getByRole('button', { name: /Abandoned-cart emails/ })).toBeTruthy();
    expect(within(desks).getAllByLabelText('1 session asks you')).toHaveLength(1); // only Pricing, folded
    expect(within(panel()).getByLabelText('An agent is working')).toBeTruthy();
    expect(within(panel()).getByLabelText('Asks you')).toBeTruthy();
    // The marker stands before the session's name.
    const row = within(panel()).getByRole('button', { name: /Abandoned-cart emails/ });
    expect(row.firstElementChild?.querySelector('[aria-label="Asks you"]')).toBeTruthy();
    fireEvent.click(within(panel()).getByRole('button', { name: /Abandoned-cart emails/ }));
    expect(fx.activated).toEqual(['d1']);
    expect(fx.panes).toEqual(['p2']);
  });

  it('opens the Nth desk of the list with ⌘N, across spaces', () => {
    mount();
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', key: '2', bubbles: true, ...mod })); });
    expect(fx.activated).toEqual(['d2']);
  });

  it('asks which space a new desk goes in', () => {
    mount();
    fireEvent.click(within(panel()).getByRole('button', { name: 'New desk' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'EML' }));
    expect(fx.created).toEqual([{ name: 'Desk 2', spaceId: 'eml' }]);
  });

  it('collapsed, shows a count as a dot and keeps the number in the tooltip', () => {
    localStorage.setItem('cockpit-sidebar-pinned', '0');
    mount();
    const brain = screen.getByRole('button', { name: 'Brain · 3 to review' });
    expect(brain.textContent).toBe('');
    expect(screen.getByRole('button', { name: 'Inbox · 4 waiting for you' }).textContent).toBe('');
  });

  it('tells the page whether it is kept open or a rail, so a window\'s list column can widen; hover is no change', () => {
    localStorage.setItem('cockpit-sidebar-pinned', '0');
    const { unmount } = mount();
    expect(document.documentElement.dataset.sidebar).toBe('rail');
    fireEvent.mouseEnter(document.querySelector('[data-sidebar]')!);
    expect(document.documentElement.dataset.sidebar).toBe('rail');
    fireEvent.click(screen.getByRole('button', { name: 'Pin the sidebar open', hidden: true }));
    expect(document.documentElement.dataset.sidebar).toBe('pinned');
    unmount();
    expect(document.documentElement.dataset.sidebar).toBeUndefined();
    mount({ open: true, onClose: () => {} });
    expect(document.documentElement.dataset.sidebar).toBeUndefined();
  });

  it('opens the New task window, empty, on With me; Cancel closes it', () => {
    mount();
    fireEvent.click(within(panel()).getByRole('button', { name: /^New task/ }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'New task' })).toBeTruthy();
    expect((within(dialog).getByRole('textbox', { name: 'What should happen?' }) as HTMLTextAreaElement).value).toBe('');
    expect(within(dialog).getByRole('radio', { name: 'With you' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox', { name: 'What should happen?' })).toBeNull();
  });
});

describe('the sidebar on a phone', () => {
  it('is a drawer with the same rows and a close button instead of the pin', () => {
    mount({ open: true, onClose: () => {} });
    const drawer = screen.getByRole('dialog', { name: 'Navigation' });
    expect(within(drawer).getByRole('button', { name: 'Close navigation' })).toBeTruthy();
    expect(within(drawer).queryByRole('button', { name: /Pin the sidebar|Sidebar pinned/ })).toBeNull();
    const rows = within(panel()).getAllByRole('button').map((b) => b.textContent ?? '').filter((t) => /^(Missions|Tasks|Brain|Inbox)/.test(t));
    expect(rows).toEqual(['Missions', 'Tasks', 'Brain3', 'Inbox4']);
  });

  it('closes after a pick', () => {
    let closed = 0;
    mount({ open: true, onClose: () => { closed++; } });
    fireEvent.click(within(panel()).getByRole('button', { name: /^Inbox/ }));
    expect(getTopView()).toBe('tasks');
    const desks = within(panel()).getByRole('group', { name: 'Desks' });
    fireEvent.click(within(desks).getAllByTitle(/double-click to rename/)[1]);
    expect(fx.activated).toEqual(['d2']);
    expect(closed).toBe(2);
  });
});
