// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const fx = vi.hoisted(() => ({
  activated: [] as string[],
  sessions: [] as Array<{ id: string; attention?: { kind: string } }>,
  turns: {} as Record<string, { state: string; since: string }>,
}));

vi.mock('@/stores/usePaneStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDesks: () => [
    { id: 'd1', name: 'SEO', spaceId: null, panes: [{ id: 'p1', sessionId: 's-done' }, { id: 'p2', sessionId: 's-seen' }] },
    { id: 'd2', name: 'Desk 1', spaceId: null, panes: [{ id: 'p3', sessionId: 's-failed' }] },
    { id: 'd3', name: 'Desk 1', spaceId: 'eml', panes: [{ id: 'p4', sessionId: 's-asks' }] },
  ],
  useActiveDeskId: () => 'd1',
  useActiveSpaceId: () => null,
  activateDesk: (id: string) => { fx.activated.push(id); },
  activateSpace: () => {},
}));
vi.mock('@/stores/useSpaceStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSpaces: () => [{ id: 'main', name: 'Main', main: true }, { id: 'eml', name: 'EML', main: false }],
  loadSpaces: async () => [],
}));
vi.mock('@/components/sidebar/useAllSessions', () => ({ useAllSessions: () => ({ sessions: fx.sessions, queued: [], refresh: () => {} }) }));
vi.mock('@/stores/useTurnStateStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTurnStore: () => ({ turns: fx.turns, seen: { 's-seen': 'b' } }),
}));

import { getTaskView } from '@/stores/useTaskViewStore';
import { getTopView, setTopView } from '@/stores/useTopViewStore';

import { ShortcutSheet } from '@/components/top-bar/ShortcutSheet';
import { MOD, SHORTCUTS } from '@/components/top-bar/shortcuts';
import { useCockpitShortcuts } from '@/components/top-bar/useCockpitShortcuts';

import { DeskList, NavRail, PageNav, SearchTasks } from './SidebarNav';
import { useDeskNav } from './useDeskNav';

let settingsOpened = 0;
let answered: string[] = [];
function Nav() {
  useCockpitShortcuts(() => { settingsOpened++; });
  const desks = useDeskNav({ shortcuts: true });
  return (
    <>
      <PageNav /><DeskList desks={desks} /><ShortcutSheet /><input aria-label="Composer" />
      {/* Like a chat question in focus: its own letters answer it (ReplyBlocks). */}
      <div role="group" aria-label="Question" tabIndex={0}
        onKeyDown={(e) => { if (['y', 'n', 'c', 'd', 'i'].includes(e.key)) { e.preventDefault(); answered.push(e.key); } }} />
    </>
  );
}
const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Nav /></QueryClientProvider>);
function Rail() {
  return <NavRail desks={useDeskNav()} onOpen={() => {}} onNewTask={() => {}} onShowSettings={() => {}} onOpenInvite={() => {}} />;
}
const mod = MOD === '⌘' ? { metaKey: true } : { ctrlKey: true };

beforeEach(() => {
  fx.activated = [];
  settingsOpened = 0;
  answered = [];
  fx.sessions = [{ id: 's-failed', attention: { kind: 'failed' } }, { id: 's-asks', attention: { kind: 'question' } }];
  fx.turns = { 's-done': { state: 'done', since: 'a' }, 's-seen': { state: 'done', since: 'b' }, 's-failed': { state: 'done', since: 'c' }, 's-asks': { state: 'done', since: 'd' } };
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
  try { localStorage.clear(); } catch { /* no storage */ }
  setTopView('desks');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the sidebar navigation', () => {
  it('names its search row Search, with the key that opens it too', () => {
    render(<SearchTasks />);
    const row = screen.getByRole('button', { name: /^Search/ });
    expect(row.textContent).toBe(`Search${MOD}K`);
    expect(row.getAttribute('title')).toBe(`Search (${MOD}K)`);
  });

  it('opens the search unfiltered, as ⌘K does, from its row and from the rail', () => {
    const seen: unknown[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener('cockpit:task-search', listener);
    render(<QueryClientProvider client={new QueryClient()}><SearchTasks /><Rail /></QueryClientProvider>);
    for (const button of screen.getAllByRole('button', { name: /^Search/ })) fireEvent.click(button);
    window.removeEventListener('cockpit:task-search', listener);
    expect(seen).toEqual([{ filter: null }, { filter: null }]);
  });

  it('jumps to the Nth desk of the flat list with the modifier', () => {
    mount();
    fireEvent.keyDown(document, { code: 'Digit3', key: '3', ...mod });
    expect(fx.activated).toEqual(['d3']);
  });

  it('⌘. opens the Inbox, ⌘, Settings, ? the shortcut sheet; G then K opens Tasks; nothing fires while typing', async () => {
    mount();
    fireEvent.keyDown(document, { key: '.', ...mod });
    expect([getTopView(), getTaskView()]).toEqual(['tasks', 'inbox']);
    fireEvent.keyDown(document, { key: ',', ...mod });
    expect(settingsOpened).toBe(1);
    setTopView('desks');
    fireEvent.keyDown(document, { key: 'g' });
    fireEvent.keyDown(document, { key: 'k' });
    expect([getTopView(), getTaskView()]).toEqual(['tasks', 'mine']);
    const composer = screen.getByRole('textbox', { name: 'Composer' });
    fireEvent.keyDown(composer, { key: 'g' });
    fireEvent.keyDown(composer, { key: 'i' });
    fireEvent.keyDown(composer, { key: '?' });
    expect(getTaskView()).toBe('mine');
    expect(screen.queryByText('Keyboard shortcuts')).toBeNull();
    await act(async () => { fireEvent.keyDown(document, { key: '?' }); });
    const sheet = await screen.findByText('Keyboard shortcuts');
    expect(sheet).toBeTruthy();
    const sheetDialog = screen.getByRole('dialog');
    for (const s of SHORTCUTS) expect(within(sheetDialog).getByText(s.label)).toBeTruthy();
  });

  it('G then M, B, I and D go to Missions, Brain, the Inbox and back to the desk; G N and G P are gone', () => {
    mount();
    const go = (key: string) => { fireEvent.keyDown(document, { key: 'g' }); fireEvent.keyDown(document, { key }); };
    go('m'); expect(getTopView()).toBe('missions');
    go('b'); expect(getTopView()).toBe('brain');
    go('i'); expect([getTopView(), getTaskView()]).toEqual(['tasks', 'inbox']);
    go('d'); expect(getTopView()).toBe('desks');
    go('n'); go('p'); expect(getTopView()).toBe('desks');
  });

  it('the key after G belongs to the G sequence even on a focused question; without G the question takes it', () => {
    mount();
    const question = screen.getByRole('group', { name: 'Question' });
    fireEvent.keyDown(question, { key: 'd' });
    expect(answered).toEqual(['d']);
    setTopView('brain');
    fireEvent.keyDown(question, { key: 'g' });
    fireEvent.keyDown(question, { key: 'd' });
    expect(getTopView()).toBe('desks');
    fireEvent.keyDown(question, { key: 'g' });
    fireEvent.keyDown(question, { key: 'i' });
    expect([getTopView(), getTaskView()]).toEqual(['tasks', 'inbox']);
    expect(answered).toEqual(['d']);
    // A key G does not know goes on to the question.
    fireEvent.keyDown(question, { key: 'g' });
    fireEvent.keyDown(question, { key: 'y' });
    expect(answered).toEqual(['d', 'y']);
  });

  it('every page row names its G key in the tooltip', () => {
    mount();
    for (const [label, key] of [['Missions', 'M'], ['Tasks', 'K'], ['Brain', 'B'], ['Inbox', 'I']]) {
      expect(document.querySelector(`[title^="${label} (G then ${key})"]`)).toBeTruthy();
    }
  });
});
