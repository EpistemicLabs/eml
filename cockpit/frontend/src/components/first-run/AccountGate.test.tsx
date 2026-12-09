// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAccount, type AccountStatus } from '@/components/settings/hooks/useAccount';
import { AccountGate } from './AccountGate';

// An installed cockpit runs only with an EML account login: while the host
// says it is locked, the page shows the sign-in and nothing else.

vi.mock('@/components/settings/hooks/useAccount', () => ({ useAccount: vi.fn() }));

const mockAccount = (status: AccountStatus | null, failed = false) => {
  vi.mocked(useAccount).mockReturnValue({
    status, failed, step: 'email', busy: false, error: null,
    refresh: vi.fn(), sendCode: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), restart: vi.fn(),
  } as ReturnType<typeof useAccount>);
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AccountGate', () => {
  it('shows the sign-in instead of the cockpit while locked', () => {
    mockAccount({ signedIn: false, url: 'https://account.test', locked: true });
    render(<AccountGate><div>the cockpit</div></AccountGate>);
    expect(screen.queryByText('the cockpit')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Sign in to EML' })).toBeTruthy();
    expect(screen.getByPlaceholderText('you@example.com')).toBeTruthy();
  });

  it('on a fresh home the sign-in is the first of three steps', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ needed: true, account: true }))));
    mockAccount({ signedIn: false, url: 'https://account.test', locked: true });
    render(<AccountGate><div>the cockpit</div></AccountGate>);
    expect(await screen.findByText('Step 1 of 3')).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it('shows the cockpit once the login is confirmed', () => {
    mockAccount({ signedIn: true, url: 'https://account.test', email: 'a@example.com', service: 'ok', account: 'x', beta: true, brains: [], locked: false });
    render(<AccountGate><div>the cockpit</div></AccountGate>);
    expect(screen.getByText('the cockpit')).toBeTruthy();
  });

  it('shows nothing while the host has not answered yet', () => {
    mockAccount(null);
    const { container } = render(<AccountGate><div>the cockpit</div></AccountGate>);
    expect(container.textContent).toBe('');
  });

  it('leaves an unreachable host to the cockpit, which enforces the lock itself', () => {
    mockAccount(null, true);
    render(<AccountGate><div>the cockpit</div></AccountGate>);
    expect(screen.getByText('the cockpit')).toBeTruthy();
  });
});
