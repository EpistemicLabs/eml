// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { showAddInSettings } from '../../hooks/useAgents';
import SubscriptionsTab from './SubscriptionsTab';

// Settings › Subscriptions & APIs: what the agents' sessions run on, per CLI, with the agents on each; adding a Claude
// Code subscription (signed in once) or a Qwen Code API; removing one no agent uses. Codex is an overview only.

const SUBS = [
  { id: 'sub-max', cli: 'claude', kind: 'token', label: 'Claude Max', who: 'lasse@example.com', agents: [{ id: 'atlas', name: 'atlas' }], removable: false, removalProblem: 'atlas runs on it.' },
  { id: 'sub-pro', cli: 'claude', kind: 'token', label: 'Claude Pro', who: 'private@example.com', agents: [], removable: true, removalProblem: null },
  { id: 'own:claude:sachi', cli: 'claude', kind: 'own', label: 'Claude Max', who: 'sachi@example.com', agents: [{ id: 'sachi', name: 'Sachi' }], removable: false, removalProblem: null },
  { id: 'own:codex:go@example.com', cli: 'codex', kind: 'own', label: 'ChatGPT Go', who: 'go@example.com', agents: [{ id: 'atlas', name: 'atlas' }, { id: 'nova', name: 'Nova' }], removable: false, removalProblem: null },
  { id: 'sub-qwen', cli: 'qwen', kind: 'api', label: 'qwen3.8-27b', who: 'maas.example.com', agents: [], removable: true, removalProblem: null, endpoint: { baseUrl: 'https://maas.example.com/v1', model: 'qwen3.8-27b' } },
];

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let subs: unknown[];

beforeEach(() => {
  calls = [];
  subs = SUBS;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === '/api/subscriptions/claude/sign-in' && method === 'POST') {
      return Response.json({ id: 'a1', state: 'waiting', url: 'https://claude.example/oauth', userCode: null, takesCode: true, error: null, subscriptionId: null });
    }
    if (url === '/api/subscriptions' && method === 'POST') return Response.json({ subscription: SUBS[1] }, { status: 201 });
    if (url.startsWith('/api/subscriptions/') && method === 'DELETE') return new Response(null, { status: 204 });
    if (url === '/api/subscriptions') return Response.json({ subscriptions: subs });
    return Response.json({});
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderTab = async (onOpenAgents?: () => void) => {
  await act(async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SubscriptionsTab onOpenAgents={onOpenAgents} /></QueryClientProvider>);
  });
};

const section = (name: string) => screen.getByRole('region', { name });

describe('Settings › Subscriptions & APIs', () => {
  it('lists each CLI\'s subscriptions with the agents on them', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(within(claude).getByText('Claude Max · lasse@example.com')).toBeTruthy();
    expect(within(claude).getByText('atlas')).toBeTruthy();
    expect(within(claude).getByText('No agent uses it.')).toBeTruthy();
    expect(within(claude).getByText("Claude Max · sachi@example.com · Sachi's own sign-in")).toBeTruthy();
    const qwen = section('Qwen Code APIs');
    expect(within(qwen).getByText('qwen3.8-27b · maas.example.com')).toBeTruthy();
  });

  it('never says login or account', async () => {
    await renderTab();
    await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(document.body.textContent).not.toMatch(/\blogins?\b|\baccounts?\b/i);
  });

  it('offers Remove only on one no agent uses, and removes it after a confirm', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    expect(within(claude).getAllByRole('button', { name: /^Remove/ })).toHaveLength(1);
    fireEvent.click(within(claude).getByRole('button', { name: 'Remove Claude Pro · private@example.com' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Remove' })); });
    expect(calls.find((c) => c.method === 'DELETE')?.url).toBe('/api/subscriptions/sub-pro');
  });

  it('shows Codex as an overview of each sign-in and its agents, with no Add', async () => {
    const openAgents = vi.fn();
    await renderTab(openAgents);
    const codex = await screen.findByRole('region', { name: 'Codex subscriptions' });
    expect(within(codex).getByText('ChatGPT Go · go@example.com')).toBeTruthy();
    expect(within(codex).getByText('Nova')).toBeTruthy();
    expect(within(codex).getByText(/ChatGPT sign-ins can't be shared between agents, so each agent signs in to Codex on its own page/)).toBeTruthy();
    expect(within(codex).queryByRole('button', { name: /^Add/ })).toBeNull();
    fireEvent.click(within(codex).getByRole('button', { name: 'Agents' }));
    expect(openAgents).toHaveBeenCalledTimes(1);
  });

  it('says so when no agent is signed in to Codex', async () => {
    subs = SUBS.filter((s) => s.cli !== 'codex');
    await renderTab();
    const codex = await screen.findByRole('region', { name: 'Codex subscriptions' });
    expect(within(codex).getByText('No agent is signed in to Codex yet.')).toBeTruthy();
  });

  it('adds a Claude Code subscription by signing in once', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
    expect(within(claude).getByText(/You sign in once in your browser\. Every agent you put on this subscription then uses it, without signing in again\./)).toBeTruthy();
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Sign in' })); });
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/subscriptions/claude/sign-in')).toBe(true));
    expect(await within(claude).findByRole('link', { name: /Open the sign-in page/ })).toBeTruthy();
  });

  it('adds a Claude Code subscription from a pasted token', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    fireEvent.click(within(claude).getByRole('button', { name: 'Add a Claude Code subscription' }));
    fireEvent.click(within(claude).getByRole('button', { name: 'Paste a token instead' }));
    fireEvent.change(within(claude).getByLabelText('Token from claude setup-token'), { target: { value: 'sk-ant-oat01-abc' } });
    await act(async () => { fireEvent.click(within(claude).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({ cli: 'claude', token: 'sk-ant-oat01-abc' });
  });

  it('makes an own sign-in usable for more agents through the same sign-in', async () => {
    await renderTab();
    const claude = await screen.findByRole('region', { name: 'Claude Code subscriptions' });
    fireEvent.click(within(claude).getByRole('button', { name: 'Use for more agents' }));
    expect(within(claude).getByText(/sign in once more with sachi@example\.com/)).toBeTruthy();
    expect(within(claude).getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it('adds a Qwen Code API with its endpoint, model and key', async () => {
    await renderTab();
    const qwen = await screen.findByRole('region', { name: 'Qwen Code APIs' });
    fireEvent.click(within(qwen).getByRole('button', { name: 'Add a Qwen Code API' }));
    fireEvent.change(within(qwen).getByLabelText('Base URL'), { target: { value: 'https://api.example.com/v1' } });
    fireEvent.change(within(qwen).getByLabelText('Model'), { target: { value: 'qwen-max' } });
    fireEvent.change(within(qwen).getByLabelText('API key'), { target: { value: 'sk-1' } });
    await act(async () => { fireEvent.click(within(qwen).getByRole('button', { name: 'Add' })); });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/subscriptions')?.body).toEqual({ cli: 'qwen', baseUrl: 'https://api.example.com/v1', model: 'qwen-max', apiKey: 'sk-1' });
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
