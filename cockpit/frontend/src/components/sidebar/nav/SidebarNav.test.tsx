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

import { DeskList, PageNav } from './SidebarNav';
import { useDeskNav } from './useDeskNav';

let settingsOpened = 0;
function Nav() {
  useCockpitShortcuts(() => { settingsOpened++; });
  const desks = useDeskNav({ shortcuts: true });
  return <><PageNav /><DeskList desks={desks} /><ShortcutSheet /><input aria-label="Composer" /></>;
}
const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Nav /></QueryClientProvider>);
const mod = MOD === '⌘' ? { metaKey: true } : { ctrlKey: true };

beforeEach(() => {
  fx.activated = [];
  settingsOpened = 0;
  fx.sessions = [{ id: 's-failed', attention: { kind: 'failed' } }, { id: 's-asks', attention: { kind: 'question' } }];
  fx.turns = { 's-done': { state: 'done', since: 'a' }, 's-seen': { state: 'done', since: 'b' }, 's-failed': { state: 'done', since: 'c' }, 's-asks': { state: 'done', since: 'd' } };
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
  try { localStorage.clear(); } catch { /* no storage */ }
  setTopView('desks');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the sidebar navigation', () => {
  it('jumps to the Nth desk of the flat list with the modifier', () => {
    mount();
    fireEvent.keyDown(document, { code: 'Digit3', key: '3', ...mod });
    expect(fx.activated).toEqual(['d3']);
  });

  it('⌘. opens the Inbox, ⌘, Settings, ? the shortcut sheet; G then N picks Mine; nothing fires while typing', async () => {
    mount();
    fireEvent.keyDown(document, { key: '.', ...mod });
    expect([getTopView(), getTaskView()]).toEqual(['tasks', 'inbox']);
    fireEvent.keyDown(document, { key: ',', ...mod });
    expect(settingsOpened).toBe(1);
    fireEvent.keyDown(document, { key: 'g' });
    fireEvent.keyDown(document, { key: 'n' });
    expect(getTaskView()).toBe('mine');
    const composer = screen.getByRole('textbox', { name: 'Composer' });
    fireEvent.keyDown(composer, { key: 'g' });
    fireEvent.keyDown(composer, { key: 'p' });
    fireEvent.keyDown(composer, { key: '?' });
    expect(getTaskView()).toBe('mine');
    expect(screen.queryByText('Keyboard shortcuts')).toBeNull();
    await act(async () => { fireEvent.keyDown(document, { key: '?' }); });
    const sheet = await screen.findByText('Keyboard shortcuts');
    expect(sheet).toBeTruthy();
    const sheetDialog = screen.getByRole('dialog');
    for (const s of SHORTCUTS) expect(within(sheetDialog).getByText(s.label)).toBeTruthy();
  });
});
