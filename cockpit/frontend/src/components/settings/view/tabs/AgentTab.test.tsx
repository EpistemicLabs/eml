// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadSpaces } from '@/stores/useSpaceStore';
import { showAgentInSettings, takeModelsForSettings } from '../../hooks/useAgents';
import AgentTab from './AgentTab';

// Settings › Agents: per agent its login, its sign-in per CLI, Chrome and skills; a new agent; undoing the move.

const JUNO = {
  id: 'juno', name: 'Juno', brainId: 'b-juno', spaces: [{ id: 'main-id', name: 'Main' }],
  ownRuntime: true, login: 'home', chrome: true, skills: 'all', signedIn: { claude: true, codex: false, qwen: false }, qwenEndpoint: null, problem: null,
};
const NOVA = {
  id: 'nova', name: 'Nova', brainId: 'b-nova', spaces: [{ id: 'nova-id', name: 'Nova home' }],
  ownRuntime: true, login: 'work', chrome: false, skills: ['review', 'deploy'], signedIn: { claude: false, qwen: true },
  qwenEndpoint: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3.8:9b' }, problem: 'Claude Code is not signed in in its folder.',
};
const OLD = {
  id: 'old', name: 'Old', brainId: 'b-old', spaces: [], ownRuntime: false, login: null, chrome: null, skills: null, signedIn: null, problem: null,
};

const LOGIN = (id: string, label: string) => ({ id, label, home: id === 'home', default: id === 'home', spaces: [], agents: [], providers: {}, removalProblem: null });

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let agents: unknown[];
let migration: Record<string, unknown>;
let patchAnswer: { status: number; body: unknown } | null;
let undoRefusal: unknown;
let undoProblems: string[];
let migrationAfterUndo: typeof migration | null;

beforeEach(async () => {
  calls = [];
  agents = [JUNO, NOVA, OLD];
  migration = { state: 'none', agents: [], held: [], memoryNotes: 0, unmatched: [], problems: [] };
  patchAnswer = null;
  undoRefusal = null;
  undoProblems = [];
  migrationAfterUndo = null;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.startsWith('/api/spaces')) return Response.json({ spaces: [{ id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', ownRuntime: true, login: null }] });
    if (url.startsWith('/api/logins')) return Response.json({ logins: [LOGIN('home', 'Home'), LOGIN('work', 'Work')], defaultId: 'home' });
    if (url.includes('/brain/')) return Response.json({ count: 0, engrams: [] });
    if (url === '/api/runtime-migration/undo') {
      if (migrationAfterUndo) migration = migrationAfterUndo;
      return undoRefusal ? Response.json(undoRefusal, { status: 409 }) : Response.json({ state: 'undone', problems: undoProblems });
    }
    if (url.startsWith('/api/runtime-migration')) return Response.json(migration);
    if (url.startsWith('/api/providers/codex/sign-in') && method === 'POST') {
      return Response.json({ id: 'a1', state: 'waiting', url: 'https://example.com/device', userCode: 'ABCD', takesCode: false, error: null });
    }
    if (url === '/api/agents' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { name: string; login: string };
      const made = { ...JUNO, id: body.name.toLowerCase(), name: body.name, login: body.login, spaces: [] };
      agents = [...agents, made];
      return Response.json({ agent: made }, { status: 201 });
    }
    if (url.startsWith('/api/agents/') && method === 'PATCH') {
      if (patchAnswer) return Response.json(patchAnswer.body, { status: patchAnswer.status });
      return Response.json({ agent: JUNO });
    }
    if (url === '/api/agents') return Response.json({ handle: 'alex', name: 'Alex', agents });
    return Response.json({});
  }));
  await loadSpaces();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderTab = async (onOpenModels?: () => void) => {
  await act(async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AgentTab onOpenModels={onOpenModels} /></QueryClientProvider>);
  });
};

const patches = () => calls.filter((c) => c.method === 'PATCH');

describe('Settings › Agents › Login and tools', () => {
  it('shows the agent\'s login and its sign-in per CLI', async () => {
    await renderTab();
    const login = await screen.findByRole('combobox', { name: 'Login of Juno' }) as HTMLSelectElement;
    expect(login.value).toBe('home');
    expect(screen.getByText('Claude Code')).toBeTruthy();
    expect(screen.getByText('Signed in')).toBeTruthy();
    expect(screen.getByText('Codex')).toBeTruthy();
    expect(screen.getByText('Not signed in')).toBeTruthy();
  });

  it('shows Qwen Code\'s endpoint on the agent\'s login instead of a sign-in, and opens its settings there', async () => {
    const openModels = vi.fn();
    await renderTab(openModels);
    expect(await screen.findByText('No endpoint set')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Set up Qwen Code for Juno' }));
    expect(openModels).toHaveBeenCalledTimes(1);
    expect(takeModelsForSettings()).toEqual({ provider: 'qwen', login: 'home' });
    fireEvent.click(screen.getByRole('tab', { name: /Nova/ }));
    expect(await screen.findByText('127.0.0.1:11434, model qwen3.8:9b')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change Qwen Code for Nova' }));
    expect(takeModelsForSettings()).toEqual({ provider: 'qwen', login: 'work' });
  });

  it('changes the agent\'s login', async () => {
    await renderTab();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Login of Juno' }), { target: { value: 'work' } });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/agents/juno', method: 'PATCH', body: { login: 'work' } }]));
  });

  it('signs a CLI in into the agent\'s own folders', async () => {
    await renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Codex' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/providers/codex/sign-in?agent=juno')).toBe(true));
  });

  it('switches Chrome and the skills', async () => {
    await renderTab();
    fireEvent.click(await screen.findByRole('switch', { name: 'Chrome for Juno' }));
    await waitFor(() => expect(patches()[0]).toEqual({ url: '/api/agents/juno', method: 'PATCH', body: { chrome: false } }));
    fireEvent.click(screen.getByRole('radio', { name: 'Chosen' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Skills of Juno' }), { target: { value: 'review, deploy ,' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save skills' }));
    await waitFor(() => expect(patches()[1]).toEqual({ url: '/api/agents/juno', method: 'PATCH', body: { skills: ['review', 'deploy'] } }));
  });

  it('shows the chosen skills of an agent that has a list, and goes back to all', async () => {
    showAgentInSettings('nova');
    await renderTab();
    expect((await screen.findByRole('textbox', { name: 'Skills of Nova' }) as HTMLInputElement).value).toBe('review, deploy');
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    await waitFor(() => expect(patches()[0]).toEqual({ url: '/api/agents/nova', method: 'PATCH', body: { skills: 'all' } }));
  });

  it('says why a change was refused, in the host\'s words', async () => {
    patchAnswer = { status: 409, body: { error: { code: 'RECORD_V1', message: "This agent's record is from before version 2; the migration brings it up first." } } };
    await renderTab();
    fireEvent.click(await screen.findByRole('switch', { name: 'Chrome for Juno' }));
    expect(await screen.findByText("This agent's record is from before version 2; the migration brings it up first.")).toBeTruthy();
  });

  it('shows why an agent\'s sessions can\'t start', async () => {
    showAgentInSettings('nova');
    await renderTab();
    expect(await screen.findByText(/Claude Code is not signed in in its folder\./)).toBeTruthy();
  });

  it('says an agent without its own environment uses the space\'s login, with nothing to switch', async () => {
    showAgentInSettings('old');
    await renderTab();
    expect(await screen.findByText(/uses the login of the space it works in/)).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Chrome for Old' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Login of Old' })).toBeNull();
  });
});

describe('Settings › Agents › New agent', () => {
  it('creates an agent on the login picked, the default first, and shows it', async () => {
    await renderTab();
    const login = await screen.findByRole('combobox', { name: 'Login for the new agent' }) as HTMLSelectElement;
    expect(login.value).toBe('home');
    fireEvent.change(login, { target: { value: 'work' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of the new agent' }), { target: { value: 'Vera' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(calls.find((c) => c.url === '/api/agents' && c.method === 'POST')?.body).toEqual({ name: 'Vera', login: 'work' });
    await waitFor(() => expect(screen.getByRole('tab', { name: /Vera/ }).getAttribute('aria-selected')).toBe('true'));
  });
});

describe('Settings › Agents › Undo the move', () => {
  it('is offered only after the move, and undoes it after a confirm', async () => {
    await renderTab();
    await screen.findByRole('combobox', { name: 'Login of Juno' });
    expect(screen.queryByRole('button', { name: 'Undo the move' })).toBeNull();
    cleanup();
    migration = { ...migration, state: 'applied', at: '2026-12-06T10:00:00.000Z' };
    await renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo the move' }));
    expect(calls.some((c) => c.url === '/api/runtime-migration/undo')).toBe(false);
    expect(screen.getByText(/back to the folders they used before/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })); });
    expect(calls.some((c) => c.url === '/api/runtime-migration/undo' && c.method === 'POST')).toBe(true);
  });

  it('says which chats started since are kept', async () => {
    migration = { ...migration, state: 'applied', at: '2026-12-06T10:00:00.000Z' };
    undoProblems = ['Chats started since the migration are kept: c1, c2.'];
    await renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo the move' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })); });
    expect(await screen.findByText('Chats started since the migration are kept: c1, c2.')).toBeTruthy();
  });

  it('keeps the message of a failed undo while the migration now reads as unfinished', async () => {
    migration = { ...migration, state: 'applied', at: '2026-12-06T10:00:00.000Z' };
    undoRefusal = { error: { code: 'MIGRATION_ERROR', message: 'The undo stopped: disk gone.' } };
    migrationAfterUndo = { ...migration, state: 'planned', problems: ['A run was cut off; the next start finishes it.'] };
    await renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo the move' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })); });
    expect(await screen.findByText('The undo stopped: disk gone.')).toBeTruthy();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.getByText('The undo stopped: disk gone.')).toBeTruthy();
  });

  it('shows the host\'s message when it refuses the undo', async () => {
    migration = { ...migration, state: 'applied', at: '2026-12-06T10:00:00.000Z' };
    undoRefusal = { error: { code: 'SESSIONS_RUNNING', message: 'Sessions are running. Stop them first, then undo the move.' } };
    await renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo the move' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })); });
    expect(await screen.findByText('Sessions are running. Stop them first, then undo the move.')).toBeTruthy();
  });
});
