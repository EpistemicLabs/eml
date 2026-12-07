// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// On a Mac the sidebar's ⌘N and ⌘1–9 take ⌘ only: Ctrl stays the terminal's (Ctrl+N is readline's next line).

const fx = vi.hoisted(() => ({
  activated: [] as string[],
  panes: [] as string[],
  created: [] as Array<{ name: string; spaceId: string | null | undefined }>,
  sessions: [] as Array<{ id: string; summary?: string; attention?: { kind: string } }>,
  turns: {} as Record<string, { state: string; since: string }>,
}));

vi.mock('@/components/command-palette/paletteSearch', async (importOriginal) => ({ ...(await importOriginal<object>()), detectMac: () => true }));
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

import { setTopView } from '@/stores/useTopViewStore';

import Sidebar from './Sidebar';

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Sidebar onShowSettings={() => {}} />
  </QueryClientProvider>,
);
const key = (init: KeyboardEventInit) => act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });

beforeEach(() => {
  fx.activated = [];
  fx.sessions = [];
  fx.turns = {};
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
  // An installed app, where ⌘N reaches the page.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('standalone'), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  try { localStorage.clear(); } catch { /* no storage */ }
  localStorage.setItem('cockpit-sidebar-pinned', '1');
  setTopView('desks');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the sidebar\'s shortcuts on a Mac', () => {
  it('Ctrl+1 and Ctrl+N do nothing', () => {
    mount();
    key({ code: 'Digit1', key: '1', ctrlKey: true });
    key({ key: 'n', ctrlKey: true });
    expect(fx.activated).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('⌘1 opens the first desk and ⌘N New task', () => {
    mount();
    key({ code: 'Digit1', key: '1', metaKey: true });
    expect(fx.activated).toEqual(['d1']);
    key({ key: 'n', metaKey: true });
    expect(screen.getByRole('heading', { name: 'New task' })).toBeTruthy();
  });
});
