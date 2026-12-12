// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SETTINGS_MAIN_TABS } from '../../constants/constants';
import { showAddInSettings, showSubscriptionsAt } from '../../hooks/useAgents';
import SubscriptionsTab from './SubscriptionsTab';
import { loadSpaces } from '@/stores/useSpaceStore';
import { setTimeZoneForTest } from '@/lib/time-zone';

// Settings › Subscriptions & APIs: what the spaces' sessions run on, per CLI, with the spaces on each as chips; adding a
// subscription (a browser sign-in by default, else a setup-token or an API) under a name the user gives; renaming one;
// removing one no space uses, and saying why not while spaces do; adding spaces to one, taking a space off one, and
// signing in per space, never naming an agent.

const SUBS = [
  { id: 'sub-max', cli: 'claude', kind: 'token', name: 'Work Max', label: 'Claude Max', who: 'ada@example.com', agents: [], spaces: ['Tokens'], removable: false, removalProblem: 'Tokens still runs on Work Max. Switch it to another subscription first.' },
  { id: 'sub-pro', cli: 'claude', kind: 'token', name: 'Private Pro', label: 'Claude Pro', who: 'private@example.com', agents: [], spaces: [], removable: true, removalProblem: null },
  { id: 'sub-qwen', cli: 'qwen', kind: 'api', name: 'Qwen at MaaS', label: 'qwen3.8-27b', who: 'maas.example.com', agents: [], spaces: ['test 2'], removable: false, removalProblem: 'test 2 still runs on Qwen at MaaS. Switch it to another subscription first.', endpoint: { baseUrl: 'https://maas.example.com/v1', model: 'qwen3.8-27b' } },
  { id: 'sub-lasse', cli: 'claude', kind: 'signin', name: 'Lasse Max', label: null, who: null, agents: [], spaces: ['Main', 'test 2'], removable: false, removalProblem: 'Main and test 2 still run on Lasse Max. Switch them to another subscription first.' },
  { id: 'sub-rp', cli: 'claude', kind: 'signin', name: 'Lasse rpvibat', label: null, who: 'rp@example.com', agents: [], spaces: ['Kevin'], removable: false, removalProblem: 'Kevin still runs on Lasse rpvibat. Switch it to another subscription first.' },
  { id: 'sub-gpt', cli: 'codex', kind: 'signin', name: 'ChatGPT Plus', label: null, who: null, agents: [], spaces: ['Main'], removable: false, removalProblem: 'Main still runs on ChatGPT Plus. Switch it to another subscription first.' },
  { id: 'sub-found', cli: 'claude', kind: 'api', name: 'Foundry Sonnet', label: 'claude-sonnet', who: 'my-res.services.ai.azure.com', agents: [], spaces: [], removable: true, removalProblem: null, endpoint: { baseUrl: 'my-res', model: 'claude-sonnet', service: 'foundry' } },
  { id: 'sub-azure', cli: 'codex', kind: 'api', name: 'Azure OpenAI · gpt-5-codex', label: 'gpt-5-codex', who: 'my-res.openai.azure.com', agents: [], spaces: ['Kevin'], removable: false, removalProblem: 'Kevin still runs on Azure OpenAI · gpt-5-codex. Switch it to another subscription first.', endpoint: { baseUrl: 'my-res', model: 'gpt-5-codex', service: 'azure' } },
];

const NONE = { claude: null, codex: null, qwen: null };
// Main and test 2 share the agent Juno; Kevin's sessions start with Codex, every other space's with Claude Code.
const SPACES = [
  { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno', use: { ...NONE, claude: 'sub-lasse', codex: 'sub-gpt' } },
  { id: 'test2-id', name: 'test 2', main: false, shared: false, agent: 'juno', agentName: 'Juno', use: { ...NONE, claude: 'sub-lasse', qwen: 'sub-qwen' } },
  { id: 'kevin-id', name: 'Kevin', main: false, shared: false, agent: 'atlas', agentName: 'Atlas', use: { ...NONE, claude: 'sub-rp', codex: 'sub-azure' }, run: { start: 'codex' } },
  { id: 'tokens-id', name: 'Tokens', main: false, shared: false, agent: 'juno', agentName: 'Juno', use: { ...NONE, claude: 'sub-max' } },
  { id: 'research-id', name: 'Research', main: false, shared: false, agent: 'vera', agentName: 'Vera', use: NONE },
  // Still on its agent's old sign-in for Claude Code.
  { id: 'oldie-id', name: 'Oldie', main: false, shared: false, agent: 'vera', agentName: 'Vera', use: { ...NONE, claude: 'own' } },
  { id: 'lost-id', name: 'Lost', main: false, shared: false, agent: null, agentName: null, problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
];
const AGENTS = [
  { id: 'juno', name: 'Juno', ownRuntime: true, start: 'claude' },
  { id: 'atlas', name: 'Atlas', ownRuntime: true, start: 'codex' },
  { id: 'vera', name: 'Vera', ownRuntime: true, start: 'claude' },
];
/** The browser sign-ins signed in on this computer: one folder each, whatever agent or space runs on it. */
let signedIn: Set<string>;
/** The browser sign-ins Claude Code could not say about (the host answers signedIn: null). */
let unsaid: Set<string>;
/** The host's failure when the page asks whether a browser sign-in is signed in, if any. */
let stateFailure: string | null;

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let subs: unknown[];
let suggestedName: string | null;
/** What the host answers a space's PATCH, by space id; absent: done, no chat file kept. */
/** What /api/spaces answers now. */
let spacesNow: unknown[];
/** What /api/providers answers now: none by default (nothing about Codex is known). */
let providersNow: unknown[];
/** The host's refusal of a sign-in's start, if any. */
let signInRefusal: string | null;
let spaceAnswers: Record<string, { status: number; body: unknown }>;
/** The plan usage the host knows (GET /api/subscriptions/usage). */
let usageNow: unknown[];

beforeEach(() => {
  calls = [];
  subs = SUBS;
  suggestedName = null;
  spaceAnswers = {};
  spacesNow = SPACES;
  providersNow = [];
  signInRefusal = null;
  signedIn = new Set(['sub-lasse']);
  unsaid = new Set();
  stateFailure = null;
  usageNow = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === '/api/subscriptions/usage' && method === 'GET') return Response.json({ usage: usageNow });
    if (url === '/api/subscriptions/claude/sign-in' && method === 'POST') {
      return Response.json({ id: 'a1', state: 'waiting', url: 'https://claude.example/oauth', userCode: null, takesCode: true, error: null, suggestedName: null });
    }
    if (url === '/api/subscriptions/claude/sign-in/a1/code' && method === 'POST') {
      return Response.json({ id: 'a1', state: 'done', url: 'https://claude.example/oauth', userCode: null, takesCode: true, error: null, suggestedName });
    }
    if (url === '/api/subscriptions/claude/sign-in/a1' && method === 'DELETE') return Response.json({ id: 'a1', state: 'cancelled' });
    if (url.startsWith('/api/subscriptions/') && method === 'PATCH') return Response.json({ subscription: { ...SUBS[1], name: 'Renamed' } });
    if (url === '/api/subscriptions' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { cli: string; kind?: string; name: string };
      // A browser sign-in comes back as itself; the other kinds as Private Pro.
      return Response.json({ subscription: body.kind === 'signin' ? { id: 'sub-new', cli: body.cli, kind: 'signin', name: body.name, label: null, who: null, agents: [], spaces: [], removable: true, removalProblem: null } : SUBS[1] }, { status: 201 });
    }
    if (url === '/api/providers' && method === 'GET') return Response.json({ providers: providersNow });
    if (url === '/api/providers/codex/runtime/check' && method === 'POST') {
      providersNow = providersNow.map((p) => ({ ...(p as object), runtime: { ...(p as { runtime: object }).runtime, current: '0.50.0' } }));
      return Response.json({ providers: providersNow });
    }
    if (/^\/api\/providers\/(claude|codex)\/sign-in\/p1\/code/.test(url) && method === 'POST') {
      return Response.json({ id: 'p1', state: 'done', url: 'https://claude.example/oauth', userCode: null, takesCode: true, error: null });
    }
    if (/^\/api\/providers\/(claude|codex)\/sign-in\/p1/.test(url) && method === 'DELETE') return Response.json({ id: 'p1', state: 'cancelled' });
    if (url.startsWith('/api/subscriptions/') && method === 'DELETE') return new Response(null, { status: 204 });
    if (url === '/api/agents') return Response.json({ agents: AGENTS });
    if (url === '/api/spaces') return Response.json({ spaces: spacesNow });
    if (url.startsWith('/api/spaces/') && method === 'PATCH') {
      const answer = spaceAnswers[decodeURIComponent(url.slice('/api/spaces/'.length))];
      return answer ? Response.json(answer.body, { status: answer.status }) : Response.json({ space: {}, kept: 0 });
    }
    // The host asks no agent: a sign-in is the subscription's (http.ts).
    if (url.includes('agent=')) return Response.json({ error: { code: 'INVALID_INPUT', message: 'No agent here.' } }, { status: 400 });
    const check = /^\/api\/providers\/(claude|codex)\/sign-in\?subscription=([^&]+)$/.exec(url);
    if (check && method === 'GET' && stateFailure) return Response.json({ error: { code: 'SIGN_IN_FAILED', message: stateFailure } }, { status: 400 });
    if (check && method === 'GET') return Response.json({ signedIn: unsaid.has(check[2]) ? null : signedIn.has(check[2]) });
    if (/^\/api\/providers\/(claude|codex)\/sign-in\?/.test(url) && method === 'POST') {
      if (signInRefusal) return Response.json({ error: { code: 'SIGN_IN_FAILED', message: signInRefusal } }, { status: 400 });
      return Response.json({ id: 'p1', state: 'waiting', url: 'https://claude.example/oauth', userCode: null, takesCode: true, error: null });
    }
    if (url === '/api/subscriptions') return Response.json({ subscriptions: subs });
    return Response.json({});
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderTab = async () => {
  await act(async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SubscriptionsTab /></QueryClientProvider>);
  });
};

const section = (name: string) => screen.getByRole('region', { name });
/** The chips of the spaces on a subscription. */
const chips = async (sub: string) => within(await screen.findByRole('list', { name: `Spaces on ${sub}` })).getAllByRole('listitem');
const chip = async (sub: string, space: string) => {
  const found = (await chips(sub)).find((item) => item.textContent?.startsWith(space));
  if (!found) throw new Error(`no chip ${space} on ${sub}`);
  return found;
};
const patches = () => calls.filter((c) => c.method === 'PATCH' && c.url.startsWith('/api/spaces/'));

const NO_CONNECTORS = 'It runs without the claude.ai connectors and Claude in Chrome; the cockpit\'s plugins and MCP servers keep working.';

/** Opens Add on its setup-token way. */
const openToken = (claude: HTMLElement) => {
  fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
  fireEvent.click(within(claude).getByRole('button', { name: 'Use a setup-token instead' }));
};

describe('Settings › Subscriptions & APIs, opened from a space', () => {
  it('opens at the subscription\'s row, or at a CLI\'s group', async () => {
    showSubscriptionsAt({ cli: 'codex', subscription: 'sub-gpt' });
    await renderTab();
    const row = (await screen.findByRole('list', { name: 'Spaces on ChatGPT Plus' })).closest('[data-subscription]') as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(row));
    cleanup();
    showSubscriptionsAt({ cli: 'qwen' });
    await renderTab();
    const qwen = await screen.findByRole('region', { name: 'Qwen Code' });
    await waitFor(() => expect(document.activeElement).toBe(qwen));
  });
});

describe('Settings › Subscriptions & APIs', () => {
  it('heads the page with what the spaces run on, one subscription of each tool per space', () => {
    expect(SETTINGS_MAIN_TABS.find((tab) => tab.id === 'subscriptions')?.blurb).toBe('What your spaces run on: one Claude Code, one Codex and one Qwen Code subscription each. Sign in once per subscription; a space that switches keeps its chats.');
  });

  it('lists each subscription by name, with how it signs in and its spaces as chips', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    expect(within(claude).getByText('Work Max')).toBeTruthy();
    expect(within(claude).getAllByText('Setup-token · without claude.ai connectors and Claude in Chrome')).toHaveLength(2);
    expect(within(claude).getByText('Microsoft Foundry · without claude.ai connectors and Claude in Chrome')).toBeTruthy();
    expect(within(claude).getAllByText('Browser sign-in')).toHaveLength(2);
    expect(within(section('Codex')).getByText('API · billed per token by Azure')).toBeTruthy();
    expect(within(section('Qwen Code')).getByText('API')).toBeTruthy();
    expect(within(claude).queryByText('Used in')).toBeNull();
    expect((await chips('Lasse Max')).map((c) => c.textContent)).toEqual(['Main', 'test 2']);
    expect((await chips('Work Max')).map((c) => c.textContent)).toEqual(['Tokens']);
    expect(document.body.textContent).not.toMatch(/agent uses|\bCLI\b/);
    const qwen = section('Qwen Code');
    expect(within(qwen).getByText('Qwen at MaaS')).toBeTruthy();
    expect((await chips('Qwen at MaaS')).map((c) => c.textContent)).toEqual(['test 2']);
  });

  it('says "No space yet" for an unused subscription, and offers to add spaces with a link', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    expect(within(claude).getAllByText('No space yet')).toHaveLength(2);
    expect(within(claude).queryByRole('list', { name: 'Spaces on Private Pro' })).toBeNull();
    const add = within(claude).getByRole('button', { name: 'Add spaces to Private Pro' });
    expect(add.textContent).toBe('Add spaces');
    expect(add.className).toContain('underline');
  });

  it('names per CLI the spaces without a subscription, and says why a chip has no ×', async () => {
    await renderTab();
    const codex = await screen.findByRole('region', { name: 'Codex' });
    expect(within(codex).getByText("test 2, Tokens, Research and Oldie have no Codex subscription and can't run Codex sessions.")).toBeTruthy();
    expect(within(section('Qwen Code')).getByText("Main, Kevin, Tokens, Research and Oldie have no Qwen Code API and can't run Qwen Code sessions.")).toBeTruthy();
    expect(within(section('Claude Code')).getByText('A space without × starts its sessions with Claude Code. It leaves by being added to another subscription.')).toBeTruthy();
  });

  it('says on a chip that its space is not signed in, with no button in it but ×, never naming the agent', async () => {
    await renderTab();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/providers/claude/sign-in?subscription=sub-lasse')).toBe(true));
    for (const item of await chips('Lasse Max')) expect(within(item).queryByRole('button')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Signed in|Checking sign-in/);
    const kevin = await chip('Lasse rpvibat', 'Kevin');
    expect(kevin.className).toContain('rounded-lg');
    await waitFor(() => expect(kevin.textContent).toBe('Kevin· not signed in'));
    expect(within(kevin).getByText('· not signed in').className).toContain('text-warn-ink');
    expect(within(kevin).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Take Kevin off Lasse rpvibat']);
    expect((await chips('Lasse Max')).map((c) => c.textContent)).toEqual(['Main', 'test 2']);
    const names = [...document.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label')).join(' ');
    expect(`${document.body.textContent} ${names}`).not.toMatch(/Juno|Atlas|Vera|agent/i);
  });

  it('shows no sign-in state on a setup-token or an API', async () => {
    await renderTab();
    await within(await chip('Lasse rpvibat', 'Kevin')).findByText('· not signed in');
    for (const sub of ['Work Max', 'Azure OpenAI · gpt-5-codex', 'Qwen at MaaS']) {
      for (const item of await chips(sub)) {
        expect(item.textContent).not.toMatch(/sign/i);
        expect(within(item).queryByRole('button', { name: /^Sign in/ })).toBeNull();
      }
    }
    expect(calls.some((c) => c.url.includes('subscription=sub-azure') || c.url.includes('subscription=sub-max'))).toBe(false);
  });

  it('offers × only where the space does not start its sessions with that tool', async () => {
    await renderTab();
    // Kevin starts with Codex: its Codex API has no ×, its Claude Code sign-in has one.
    const azure = await chip('Azure OpenAI · gpt-5-codex', 'Kevin');
    expect(azure.textContent).toBe('Kevin');
    expect(within(azure).queryByRole('button')).toBeNull();
    expect(within(await chip('Lasse rpvibat', 'Kevin')).getByRole('button', { name: 'Take Kevin off Lasse rpvibat' })).toBeTruthy();
    // Main starts with Claude Code: no × there, one on Codex.
    expect(within(await chip('Lasse Max', 'Main')).queryByRole('button', { name: /^Take/ })).toBeNull();
    expect(within(await chip('ChatGPT Plus', 'Main')).getByRole('button', { name: 'Take Main off ChatGPT Plus' })).toBeTruthy();
    expect(within(await chip('Qwen at MaaS', 'test 2')).getByRole('button', { name: 'Take test 2 off Qwen at MaaS' })).toBeTruthy();
  });

  it('takes a space off a subscription by setting that CLI to none for the space', async () => {
    await renderTab();
    const take = within(await chip('ChatGPT Plus', 'Main')).getByRole('button', { name: 'Take Main off ChatGPT Plus' });
    const before = calls.filter((c) => c.url === '/api/spaces').length;
    await act(async () => { fireEvent.click(take); });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/spaces/main-id', method: 'PATCH', body: { use: { claude: 'sub-lasse', codex: null, qwen: null } } }]));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/spaces').length).toBeGreaterThan(before));
  });

  it('does not send an old sign-in back when it takes a space off, and says what to do first', async () => {
    const spaces = SPACES.map((s) => (s.id === 'oldie-id' ? { ...s, use: { ...NONE, claude: 'own', codex: 'sub-gpt' } } : s));
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url === '/api/spaces') return Response.json({ spaces });
      if (url === '/api/agents') return Response.json({ agents: AGENTS });
      if (url === '/api/subscriptions') return Response.json({ subscriptions: subs });
      return Response.json({ signedIn: true });
    });
    await renderTab();
    await act(async () => { fireEvent.click(within(await chip('ChatGPT Plus', 'Oldie')).getByRole('button', { name: 'Take Oldie off ChatGPT Plus' })); });
    expect((await screen.findByRole('alert')).textContent).toBe('Oldie still has an old sign-in for Claude Code. Pick a Claude Code subscription for it first.');
    expect(patches()).toEqual([]);
  });

  it('says in plain words why a space could not be taken off', async () => {
    spaceAnswers = { 'main-id': { status: 409, body: { error: { code: 'SESSIONS_RUNNING', message: 'Stop this space’s sessions before changing its subscriptions.' } } } };
    await renderTab();
    await act(async () => { fireEvent.click(within(await chip('ChatGPT Plus', 'Main')).getByRole('button', { name: 'Take Main off ChatGPT Plus' })); });
    expect((await screen.findByRole('alert')).textContent).toBe('Sessions are running in Main. Stop them first, then try again.');
  });

  it('renames a subscription in place, and leaves it as it was on Cancel', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    expect(within(claude).getAllByRole('button', { name: /^Rename/ })).toHaveLength(5);
    fireEvent.click(within(claude).getByRole('button', { name: 'Rename Private Pro' }));
    const field = within(claude).getByRole('textbox', { name: 'Name of Private Pro' }) as HTMLInputElement;
    expect(field.value).toBe('Private Pro');
    fireEvent.change(field, { target: { value: 'Something' } });
    fireEvent.click(within(claude).getByRole('button', { name: 'Cancel' }));
    expect(within(claude).queryByRole('textbox', { name: 'Name of Private Pro' })).toBeNull();
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    fireEvent.click(within(claude).getByRole('button', { name: 'Rename Private Pro' }));
    fireEvent.change(within(claude).getByRole('textbox', { name: 'Name of Private Pro' }), { target: { value: ' Family Pro ' } });
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Save' })); });
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({ url: '/api/subscriptions/sub-pro', method: 'PATCH', body: { name: 'Family Pro' } });
  });

  it('says a setup-token or an API key runs without the claude.ai connectors and Claude in Chrome', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    expect(claude.textContent).toContain('A browser sign-in includes your claude.ai connectors and Claude in Chrome; a setup-token or API runs without them.');
    expect(section('Qwen Code').textContent).toContain('Qwen Code runs on APIs only.');
    expect(document.body.textContent).not.toContain('Settings › Spaces');
    fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
    fireEvent.click(within(claude).getByRole('button', { name: 'Use a setup-token instead' }));
    expect(within(claude).getByText(NO_CONNECTORS)).toBeTruthy();
    fireEvent.click(within(claude).getByRole('button', { name: 'Use an API key instead' }));
    expect(within(claude).getByText(NO_CONNECTORS)).toBeTruthy();
  });

  it('never says login or account', async () => {
    await renderTab();
    await screen.findByRole('region', { name: 'Claude Code' });
    expect(document.body.textContent).not.toMatch(/\blogins?\b|\baccounts?\b/i);
  });

  it('says which spaces still run on a subscription when Remove is clicked, and removes an unused one after a confirm', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    expect(within(claude).queryByText(/Switch (it|them) to another subscription first/)).toBeNull();
    const used = within(claude).getByRole('button', { name: 'Remove Work Max' }) as HTMLButtonElement;
    expect(used.disabled).toBe(false);
    fireEvent.click(used);
    const why = within(claude).getAllByRole('status').find((el) => el.textContent?.includes('still runs on'))!;
    expect(why.textContent).toBe('Tokens still runs on Work Max. Switch it to another subscription first.OK');
    fireEvent.click(within(why).getByRole('button', { name: 'OK' }));
    expect(within(claude).queryByText(/still runs on Work Max/)).toBeNull();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(claude).getByRole('button', { name: 'Remove Private Pro' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Remove' })); });
    expect(calls.find((c) => c.method === 'DELETE')?.url).toBe('/api/subscriptions/sub-pro');
  });

  it('offers one Add for Codex, a ChatGPT browser sign-in by default', async () => {
    await renderTab();
    const codex = await screen.findByRole('region', { name: 'Codex' });
    expect(within(codex).getAllByRole('button', { name: /^Add a/ }).map((b) => b.textContent)).toEqual(['Add']);
    fireEvent.click(within(codex).getByRole('button', { name: 'Add a Codex subscription' }));
    fireEvent.change(within(codex).getByRole('textbox', { name: 'Name' }), { target: { value: 'ChatGPT Plus' } });
    fireEvent.click(within(codex).getByRole('button', { name: 'Next' }));
    await act(async () => { fireEvent.click(within(codex).getByRole('button', { name: /Or add it without spaces for now/ })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({ cli: 'codex', kind: 'signin', name: 'ChatGPT Plus' });
  });

  it('takes the deployment of an Azure Target URI pasted as the endpoint', async () => {
    await renderTab();
    const codex = await screen.findByRole('region', { name: 'Codex' });
    fireEvent.click(within(codex).getByRole('button', { name: 'Add a Codex subscription' }));
    fireEvent.click(within(codex).getByRole('button', { name: 'Use an API key instead' }));
    fireEvent.change(within(codex).getByLabelText('Resource name or endpoint'), { target: { value: 'https://ai-x.cognitiveservices.azure.com/openai/deployments/gpt-6.2-astra/chat/completions?api-version=2025-01-01-preview' } });
    fireEvent.change(within(codex).getByLabelText('API key'), { target: { value: 'az-key' } });
    expect((within(codex).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Azure OpenAI · gpt-6.2-astra · ai-x.cognitiveservices.azure.com');
    await act(async () => { fireEvent.click(within(codex).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).not.toHaveProperty('model');
  });

  it('adds a Codex API on Azure OpenAI by its resource, key and deployment, all three needed', async () => {
    await renderTab();
    const codex = await screen.findByRole('region', { name: 'Codex' });
    fireEvent.click(within(codex).getByRole('button', { name: 'Add a Codex subscription' }));
    fireEvent.click(within(codex).getByRole('button', { name: 'Use an API key instead' }));
    fireEvent.change(within(codex).getByLabelText('Resource name or endpoint'), { target: { value: 'my-res' } });
    fireEvent.change(within(codex).getByLabelText('API key'), { target: { value: 'az-key' } });
    // Add says what is missing instead of staying grey.
    await act(async () => { fireEvent.click(within(codex).getByRole('button', { name: 'Add' })); });
    expect(within(codex).getByRole('alert').textContent).toBe('Azure OpenAI needs the name of its deployment.');
    fireEvent.change(within(codex).getByLabelText('Model'), { target: { value: 'gpt-5-codex' } });
    expect((within(codex).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Azure OpenAI · gpt-5-codex · my-res.openai.azure.com');
    await act(async () => { fireEvent.click(within(codex).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({
      cli: 'codex', service: 'azure', baseUrl: 'my-res', apiKey: 'az-key', model: 'gpt-5-codex', name: 'Azure OpenAI · gpt-5-codex · my-res.openai.azure.com',
    });
  });

  it('says so when no agent is signed in to Codex', async () => {
    subs = SUBS.filter((s) => s.cli !== 'codex');
    await renderTab();
    const codex = await screen.findByRole('region', { name: 'Codex' });
    expect(within(codex).getByText('No Codex subscription yet.')).toBeTruthy();
  });

  it('adds a Claude Code browser sign-in by default, under the name given, without spaces if asked', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
    expect(within(claude).getByText('Add a Claude Code subscription', { selector: 'div' })).toBeTruthy();
    expect((within(claude).getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(claude).getByRole('textbox', { name: 'Name' }), { target: { value: 'Lasse Pro' } });
    fireEvent.click(within(claude).getByRole('button', { name: 'Next' }));
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Or add it without spaces for now; you can use it in a space later.' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({ cli: 'claude', kind: 'signin', name: 'Lasse Pro' });
    expect(patches()).toEqual([]);
    await waitFor(() => expect(within(claude).queryByText('Which spaces should run on Lasse Pro?')).toBeNull());
  });

  it('adds a setup-token subscription by signing in once', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    openToken(claude);
    expect(within(claude).getByText('Spaces that select this setup-token subscription share its sign-in.')).toBeTruthy();
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Sign in' })); });
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/subscriptions/claude/sign-in')).toBe(true));
    expect(await within(claude).findByRole('link', { name: /Open the sign-in page/ })).toBeTruthy();
    // One Cancel while the sign-in is open: it ends the sign-in.
    expect(within(claude).getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
  });

  it('asks for a name once signed in, required when Claude Code names no plan or email', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    openToken(claude);
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Sign in' })); });
    fireEvent.change(await within(claude).findByLabelText('Code from the sign-in page'), { target: { value: 'code#1' } });
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Finish' })); });
    const name = await within(claude).findByRole('textbox', { name: 'Name' }) as HTMLInputElement;
    expect(name.value).toBe('');
    expect((within(claude).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(name, { target: { value: 'Team Max' } });
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({ cli: 'claude', attempt: 'a1', name: 'Team Max' });
  });

  it('pre-fills the name with the plan and email Claude Code reports, and ends the sign-in on Cancel', async () => {
    suggestedName = 'Claude Max · ada@example.com';
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    openToken(claude);
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Sign in' })); });
    fireEvent.change(await within(claude).findByLabelText('Code from the sign-in page'), { target: { value: 'code#1' } });
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Finish' })); });
    expect((await within(claude).findByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Claude Max · ada@example.com');
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Cancel' })); });
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/subscriptions/claude/sign-in/a1')).toBe(true);
    expect(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' })).toBeTruthy();
  });

  it('adds a Claude Code subscription from a pasted token', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    openToken(claude);
    fireEvent.click(within(claude).getByRole('button', { name: 'Paste a token instead' }));
    fireEvent.change(within(claude).getByLabelText('Token from claude setup-token'), { target: { value: 'sk-ant-oat01-abc' } });
    expect((within(claude).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(claude).getByRole('textbox', { name: 'Name' }), { target: { value: 'Pasted Max' } });
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({ cli: 'claude', token: 'sk-ant-oat01-abc', name: 'Pasted Max' });
    // Then, optionally, the spaces that run on it: no sign-in step.
    const spaces = await within(claude).findByRole('group', { name: 'Add spaces to Private Pro' });
    expect(within(spaces).getByText('Which spaces should run on Private Pro?')).toBeTruthy();
    expect(within(claude).queryByText('3 Sign in')).toBeNull();
    fireEvent.click(within(spaces).getByRole('checkbox', { name: /^Research/ }));
    await act(async () => { fireEvent.click(within(spaces).getByRole('button', { name: 'Use in 1 space' })); });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/spaces/research-id', method: 'PATCH', body: { use: { claude: 'sub-pro', codex: null, qwen: null } } }]));
  });

  it('adds a Claude Code API on Microsoft Foundry by its resource, key and deployment', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
    fireEvent.click(within(claude).getByRole('button', { name: 'Use an API key instead' }));
    expect(within(claude).getByText('Add a Claude Code API')).toBeTruthy();
    fireEvent.click(within(claude).getByRole('radio', { name: 'Microsoft Foundry (Azure)' }));
    // Foundry needs its resource; the key may stay empty (az login).
    // Add says what is missing instead of staying grey.
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Add' })); });
    expect(within(claude).getByRole('alert').textContent).toBe('Microsoft Foundry needs its resource name or endpoint.');
    fireEvent.change(within(claude).getByLabelText('Resource name or endpoint'), { target: { value: 'my-res' } });
    fireEvent.change(within(claude).getByLabelText('API key'), { target: { value: 'azure-key' } });
    fireEvent.change(within(claude).getByLabelText('Model'), { target: { value: 'claude-sonnet' } });
    expect((within(claude).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Microsoft Foundry · claude-sonnet · my-res.services.ai.azure.com');
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({
      cli: 'claude', service: 'foundry', baseUrl: 'my-res', apiKey: 'azure-key', model: 'claude-sonnet', name: 'Microsoft Foundry · claude-sonnet · my-res.services.ai.azure.com',
    });
  });

  it('adds a Claude Code API on the Anthropic API by its key alone', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
    fireEvent.click(within(claude).getByRole('button', { name: 'Use an API key instead' }));
    fireEvent.click(within(claude).getByRole('radio', { name: 'Anthropic API' }));
    fireEvent.change(within(claude).getByLabelText('API key'), { target: { value: 'sk-ant-api03-x' } });
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({
      cli: 'claude', service: 'anthropic', apiKey: 'sk-ant-api03-x', name: 'Anthropic API · api.anthropic.com',
    });
  });

  it('does not offer to share an agent’s legacy sign-in', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code' });
    expect(within(claude).queryByRole('button', { name: 'Use for more agents' })).toBeNull();
    expect(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' })).toBeTruthy();
  });

  it('hints while a name is typed that differs from another subscription\'s only in case', async () => {
    await renderTab();
    const qwen = await screen.findByRole('region', { name: 'Qwen Code' });
    fireEvent.click(within(qwen).getByRole('button', { name: 'Add a Qwen Code API' }));
    fireEvent.change(within(qwen).getByRole('textbox', { name: 'Name' }), { target: { value: 'qwen at maas' } });
    expect(within(qwen).getByText('“Qwen at MaaS” differs from this name only in case.')).toBeTruthy();
    fireEvent.change(within(qwen).getByRole('textbox', { name: 'Name' }), { target: { value: 'Qwen elsewhere' } });
    expect(within(qwen).queryByText(/only in case/)).toBeNull();
  });

  it('adds a Qwen Code API with its endpoint, model and key', async () => {
    await renderTab();
    const qwen = await screen.findByRole('region', { name: 'Qwen Code' });
    fireEvent.click(within(qwen).getByRole('button', { name: 'Add a Qwen Code API' }));
    fireEvent.change(within(qwen).getByLabelText('Base URL'), { target: { value: 'https://api.example.com/v1' } });
    fireEvent.change(within(qwen).getByLabelText('Model'), { target: { value: 'qwen-max' } });
    fireEvent.change(within(qwen).getByLabelText('API key'), { target: { value: 'sk-1' } });
    // Named by its model and host until the user names it.
    expect((within(qwen).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('qwen-max · api.example.com');
    await act(async () => { fireEvent.click(within(qwen).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({ cli: 'qwen', baseUrl: 'https://api.example.com/v1', model: 'qwen-max', apiKey: 'sk-1', name: 'qwen-max · api.example.com' });
  });

  it('keeps the name the user typed for an API', async () => {
    await renderTab();
    const qwen = await screen.findByRole('region', { name: 'Qwen Code' });
    fireEvent.click(within(qwen).getByRole('button', { name: 'Add a Qwen Code API' }));
    fireEvent.change(within(qwen).getByRole('textbox', { name: 'Name' }), { target: { value: 'Local' } });
    fireEvent.change(within(qwen).getByLabelText('Base URL'), { target: { value: 'http://127.0.0.1:11434/v1' } });
    fireEvent.change(within(qwen).getByLabelText('Model'), { target: { value: 'm' } });
    expect((within(qwen).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Local');
  });

  it('opens with the Add form of the CLI Settings › Agents asked for', async () => {
    showAddInSettings('qwen');
    await renderTab();
    const qwen = await screen.findByRole('region', { name: 'Qwen Code' });
    expect(within(qwen).getByLabelText('Base URL')).toBeTruthy();
  });

  it('says what is wrong when the host refuses an addition, keeping the input', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/subscriptions' && init?.method === 'POST') {
        return Response.json({ error: { code: 'INVALID_INPUT', message: 'baseUrl must be an http(s) URL' } }, { status: 400 });
      }
      return Response.json({ subscriptions: SUBS });
    });
    await renderTab();
    const qwen = await screen.findByRole('region', { name: 'Qwen Code' });
    fireEvent.click(within(qwen).getByRole('button', { name: 'Add a Qwen Code API' }));
    fireEvent.change(within(qwen).getByLabelText('Base URL'), { target: { value: 'ftp://x' } });
    fireEvent.change(within(qwen).getByLabelText('Model'), { target: { value: 'm' } });
    await act(async () => { fireEvent.click(within(qwen).getByRole('button', { name: 'Add' })); });
    expect(await within(qwen).findByText('baseUrl must be an http(s) URL')).toBeTruthy();
    expect((within(qwen).getByLabelText('Base URL') as HTMLInputElement).value).toBe('ftp://x');
  });
});

describe('Settings › Subscriptions & APIs › Add spaces', () => {
  /** Opens the list of spaces for a subscription. */
  const openAdd = async (sub: string) => {
    fireEvent.click(await screen.findByRole('button', { name: `Add spaces to ${sub}` }));
    return screen.getByRole('group', { name: `Add spaces to ${sub}` });
  };
  const box = (list: HTMLElement, space: string) => within(list).getByRole('checkbox', { name: new RegExp(`^${space}`) }) as HTMLInputElement;
  const effect = (list: HTMLElement) => [...list.querySelectorAll('[data-effect] p')].map((p) => p.textContent);
  /** What the page asked the host about sign-ins. */
  const signInCalls = (method: string) => calls.filter((c) => c.method === method && /^\/api\/providers\/(claude|codex)\/sign-in\?/.test(c.url)).map((c) => c.url);

  beforeEach(() => { signedIn = new Set(['sub-lasse', 'sub-rp']); });

  it('asks which spaces should run on it, listing the other spaces that can run with what they run on now', async () => {
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    expect(within(list).getByText('Which spaces should run on Lasse rpvibat?')).toBeTruthy();
    expect(within(list).getAllByRole('checkbox').map((b) => b.closest('label')?.textContent)).toEqual([
      'Main· runs on Lasse Max',
      'test 2· runs on Lasse Max',
      'Tokens· runs on Work Max',
      'Research· no Claude Code subscription yet',
      'Oldie· runs on its old sign-in',
    ]);
    // A space on it already, and one without an agent of its own runtime, are not offered.
    expect(within(list).queryByRole('checkbox', { name: /^Kevin/ })).toBeNull();
    expect(within(list).queryByRole('checkbox', { name: /^Lost/ })).toBeNull();
  });

  it('says what checking a space does, and names the button by it', async () => {
    await renderTab();
    const list = await openAdd('Work Max');
    expect((within(list).getByRole('button', { name: 'Use in spaces' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(box(list, 'Research'));
    expect(box(list, 'Research').closest('label')?.textContent).toBe('Research· no Claude Code subscription yet');
    expect(effect(list)).toEqual(['Research starts running on Work Max.']);
    expect(list.querySelector('[data-effect] strong')?.textContent).toBe('Research');
    expect(await within(list).findByRole('button', { name: 'Use in 1 space' })).toBeTruthy();
    fireEvent.click(box(list, 'Main'));
    expect(box(list, 'Main').closest('label')?.textContent).toBe('Main· switches from Lasse Max');
    expect(effect(list)).toEqual(['Main switches from Lasse Max to Work Max.', 'Research starts running on Work Max.']);
    expect(await within(list).findByRole('button', { name: 'Switch 2 spaces' })).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Add spaces to Work Max' })).toBeNull();
    expect(patches()).toEqual([]);
  });

  it('says API for a Qwen Code API', async () => {
    subs = SUBS.map((s) => (s.id === 'sub-qwen' ? { ...s, spaces: [] } : s));
    await renderTab();
    const list = await openAdd('Qwen at MaaS');
    expect(box(list, 'Main').closest('label')?.textContent).toBe('Main· no Qwen Code API yet');
  });

  it('switches each checked space with one change of that space, keeping its other subscriptions, then reads both lists again', async () => {
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    fireEvent.click(box(list, 'Main'));
    fireEvent.click(box(list, 'test 2'));
    const before = { subs: calls.filter((c) => c.url === '/api/subscriptions' && c.method === 'GET').length, spaces: calls.filter((c) => c.url === '/api/spaces').length };
    await act(async () => { fireEvent.click(await within(list).findByRole('button', { name: 'Switch 2 spaces' })); });
    await waitFor(() => expect(patches()).toEqual([
      { url: '/api/spaces/main-id', method: 'PATCH', body: { use: { claude: 'sub-rp', codex: 'sub-gpt', qwen: null } } },
      { url: '/api/spaces/test2-id', method: 'PATCH', body: { use: { claude: 'sub-rp', codex: null, qwen: 'sub-qwen' } } },
    ]));
    await waitFor(() => {
      expect(calls.filter((c) => c.url === '/api/subscriptions' && c.method === 'GET').length).toBeGreaterThan(before.subs);
      expect(calls.filter((c) => c.url === '/api/spaces').length).toBeGreaterThan(before.spaces);
    });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Add spaces to Lasse rpvibat' })).toBeNull());
  });

  it('puts a space on the old sign-in\'s own tool in place of the old sign-in', async () => {
    await renderTab();
    const list = await openAdd('Work Max');
    fireEvent.click(box(list, 'Oldie'));
    expect(effect(list)).toEqual(['Oldie switches from its old sign-in to Work Max.']);
    await act(async () => { fireEvent.click(await within(list).findByRole('button', { name: 'Switch 1 space' })); });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/spaces/oldie-id', method: 'PATCH', body: { use: { claude: 'sub-max', codex: null, qwen: null } } }]));
  });

  it('never sends an old sign-in back: a space still on one elsewhere is refused next to its name', async () => {
    subs = SUBS.map((s) => (s.id === 'sub-qwen' ? { ...s, spaces: [] } : s));
    spacesNow = SPACES.map((s) => (s.id === 'oldie-id' ? { ...s, use: { ...NONE, codex: 'own' } } : s));
    await renderTab();
    const list = await openAdd('Work Max');
    fireEvent.click(box(list, 'Oldie'));
    fireEvent.click(box(list, 'Research'));
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Use in 2 spaces' })); });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/spaces/research-id', method: 'PATCH', body: { use: { claude: 'sub-max', codex: null, qwen: null } } }]));
    const open = screen.getByRole('group', { name: 'Add spaces to Work Max' });
    expect(within(open).getByRole('alert').textContent).toBe('Oldie still has an old sign-in for Codex. Pick a Codex subscription for it first.');
  });

  it('says per space what went wrong, in plain words, and keeps the list open for those', async () => {
    spaceAnswers = {
      'test2-id': { status: 409, body: { error: { code: 'SESSIONS_RUNNING', message: 'Stop this space’s sessions before changing its subscriptions.' } } },
      'tokens-id': { status: 409, body: { error: { code: 'SWITCHING', message: 'This space is switching subscriptions; try again in a moment.' } } },
    };
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    fireEvent.click(box(list, 'Main'));
    fireEvent.click(box(list, 'test 2'));
    fireEvent.click(box(list, 'Tokens'));
    await act(async () => { fireEvent.click(await within(list).findByRole('button', { name: 'Switch 3 spaces' })); });
    await waitFor(() => expect(patches()).toHaveLength(3));
    const open = screen.getByRole('group', { name: 'Add spaces to Lasse rpvibat' });
    expect(within(open).getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Sessions are running in test 2. Stop them first, then try again.',
      'Tokens is switching subscriptions. Try again in a moment.',
    ]);
    expect(box(open, 'test 2').checked).toBe(true);
    expect(box(open, 'Tokens').checked).toBe(true);
  });

  it('signs a checked space in right in the list when the subscription is not signed in, and switches it once that is done', async () => {
    signedIn = new Set(['sub-lasse']);
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    fireEvent.click(box(list, 'Research'));
    expect(effect(list)).toEqual(['Research starts running on Lasse rpvibat.']);
    expect(await within(list).findByText('Research switches as soon as you finish.')).toBeTruthy();
    // Nothing switches right away: only Cancel.
    expect(within(list).queryByRole('button', { name: /^(Use in|Switch) / })).toBeNull();
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Sign in to Lasse rpvibat' })); });
    await waitFor(() => expect(signInCalls('POST')).toEqual(['/api/providers/claude/sign-in?subscription=sub-rp']));
    expect(patches()).toEqual([]);
    fireEvent.change(await within(list).findByLabelText('Code from the sign-in page'), { target: { value: 'code#1' } });
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Finish' })); });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/spaces/research-id', method: 'PATCH', body: { use: { claude: 'sub-rp', codex: null, qwen: null } } }]));
  });

  it('signs in once for checked spaces of several agents on a subscription not signed in, then switches them all', async () => {
    signedIn = new Set(['sub-lasse']);
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    for (const name of ['Main', 'Tokens', 'Research']) fireEvent.click(box(list, name));
    expect(await within(list).findByText('Main, Tokens and Research switch as soon as you finish.')).toBeTruthy();
    expect(within(list).getAllByRole('button', { name: 'Sign in to Lasse rpvibat' })).toHaveLength(1);
    expect(within(list).queryByRole('button', { name: /^(Use in|Switch) / })).toBeNull();
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Sign in to Lasse rpvibat' })); });
    fireEvent.change(await within(list).findByLabelText('Code from the sign-in page'), { target: { value: 'code#1' } });
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Finish' })); });
    await waitFor(() => expect(patches().map((p) => p.url)).toEqual(['/api/spaces/main-id', '/api/spaces/tokens-id', '/api/spaces/research-id']));
    expect(signInCalls('POST')).toEqual(['/api/providers/claude/sign-in?subscription=sub-rp']);
  });

  it('counts every checked space on a subscription signed in already, whatever its agent: no sign-in, one question for the subscription', async () => {
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    for (const name of ['Main', 'test 2', 'Tokens', 'Research', 'Oldie']) fireEvent.click(box(list, name));
    expect(await within(list).findByRole('button', { name: 'Switch 5 spaces' })).toBeTruthy();
    expect(within(list).queryByRole('button', { name: 'Sign in to Lasse rpvibat' })).toBeNull();
    expect(within(list).queryByText(/as soon as you finish/)).toBeNull();
    expect(new Set(signInCalls('GET').filter((url) => url.includes('sub-rp')))).toEqual(new Set(['/api/providers/claude/sign-in?subscription=sub-rp']));
    expect(calls.filter((c) => c.url.includes('agent='))).toEqual([]);
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Switch 5 spaces' })); });
    await waitFor(() => expect(patches().map((p) => p.url)).toEqual(['/api/spaces/main-id', '/api/spaces/test2-id', '/api/spaces/tokens-id', '/api/spaces/research-id', '/api/spaces/oldie-id']));
    expect(signInCalls('POST')).toEqual([]);
  });

  for (const [what, unreadable] of [
    ['the check fails', () => { stateFailure = 'Claude Code could not say.'; }],
    ['Claude Code could not say', () => { unsaid = new Set(['sub-rp']); }],
  ] as const) {
    it(`says it could not check when ${what}, offers to check again, not a sign-in, and switches once signed in`, async () => {
      unreadable();
      await renderTab();
      const list = await openAdd('Lasse rpvibat');
      fireEvent.click(box(list, 'Research'));
      const line = await within(list).findByText('Could not check whether Lasse rpvibat is signed in on this computer.');
      expect(line.closest('[role="status"]')).toBeTruthy();
      expect(within(list).queryByRole('alert')).toBeNull();
      expect(within(list).queryByRole('button', { name: 'Sign in to Lasse rpvibat' })).toBeNull();
      expect(within(list).queryByText(/as soon as you finish/)).toBeNull();
      for (const button of within(list).queryAllByRole('button', { name: /^(Use in|Switch) / })) expect((button as HTMLButtonElement).disabled).toBe(true);
      // Checked again, now signed in: it switches with the button.
      stateFailure = null;
      unsaid = new Set();
      const before = signInCalls('GET').filter((url) => url.includes('sub-rp')).length;
      await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Retry' })); });
      await waitFor(() => expect(signInCalls('GET').filter((url) => url.includes('sub-rp')).length).toBe(before + 1));
      await act(async () => { fireEvent.click(await within(list).findByRole('button', { name: 'Use in 1 space' })); });
      await waitFor(() => expect(patches()).toEqual([{ url: '/api/spaces/research-id', method: 'PATCH', body: { use: { claude: 'sub-rp', codex: null, qwen: null } } }]));
      expect(within(list).queryByText(/Could not check/)).toBeNull();
    });
  }

  it('says when chat files stayed in the folder of the previous subscription', async () => {
    spaceAnswers = { 'main-id': { status: 200, body: { space: {}, kept: 2 } } };
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    fireEvent.click(box(list, 'Main'));
    await act(async () => { fireEvent.click(await within(list).findByRole('button', { name: 'Switch 1 space' })); });
    expect(await screen.findByText('Some chat files of Main stayed in the folder of its previous subscription, because the new one already had them.')).toBeTruthy();
  });
});

describe('Settings › Subscriptions & APIs › a sign-in missing', () => {
  /** The status lines under a subscription's chips that say who can't start. */
  const lines = async (sub: string) => {
    const row = (await screen.findByRole('list', { name: `Spaces on ${sub}` })).closest('[data-subscription]') as HTMLElement;
    return within(row).queryAllByRole('status').filter((el) => /can't start/.test(el.textContent ?? ''));
  };
  const on = (id: string, name: string, agent: string, use: Record<string, string | null>) => ({ id, name, main: false, shared: false, agent, agentName: agent, use: { ...NONE, ...use } });

  it('says under the chips that the space can\'t start, with an icon and a Sign in for its agent', async () => {
    await renderTab();
    await waitFor(async () => expect(await lines('Lasse rpvibat')).toHaveLength(1));
    const [line] = await lines('Lasse rpvibat');
    expect(line.textContent).toBe("The space Kevin can't start until you sign in.Sign in");
    expect(line.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(line.querySelector('svg')?.getAttribute('class')).toContain('text-warn-ink');
    await act(async () => { fireEvent.click(within(line).getByRole('button', { name: 'Sign in to Lasse rpvibat' })); });
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/providers/claude/sign-in?subscription=sub-rp')).toBe(true));
    expect(await lines('Lasse Max')).toEqual([]);
  });

  it('names the tool for Codex', async () => {
    await renderTab();
    await waitFor(async () => expect((await lines('ChatGPT Plus')).map((l) => l.firstElementChild?.nextElementSibling?.textContent)).toEqual(["The space Main can't start Codex sessions until you sign in."]));
  });

  it('names two and three spaces of one agent in one line, as the Remove sentence does', async () => {
    spacesNow = [on('a', 'Kevin', 'atlas', { claude: 'sub-rp' }), on('b', 'Ebisu', 'atlas', { claude: 'sub-rp' })];
    await renderTab();
    await waitFor(async () => expect((await lines('Lasse rpvibat')).map((l) => l.textContent)).toEqual(["The spaces Kevin and Ebisu can't start until you sign in.Sign in"]));
    cleanup();
    spacesNow = [on('a', 'Kevin', 'atlas', { claude: 'sub-rp' }), on('b', 'Ebisu', 'atlas', { claude: 'sub-rp' }), on('c', 'Main', 'atlas', { claude: 'sub-rp' })];
    await renderTab();
    await waitFor(async () => expect((await lines('Lasse rpvibat')).map((l) => l.textContent)).toEqual(["The spaces Kevin, Ebisu and Main can't start until you sign in.Sign in"]));
  });

  it('gives the spaces of every agent on a subscription one line and one Sign in: the subscription is signed in once', async () => {
    spacesNow = [on('a', 'Kevin', 'atlas', { claude: 'sub-rp' }), on('b', 'Research', 'vera', { claude: 'sub-rp' }), on('c', 'Ebisu', 'atlas', { claude: 'sub-rp' })];
    await renderTab();
    await waitFor(async () => expect((await lines('Lasse rpvibat')).map((l) => l.textContent)).toEqual([
      "The spaces Kevin, Research and Ebisu can't start until you sign in.Sign in",
    ]));
    const [line] = await lines('Lasse rpvibat');
    await act(async () => { fireEvent.click(within(line).getByRole('button', { name: 'Sign in to Lasse rpvibat' })); });
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST' && c.url.startsWith('/api/providers/claude/sign-in?')).map((c) => c.url)).toEqual(['/api/providers/claude/sign-in?subscription=sub-rp']));
  });
});

describe('Settings › Subscriptions & APIs › a sign-in that can\'t be checked', () => {
  const row = async (sub: string) => (await screen.findByRole('list', { name: `Spaces on ${sub}` })).closest('[data-subscription]') as HTMLElement;

  for (const [what, unreadable] of [
    ['Claude Code could not say', () => { unsaid = new Set(['sub-rp']); }],
    ['the check fails', () => { stateFailure = 'Claude Code could not say.'; }],
  ] as const) {
    it(`says it could not check when ${what}, with Retry, and asks for no sign-in`, async () => {
      unreadable();
      await renderTab();
      const rp = await row('Lasse rpvibat');
      const line = (await within(rp).findByText('Could not check whether Lasse rpvibat is signed in on this computer.')).closest('[role="status"]') as HTMLElement;
      expect(line.querySelector('svg')).toBeNull();
      expect(within(rp).queryByText(/can't start/)).toBeNull();
      expect(within(rp).queryByRole('alert')).toBeNull();
      expect(within(rp).queryByRole('button', { name: 'Sign in to Lasse rpvibat' })).toBeNull();
      expect((await chip('Lasse rpvibat', 'Kevin')).textContent).toBe('Kevin');
      // Checked again and signed in: the line goes.
      unsaid = new Set();
      stateFailure = null;
      signedIn = new Set(['sub-lasse', 'sub-rp']);
      const asked = () => calls.filter((c) => c.method === 'GET' && c.url === '/api/providers/claude/sign-in?subscription=sub-rp').length;
      const before = asked();
      await act(async () => { fireEvent.click(within(line).getByRole('button', { name: 'Retry' })); });
      await waitFor(() => expect(asked()).toBe(before + 1));
      await waitFor(() => expect(within(rp).queryByText(/Could not check/)).toBeNull());
      expect(within(rp).queryByText(/can't start/)).toBeNull();
    });
  }
});

describe('Settings › Subscriptions & APIs › adding a browser sign-in', () => {
  const claudeSection = () => screen.findByRole('region', { name: 'Claude Code' });
  /** Opens Add, names it Lasse Pro and goes on to the spaces. */
  const toSpaces = async () => {
    const claude = await claudeSection();
    fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
    expect(within(claude).getByLabelText('Step 1 of 3').textContent).toBe('1 Name›2 Spaces›3 Sign in');
    fireEvent.change(within(claude).getByRole('textbox', { name: 'Name' }), { target: { value: 'Lasse Pro' } });
    fireEvent.click(within(claude).getByRole('button', { name: 'Next' }));
    return claude;
  };
  const box = (claude: HTMLElement, space: string) => within(claude).getByRole('checkbox', { name: new RegExp(`^${space}`) }) as HTMLInputElement;
  const finish = async (claude: HTMLElement) => {
    fireEvent.change(await within(claude).findByLabelText('Code from the sign-in page'), { target: { value: 'code#1' } });
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Finish' })); });
  };

  it('asks which spaces should run on it, with the hints and effects of the switch, Back keeping the name', async () => {
    await renderTab();
    const claude = await toSpaces();
    expect(within(claude).getByLabelText('Step 2 of 3').textContent).toBe('✓ Name›2 Spaces›3 Sign in');
    expect(within(claude).getByText('Which spaces should run on Lasse Pro?')).toBeTruthy();
    expect((within(claude).getByRole('button', { name: 'Next: sign in' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(box(claude, 'Main'));
    fireEvent.click(box(claude, 'Research'));
    expect(box(claude, 'Main').closest('label')?.textContent).toBe('Main· switches from Lasse Max');
    expect([...claude.querySelectorAll('[data-effect] p')].map((p) => p.textContent)).toEqual(['Main switches from Lasse Max to Lasse Pro.', 'Research starts running on Lasse Pro.']);
    fireEvent.click(within(claude).getByRole('button', { name: 'Back' }));
    expect((within(claude).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Lasse Pro');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('signs in once for spaces of one agent, and saves the switches only once that is done', async () => {
    await renderTab();
    const claude = await toSpaces();
    fireEvent.click(box(claude, 'Main'));
    fireEvent.click(box(claude, 'test 2'));
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Next: sign in' })); });
    expect(within(claude).getByLabelText('Step 3 of 3').textContent).toBe('✓ Name›✓ Spaces›3 Sign in');
    expect(await within(claude).findByText('Sign in to Lasse Pro')).toBeTruthy();
    expect(within(claude).getByText('One sign-in serves both spaces.')).toBeTruthy();
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Sign in to Lasse Pro' })); });
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/providers/claude/sign-in?subscription=sub-new')).toBe(true));
    expect(patches()).toEqual([]);
    await finish(claude);
    await waitFor(() => expect(patches()).toEqual([
      { url: '/api/spaces/main-id', method: 'PATCH', body: { use: { claude: 'sub-new', codex: 'sub-gpt', qwen: null } } },
      { url: '/api/spaces/test2-id', method: 'PATCH', body: { use: { claude: 'sub-new', codex: null, qwen: 'sub-qwen' } } },
    ]));
    await waitFor(() => expect(within(claude).queryByText('Sign in to Lasse Pro')).toBeNull());
    expect(document.body.textContent).not.toMatch(/Juno|Atlas|Vera/);
  });

  it('signs in once for spaces of several agents: the subscription has one folder for them all', async () => {
    await renderTab();
    const claude = await toSpaces();
    fireEvent.click(box(claude, 'Main'));
    fireEvent.click(box(claude, 'Kevin'));
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Next: sign in' })); });
    expect(await within(claude).findByText('One sign-in serves both spaces.')).toBeTruthy();
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Sign in to Lasse Pro' })); });
    await finish(claude);
    await waitFor(() => expect(patches().map((p) => p.url)).toEqual(['/api/spaces/main-id', '/api/spaces/kevin-id']));
    const signIns = calls.filter((c) => c.method === 'POST' && c.url.startsWith('/api/providers/claude/sign-in?')).map((c) => c.url);
    expect(signIns).toEqual(['/api/providers/claude/sign-in?subscription=sub-new']);
    expect(document.body.textContent).not.toMatch(/Juno|Atlas|Vera|Sign-in \d of/);
  });

  it('says for six spaces of three agents that one sign-in serves all six', async () => {
    await renderTab();
    const claude = await toSpaces();
    for (const name of ['Main', 'test 2', 'Kevin', 'Tokens', 'Research', 'Oldie']) fireEvent.click(box(claude, name));
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Next: sign in' })); });
    expect(await within(claude).findByText('One sign-in serves all 6 spaces.')).toBeTruthy();
    expect(within(claude).getAllByRole('button', { name: 'Sign in to Lasse Pro' })).toHaveLength(1);
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Sign in to Lasse Pro' })); });
    await finish(claude);
    await waitFor(() => expect(patches()).toHaveLength(6));
    expect(calls.filter((c) => c.method === 'POST' && c.url.startsWith('/api/providers/claude/sign-in?'))).toHaveLength(1);
  });

  it('goes back to the spaces when the picked ones went away during the sign-in, taking the subscription back', async () => {
    await renderTab();
    const claude = await toSpaces();
    fireEvent.click(box(claude, 'Research'));
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Next: sign in' })); });
    expect(await within(claude).findByText('For Research.')).toBeTruthy();
    spacesNow = SPACES.filter((space) => space.id !== 'research-id');
    await act(async () => { await loadSpaces(); });
    expect(await within(claude).findByText('Which spaces should run on Lasse Pro?')).toBeTruthy();
    expect(within(claude).queryByText(/serves all 0 spaces/)).toBeNull();
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/subscriptions/sub-new')).toBe(true));
    expect(patches()).toEqual([]);
  });

  it('leaves everything as it was on Cancel: the open sign-in ends and the subscription goes again', async () => {
    await renderTab();
    const claude = await toSpaces();
    fireEvent.click(box(claude, 'Main'));
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Next: sign in' })); });
    await act(async () => { fireEvent.click(await within(claude).findByRole('button', { name: 'Sign in to Lasse Pro' })); });
    await within(claude).findByLabelText('Code from the sign-in page');
    await act(async () => { fireEvent.click(within(claude).getAllByRole('button', { name: 'Cancel' }).at(-1)!); });
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url.startsWith('/api/providers/claude/sign-in/p1'))).toBe(true));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/subscriptions/sub-new')).toBe(true));
    expect(patches()).toEqual([]);
    expect(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' })).toBeTruthy();
  });

  it('goes Back from the sign-in to the spaces, ending the open sign-in and taking the subscription back', async () => {
    await renderTab();
    const claude = await toSpaces();
    fireEvent.click(box(claude, 'Main'));
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Next: sign in' })); });
    await act(async () => { fireEvent.click(await within(claude).findByRole('button', { name: 'Sign in to Lasse Pro' })); });
    await within(claude).findByLabelText('Code from the sign-in page');
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Back' })); });
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url.startsWith('/api/providers/claude/sign-in/p1'))).toBe(true));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/subscriptions/sub-new')).toBe(true));
    expect(within(claude).getByText('Which spaces should run on Lasse Pro?')).toBeTruthy();
    expect(box(claude, 'Main').checked).toBe(true);
  });
});

describe('Settings › Subscriptions & APIs › Codex not installed', () => {
  const CODEX = { id: 'codex', label: 'Codex', version: null, problem: 'Codex is not set up yet.', problemHint: '', runtime: { channel: 'stable', autoUpdate: true, current: null, previous: null, lastCheckAt: null, lastResult: null }, signedIn: false, isDefault: false, settings: null };

  it('says so at the top of Codex with a Set up Codex that runs the same setup as Settings › About', async () => {
    providersNow = [CODEX];
    await renderTab();
    const codex = await screen.findByRole('region', { name: 'Codex' });
    const line = await within(codex).findByText("Codex isn't installed in this cockpit yet. Spaces can't start Codex sessions until it is.");
    expect(line.closest('[role="status"]')?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    await act(async () => { fireEvent.click(within(codex).getByRole('button', { name: 'Set up Codex' })); });
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/providers/codex/runtime/check')).toBe(true);
    await waitFor(() => expect(within(codex).queryByText(/Codex isn't installed/)).toBeNull());
  });

  it('offers no Codex sign-in while it is missing: the line stands in for it', async () => {
    providersNow = [CODEX];
    await renderTab();
    const codex = await screen.findByRole('region', { name: 'Codex' });
    await within(codex).findAllByText(/Codex isn't installed/);
    await waitFor(() => expect(within(codex).getAllByRole('status').some((el) => /can't start Codex sessions until you sign in/.test(el.textContent ?? ''))).toBe(true));
    expect(within(codex).queryByRole('button', { name: /^Sign in/ })).toBeNull();
    fireEvent.click(within(codex).getByRole('button', { name: 'Add spaces to ChatGPT Plus' }));
    fireEvent.click(within(codex).getByRole('checkbox', { name: /^Research/ }));
    await waitFor(() => expect(within(codex).getAllByText(/Codex isn't installed/).length).toBeGreaterThan(1));
    expect(within(codex).queryByRole('button', { name: /^Sign in/ })).toBeNull();
  });
});

describe('Settings › Subscriptions & APIs › a sign-in that fails', () => {
  it('says what went wrong under its line, not next to the button', async () => {
    signInRefusal = 'Claude Code could not start the sign-in.';
    await renderTab();
    const row = (await screen.findByRole('list', { name: 'Spaces on Lasse rpvibat' })).closest('[data-subscription]') as HTMLElement;
    const line = await waitFor(() => {
      const found = within(row).getAllByRole('status').find((el) => /can't start until/.test(el.textContent ?? ''));
      if (!found) throw new Error('no line');
      return found;
    });
    await act(async () => { fireEvent.click(within(line).getByRole('button', { name: 'Sign in to Lasse rpvibat' })); });
    const problem = await within(row).findByText('Claude Code could not start the sign-in.');
    expect(line.contains(problem)).toBe(false);
    expect(line.compareDocumentPosition(problem) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('Settings › Subscriptions & APIs › plan usage', () => {
  const NOW = Date.parse('2026-12-12T08:00:00Z');
  const usageOf = async (name: string) => within((await screen.findByRole('list', { name: `Spaces on ${name}` })).closest('[data-subscription]') as HTMLElement);
  const KNOWN = [
    {
      subscriptionId: 'sub-lasse', asOf: NOW - 5_000,
      windows: [
        { key: 'five_hour', label: '5 hours', usedPercent: 2, resetsAt: Date.parse('2026-12-12T14:00:00Z'), long: false, level: 'ok' },
        { key: 'seven_day', label: 'Week', usedPercent: 100, resetsAt: Date.parse('2026-12-17T19:00:00Z'), long: true, level: 'reached' },
      ],
      extra: { used: 0, limit: 14000, currency: 'EUR', decimals: 2 },
    },
    {
      subscriptionId: 'sub-gpt', asOf: Date.parse('2026-12-12T07:50:00Z'),
      windows: [{ key: 'primary', label: 'Month', usedPercent: 84, resetsAt: Date.parse('2027-01-05T09:00:00Z'), long: true, level: 'near' }],
    },
  ];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    setTimeZoneForTest('UTC');
    usageNow = KNOWN;
  });
  afterEach(() => {
    vi.useRealTimers();
    setTimeZoneForTest(null);
  });

  it('reads nothing as the page opens: it shows what the sessions reported', async () => {
    await renderTab();
    await (await usageOf('Lasse Max')).findByText('5 hours · 2 % · resets 14:00');
    expect(calls.filter((c) => c.url.startsWith('/api/subscriptions/usage') && c.method !== 'GET')).toEqual([]);
  });

  it('shows each window of a browser sign-in with how full it is, when it resets, and a meter', async () => {
    await renderTab();
    const lasse = await usageOf('Lasse Max');
    expect(await lasse.findByText('5 hours · 2 % · resets 14:00')).toBeTruthy();
    const meter = lasse.getByRole('meter', { name: '5 hours used' });
    expect(meter.getAttribute('aria-valuenow')).toBe('2');
    expect(lasse.getByText('Extra usage · €0.00 of €140.00 this month')).toBeTruthy();
    // Fresh: no "as of".
    expect(lasse.queryByText(/^as of/)).toBeNull();
  });

  it('says a reached limit in words, until when', async () => {
    await renderTab();
    const lasse = await usageOf('Lasse Max');
    expect(await lasse.findByText('Week · Limit reached until 17 Dec 19:00')).toBeTruthy();
    expect(lasse.getByRole('meter', { name: 'Week used' }).getAttribute('aria-valuenow')).toBe('100');
  });

  it('says how old a value is that is not fresh', async () => {
    await renderTab();
    const gpt = await usageOf('ChatGPT Plus');
    expect(await gpt.findByText('Month · 84 % · resets 5 Jan 2027 09:00')).toBeTruthy();
    expect(gpt.getByText('as of 07:50')).toBeTruthy();
  });

  it('says under a sign-in no session reported yet, Claude Code or Codex, that its usage shows after one ran', async () => {
    usageNow = [];
    await renderTab();
    for (const name of ['Lasse rpvibat', 'ChatGPT Plus']) {
      const row = await usageOf(name);
      expect(await row.findByText('Usage shows after a session ran')).toBeTruthy();
      expect(row.queryByRole('meter')).toBeNull();
    }
  });

  it('shows nothing of the kind under a setup-token or an API', async () => {
    await renderTab();
    await (await usageOf('Lasse Max')).findByText('5 hours · 2 % · resets 14:00');
    for (const name of ['Work Max', 'Azure OpenAI · gpt-5-codex']) {
      const row = await usageOf(name);
      expect(row.queryByRole('meter')).toBeNull();
      expect(row.queryByText(/Usage shows/)).toBeNull();
    }
  });
});
