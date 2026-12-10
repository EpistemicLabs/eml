// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadSpaces } from '@/stores/useSpaceStore';
import { showAgentInSettings, takeAddForSettings } from '../../hooks/useAgents';
import AgentTab from './AgentTab';

// Settings › Agents: per agent what it runs on (a Claude Code subscription, its own Codex sign-in, a Qwen Code API),
// the CLI it starts with, whether it asks before risky actions, Chrome and skills; a new agent; undoing the move.

const JUNO = {
  id: 'juno', name: 'Juno', brainId: 'b-juno', spaces: [{ id: 'main-id', name: 'Main' }],
  ownRuntime: true, chrome: true, skills: 'all',
  use: { claude: 'sub-max', codex: 'own', qwen: null }, start: 'claude', ask: true,
  codex: { sandboxNetwork: false, reasoningEffort: 'default' },
  ready: { claude: true, codex: true, qwen: false },
  accounts: { claude: null, codex: { email: 'go@example.com', plan: 'go' } },
  signedIn: { claude: false, codex: true, qwen: false }, problem: null,
};
const NOVA = {
  id: 'nova', name: 'Nova', brainId: 'b-nova', spaces: [{ id: 'nova-id', name: 'Nova home' }],
  ownRuntime: true, chrome: false, skills: ['review', 'deploy'],
  use: { claude: null, codex: 'own', qwen: 'sub-qwen' }, start: 'claude', ask: false,
  codex: { sandboxNetwork: true, reasoningEffort: 'high' },
  ready: { claude: false, codex: false, qwen: true },
  accounts: { claude: null, codex: null },
  signedIn: { claude: false, codex: false, qwen: false }, problem: null,
};
const SACHI = {
  id: 'sachi', name: 'Sachi', brainId: 'b-sachi', spaces: [],
  ownRuntime: true, chrome: true, skills: 'all',
  use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude', ask: true,
  ready: { claude: true, codex: false, qwen: false },
  accounts: { claude: { email: 'sachi@example.com', plan: 'max' }, codex: null },
  signedIn: { claude: true, codex: false, qwen: false }, problem: null,
};
const OLD = {
  id: 'old', name: 'Old', brainId: 'b-old', spaces: [{ id: 'old-id', name: 'Old work' }], ownRuntime: false, chrome: null, skills: null, signedIn: null, problem: null,
  use: null, start: 'qwen', ask: true, codex: null, ready: null, accounts: null,
};

const SUBS = [
  { id: 'sub-max', cli: 'claude', kind: 'token', name: 'Work Max', label: 'Claude Max', who: 'ada@example.com', agents: [{ id: 'juno', name: 'Juno' }], removable: false, removalProblem: null },
  { id: 'sub-pro', cli: 'claude', kind: 'token', name: 'Private Pro', label: 'Claude Pro', who: 'private@example.com', agents: [], removable: true, removalProblem: null },
  { id: 'own:claude:sachi', cli: 'claude', kind: 'own', name: "Claude Max · sachi@example.com · Sachi's own sign-in", label: 'Claude Max', who: 'sachi@example.com', agents: [{ id: 'sachi', name: 'Sachi' }], removable: false, removalProblem: null },
  { id: 'sub-qwen', cli: 'qwen', kind: 'api', name: 'Qwen at MaaS', label: 'qwen3.8-27b', who: 'maas.example.com', agents: [{ id: 'nova', name: 'Nova' }], removable: false, removalProblem: null },
];

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let agents: unknown[];
let migration: Record<string, unknown>;
let patchAnswer: { status: number; body: unknown } | null;
let undoRefusal: unknown;
let undoProblems: string[];
let migrationAfterUndo: typeof migration | null;
let codexWide: Record<string, unknown>;

beforeEach(async () => {
  calls = [];
  agents = [JUNO, NOVA, SACHI, OLD];
  migration = { state: 'none', agents: [], held: [], memoryNotes: 0, unmatched: [], problems: [] };
  patchAnswer = null;
  undoRefusal = null;
  undoProblems = [];
  migrationAfterUndo = null;
  codexWide = { sandboxNetwork: true, reasoningEffort: 'low', permissionMode: 'auto' };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.startsWith('/api/spaces')) {
      return Response.json({ spaces: [
        { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', ownRuntime: true, login: null },
        { id: 'old-id', name: 'Old work', main: false, shared: false, agent: 'old', ownRuntime: false, login: { id: 'work', label: 'Work' } },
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
    if (url === '/api/runtime-migration/undo') {
      if (migrationAfterUndo) migration = migrationAfterUndo;
      return undoRefusal ? Response.json(undoRefusal, { status: 409 }) : Response.json({ state: 'undone', problems: undoProblems });
    }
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

const renderTab = async (onOpenSubscriptions?: () => void) => {
  await act(async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AgentTab onOpenSubscriptions={onOpenSubscriptions} /></QueryClientProvider>);
  });
};

const CONNECTORS_NOTE = 'Runs without your claude.ai connectors (Slack, Google Drive and others). An agent gets them with its own sign-in.';
const patches = () => calls.filter((c) => c.method === 'PATCH');
const optionLabels = (select: HTMLElement) => Array.from((select as HTMLSelectElement).options).map((o) => o.textContent);

describe('Settings › Agents › Subscriptions & APIs', () => {
  it('shows the Claude Code subscription the agent runs on by its name, with the others to pick from', async () => {
    await renderTab();
    const claude = await screen.findByRole('combobox', { name: 'Claude Code subscription for Juno' }) as HTMLSelectElement;
    await waitFor(() => expect(claude.value).toBe('sub-max'));
    expect(optionLabels(claude)).toEqual(['None', 'Its own sign-in', 'Work Max', 'Private Pro', 'Add a subscription…']);
  });

  it('says an agent on a signed-in-once subscription runs without the claude.ai connectors', async () => {
    await renderTab();
    const claude = await screen.findByRole('combobox', { name: 'Claude Code subscription for Juno' }) as HTMLSelectElement;
    await waitFor(() => expect(claude.value).toBe('sub-max'));
    expect(screen.getByText(CONNECTORS_NOTE)).toBeTruthy();
  });

  it('says nothing of connectors for an agent on its own sign-in, on none, or for Qwen Code', async () => {
    showAgentInSettings('sachi');
    await renderTab();
    const sachi = await screen.findByRole('combobox', { name: 'Claude Code subscription for Sachi' }) as HTMLSelectElement;
    await waitFor(() => expect(sachi.value).toBe('own'));
    expect(screen.queryByText(CONNECTORS_NOTE)).toBeNull();
    cleanup();
    // Nova: no Claude Code subscription, and a Qwen Code API.
    showAgentInSettings('nova');
    await renderTab();
    const qwen = await screen.findByRole('combobox', { name: 'Qwen Code API for Nova' }) as HTMLSelectElement;
    await waitFor(() => expect(qwen.value).toBe('sub-qwen'));
    expect(screen.queryByText(CONNECTORS_NOTE)).toBeNull();
  });

  it('offers its own Claude Code sign-in to an agent that never signed in', async () => {
    showAgentInSettings('nova');
    await renderTab();
    const claude = await screen.findByRole('combobox', { name: 'Claude Code subscription for Nova' }) as HTMLSelectElement;
    await waitFor(() => expect(optionLabels(claude)).toContain('Its own sign-in'));
    expect(claude.value).toBe('');
    fireEvent.change(claude, { target: { value: 'own' } });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/agents/nova', method: 'PATCH', body: { use: { claude: 'own' } } }]));
  });

  it('puts the agent on another subscription, or on none', async () => {
    await renderTab();
    const claude = await screen.findByRole('combobox', { name: 'Claude Code subscription for Juno' });
    await waitFor(() => expect(optionLabels(claude)).toContain('Private Pro'));
    fireEvent.change(claude, { target: { value: 'sub-pro' } });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/agents/juno', method: 'PATCH', body: { use: { claude: 'sub-pro' } } }]));
    fireEvent.change(claude, { target: { value: '' } });
    await waitFor(() => expect(patches()[1]).toEqual({ url: '/api/agents/juno', method: 'PATCH', body: { use: { claude: null } } }));
  });

  it('opens Subscriptions & APIs with the Add form from "Add a subscription…", changing nothing', async () => {
    const open = vi.fn();
    await renderTab(open);
    const claude = await screen.findByRole('combobox', { name: 'Claude Code subscription for Juno' });
    await waitFor(() => expect(optionLabels(claude)).toContain('Add a subscription…'));
    fireEvent.change(claude, { target: { value: '__add' } });
    expect(open).toHaveBeenCalledTimes(1);
    expect(takeAddForSettings()).toBe('claude');
    expect(patches()).toEqual([]);
  });

  it('offers an agent its own Claude Code sign-in', async () => {
    showAgentInSettings('sachi');
    await renderTab();
    const claude = await screen.findByRole('combobox', { name: 'Claude Code subscription for Sachi' }) as HTMLSelectElement;
    await waitFor(() => expect(claude.value).toBe('own'));
    expect(optionLabels(claude)).toContain('Claude Max · sachi@example.com · its own sign-in');
  });

  it('shows the agent\'s own Codex sign-in, to sign in again', async () => {
    await renderTab();
    expect(await screen.findByText('ChatGPT Go · go@example.com · signed in for Juno only')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Switch account' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/providers/codex/sign-in?agent=juno')).toBe(true));
  });

  it('says a Codex sign-in is the agent\'s alone, when the CLI names no plan or email', async () => {
    agents = [{ ...JUNO, accounts: { claude: null, codex: null } }];
    await renderTab();
    expect(await screen.findByText('Signed in for Juno only')).toBeTruthy();
  });

  it('signs an agent in to Codex into its own folders', async () => {
    showAgentInSettings('nova');
    await renderTab();
    expect(await screen.findByText('Not signed in')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: /^Codex subscription/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/providers/codex/sign-in?agent=nova')).toBe(true));
  });

  it('picks a Qwen Code API, or adds one', async () => {
    const open = vi.fn();
    showAgentInSettings('nova');
    await renderTab(open);
    const qwen = await screen.findByRole('combobox', { name: 'Qwen Code API for Nova' }) as HTMLSelectElement;
    await waitFor(() => expect(qwen.value).toBe('sub-qwen'));
    expect(optionLabels(qwen)).toEqual(['None', 'Qwen at MaaS', 'Add an API…']);
    fireEvent.change(qwen, { target: { value: '__add' } });
    expect(takeAddForSettings()).toBe('qwen');
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('warns only for an agent whose start CLI can\'t run, on its page and on its tab', async () => {
    await renderTab();
    await screen.findByRole('combobox', { name: 'Claude Code subscription for Juno' });
    expect(screen.queryByText(/can't start sessions yet/)).toBeNull();
    const novaTab = screen.getByRole('tab', { name: /Nova/ });
    expect(within(novaTab).getByRole('img', { name: "can't start sessions" })).toBeTruthy();
    expect(within(screen.getByRole('tab', { name: /Juno/ })).queryByRole('img')).toBeNull();
    fireEvent.click(novaTab);
    expect(await screen.findByText("Nova can't start sessions yet: its sessions start with Claude Code. Pick a Claude Code subscription below.")).toBeTruthy();
  });

  it('asks an agent on its own Claude Code sign-in that is not signed in to sign in, not to pick a subscription', async () => {
    agents = [{ ...NOVA, use: { claude: 'own', codex: 'own', qwen: 'sub-qwen' } }];
    await renderTab();
    expect(await screen.findByText("Nova can't start sessions yet: its sessions start with Claude Code. Sign it in to Claude Code below.")).toBeTruthy();
    expect(screen.queryByText(/Pick a Claude Code subscription/)).toBeNull();
  });

  it('never says login or account', async () => {
    await renderTab();
    await screen.findByRole('combobox', { name: 'Claude Code subscription for Juno' });
    expect(document.body.textContent).not.toMatch(/\blogins?\b|\baccounts?\b/i);
  });
});

describe('Settings › Agents › How it works', () => {
  it('sets the CLI new sessions start with, marking one the agent can\'t run yet', async () => {
    await renderTab();
    const group = await screen.findByRole('radiogroup', { name: 'Starts with' });
    expect(within(group).getByRole('radio', { name: 'Claude Code' }).getAttribute('aria-checked')).toBe('true');
    expect(within(group).getByRole('radio', { name: /^Qwen Code\s*· needs an API$/ })).toBeTruthy();
    fireEvent.click(within(group).getByRole('radio', { name: 'Codex' }));
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/agents/juno', method: 'PATCH', body: { start: 'codex' } }]));
  });

  it('switches asking before risky actions per agent', async () => {
    await renderTab();
    const ask = await screen.findByRole('switch', { name: 'Ask before risky actions for Juno' });
    expect(ask.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/On \(recommended\): its sessions do what is judged safe and ask before risky actions\./)).toBeTruthy();
    fireEvent.click(ask);
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/agents/juno', method: 'PATCH', body: { ask: false } }]));
  });

  it('says what off means', async () => {
    showAgentInSettings('nova');
    await renderTab();
    expect(await screen.findByText(/Off: its sessions act without asking\. Only for an agent you trust with everything it can reach\./)).toBeTruthy();
  });
});

describe('Settings › Agents › How it works › Codex', () => {
  it('switches the network in the Codex sandbox per agent', async () => {
    await renderTab();
    const network = await screen.findByRole('switch', { name: 'Network in the Codex sandbox for Juno' });
    expect(network.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/Off: commands in Codex's sandbox have no network; one that needs it asks first\./)).toBeTruthy();
    fireEvent.click(network);
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/agents/juno', method: 'PATCH', body: { codex: { sandboxNetwork: true } } }]));
  });

  it('sets the reasoning effort a Codex chat starts with, per agent', async () => {
    await renderTab();
    const effort = await screen.findByRole('combobox', { name: 'Codex reasoning effort for Juno' }) as HTMLSelectElement;
    expect(effort.value).toBe('default');
    expect(optionLabels(effort)).toEqual(['Default', 'Low', 'Medium', 'High', 'Extra high']);
    fireEvent.change(effort, { target: { value: 'high' } });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/agents/juno', method: 'PATCH', body: { codex: { reasoningEffort: 'high' } } }]));
  });

  it('shows each agent\'s own', async () => {
    showAgentInSettings('nova');
    await renderTab();
    expect((await screen.findByRole('switch', { name: 'Network in the Codex sandbox for Nova' })).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByRole('combobox', { name: 'Codex reasoning effort for Nova' }) as HTMLSelectElement).value).toBe('high');
  });
});

describe('Settings › Agents › Tools', () => {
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

  it('shows why an agent\'s sessions can\'t start, as the host says it', async () => {
    agents = [{ ...JUNO, problem: 'Its record cannot be read as JSON.' }];
    await renderTab();
    expect(await screen.findByText(/Its record cannot be read as JSON\./)).toBeTruthy();
  });

  it('shows an agent without its own environment the sign-ins of its space, to sign in there', async () => {
    showAgentInSettings('old');
    await renderTab();
    expect(await screen.findByText(/Old runs on the sign-ins of the spaces it works in/)).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Chrome for Old' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Claude Code subscription for Old' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Sign in again to Claude Code for Old' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Codex for Old' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/providers/codex/sign-in?login=work')).toBe(true));
    expect(document.body.textContent).not.toMatch(/\blogins?\b|\baccounts?\b/i);
  });

  it('sets the Qwen Code endpoint an agent without its own environment runs on', async () => {
    showAgentInSettings('old');
    await renderTab();
    expect(await screen.findByText('qwen3 · h.example')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change the Qwen Code API for Old' }));
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'qwen-max' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(calls.find((c) => c.method === 'PATCH' && c.url === '/api/providers/qwen/settings?login=work')?.body).toEqual({ baseUrl: 'https://h.example/v1', model: 'qwen-max' });
  });

  it('shows and sets the cockpit-wide Codex settings for an agent without its own environment', async () => {
    showAgentInSettings('old');
    await renderTab();
    const network = await screen.findByRole('switch', { name: 'Network in the Codex sandbox for Old' });
    await waitFor(() => expect(network.getAttribute('aria-checked')).toBe('true'));
    expect((screen.getByRole('combobox', { name: 'Codex reasoning effort for Old' }) as HTMLSelectElement).value).toBe('low');
    fireEvent.click(network);
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH' && c.url === '/api/providers/codex/settings')?.body).toEqual({ sandboxNetwork: false }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Codex reasoning effort for Old' }), { target: { value: 'high' } });
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/providers/codex/settings').at(-1)?.body).toEqual({ reasoningEffort: 'high' }));
    // Not the agent's record: nothing goes to /api/agents.
    expect(patches().filter((c) => c.url.startsWith('/api/agents'))).toEqual([]);
  });

  it('sets how an agent without its own environment works, for every such agent', async () => {
    showAgentInSettings('old');
    await renderTab();
    const group = await screen.findByRole('radiogroup', { name: 'Starts with' });
    expect(within(group).getByRole('radio', { name: 'Qwen Code' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/Holds for every agent not yet in its own environment\./)).toBeTruthy();
    fireEvent.click(within(group).getByRole('radio', { name: 'Codex' }));
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/agents/old', method: 'PATCH', body: { start: 'codex' } }]));
  });
});

describe('Settings › Agents › New agent', () => {
  it('creates an agent by its name alone and shows it', async () => {
    await renderTab();
    expect(await screen.findByText(/It runs on the subscriptions you pick for it; it starts on the usual ones\./)).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of the new agent' }), { target: { value: 'Vera' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(calls.find((c) => c.url === '/api/agents' && c.method === 'POST')?.body).toEqual({ name: 'Vera' });
    await waitFor(() => expect(screen.getByRole('tab', { name: /Vera/ }).getAttribute('aria-selected')).toBe('true'));
  });
});

describe('Settings › Agents › Undo the move', () => {
  it('is offered only after the move, and undoes it after a confirm', async () => {
    await renderTab();
    await screen.findByRole('combobox', { name: 'Claude Code subscription for Juno' });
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
