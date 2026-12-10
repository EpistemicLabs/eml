// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadSpaces } from '@/stores/useSpaceStore';
import { showAgentInSettings, takeSpaceForSettings } from '../../hooks/useAgents';
import { SettingsNavProvider } from '../SettingsNav';
import AgentTab from './AgentTab';

// Settings › Agents: who the agent is (where it works, its persona, rules and people) and its stored skill list; a new
// agent from the right of the tabs. What its sessions run on, start with and may do is each space's.

const JUNO = {
  id: 'juno', name: 'Juno', brainId: 'b-juno', spaces: [{ id: 'main-id', name: 'Main' }],
  ownRuntime: true, chrome: true, skills: 'all',
  start: 'claude', ask: true,
  codex: { sandboxNetwork: false, reasoningEffort: 'default' },
  problem: null,
};
const NOVA = {
  id: 'nova', name: 'Nova', brainId: 'b-nova', spaces: [{ id: 'nova-id', name: 'Nova home' }],
  ownRuntime: true, chrome: false, skills: ['review', 'deploy'],
  start: 'claude', ask: false,
  codex: { sandboxNetwork: true, reasoningEffort: 'high' },
  problem: null,
};
const SACHI = {
  id: 'sachi', name: 'Sachi', brainId: 'b-sachi', spaces: [],
  ownRuntime: true, chrome: true, skills: 'all',
  start: 'claude', ask: true,
  problem: null,
};
const OLD = {
  id: 'old', name: 'Old', brainId: 'b-old', spaces: [{ id: 'old-id', name: 'Old work' }], ownRuntime: false, chrome: null, skills: null, problem: null,
  start: 'qwen', ask: true, codex: null,
};

const SUBS = [
  { id: 'sub-max', cli: 'claude', kind: 'token', name: 'Work Max', label: 'Claude Max', who: 'ada@example.com', agents: [{ id: 'juno', name: 'Juno' }], removable: false, removalProblem: null },
  { id: 'sub-pro', cli: 'claude', kind: 'token', name: 'Private Pro', label: 'Claude Pro', who: 'private@example.com', agents: [], removable: true, removalProblem: null },
  { id: 'sub-qwen', cli: 'qwen', kind: 'api', name: 'Qwen at MaaS', label: 'qwen3.8-27b', who: 'maas.example.com', agents: [{ id: 'nova', name: 'Nova' }], removable: false, removalProblem: null },
];

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let agents: unknown[];
let migration: Record<string, unknown>;
let patchAnswer: { status: number; body: unknown } | null;
let codexWide: Record<string, unknown>;

beforeEach(async () => {
  calls = [];
  agents = [JUNO, NOVA, SACHI, OLD];
  migration = { state: 'none', agents: [], held: [], memoryNotes: 0, unmatched: [], problems: [] };
  patchAnswer = null;
  codexWide = { sandboxNetwork: true, reasoningEffort: 'low', permissionMode: 'auto' };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.startsWith('/api/spaces')) {
      return Response.json({ spaces: [
        { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', problem: null, use: { claude: 'sub-max', codex: null, qwen: null } },
        { id: 'old-id', name: 'Old work', main: false, shared: false, agent: 'old', problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
      ] });
    }
    if (url.startsWith('/api/providers') && url.includes('login=work') && (method === 'GET' || method === 'PATCH')) {
      const provider = (id: string, signedIn: boolean, settings: Record<string, unknown> | null = null) => ({ id, label: id, version: '1', problem: null, problemHint: '', runtime: {}, signedIn, isDefault: false, settings });
      return Response.json({ providers: [
        provider('claude', true),
        provider('codex', false),
        provider('qwen', true, { baseUrl: 'https://h.example/v1', model: 'qwen3', apiKeySet: true, permissionMode: 'auto' }),
      ] });
    }
    if (url === '/api/providers' || url === '/api/providers/codex/settings') {
      if (method === 'PATCH') Object.assign(codexWide, JSON.parse(String(init?.body)));
      return Response.json({ providers: [{ id: 'codex', label: 'Codex', version: '1', problem: null, problemHint: '', runtime: {}, signedIn: true, isDefault: false, settings: { ...codexWide } }] });
    }
    if (url.startsWith('/api/providers/claude/sign-in') && method === 'POST') {
      return Response.json({ id: 'c1', state: 'waiting', url: 'https://example.com/oauth', userCode: null, takesCode: true, error: null });
    }
    if (url === '/api/subscriptions') return Response.json({ subscriptions: SUBS });
    if (url.includes('/brain/')) return Response.json({ count: 0, engrams: [] });
    if (url.startsWith('/api/runtime-migration')) return Response.json(migration);
    if (url.startsWith('/api/providers/codex/sign-in') && method === 'POST') {
      return Response.json({ id: 'a1', state: 'waiting', url: 'https://example.com/device', userCode: 'ABCD', takesCode: false, error: null });
    }
    if (url === '/api/agents' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { name: string };
      const made = { ...JUNO, id: body.name.toLowerCase(), name: body.name, spaces: [] };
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

let opened: string[] = [];

const renderTab = async () => {
  opened = [];
  await act(async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SettingsNavProvider value={(tab) => opened.push(tab)}><AgentTab /></SettingsNavProvider>
      </QueryClientProvider>,
    );
  });
};

const patches = () => calls.filter((c) => c.method === 'PATCH');

describe('Settings › Agents › Details', () => {
  it('names the spaces it works in as links to their pages, and nothing of what they run on or may do', async () => {
    await renderTab();
    const details = await screen.findByRole('region', { name: 'Details' });
    fireEvent.click(within(details).getByRole('button', { name: 'Open Main' }));
    expect(opened).toEqual(['spaces']);
    expect(takeSpaceForSettings()).toBe('main-id');
    expect(screen.queryByRole('region', { name: 'Runs on' })).toBeNull();
    expect(screen.queryByText('Starts with')).toBeNull();
    expect(screen.queryByRole('switch', { name: /Ask before risky actions/ })).toBeNull();
    expect(screen.queryByRole('switch', { name: /Chrome/ })).toBeNull();
  });
});

describe('Settings › Agents › Skills', () => {
  it('keeps the skill list of an agent', async () => {
    await renderTab();
    fireEvent.click(await screen.findByRole('radio', { name: 'Chosen' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Skills of Juno' }), { target: { value: 'review, deploy ,' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save skills' }));
    await waitFor(() => expect(patches()[0]).toEqual({ url: '/api/agents/juno', method: 'PATCH', body: { skills: ['review', 'deploy'] } }));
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
    showAgentInSettings('nova');
    await renderTab();
    fireEvent.click(await screen.findByRole('radio', { name: 'All' }));
    expect(await screen.findByText("This agent's record is from before version 2; the migration brings it up first.")).toBeTruthy();
  });

  it('shows why an agent\'s sessions can\'t start, as the host says it', async () => {
    agents = [{ ...JUNO, problem: 'Its record cannot be read as JSON.' }];
    await renderTab();
    expect(await screen.findByText(/Its record cannot be read as JSON\./)).toBeTruthy();
  });

  it('explains why an agent without its own runtime cannot start sessions', async () => {
    showAgentInSettings('old');
    await renderTab();
    expect(await screen.findByText('This agent needs its own runtime before it can start sessions.')).toBeTruthy();
  });
});

describe('Settings › Agents › New agent', () => {
  it('opens its form under the tabs from the right of them, creates the agent by its name alone and shows it', async () => {
    await renderTab();
    expect(screen.queryByRole('textbox', { name: 'Name of the new agent' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'New agent' }));
    expect(screen.getByText(/its sessions run on that space's subscriptions\./)).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of the new agent' }), { target: { value: 'Vera' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(calls.find((c) => c.url === '/api/agents' && c.method === 'POST')?.body).toEqual({ name: 'Vera' });
    await waitFor(() => expect(screen.getByRole('tab', { name: /Vera/ }).getAttribute('aria-selected')).toBe('true'));
    expect(screen.queryByRole('textbox', { name: 'Name of the new agent' })).toBeNull();
  });

  it('says under the field when the name is taken, and Cancel closes the form', async () => {
    await renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'New agent' }));
    calls.length = 0;
    const answer = { error: { code: 'AGENT_EXISTS', message: 'There is already an agent or a person named "juno".' } };
    vi.mocked(fetch).mockImplementationOnce(async () => Response.json(answer, { status: 409 }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of the new agent' }), { target: { value: 'Juno' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(await screen.findByText('There is already an agent or a person named "juno".')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox', { name: 'Name of the new agent' })).toBeNull();
  });
});
