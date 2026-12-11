// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const fx = vi.hoisted(() => ({ started: [] as unknown[], resumed: [] as unknown[], providers: [] as unknown[], models: [] as unknown[], fallback: false }));

vi.mock('@/stores/usePaneStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDeskOfPane: () => ({ id: 'd1', name: 'Desk 1', spaceId: null, panes: [] }),
  lastProjectOfDesk: () => 'bp-cs',
  startSessionInPane: (paneId: string, opts: object) => { fx.started.push({ paneId, ...opts }); return 'x'; },
  resumeSessionInPane: (paneId: string, opts: object) => { fx.resumed.push({ paneId, ...opts }); },
}));
vi.mock('@/stores/useSpaceStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSpaces: () => [{ id: 'main', name: 'Main', main: true }],
}));
vi.mock('@/components/sidebar/useAllSessions', () => ({ useAllSessions: () => ({
  sessions: [{ id: 's-ask', __projectId: 'bp-northwind', spaceId: 'main', lastActivity: '2026-11-20T09:00:00Z', summary: 'Northwind: Max reply check', attention: { kind: 'question' } }],
  queued: [], refresh: () => {},
}) }));

import { NEW_TASK_EVENT, type NewTaskPrefill } from '@/lib/new-task';

import { setLauncherProjects } from './launcher-projects';
import { SessionLauncher } from './SessionLauncher';

const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SessionLauncher paneId="p1" /></QueryClientProvider>);

const yes = { supported: true };
const agent = (id: string, label: string, over: object = {}) => ({
  id, label, version: '1.0.0', problem: null, signedIn: true, isDefault: false,
  capabilities: { chat: yes, endTurnTool: yes, messaging: yes }, ...over,
});

beforeEach(() => {
  fx.started = []; fx.resumed = []; fx.fallback = false;
  fx.providers = [
    agent('claude', 'Claude Code', { isDefault: true }),
    agent('codex', 'Codex'),
    agent('qwen', 'Qwen Code', { capabilities: { chat: { supported: false, reason: 'Terminal only.' }, endTurnTool: yes, messaging: yes } }),
  ];
  fx.models = [
    { id: 'claude', models: [{ id: 'opus', label: 'Opus 5.5', description: '', resolved: null }] },
    { id: 'codex', models: [{ id: 'gpt-6-luna', label: 'GPT-6 Luna', description: '', resolved: null }] },
  ];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/providers') return new Response(JSON.stringify({ providers: fx.providers }));
    if (url === '/api/providers/models') return new Response(JSON.stringify({ providers: fx.models }));
    if (url === '/api/terminal-fallback') return new Response(JSON.stringify({ enabled: fx.fallback }));
    return new Response('{}', { status: 404 });
  }));
  setLauncherProjects([
    { projectId: 'bp-cs', displayName: 'CS Dashboard Tools', fullPath: '/w/cs' },
    { projectId: 'bp-northwind', displayName: 'Northwind', fullPath: '/w/v' },
  ]);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the empty pane\'s launcher', () => {
  it('offers no form any more: its New task button opens the New task window on this desk and pane, With me', () => {
    const opened: NewTaskPrefill[] = [];
    const listen = (e: Event) => { opened.push((e as CustomEvent<NewTaskPrefill>).detail); };
    window.addEventListener(NEW_TASK_EVENT, listen);
    try {
      mount();
      expect(screen.queryByRole('textbox')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'New task' }));
      expect(opened).toEqual([{ mode: 'with_me', paneId: 'p1', deskId: 'd1', spaceId: 'main', projectId: 'bp-cs' }]);
    } finally {
      window.removeEventListener(NEW_TASK_EVENT, listen);
    }
  });

  it('continues a session of the space in this pane, marking the ones that ask you something', () => {
    mount();
    const row = screen.getByRole('button', { name: /Northwind: Max reply check/ });
    expect(row.textContent).toContain('waits for you');
    fireEvent.click(row);
    expect(fx.resumed).toEqual([{ paneId: 'p1', projectId: 'bp-northwind', sessionId: 's-ask' }]);
  });
});
