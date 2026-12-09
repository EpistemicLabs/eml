// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { showAddInSettings } from '../../hooks/useAgents';
import SubscriptionsTab from './SubscriptionsTab';

// Settings › Subscriptions & APIs: what the spaces' sessions run on, per CLI, with the spaces on each as chips; adding a
// subscription (a browser sign-in by default, else a setup-token or an API) under a name the user gives; renaming one;
// removing one no space uses, and saying why not while spaces do; adding spaces to one, taking a space off one, and
// signing in per space, never naming an agent.

const SUBS = [
  { id: 'sub-max', cli: 'claude', kind: 'token', name: 'Work Max', label: 'Claude Max', who: 'ada@example.com', agents: [], spaces: ['Tokens'], removable: false, removalProblem: 'To remove it, add Tokens to another subscription first.' },
  { id: 'sub-pro', cli: 'claude', kind: 'token', name: 'Private Pro', label: 'Claude Pro', who: 'private@example.com', agents: [], spaces: [], removable: true, removalProblem: null },
  { id: 'own:claude:sachi', cli: 'claude', kind: 'own', name: "Claude Max · sachi@example.com · Sachi's own sign-in", label: 'Claude Max', who: 'sachi@example.com', agents: [{ id: 'sachi', name: 'Sachi' }], removable: false, removalProblem: null },
  { id: 'own:codex:go@example.com', cli: 'codex', kind: 'own', name: 'ChatGPT Go · go@example.com', label: 'ChatGPT Go', who: 'go@example.com', agents: [{ id: 'atlas', name: 'atlas' }, { id: 'nova', name: 'Nova' }], removable: false, removalProblem: null },
  { id: 'sub-qwen', cli: 'qwen', kind: 'api', name: 'Qwen at MaaS', label: 'qwen3.8-27b', who: 'maas.example.com', agents: [], spaces: ['test 2'], removable: false, removalProblem: 'To remove it, add test 2 to another subscription first.', endpoint: { baseUrl: 'https://maas.example.com/v1', model: 'qwen3.8-27b' } },
  { id: 'sub-lasse', cli: 'claude', kind: 'signin', name: 'Lasse Max', label: null, who: null, agents: [], spaces: ['Main', 'test 2'], removable: false, removalProblem: 'To remove it, add Main and test 2 to another subscription first.' },
  { id: 'sub-rp', cli: 'claude', kind: 'signin', name: 'Lasse rpvibat', label: null, who: 'rp@example.com', agents: [], spaces: ['Kevin'], removable: false, removalProblem: 'To remove it, add Kevin to another subscription first.' },
  { id: 'sub-gpt', cli: 'codex', kind: 'signin', name: 'ChatGPT Plus', label: null, who: null, agents: [], spaces: ['Main'], removable: false, removalProblem: 'To remove it, add Main to another subscription first.' },
  { id: 'sub-azure', cli: 'codex', kind: 'api', name: 'Azure OpenAI · gpt-5-codex', label: 'gpt-5-codex', who: 'my-res.openai.azure.com', agents: [], spaces: ['Kevin'], removable: false, removalProblem: 'To remove it, add Kevin to another subscription first.', endpoint: { baseUrl: 'my-res', model: 'gpt-5-codex', service: 'azure' } },
];

const NONE = { claude: null, codex: null, qwen: null };
// Main and test 2 share the agent Juno (it starts with Claude Code); Kevin's agent Atlas starts with Codex.
const SPACES = [
  { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno', use: { ...NONE, claude: 'sub-lasse', codex: 'sub-gpt' } },
  { id: 'test2-id', name: 'test 2', main: false, shared: false, agent: 'juno', agentName: 'Juno', use: { ...NONE, claude: 'sub-lasse', qwen: 'sub-qwen' } },
  { id: 'kevin-id', name: 'Kevin', main: false, shared: false, agent: 'atlas', agentName: 'Atlas', use: { ...NONE, claude: 'sub-rp', codex: 'sub-azure' } },
  { id: 'tokens-id', name: 'Tokens', main: false, shared: false, agent: 'juno', agentName: 'Juno', use: { ...NONE, claude: 'sub-max' } },
  { id: 'research-id', name: 'Research', main: false, shared: false, agent: 'vera', agentName: 'Vera', use: NONE },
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
let spaceAnswers: Record<string, { status: number; body: unknown }>;
let signedAs: Record<string, { account: string; expected: string }>;

beforeEach(() => {
  calls = [];
  subs = SUBS;
  suggestedName = null;
  spaceAnswers = {};
  signedAs = {};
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
    if (url === '/api/spaces') return Response.json({ spaces: SPACES });
    if (url.startsWith('/api/spaces/') && method === 'PATCH') {
      const answer = spaceAnswers[decodeURIComponent(url.slice('/api/spaces/'.length))];
      return answer ? Response.json(answer.body, { status: answer.status }) : Response.json({ space: {}, kept: 0 });
    }
    const check = /^\/api\/providers\/(claude|codex)\/sign-in\?agent=([^&]+)&subscription=(.+)$/.exec(url);
    if (check && method === 'GET') {
      const key = `${check[2]}/${check[3]}`;
      return Response.json(signedAs[key] ? { signedIn: true, ...signedAs[key] } : { signedIn: SIGNED_IN.has(key) });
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
  it('lists each CLI\'s subscriptions by name, with how each signs in and a chip per space on it', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(within(claude).getByText('Work Max')).toBeTruthy();
    expect(within(claude).getAllByText('Setup-token · no claude.ai connectors or Claude in Chrome')).toHaveLength(2);
    expect(within(claude).getAllByText('Browser sign-in')).toHaveLength(2);
    expect((await chips('Lasse Max')).map((c) => c.firstElementChild?.textContent)).toEqual(['Main', 'test 2']);
    expect((await chips('Work Max')).map((c) => c.textContent)).toEqual(['Tokens· starts with Claude Code']);
    expect(document.body.textContent).not.toMatch(/Used in|agent uses/);
    expect(within(claude).queryByText("Claude Max · sachi@example.com · Sachi's own sign-in")).toBeNull();
    const qwen = section('Qwen Code APIs');
    expect(within(qwen).getByText('Qwen at MaaS')).toBeTruthy();
    expect((await chips('Qwen at MaaS')).map((c) => c.textContent)).toEqual(['test 2']);
  });

  it('says no space uses a subscription yet, and offers to add spaces to it', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(within(claude).getByText('No space uses it yet.')).toBeTruthy();
    expect(within(claude).queryByRole('list', { name: 'Spaces on Private Pro' })).toBeNull();
    expect(within(claude).getByRole('button', { name: 'Add spaces to Private Pro' })).toBeTruthy();
  });

  it('shows per space whether it is signed in to a browser sign-in, one sign-in for spaces that share an agent, and never names the agent', async () => {
    await renderTab();
    await waitFor(async () => expect((await chips('Lasse Max')).map((c) => c.textContent)).toEqual(['Main· Signed in', 'test 2· Signed in']));
    const kevin = await chip('Lasse rpvibat', 'Kevin');
    // A plain chip of the cockpit's chip row, with a small outlined Sign in.
    expect(kevin.className).toContain('rounded-lg');
    const signIn = await within(kevin).findByRole('button', { name: 'Sign in to Lasse rpvibat for Kevin' });
    await act(async () => { fireEvent.click(signIn); });
    // The sign-in is the space's agent's, by its id.
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/providers/claude/sign-in?agent=atlas&subscription=sub-rp')).toBe(true));
    expect(await screen.findByRole('link', { name: /Open the sign-in page/ })).toBeTruthy();
    const names = [...document.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label')).join(' ');
    expect(`${document.body.textContent} ${names}`).not.toMatch(/Juno|Atlas|Vera|agent/i);
  });

  it('shows no sign-in state on a setup-token or an API', async () => {
    await renderTab();
    await waitFor(async () => expect((await chips('Lasse Max'))[0].textContent).toContain('Signed in'));
    for (const sub of ['Work Max', 'Azure OpenAI · gpt-5-codex', 'Qwen at MaaS']) {
      for (const item of await chips(sub)) {
        expect(item.textContent).not.toMatch(/Sign/);
        expect(within(item).queryByRole('button', { name: /^Sign in/ })).toBeNull();
      }
    }
    expect(calls.some((c) => c.url.includes('subscription=sub-azure') || c.url.includes('subscription=sub-max'))).toBe(false);
  });

  it('says when a space is signed in as someone other than the subscription names', async () => {
    signedAs = { 'atlas/sub-rp': { account: 'me@example.com', expected: 'rp@example.com' } };
    await renderTab();
    const kevin = await chip('Lasse rpvibat', 'Kevin');
    expect(await within(kevin).findByText('· Signed in as me@example.com, not rp@example.com')).toBeTruthy();
  });

  it('offers × only on a CLI the space\'s agent does not start with, and says which one it starts with otherwise', async () => {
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
    expect(within(claude).getAllByRole('button', { name: /^Rename/ })).toHaveLength(4);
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
    expect(claude.textContent).toContain('A browser sign-in brings your claude.ai connectors (Slack, Google Drive and others) and Claude in Chrome. A setup-token or an API key runs without them; the cockpit\'s plugins and MCP servers work on all of them.');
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

  it('greys out Remove with the reason while spaces use one, and removes an unused one after a confirm', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    const used = within(claude).getByRole('button', { name: 'Remove Work Max' }) as HTMLButtonElement;
    expect(used.disabled).toBe(true);
    expect(within(claude).getByText('To remove it, add Tokens to another subscription first.')).toBeTruthy();
    expect(used.getAttribute('aria-describedby')).toBeTruthy();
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

describe('Settings › Subscriptions & APIs › Add spaces', () => {
  /** Opens the add list of a subscription. */
  const openAdd = async (sub: string) => {
    fireEvent.click(await screen.findByRole('button', { name: `Add spaces to ${sub}` }));
    return screen.getByRole('group', { name: `Add spaces to ${sub}` });
  };
  const box = (list: HTMLElement, space: string) => within(list).getByRole('checkbox', { name: new RegExp(`^${space}`) }) as HTMLInputElement;

  it('lists every space that can run, with where it runs on that CLI now', async () => {
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    expect(within(list).getAllByRole('checkbox').map((b) => b.closest('label')?.textContent)).toEqual([
      'Main · now on Lasse Max',
      'test 2 · now on Lasse Max',
      'Kevin · on it',
      'Tokens · now on Work Max',
      'Research · no Claude Code subscription yet',
    ]);
    expect(box(list, 'Kevin').checked).toBe(true);
    expect(box(list, 'Kevin').disabled).toBe(true);
    // A space without an agent of its own runtime is not offered.
    expect(within(list).queryByRole('checkbox', { name: /^Lost/ })).toBeNull();
  });

  it('says a checked space moves here, and counts the spaces Add adds', async () => {
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    expect((within(list).getByRole('button', { name: 'Add spaces' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(box(list, 'Main'));
    expect(box(list, 'Main').closest('label')?.textContent).toBe('Main · moves here from Lasse Max');
    expect(within(list).getByRole('button', { name: 'Add 1 space' })).toBeTruthy();
    fireEvent.click(box(list, 'Research'));
    expect(box(list, 'Research').closest('label')?.textContent).toBe('Research · no Claude Code subscription yet');
    expect(within(list).getByRole('button', { name: 'Add 2 spaces' })).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Add spaces to Lasse rpvibat' })).toBeNull();
    expect(patches()).toEqual([]);
  });

  it('adds each checked space with one change of that space, keeping its other CLIs, then reads both lists again', async () => {
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    fireEvent.click(box(list, 'Main'));
    fireEvent.click(box(list, 'test 2'));
    const before = { subs: calls.filter((c) => c.url === '/api/subscriptions' && c.method === 'GET').length, spaces: calls.filter((c) => c.url === '/api/spaces').length };
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Add 2 spaces' })); });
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
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Add 3 spaces' })); });
    await waitFor(() => expect(patches()).toHaveLength(3));
    const open = screen.getByRole('group', { name: 'Add spaces to Lasse rpvibat' });
    expect(within(open).getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Sessions are running in test 2. Stop them first, then try again.',
      'Tokens is switching subscriptions. Try again in a moment.',
    ]);
    // Main went through; the two that did not stay checked.
    expect(box(open, 'test 2').checked).toBe(true);
    expect(box(open, 'Tokens').checked).toBe(true);
    expect(box(open, 'Main').checked).toBe(false);
  });

  it('offers the sign-in for a space the host refuses until it is signed in to a browser sign-in', async () => {
    spaceAnswers = { 'research-id': { status: 409, body: { error: { code: 'RUNTIME_PROBLEM', message: 'Sign in to “Lasse rpvibat” before saving.' } } } };
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    fireEvent.click(box(list, 'Research'));
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Add 1 space' })); });
    const open = screen.getByRole('group', { name: 'Add spaces to Lasse rpvibat' });
    expect((await within(open).findByRole('alert')).textContent).toBe('Sign in for Research first, then add it again.');
    expect(await within(open).findByRole('button', { name: 'Sign in to Lasse rpvibat for Research' })).toBeTruthy();
  });

  it('says when chat files stayed in the folder of the previous subscription', async () => {
    spaceAnswers = { 'main-id': { status: 200, body: { space: {}, kept: 2 } } };
    await renderTab();
    const list = await openAdd('Lasse rpvibat');
    fireEvent.click(box(list, 'Main'));
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Add 1 space' })); });
    expect(await screen.findByText('Some chat files of Main stayed in the folder of its previous subscription, because the new one already had them.')).toBeTruthy();
  });
});
