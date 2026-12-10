// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FirstRunSignIn } from './FirstRun';

// The first run's sign-in card: the host gives it the agent and a browser subscription of its own (POST
// /api/setup/sign-in), and the card signs the agent in for that subscription, never into the agent's main folder.
// The host is a fetch stub; every code and id is made up.

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const WAITING = { id: 'a1', state: 'waiting', url: 'https://claude.example/x', userCode: null, takesCode: true, error: null };

function stubHost(target: unknown = { agent: 'juno', subscription: 'sub-abc123' }) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/api/setup') return json({ needed: false, signIn: true });
    if (path === '/api/providers') return json({ providers: [{ id: 'claude', version: '2.0.0', runtime: null }] });
    if (path === '/api/setup/sign-in') return json(target);
    if (path.includes('/code')) return json({ ...WAITING, state: 'done' });
    return json(WAITING);
  }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FirstRunSignIn />
    </QueryClientProvider>,
  );
  return calls;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('FirstRunSignIn', () => {
  it('signs the agent in for the browser subscription the host made for it', async () => {
    const calls = stubHost();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Claude' }));
    await screen.findByRole('link', { name: /Open the sign-in page/ });
    expect(calls).toContain('POST /api/setup/sign-in');
    expect(calls).toContain('POST /api/providers/claude/sign-in?agent=juno&subscription=sub-abc123');
    // Never the open space's sign-in, which is the agent's main folder.
    expect(calls).not.toContain('POST /api/providers/claude/sign-in');
    fireEvent.change(screen.getByLabelText('Code from the sign-in page'), { target: { value: 'fake-code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls).toContain('POST /api/providers/claude/sign-in/a1/code?agent=juno&subscription=sub-abc123');
  });

  it('closes when the host says the main space is signed in already', async () => {
    const calls = stubHost({ signedIn: true });
    await waitFor(() => expect(calls).toContain('POST /api/setup/sign-in'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows why the host could not make the sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path === '/api/setup') return json({ needed: false, signIn: true });
      if (path === '/api/providers') return json({ providers: [{ id: 'claude', version: '2.0.0', runtime: null }] });
      if (path === '/api/setup/sign-in') return json({ error: { code: 'NO_AGENT', message: 'The main space has no agent.' } }, 409);
      return json(WAITING);
    }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FirstRunSignIn />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('The main space has no agent.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
