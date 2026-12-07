// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { AgentProviderInfo } from '@/lib/providers';

import ClaudeSettings from './ClaudeSettings';

vi.mock('./RuntimeRows', () => ({ default: () => null }));
vi.mock('@/components/sign-in/AgentSignIn', () => ({ default: () => null }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const status = { mode: 'login', ownLogin: false, permissionMode: 'auto', token: { set: false, prefix: null }, account: null };

async function show(over: Record<string, unknown>) {
  let current: Record<string, unknown> = { ...status, ...over };
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') current = { ...current, ...(JSON.parse(String(init.body)) as Record<string, unknown>) };
    return new Response(JSON.stringify(current));
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => { render(<ClaudeSettings claude={{ id: 'claude', version: '2.1.0' } as unknown as AgentProviderInfo} />); });
  return fetcher;
}

describe('Settings › Models › Claude Code and Chrome', () => {
  it.each([[false], [true]])('has no Chrome switch of its own and points to Settings › Agents (own login: %s)', async (ownLogin) => {
    const fetcher = await show({ ownLogin });
    expect(screen.queryByRole('switch', { name: /chrome/i })).toBeNull();
    expect(screen.getByText('Chrome is switched per agent, in Settings › Agents.')).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'PATCH' }));
  });
});

describe('Settings › Models › Claude Code sign-in', () => {
  it('offers no sign-in of its own: each agent signs in in Settings › Agents', async () => {
    await show({ account: { loggedIn: false, authMethod: null, subscriptionType: null, email: null } });
    expect(screen.queryByText('Claude Code login')).toBeNull();
    expect(screen.queryByText('Sign in to Claude with your subscription.')).toBeNull();
    expect(screen.getByText('Each agent signs in on its own, in Settings › Agents.')).toBeTruthy();
  });

  it('keeps the setup-token for the home login, behind Advanced', async () => {
    await show({});
    fireEvent.click(screen.getByRole('button', { name: /Advanced: setup-token/ }));
    expect(screen.getByRole('switch', { name: 'Use the setup-token for sessions' })).toBeTruthy();
  });
});
