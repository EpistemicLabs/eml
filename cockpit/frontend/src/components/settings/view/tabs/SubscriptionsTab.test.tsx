// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SETTINGS_MAIN_TABS } from '../../constants/constants';
import { showAddInSettings } from '../../hooks/useAgents';
import SubscriptionsTab from './SubscriptionsTab';

// Settings › Subscriptions & APIs: what the spaces' sessions run on, per CLI, with the spaces on each as chips; adding a
// subscription (a browser sign-in by default, else a setup-token or an API) under a name the user gives; renaming one;
// removing one no space uses, and saying why not while spaces do; adding spaces to one, taking a space off one, and
// signing in per space, never naming an agent.

const SUBS = [
  { id: 'sub-max', cli: 'claude', kind: 'token', name: 'Work Max', label: 'Claude Max', who: 'ada@example.com', agents: [], spaces: ['Tokens'], removable: false, removalProblem: 'Tokens still runs on Work Max. Switch it to another subscription first.' },
  { id: 'sub-pro', cli: 'claude', kind: 'token', name: 'Private Pro', label: 'Claude Pro', who: 'private@example.com', agents: [], spaces: [], removable: true, removalProblem: null },
  { id: 'own:claude:sachi', cli: 'claude', kind: 'own', name: "Claude Max · sachi@example.com · Sachi's own sign-in", label: 'Claude Max', who: 'sachi@example.com', agents: [{ id: 'sachi', name: 'Sachi' }], removable: false, removalProblem: null },
  { id: 'own:codex:go@example.com', cli: 'codex', kind: 'own', name: 'ChatGPT Go · go@example.com', label: 'ChatGPT Go', who: 'go@example.com', agents: [{ id: 'atlas', name: 'atlas' }, { id: 'nova', name: 'Nova' }], removable: false, removalProblem: null },
  { id: 'sub-qwen', cli: 'qwen', kind: 'api', name: 'Qwen at MaaS', label: 'qwen3.8-27b', who: 'maas.example.com', agents: [], spaces: ['test 2'], removable: false, removalProblem: 'test 2 still runs on Qwen at MaaS. Switch it to another subscription first.', endpoint: { baseUrl: 'https://maas.example.com/v1', model: 'qwen3.8-27b' } },
  { id: 'sub-lasse', cli: 'claude', kind: 'signin', name: 'Lasse Max', label: null, who: null, agents: [], spaces: ['Main', 'test 2'], removable: false, removalProblem: 'Main and test 2 still run on Lasse Max. Switch them to another subscription first.' },
  { id: 'sub-rp', cli: 'claude', kind: 'signin', name: 'Lasse rpvibat', label: null, who: 'rp@example.com', agents: [], spaces: ['Kevin'], removable: false, removalProblem: 'Kevin still runs on Lasse rpvibat. Switch it to another subscription first.' },
  { id: 'sub-gpt', cli: 'codex', kind: 'signin', name: 'ChatGPT Plus', label: null, who: null, agents: [], spaces: ['Main'], removable: false, removalProblem: 'Main still runs on ChatGPT Plus. Switch it to another subscription first.' },
  { id: 'sub-found', cli: 'claude', kind: 'api', name: 'Foundry Sonnet', label: 'claude-sonnet', who: 'my-res.services.ai.azure.com', agents: [], spaces: [], removable: true, removalProblem: null, endpoint: { baseUrl: 'my-res', model: 'claude-sonnet', service: 'foundry' } },
  { id: 'sub-azure', cli: 'codex', kind: 'api', name: 'Azure OpenAI · gpt-5-codex', label: 'gpt-5-codex', who: 'my-res.openai.azure.com', agents: [], spaces: ['Kevin'], removable: false, removalProblem: 'Kevin still runs on Azure OpenAI · gpt-5-codex. Switch it to another subscription first.', endpoint: { baseUrl: 'my-res', model: 'gpt-5-codex', service: 'azure' } },
];

const NONE = { claude: null, codex: null, qwen: null };
// Main and test 2 share the agent Juno (it starts with Claude Code); Kevin's agent Atlas starts with Codex.
const SPACES = [
  { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno', use: { ...NONE, claude: 'sub-lasse', codex: 'sub-gpt' } },
  { id: 'test2-id', name: 'test 2', main: false, shared: false, agent: 'juno', agentName: 'Juno', use: { ...NONE, claude: 'sub-lasse', qwen: 'sub-qwen' } },
  { id: 'kevin-id', name: 'Kevin', main: false, shared: false, agent: 'atlas', agentName: 'Atlas', use: { ...NONE, claude: 'sub-rp', codex: 'sub-azure' } },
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
/** Who is signed in to which browser sign-in: agent/subscription. */
const SIGNED_IN = new Set(['juno/sub-lasse']);

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let subs: unknown[];
let suggestedName: string | null;
/** What the host answers a space's PATCH, by space id; absent: done, no chat file kept. */
/** What /api/spaces answers now. */
let spacesNow: unknown[];
let spaceAnswers: Record<string, { status: number; body: unknown }>;

beforeEach(() => {
  calls = [];
  subs = SUBS;
  suggestedName = null;
  spaceAnswers = {};
  spacesNow = SPACES;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === '/api/subscriptions/claude/sign-in' && method === 'POST') {
      return Response.json({ id: 'a1', state: 'waiting', url: 'https://claude.example/oauth', userCode: null, takesCode: true, error: null, suggestedName: null });
    }
    if (url === '/api/subscriptions/claude/sign-in/a1/code' && method === 'POST') {
      return Response.json({ id: 'a1', state: 'done', url: 'https://claude.example/oauth', userCode: null, takesCode: true, error: null, suggestedName });
    }
    if (url === '/api/subscriptions/claude/sign-in/a1' && method === 'DELETE') return Response.json({ id: 'a1', state: 'cancelled' });
    if (url.startsWith('/api/subscriptions/') && method === 'PATCH') return Response.json({ subscription: { ...SUBS[1], name: 'Renamed' } });
    if (url === '/api/subscriptions' && method === 'POST') return Response.json({ subscription: SUBS[1] }, { status: 201 });
    if (url.startsWith('/api/subscriptions/') && method === 'DELETE') return new Response(null, { status: 204 });
    if (url === '/api/agents') return Response.json({ agents: AGENTS });
    if (url === '/api/spaces') return Response.json({ spaces: spacesNow });
    if (url.startsWith('/api/spaces/') && method === 'PATCH') {
      const answer = spaceAnswers[decodeURIComponent(url.slice('/api/spaces/'.length))];
      return answer ? Response.json(answer.body, { status: answer.status }) : Response.json({ space: {}, kept: 0 });
    }
    const check = /^\/api\/providers\/(claude|codex)\/sign-in\?agent=([^&]+)&subscription=(.+)$/.exec(url);
    if (check && method === 'GET') {
      const key = `${check[2]}/${check[3]}`;
      return Response.json({ signedIn: SIGNED_IN.has(key) });
    }
    if (/^\/api\/providers\/(claude|codex)\/sign-in\?/.test(url) && method === 'POST') {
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

describe('Settings › Subscriptions & APIs', () => {
  it('heads the page with what the spaces run on, one subscription of each tool per space', () => {
    expect(SETTINGS_MAIN_TABS.find((tab) => tab.id === 'subscriptions')?.blurb).toBe('What your spaces run on: one Claude Code, one Codex and one Qwen Code subscription each.');
  });

  it('lists each subscription by name, with how it signs in and "Used in" its spaces as chips', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(within(claude).getByText('Work Max')).toBeTruthy();
    expect(within(claude).getAllByText('Setup-token · without claude.ai connectors and Claude in Chrome')).toHaveLength(2);
    expect(within(claude).getByText('Microsoft Foundry · without claude.ai connectors and Claude in Chrome')).toBeTruthy();
    expect(within(claude).getAllByText('Browser sign-in')).toHaveLength(2);
    expect(within(section('Codex subscriptions')).getByText('API · billed per token by Azure')).toBeTruthy();
    expect(within(section('Qwen Code APIs')).getByText('API')).toBeTruthy();
    expect(within(claude).getAllByText('Used in').length).toBeGreaterThan(0);
    expect((await chips('Lasse Max')).map((c) => c.textContent)).toEqual(['Main', 'test 2']);
    expect((await chips('Work Max')).map((c) => c.textContent)).toEqual(['Tokens· starts with Claude Code']);
    expect(document.body.textContent).not.toMatch(/agent uses|\bCLI\b/);
    expect(within(claude).queryByText("Claude Max · sachi@example.com · Sachi's own sign-in")).toBeNull();
    const qwen = section('Qwen Code APIs');
    expect(within(qwen).getByText('Qwen at MaaS')).toBeTruthy();
    expect((await chips('Qwen at MaaS')).map((c) => c.textContent)).toEqual(['test 2']);
  });

  it('says "Used in no space yet" for an unused subscription, and offers to use it in another space', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(within(claude).getAllByText('no space yet')).toHaveLength(2);
    expect(within(claude).queryByRole('list', { name: 'Spaces on Private Pro' })).toBeNull();
    expect(within(claude).getByRole('button', { name: 'Use Private Pro in another space' }).textContent).toBe('Use in another space');
  });

  it('says on a chip that its space is not signed in, with no button in it but ×, never naming the agent', async () => {
    await renderTab();
    await waitFor(() => expect(calls.some((c) => c.url.includes('agent=juno&subscription=sub-lasse'))).toBe(true));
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

  it('offers × only where the space\'s agent does not start with that tool, and says which one it starts with otherwise', async () => {
    await renderTab();
    // Kevin's agent starts with Codex: its Codex API has no ×, its Claude Code sign-in has one.
    const azure = await chip('Azure OpenAI · gpt-5-codex', 'Kevin');
    expect(azure.textContent).toBe('Kevin· starts with Codex');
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
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    // An agent's own sign-in is named by what Claude Code says; only the kept ones are renamed.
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
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(claude.textContent).toContain('A browser sign-in includes your claude.ai connectors and Claude in Chrome.');
    expect(section('Codex subscriptions').querySelector('h3 + p')).toBeNull();
    expect(section('Qwen Code APIs').querySelector('h3 + p')).toBeNull();
    expect(document.body.textContent).not.toContain('Settings › Spaces');
    fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
    fireEvent.click(within(claude).getByRole('button', { name: 'Use a setup-token instead' }));
    expect(within(claude).getByText(NO_CONNECTORS)).toBeTruthy();
    fireEvent.click(within(claude).getByRole('button', { name: 'Use an API key instead' }));
    expect(within(claude).getByText(NO_CONNECTORS)).toBeTruthy();
  });

  it('never says login or account', async () => {
    await renderTab();
    await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(document.body.textContent).not.toMatch(/\blogins?\b|\baccounts?\b/i);
  });

  it('says which spaces still run on a subscription when Remove is clicked, and removes an unused one after a confirm', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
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
    const codex = await screen.findByRole('region', { name: 'Codex subscriptions' });
    expect(within(codex).queryByText('ChatGPT Go · go@example.com')).toBeNull();
    expect(within(codex).getAllByRole('button', { name: /^Add a/ }).map((b) => b.textContent)).toEqual(['Add a Codex subscription']);
    fireEvent.click(within(codex).getByRole('button', { name: 'Add a Codex subscription' }));
    fireEvent.change(within(codex).getByRole('textbox', { name: 'Name' }), { target: { value: 'ChatGPT Plus' } });
    await act(async () => { fireEvent.click(within(codex).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({ cli: 'codex', kind: 'signin', name: 'ChatGPT Plus' });
  });

  it('takes the deployment of an Azure Target URI pasted as the endpoint', async () => {
    await renderTab();
    const codex = await screen.findByRole('region', { name: 'Codex subscriptions' });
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
    const codex = await screen.findByRole('region', { name: 'Codex subscriptions' });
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
    const codex = await screen.findByRole('region', { name: 'Codex subscriptions' });
    expect(within(codex).getByText('No Codex subscription yet.')).toBeTruthy();
  });

  it('adds a Claude Code subscription as a browser sign-in by default, under the name given', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
    expect(within(claude).getByText('Add a Claude Code subscription', { selector: 'div' })).toBeTruthy();
    expect((within(claude).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(claude).getByRole('textbox', { name: 'Name' }), { target: { value: 'Lasse Max' } });
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({ cli: 'claude', kind: 'signin', name: 'Lasse Max' });
  });

  it('adds a setup-token subscription by signing in once', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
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
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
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
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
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
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    openToken(claude);
    fireEvent.click(within(claude).getByRole('button', { name: 'Paste a token instead' }));
    fireEvent.change(within(claude).getByLabelText('Token from claude setup-token'), { target: { value: 'sk-ant-oat01-abc' } });
    expect((within(claude).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(claude).getByRole('textbox', { name: 'Name' }), { target: { value: 'Pasted Max' } });
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({ cli: 'claude', token: 'sk-ant-oat01-abc', name: 'Pasted Max' });
  });

  it('adds a Claude Code API on Microsoft Foundry by its resource, key and deployment', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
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
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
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
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(within(claude).queryByRole('button', { name: 'Use for more agents' })).toBeNull();
    expect(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' })).toBeTruthy();
  });

  it('adds a Qwen Code API with its endpoint, model and key', async () => {
    await renderTab();
    const qwen = await screen.findByRole('region', { name: 'Qwen Code APIs' });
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
    const qwen = await screen.findByRole('region', { name: 'Qwen Code APIs' });
    fireEvent.click(within(qwen).getByRole('button', { name: 'Add a Qwen Code API' }));
    fireEvent.change(within(qwen).getByRole('textbox', { name: 'Name' }), { target: { value: 'Local' } });
    fireEvent.change(within(qwen).getByLabelText('Base URL'), { target: { value: 'http://127.0.0.1:11434/v1' } });
    fireEvent.change(within(qwen).getByLabelText('Model'), { target: { value: 'm' } });
    expect((within(qwen).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Local');
  });

  it('opens with the Add form of the CLI Settings › Agents asked for', async () => {
    showAddInSettings('qwen');
    await renderTab();
    const qwen = await screen.findByRole('region', { name: 'Qwen Code APIs' });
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
    const qwen = await screen.findByRole('region', { name: 'Qwen Code APIs' });
    fireEvent.click(within(qwen).getByRole('button', { name: 'Add a Qwen Code API' }));
    fireEvent.change(within(qwen).getByLabelText('Base URL'), { target: { value: 'ftp://x' } });
    fireEvent.change(within(qwen).getByLabelText('Model'), { target: { value: 'm' } });
    await act(async () => { fireEvent.click(within(qwen).getByRole('button', { name: 'Add' })); });
    expect(await within(qwen).findByText('baseUrl must be an http(s) URL')).toBeTruthy();
    expect((within(qwen).getByLabelText('Base URL') as HTMLInputElement).value).toBe('ftp://x');
  });
});

describe('Settings › Subscriptions & APIs › Use in another space', () => {
  /** Opens the list of spaces for a subscription. */
  const openAdd = async (sub: string) => {
    fireEvent.click(await screen.findByRole('button', { name: `Use ${sub} in another space` }));
    return screen.getByRole('group', { name: `Use ${sub} in another space` });
  };
  const box = (list: HTMLElement, space: string) => within(list).getByRole('checkbox', { name: new RegExp(`^${space}`) }) as HTMLInputElement;
  const effect = (list: HTMLElement) => [...list.querySelectorAll('[data-effect] p')].map((p) => p.textContent);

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
    const list = await openAdd('Lasse rpvibat');
    expect((within(list).getByRole('button', { name: 'Use in spaces' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(box(list, 'Research'));
    expect(box(list, 'Research').closest('label')?.textContent).toBe('Research· no Claude Code subscription yet');
    expect(effect(list)).toEqual(['Research starts running on Lasse rpvibat.']);
    expect(list.querySelector('[data-effect] strong')?.textContent).toBe('Research');
    expect(within(list).getByRole('button', { name: 'Use in 1 space' })).toBeTruthy();
    fireEvent.click(box(list, 'Main'));
    expect(box(list, 'Main').closest('label')?.textContent).toBe('Main· switches from Lasse Max');
    expect(effect(list)).toEqual(['Main switches from Lasse Max to Lasse rpvibat.', 'Research starts running on Lasse rpvibat.']);
    expect(within(list).getByRole('button', { name: 'Switch 2 spaces' })).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Use Lasse rpvibat in another space' })).toBeNull();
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
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Switch 2 spaces' })); });
    await waitFor(() => expect(patches()).toEqual([
      { url: '/api/spaces/main-id', method: 'PATCH', body: { use: { claude: 'sub-rp', codex: 'sub-gpt', qwen: null } } },
      { url: '/api/spaces/test2-id', method: 'PATCH', body: { use: { claude: 'sub-rp', codex: null, qwen: 'sub-qwen' } } },
    ]));
    await waitFor(() => {
      expect(calls.filter((c) => c.url === '/api/subscriptions' && c.method === 'GET').length).toBeGreaterThan(before.subs);
      expect(calls.filter((c) => c.url === '/api/spaces').length).toBeGreaterThan(before.spaces);
    });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Use Lasse rpvibat in another space' })).toBeNull());
  });

  it('puts a space on the old sign-in\'s own tool in place of the old sign-in', async () => {
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    fireEvent.click(box(list, 'Oldie'));
    expect(effect(list)).toEqual(['Oldie switches from its old sign-in to Lasse rpvibat.']);
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Switch 1 space' })); });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/spaces/oldie-id', method: 'PATCH', body: { use: { claude: 'sub-rp', codex: null, qwen: null } } }]));
  });

  it('never sends an old sign-in back: a space still on one elsewhere is refused next to its name', async () => {
    await renderTab();
    const list = await openAdd('ChatGPT Plus');
    fireEvent.click(box(list, 'Oldie'));
    fireEvent.click(box(list, 'Research'));
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Use in 2 spaces' })); });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/spaces/research-id', method: 'PATCH', body: { use: { claude: null, codex: 'sub-gpt', qwen: null } } }]));
    const open = screen.getByRole('group', { name: 'Use ChatGPT Plus in another space' });
    expect(within(open).getByRole('alert').textContent).toBe('Oldie still has an old sign-in for Claude Code. Pick a Claude Code subscription for it first.');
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
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Switch 3 spaces' })); });
    await waitFor(() => expect(patches()).toHaveLength(3));
    const open = screen.getByRole('group', { name: 'Use Lasse rpvibat in another space' });
    expect(within(open).getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Sessions are running in test 2. Stop them first, then try again.',
      'Tokens is switching subscriptions. Try again in a moment.',
    ]);
    expect(box(open, 'test 2').checked).toBe(true);
    expect(box(open, 'Tokens').checked).toBe(true);
  });

  it('puts a space on a browser sign-in before it is signed in; its chip then offers the sign-in', async () => {
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    fireEvent.click(box(list, 'Research'));
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Use in 1 space' })); });
    await waitFor(() => expect(patches()).toEqual([{ url: '/api/spaces/research-id', method: 'PATCH', body: { use: { claude: 'sub-rp', codex: null, qwen: null } } }]));
    expect(screen.queryByText(/first, then add it again/)).toBeNull();
  });

  it('says when chat files stayed in the folder of the previous subscription', async () => {
    spaceAnswers = { 'main-id': { status: 200, body: { space: {}, kept: 2 } } };
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    fireEvent.click(box(list, 'Main'));
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Switch 1 space' })); });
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
    expect(line.textContent).toBe("Kevin can't start until you sign in to Lasse rpvibat.Sign in");
    expect(line.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(line.querySelector('svg')?.getAttribute('class')).toContain('text-warn-ink');
    await act(async () => { fireEvent.click(within(line).getByRole('button', { name: 'Sign in to Lasse rpvibat' })); });
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/providers/claude/sign-in?agent=atlas&subscription=sub-rp')).toBe(true));
    expect(await lines('Lasse Max')).toEqual([]);
  });

  it('names the tool for Codex', async () => {
    await renderTab();
    await waitFor(async () => expect((await lines('ChatGPT Plus')).map((l) => l.firstElementChild?.nextElementSibling?.textContent)).toEqual(["Main can't start Codex sessions until you sign in to ChatGPT Plus."]));
  });

  it('names two and three spaces of one agent in one line, as the Remove sentence does', async () => {
    spacesNow = [on('a', 'Kevin', 'atlas', { claude: 'sub-rp' }), on('b', 'Ebisu', 'atlas', { claude: 'sub-rp' })];
    await renderTab();
    await waitFor(async () => expect((await lines('Lasse rpvibat')).map((l) => l.textContent)).toEqual(["Kevin and Ebisu can't start until you sign in to Lasse rpvibat.Sign in"]));
    cleanup();
    spacesNow = [on('a', 'Kevin', 'atlas', { claude: 'sub-rp' }), on('b', 'Ebisu', 'atlas', { claude: 'sub-rp' }), on('c', 'Main', 'atlas', { claude: 'sub-rp' })];
    await renderTab();
    await waitFor(async () => expect((await lines('Lasse rpvibat')).map((l) => l.textContent)).toEqual(["Kevin, Ebisu and Main can't start until you sign in to Lasse rpvibat.Sign in"]));
  });

  it('gives each agent\'s spaces a line and a Sign in of their own, each signing in that agent', async () => {
    spacesNow = [on('a', 'Kevin', 'atlas', { claude: 'sub-rp' }), on('b', 'Research', 'vera', { claude: 'sub-rp' }), on('c', 'Ebisu', 'atlas', { claude: 'sub-rp' })];
    await renderTab();
    await waitFor(async () => expect((await lines('Lasse rpvibat')).map((l) => l.textContent)).toEqual([
      "Kevin and Ebisu can't start until you sign in to Lasse rpvibat.Sign in",
      "Research can't start until you sign in to Lasse rpvibat.Sign in",
    ]));
    const second = (await lines('Lasse rpvibat'))[1];
    await act(async () => { fireEvent.click(within(second).getByRole('button', { name: 'Sign in to Lasse rpvibat' })); });
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/providers/claude/sign-in?agent=vera&subscription=sub-rp')).toBe(true));
    expect(calls.some((c) => c.method === 'POST' && c.url.includes('agent=atlas'))).toBe(false);
  });
});
