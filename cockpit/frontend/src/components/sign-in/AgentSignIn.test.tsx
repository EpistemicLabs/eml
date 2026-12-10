// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AgentSignIn from './AgentSignIn';

// The sign-in without a terminal: a link and a code field (Claude Code), or a link and a code
// to enter there (Codex). The host is a fetch stub; every code is made up.

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function renderSignIn(provider: 'claude' | 'codex', onDone = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AgentSignIn provider={provider} onDone={onDone} />
    </QueryClientProvider>,
  );
  return onDone;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const WAITING = { id: 'a1', state: 'waiting', url: 'https://claude.example/x', userCode: null, takesCode: true, error: null };
const GONE = () => json({ error: { code: 'NOT_FOUND', message: 'This sign-in is no longer open.' } }, 404);
const ENDED = 'This sign-in ended. Start it again.';

/** A Claude Code sign-in started and waiting, with the host answering a read of it (the poll) and a code as told. */
async function startWaiting(answers: { poll?: () => Response | Promise<Response>; code?: () => Response | Promise<Response> }) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (path.endsWith('/code')) return answers.code ? answers.code() : json(WAITING);
    if (path.endsWith('/a1')) return init?.method === 'DELETE' ? json({ ...WAITING, state: 'cancelled' }) : answers.poll ? answers.poll() : json(WAITING);
    return json(WAITING);
  }));
  renderSignIn('claude');
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('link', { name: /Open the sign-in page/ });
  return calls;
}

/** One poll: once the open attempt's read is scheduled (an effect after the render), its interval passes. */
const poll = async () => {
  await waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
  await act(async () => { vi.advanceTimersByTime(2500); });
};

describe('AgentSignIn', () => {
  it('Claude: shows the link, sends the pasted code and reports done', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      calls.push([path, init]);
      if (path.endsWith('/code')) return json({ id: 'a1', state: 'done', url: 'https://claude.example/x', userCode: null, takesCode: true, error: null });
      return json({ id: 'a1', state: 'waiting', url: 'https://claude.example/x', userCode: null, takesCode: true, error: null });
    }));
    const onDone = renderSignIn('claude');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const link = await screen.findByRole('link', { name: /Open the sign-in page/ });
    expect(link.getAttribute('href')).toBe('https://claude.example/x');
    fireEvent.change(screen.getByLabelText('Code from the sign-in page'), { target: { value: 'fake-code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await screen.findByText('Signed in.');
    // The done effect runs after the render that shows it.
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls[0][0]).toBe('/api/providers/claude/sign-in');
    expect(calls[1][0]).toBe('/api/providers/claude/sign-in/a1/code');
    expect(JSON.parse(String(calls[1][1]?.body))).toEqual({ code: 'fake-code' });
  });

  it('Codex: shows the code to enter on the page, and no field', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ id: 'b1', state: 'waiting', url: 'https://auth.example/device', userCode: 'FAKE-0000', takesCode: false, error: null })));
    renderSignIn('codex');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('FAKE-0000')).toBeTruthy();
    expect(screen.queryByLabelText('Code from the sign-in page')).toBeNull();
  });

  it('shows the host\'s refusal and offers to try again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { message: 'Claude Code did not show a sign-in link. Try again.' } }, 400)));
    renderSignIn('claude');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.getByText(/did not show a sign-in link/)).toBeTruthy());
  });

  it('says the sign-in ended and offers to start it again when the host no longer knows it', async () => {
    await startWaiting({ poll: GONE });
    await poll();
    expect(await screen.findByText(ENDED)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open the sign-in page/ })).toBeNull();
  });

  it('shows why the host ended a sign-in by itself', async () => {
    await startWaiting({ poll: () => json({ ...WAITING, state: 'cancelled', error: 'This sign-in was open for more than 10 minutes.' }) });
    await poll();
    expect(await screen.findByText('This sign-in was open for more than 10 minutes.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('says the sign-in ended when the code goes to one the host no longer knows', async () => {
    await startWaiting({ code: GONE });
    fireEvent.change(screen.getByLabelText('Code from the sign-in page'), { target: { value: 'fake-code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(await screen.findByText(ENDED)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('clears without a word when the user cancels it', async () => {
    const calls = await startWaiting({});
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByText(ENDED)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(calls).toContain('DELETE /api/providers/claude/sign-in/a1');
  });

  it('keeps waiting while the host cannot be reached', async () => {
    const calls = await startWaiting({ poll: () => { throw new TypeError('Failed to fetch'); } });
    await poll();
    await poll();
    expect(calls.filter((call) => call === 'GET /api/providers/claude/sign-in/a1')).toHaveLength(2);
    expect(screen.getByRole('link', { name: /Open the sign-in page/ })).toBeTruthy();
    expect(screen.queryByText(ENDED)).toBeNull();
  });

  it('ends an open sign-in when it goes away (Back or Cancel of the view around it)', async () => {
    const calls = await startWaiting({})
    cleanup();
    expect(calls).toContain('DELETE /api/providers/claude/sign-in/a1');
  });

  it('hands a refusal to the view around it when it asks, and shows none beside the button', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: 'SIGN_IN_FAILED', message: 'Claude Code could not start the sign-in.' } }, 400)));
    const problems: Array<string | null> = [];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AgentSignIn provider="claude" onDone={vi.fn()} onProblem={(problem) => problems.push(problem)} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(problems).toContain('Claude Code could not start the sign-in.'));
    expect(screen.queryByText('Claude Code could not start the sign-in.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });
});
