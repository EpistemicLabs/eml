// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import RuntimeMigrationBanner from './RuntimeMigrationBanner';

// The move of the agents into their own environments (host GET /api/runtime-migration): what moved once it is
// applied, a choice per held space, why it failed.

const openSettings = vi.fn();
vi.mock('@/contexts/PaletteOpsContext', () => ({ usePaletteOps: () => ({ openSettings, refreshProjects: () => undefined }) }));

const NONE = { state: 'none', agents: [], held: [], memoryNotes: 0, unmatched: [], problems: [] };
const APPLIED = {
  state: 'applied', at: '2026-12-06T10:00:00.000Z',
  agents: [
    { id: 'juno', name: 'Juno', kind: 'A', from: '~/.eml-cockpit/claude-config', to: '~/.eml-cockpit/agents/juno', signInNeeded: [] },
    { id: 'nova', name: 'Nova', kind: 'B', from: '~/.eml-cockpit/claude-config', to: '~/.eml-cockpit/agents/nova', signInNeeded: ['claude'] },
  ],
  held: [], memoryNotes: 3, unmatched: ['session 7f3a'], problems: ['Codex could not be checked for Nova.'],
};

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let answer: Record<string, unknown>;
let decisionRefusal: unknown;
let decisionPending: boolean;
/** The sign-in status URLs that answer signed in. */
let signedIn: Set<string>;
/** The sign-in status URLs the CLI could not say about (signedIn: null). */
let unsaid: Set<string>;

beforeEach(() => {
  window.localStorage.clear();
  openSettings.mockReset();
  calls = [];
  answer = NONE;
  decisionRefusal = null;
  decisionPending = false;
  signedIn = new Set();
  unsaid = new Set();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.startsWith('/api/providers/')) return Response.json({ signedIn: unsaid.has(url) ? null : signedIn.has(url), account: null, expected: null });
    if (url === '/api/runtime-migration/decision') {
      if (decisionPending) return new Promise<Response>(() => undefined);
      return decisionRefusal ? Response.json(decisionRefusal, { status: 409 }) : Response.json({ state: 'applied' });
    }
    return Response.json(answer);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = async () => {
  await act(async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RuntimeMigrationBanner /></QueryClientProvider>);
  });
};

describe('RuntimeMigrationBanner', () => {
  it('shows nothing while nothing moved', async () => {
    await show();
    await waitFor(() => expect(calls.length).toBe(1));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('after the move says what moved, who needs a sign-in, the notes imported and the problems', async () => {
    answer = APPLIED;
    await show();
    expect(await screen.findByText('Your agents now run in their own environments.')).toBeTruthy();
    expect(screen.getByText(/Juno and Nova moved/)).toBeTruthy();
    expect(screen.getByText(/3 memory notes imported into the brain/)).toBeTruthy();
    expect(screen.getByText('Codex could not be checked for Nova.')).toBeTruthy();
    expect(screen.getByText(/Nova needs a sign-in to Claude Code/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in Nova' }));
    expect(openSettings).toHaveBeenCalledWith('subscriptions');
  });

  it('opens the report with the folders and what could not be matched', async () => {
    answer = APPLIED;
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Show report' }));
    expect(screen.getByText('~/.eml-cockpit/claude-config → ~/.eml-cockpit/agents/nova')).toBeTruthy();
    expect(screen.getByText(/session 7f3a/)).toBeTruthy();
  });

  it('is dismissed once and stays away', async () => {
    answer = APPLIED;
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Your agents now run in their own environments.')).toBeNull();
    cleanup();
    await show();
    await waitFor(() => expect(calls.length).toBe(2));
    expect(screen.queryByText('Your agents now run in their own environments.')).toBeNull();
  });

  it('shows no banner for held spaces or an undo: the step holds none, and the undo is the rollback\'s or the CLI\'s', async () => {
    answer = { ...NONE, state: 'held', held: [{ space: 'client-id', spaceName: 'Client', logins: ['Home', 'Work'] }] };
    await show();
    await waitFor(() => expect(calls.length).toBe(1));
    expect(screen.queryByText(/recheck/)).toBeNull();
    cleanup();
    answer = { ...NONE, state: 'undone', at: '2026-12-06T11:00:00.000Z' };
    await show();
    await waitFor(() => expect(calls.length).toBe(2));
    expect(screen.queryByText(/undone/)).toBeNull();
  });

  it('says what the move waits for when it is not done, with the host\'s words', async () => {
    answer = { ...NONE, state: 'planned', problems: ['A run was cut off; the next start finishes it.'] };
    await show();
    expect(await screen.findByText('The move to own environments has not finished.')).toBeTruthy();
    expect(screen.getByText('A run was cut off; the next start finishes it.')).toBeTruthy();
  });

  it('shows nothing for a plan without problems', async () => {
    answer = { ...NONE, state: 'planned' };
    await show();
    expect(screen.queryByText('The move to own environments has not finished.')).toBeNull();
  });

  it('says why the move failed', async () => {
    answer = { ...NONE, state: 'failed', at: '2026-12-06T10:00:00.000Z', problems: ['The folder agents/juno exists already.'] };
    await show();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/The move to own environments stopped/)).toBeTruthy();
    expect(screen.getByText('The folder agents/juno exists already.')).toBeTruthy();
  });

  describe('after the sign-ins moved into account folders', () => {
    const account = (agent: string, agentName: string, cli: string, subscription: string, name: string) =>
      ({ agent, agentName, cli, subscription, name, moved: true, from: `~/.eml-cockpit/agents/${agent}/${cli}-config`, to: `~/.eml-cockpit/agents/${agent}/accounts/${subscription}/${cli}-config`, signInNeeded: cli === 'claude' });
    const MOVED = {
      ...NONE, state: 'applied', at: '2026-12-09T10:00:00.000Z',
      accounts: [account('juno', 'Juno', 'claude', 'sub-juno', 'Claude Max · juno@example.com'), account('nova', 'Nova', 'claude', 'sub-nova', 'Claude Pro · nova@example.com'), account('juno', 'Juno', 'codex', 'sub-codex', 'ChatGPT Plus')],
    };

    it('says what changed, and lists only the accounts not signed in now, each with its sign-in', async () => {
      answer = MOVED;
      signedIn = new Set(['/api/providers/claude/sign-in?subscription=sub-nova', '/api/providers/codex/sign-in?subscription=sub-codex']);
      await show();
      expect(await screen.findByText(/Your browser sign-ins now have account folders of their own\. Each space runs on the subscription it is added to in Settings › Subscriptions & APIs\./)).toBeTruthy();
      expect(await screen.findByText('Sign in once more to Claude Max · juno@example.com')).toBeTruthy();
      expect(screen.queryByText(/Claude Pro · nova@example.com/)).toBeNull();
      expect(screen.queryByText(/ChatGPT Plus/)).toBeNull();
      // One sign-in serves every agent on the subscription: none is named.
      expect(screen.getByRole('button', { name: 'Sign in to Claude Max · juno@example.com' })).toBeTruthy();
      expect(screen.queryByText(/Juno|Nova/)).toBeNull();
    });

    it('offers one sign-in per subscription, however many agents moved a folder of it', async () => {
      answer = { ...MOVED, accounts: [account('juno', 'Juno', 'claude', 'sub-max', 'Claude Max'), account('nova', 'Nova', 'claude', 'sub-max', 'Claude Max')] };
      await show();
      expect(await screen.findAllByRole('button', { name: /^Sign in to Claude Max/ })).toHaveLength(1);
    });

    it('asks for no sign-in where the CLI could not say whether it is signed in', async () => {
      answer = MOVED;
      signedIn = new Set(['/api/providers/claude/sign-in?subscription=sub-nova', '/api/providers/codex/sign-in?subscription=sub-codex']);
      unsaid = new Set(['/api/providers/claude/sign-in?subscription=sub-juno']);
      await show();
      await waitFor(() => expect(calls.some((c) => c.url === '/api/providers/claude/sign-in?subscription=sub-juno')).toBe(true));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(screen.queryByText(/^Sign in once more to Claude/)).toBeNull();
    });

    it('lists in its report what moved, from and to', async () => {
      answer = MOVED;
      await show();
      fireEvent.click(await screen.findByRole('button', { name: 'Show report' }));
      expect(screen.getByText('~/.eml-cockpit/agents/nova/claude-config → ~/.eml-cockpit/agents/nova/accounts/sub-nova/claude-config')).toBeTruthy();
      expect(screen.queryByText(/Undo the move/)).toBeNull();
    });
  });

  describe('after the move to one folder per subscription', () => {
    const folder = (subscription: string, name: string, cli: string, signInNeeded: boolean, agent: string | null = 'juno') =>
      ({ subscription, name, cli, dir: `~/.eml-cockpit/subscriptions/${subscription}/${cli}-config`, agent, signInNeeded });
    const LAYOUT = {
      ...NONE, state: 'applied', at: '2026-12-09T12:00:00.000Z', accounts: [],
      subscriptions: [
        folder('sub-max', 'Claude Max · me@example.com', 'claude', true),
        folder('sub-pro', 'Claude Pro · pro@example.com', 'claude', true, 'nova'),
        folder('sub-gpt', 'ChatGPT Plus', 'codex', false),
        folder('sub-token', 'Work Max', 'claude', false, null),
      ],
    };

    it('says what changed in one sentence, and one line per subscription that needs a sign-in now, never naming an agent', async () => {
      answer = LAYOUT;
      signedIn = new Set(['/api/providers/claude/sign-in?subscription=sub-pro']);
      await show();
      expect(await screen.findByText('Your Claude Code, Codex and Qwen Code sign-ins now live in one place per account, shared by every space that uses it (Settings › Subscriptions & APIs). Sign in once more to each account below; your chats are kept. Copies of your brains from before their migration are in backups/pre-migration in your cockpit home.')).toBeTruthy();
      expect(await screen.findByText('Sign in once more to Claude Max · me@example.com')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Sign in to Claude Max · me@example.com' })).toBeTruthy();
      // Signed in already, not predicted, or no space on it: no line.
      expect(screen.queryByText(/Claude Pro/)).toBeNull();
      expect(screen.queryByText(/ChatGPT Plus/)).toBeNull();
      expect(screen.queryByText(/Work Max/)).toBeNull();
      expect(document.body.textContent).not.toMatch(/Juno|Nova|agent/i);
      expect(calls.some((c) => c.url.includes('subscription=sub-gpt') || c.url.includes('subscription=sub-token'))).toBe(false);
    });

    it('asks for no sign-in for a subscription the CLI could not say about', async () => {
      answer = LAYOUT;
      unsaid = new Set(['/api/providers/claude/sign-in?subscription=sub-max', '/api/providers/claude/sign-in?subscription=sub-pro']);
      await show();
      await waitFor(() => expect(calls.some((c) => c.url === '/api/providers/claude/sign-in?subscription=sub-max')).toBe(true));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(screen.queryByText(/^Sign in once more to Claude/)).toBeNull();
    });

    it('lists every subscription folder in its report, and is dismissed once', async () => {
      answer = LAYOUT;
      await show();
      fireEvent.click(await screen.findByRole('button', { name: 'Show report' }));
      expect(screen.getByText('~/.eml-cockpit/subscriptions/sub-gpt/codex-config')).toBeTruthy();
      expect(document.body.textContent).toContain('Work Max, Claude Code');
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(screen.queryByText(/sign-ins now live in one place per account/)).toBeNull();
    });
  });
});
