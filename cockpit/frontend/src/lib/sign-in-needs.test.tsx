// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadSpaces } from '@/stores/useSpaceStore';
import { useSignInChecks, useSignInNeeds } from './sign-in-needs';
import { signInCheckOf } from './subscriptions';

// What the page makes of a browser sign-in's check (host GET /api/providers/:cli/sign-in?subscription=): signed in,
// not signed in (its spaces can't start until it is), or not known, when the CLI could not say or the check failed.
// Only "not signed in" asks for a sign-in.

const NONE = { claude: null, codex: null, qwen: null };
const sub = (id: string) => ({ id, cli: 'claude', kind: 'signin', name: `Sub ${id}`, label: null, who: null, agents: [], spaces: [], removable: false, removalProblem: null });
const space = (id: string, subscription: string) => ({ id, name: `Space ${id}`, main: false, shared: false, agent: 'juno', agentName: 'Juno', use: { ...NONE, claude: subscription } });

/** What the host answers per subscription: its signedIn, or a failure. */
let answers: Record<string, boolean | null | 'fails'>;
let checks: string[];

beforeEach(async () => {
  answers = { 'sub-in': true, 'sub-out': false, 'sub-unsaid': null, 'sub-failing': 'fails' };
  checks = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/subscriptions') return Response.json({ subscriptions: Object.keys(answers).map(sub) });
    if (url === '/api/spaces') return Response.json({ spaces: Object.keys(answers).map((id) => space(`on-${id}`, id)) });
    const check = /^\/api\/providers\/claude\/sign-in\?subscription=([^&]+)$/.exec(url);
    if (check) {
      checks.push(check[1]);
      const answer = answers[check[1]];
      if (answer === 'fails') return Response.json({ error: { code: 'SIGN_IN_FAILED', message: 'Claude Code could not say.' } }, { status: 400 });
      return Response.json({ signedIn: answer, account: null, expected: null });
    }
    return Response.json({});
  }));
  await act(async () => { await loadSpaces(); });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
);

describe('a browser sign-in\'s check', () => {
  it('reads as checking, signed in, signed out or unknown', () => {
    expect(signInCheckOf({ data: undefined, isError: false, isPending: true })).toBe('checking');
    expect(signInCheckOf({ data: { signedIn: true }, isError: false, isPending: false })).toBe('signed-in');
    expect(signInCheckOf({ data: { signedIn: false }, isError: false, isPending: false })).toBe('signed-out');
    expect(signInCheckOf({ data: { signedIn: null }, isError: false, isPending: false })).toBe('unknown');
    expect(signInCheckOf({ data: undefined, isError: true, isPending: false })).toBe('unknown');
    // A refetch that failed after an answer: not known any more.
    expect(signInCheckOf({ data: { signedIn: false }, isError: true, isPending: false })).toBe('unknown');
  });
});

describe('the sign-ins the spaces wait for', () => {
  it('needs a sign-in only where the CLI said not signed in; what it could not say, or a failed check, is unknown', async () => {
    const { result } = renderHook(() => useSignInChecks(), { wrapper });
    await waitFor(() => expect(result.current.unknown.map((entry) => entry.subscription.id)).toEqual(['sub-unsaid', 'sub-failing']));
    expect(result.current.needs.map((need) => need.subscription.id)).toEqual(['sub-out']);
    expect(result.current.needs[0].spaces.map((s) => s.id)).toEqual(['on-sub-out']);
  });

  it('keeps useSignInNeeds to the spaces not signed in', async () => {
    const { result } = renderHook(() => useSignInNeeds(), { wrapper });
    await waitFor(() => expect(result.current.map((need) => need.subscription.id)).toEqual(['sub-out']));
  });

  it('checks an unknown one again on retry, and drops it once it is signed in', async () => {
    const { result } = renderHook(() => useSignInChecks(), { wrapper });
    await waitFor(() => expect(result.current.unknown).toHaveLength(2));
    answers['sub-unsaid'] = true;
    const before = checks.filter((id) => id === 'sub-unsaid').length;
    await act(async () => { result.current.unknown[0].retry(); });
    await waitFor(() => expect(result.current.unknown.map((entry) => entry.subscription.id)).toEqual(['sub-failing']));
    expect(checks.filter((id) => id === 'sub-unsaid').length).toBe(before + 1);
  });
});
