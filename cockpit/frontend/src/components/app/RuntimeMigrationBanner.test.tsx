// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { takeAgentForSettings } from '@/components/settings/hooks/useAgents';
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

beforeEach(() => {
  window.localStorage.clear();
  openSettings.mockReset();
  calls = [];
  answer = NONE;
  decisionRefusal = null;
  decisionPending = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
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
    expect(openSettings).toHaveBeenCalledWith('agents');
    expect(takeAgentForSettings()).toBe('nova');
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

  it('asks split or merge for a held space, explained, and sends the choice', async () => {
    answer = { ...NONE, state: 'held', held: [{ space: 'client-id', spaceName: 'Client', logins: ['Home', 'Work'] }] };
    await show();
    expect(await screen.findByText(/“Client” ran on two subscriptions, Home and Work/)).toBeTruthy();
    expect(screen.getByText(/Merge: the chats on Work continue on the agent's subscription/)).toBeTruthy();
    expect(screen.getByText(/Split: a second agent keeps them/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Merge Client' })); });
    expect(calls.find((c) => c.url === '/api/runtime-migration/decision')).toEqual({ url: '/api/runtime-migration/decision', method: 'POST', body: { space: 'client-id', choice: 'merge' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Split Client' })); });
    expect(calls.filter((c) => c.url === '/api/runtime-migration/decision')[1].body).toEqual({ space: 'client-id', choice: 'split' });
  });

  it('takes one choice at a time: both are off while one is sent', async () => {
    answer = { ...NONE, state: 'held', held: [{ space: 'client-id', spaceName: 'Client', logins: ['Home', 'Work'] }] };
    decisionPending = true;
    await show();
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Split Client' })); });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Split Client' }) as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByRole('button', { name: 'Merge Client' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Split Client' }));
    expect(calls.filter((c) => c.url === '/api/runtime-migration/decision')).toHaveLength(1);
  });

  it('reads the spaces and the migration again after a choice, also a refused one', async () => {
    answer = { ...NONE, state: 'held', held: [{ space: 'client-id', spaceName: 'Client', logins: ['Home', 'Work'] }] };
    decisionRefusal = { error: { code: 'MIGRATION_FAILED', message: 'control.db locked' } };
    await show();
    const reads = () => calls.filter((c) => c.url === '/api/runtime-migration').length;
    const before = reads();
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Split Client' })); });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/spaces')).toBe(true));
  });

  it('shows the host\'s message when it refuses a choice', async () => {
    answer = { ...NONE, state: 'held', held: [{ space: 'client-id', spaceName: 'Client', logins: ['Home', 'Work'] }] };
    decisionRefusal = { error: { code: 'SESSIONS_RUNNING', message: 'Sessions are running in Client. Stop them first.' } };
    await show();
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Merge Client' })); });
    expect(await screen.findByText('Sessions are running in Client. Stop them first.')).toBeTruthy();
  });

  it('after an undo says the move was undone and does not run again by itself', async () => {
    answer = { ...NONE, state: 'undone', at: '2026-12-06T11:00:00.000Z' };
    await show();
    expect(await screen.findByText(/The move to own environments was undone/)).toBeTruthy();
    expect(screen.getByText(/It won't run again by itself/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/was undone/)).toBeNull();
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
});
