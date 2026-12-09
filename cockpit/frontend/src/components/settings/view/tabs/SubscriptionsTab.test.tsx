// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { showAddInSettings } from '../../hooks/useAgents';
import SubscriptionsTab from './SubscriptionsTab';

// Settings › Subscriptions & APIs: what the spaces' sessions run on, per CLI, with the spaces that use each; adding a
// subscription (a browser sign-in by default, else a setup-token or an API) under a name the user gives; renaming one;
// removing one no space uses, and saying why not while spaces do.

const SUBS = [
  { id: 'sub-max', cli: 'claude', kind: 'token', name: 'Work Max', label: 'Claude Max', who: 'ada@example.com', agents: [], spaces: ['Main', 'test 2'], removable: false, removalProblem: 'To remove it, choose another subscription in Settings › Spaces for Main, test 2.' },
  { id: 'sub-pro', cli: 'claude', kind: 'token', name: 'Private Pro', label: 'Claude Pro', who: 'private@example.com', agents: [], spaces: [], removable: true, removalProblem: null },
  { id: 'own:claude:sachi', cli: 'claude', kind: 'own', name: "Claude Max · sachi@example.com · Sachi's own sign-in", label: 'Claude Max', who: 'sachi@example.com', agents: [{ id: 'sachi', name: 'Sachi' }], removable: false, removalProblem: null },
  { id: 'own:codex:go@example.com', cli: 'codex', kind: 'own', name: 'ChatGPT Go · go@example.com', label: 'ChatGPT Go', who: 'go@example.com', agents: [{ id: 'atlas', name: 'atlas' }, { id: 'nova', name: 'Nova' }], removable: false, removalProblem: null },
  { id: 'sub-qwen', cli: 'qwen', kind: 'api', name: 'Qwen at MaaS', label: 'qwen3.8-27b', who: 'maas.example.com', agents: [], spaces: [], removable: true, removalProblem: null, endpoint: { baseUrl: 'https://maas.example.com/v1', model: 'qwen3.8-27b' } },
];

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let subs: unknown[];
let suggestedName: string | null;

beforeEach(() => {
  calls = [];
  subs = SUBS;
  suggestedName = null;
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
    if (url === '/api/agents') return Response.json({ agents: [{ id: 'juno', name: 'Juno', ownRuntime: true }, { id: 'nova', name: 'Nova', ownRuntime: true }] });
    if (url.startsWith('/api/providers/claude/sign-in?') && method === 'GET') {
      return Response.json({ signedIn: url.includes('agent=juno') });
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

const NO_CONNECTORS = 'It runs without the claude.ai connectors and Claude in Chrome; the cockpit\'s plugins and MCP servers keep working.';

/** Opens Add on its setup-token way. */
const openToken = (claude: HTMLElement) => {
  fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
  fireEvent.click(within(claude).getByRole('button', { name: 'Use a setup-token instead' }));
};

describe('Settings › Subscriptions & APIs', () => {
  it('lists each CLI\'s subscriptions by name, with how each signs in and the spaces that use it', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(within(claude).getByText('Work Max')).toBeTruthy();
    expect(within(claude).getByText('Setup-token · Used in Main, test 2')).toBeTruthy();
    expect(within(claude).getByText('Setup-token · No space uses it.')).toBeTruthy();
    expect(claude.textContent).not.toMatch(/agent uses/);
    expect(within(claude).queryByText("Claude Max · sachi@example.com · Sachi's own sign-in")).toBeNull();
    const qwen = section('Qwen Code APIs');
    expect(within(qwen).getByText('Qwen at MaaS')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Signed in');
  });

  it('renames a subscription in place, and leaves it as it was on Cancel', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    // An agent's own sign-in is named by what Claude Code says; only the kept ones are renamed.
    expect(within(claude).getAllByRole('button', { name: /^Rename/ })).toHaveLength(2);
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

  it('says a setup-token or an API key runs without the claude.ai connectors and Claude in Chrome, and where a space picks one', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(claude.textContent).toContain('A browser sign-in brings your claude.ai connectors (Slack, Google Drive and others) and Claude in Chrome. A setup-token or an API key runs without them; the cockpit\'s plugins and MCP servers work on all of them. Each space picks its subscription in Settings › Spaces.');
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
    expect(within(claude).getByText('To remove it, choose another subscription in Settings › Spaces for Main, test 2.')).toBeTruthy();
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
    expect(within(codex).getByText(/Each space picks its subscription in Settings › Spaces/)).toBeTruthy();
    expect(within(codex).getAllByRole('button', { name: /^Add/ }).map((b) => b.textContent)).toEqual(['Add a Codex subscription']);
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

  it('shows a browser sign-in only for the selected agent that still needs it', async () => {
    subs = [...SUBS, { id: 'sub-browser', cli: 'claude', kind: 'signin', name: 'Browser Max', agents: [] }];
    await renderTab();
    expect(await screen.findByText('Signed in for Juno')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in to Browser Max for Juno' })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Agent for Browser Max' }), { target: { value: 'nova' } });
    expect(await screen.findByRole('button', { name: 'Sign in to Browser Max for Nova' })).toBeTruthy();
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
