// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { AgentProviderInfo } from '@/lib/providers';

import ClaudeSettings from './ClaudeSettings';

vi.mock('./RuntimeRows', () => ({ default: () => null }));
vi.mock('@/components/sign-in/AgentSignIn', () => ({ default: () => null }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const status = { mode: 'login', ownLogin: false, permissionMode: 'auto', chrome: true, token: { set: false, prefix: null }, account: null };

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

describe('Settings › Models › Claude in Chrome', () => {
  it('shows what the host says and sends the switch', async () => {
    const fetcher = await show({});
    const toggle = screen.getByRole('switch', { name: 'Claude in Chrome' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(toggle); });
    expect(fetcher).toHaveBeenCalledWith('/api/agents/login', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ chrome: false }) }));
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('is not offered for a space whose agent has a runtime of its own', async () => {
    await show({ ownLogin: true });
    expect(screen.queryByRole('switch', { name: 'Claude in Chrome' })).toBeNull();
  });
});
