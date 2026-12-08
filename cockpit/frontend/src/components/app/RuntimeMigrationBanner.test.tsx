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
    expect(openSettings).toHaveBeenCalledWith('spaces');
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

  it('explains when pending sign-ins will be checked again', async () => {
    answer = { ...NONE, state: 'held', held: [{ space: 'client-id', spaceName: 'Client', logins: ['Home', 'Work'] }] };
    await show();
    expect(await screen.findByText(/recheck the existing sign-ins for Client on restart/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Merge|Split/ })).toBeNull();
  });

  it('after an undo says the move was undone and does not run again by itself', async () => {
    answer = { ...NONE, state: 'undone', at: '2026-12-06T11:00:00.000Z' };
    await show();
    expect(await screen.findByText(/The subscription migration was undone/)).toBeTruthy();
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
