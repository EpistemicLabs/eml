// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAppUpdate, type AppUpdateStatus } from '@/hooks/useAppUpdate';
import AboutTab from './AboutTab';

// Settings › About › Updates: the update channel, stable, beta or alpha (internal), the ones the account may use.

vi.mock('@/hooks/useAboutInfo', () => ({ useAboutInfo: () => ({ info: null, failed: false }) }));
let providers: unknown[] = [];
const setSettings = vi.fn();
vi.mock('@/lib/providers', () => ({
  useProviders: () => ({ data: providers }),
  useRuntimeAction: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useSetProviderSettings: () => ({ mutate: setSettings, isPending: false, isError: false }),
}));
vi.mock('@/hooks/useAppUpdate', () => ({ useAppUpdate: vi.fn() }));

const status = (patch: Partial<AppUpdateStatus> = {}): AppUpdateStatus => ({
  managed: true,
  channel: 'stable',
  channels: ['stable', 'beta'],
  notice: null,
  current: '0.21.5',
  previous: null,
  latest: { version: '0.21.5', publishedAt: null },
  available: false,
  lastCheckAt: null,
  error: null,
  lastResult: null,
  canRollback: false,
  rollbackBlocked: null,
  busy: false,
  ...patch,
});

const setChannel = vi.fn();
const mockHook = (s: AppUpdateStatus) => {
  vi.mocked(useAppUpdate).mockReturnValue({
    status: s, phase: 'idle', error: null,
    refresh: vi.fn(), check: vi.fn(), apply: vi.fn(), rollback: vi.fn(), setChannel,
  } as ReturnType<typeof useAppUpdate>);
};
const channel = (name: string) => screen.getByRole('radio', { name });

beforeEach(() => {
  providers = [];
  mockHook(status());
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AboutTab › Updates › Channel', () => {
  it('is on stable, with releases only and no warning', () => {
    render(<AboutTab />);
    expect(channel('Stable (recommended)').getAttribute('aria-checked')).toBe('true');
    expect(channel('Beta (earlier updates)').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Releases only.')).toBeTruthy();
    expect(screen.queryByText(/Things may break/)).toBeNull();
  });

  it('offers only the channels the account may use', () => {
    render(<AboutTab />);
    expect(screen.getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Stable (recommended)', 'Beta (earlier updates)']);
    cleanup();
    mockHook(status({ channels: ['stable', 'beta', 'alpha'] }));
    render(<AboutTab />);
    expect(screen.getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Stable (recommended)', 'Beta (earlier updates)', 'Alpha (internal, daily)']);
  });

  it('switches to beta', () => {
    render(<AboutTab />);
    fireEvent.click(channel('Beta (earlier updates)'));
    expect(setChannel).toHaveBeenCalledWith('beta');
  });

  it('switches to alpha when the account may use it', () => {
    mockHook(status({ channels: ['stable', 'beta', 'alpha'] }));
    render(<AboutTab />);
    fireEvent.click(channel('Alpha (internal, daily)'));
    expect(setChannel).toHaveBeenCalledWith('alpha');
  });

  it('says what beta brings', () => {
    mockHook(status({ channel: 'beta', latest: { version: '0.28.0-beta.1', publishedAt: null } }));
    render(<AboutTab />);
    expect(channel('Beta (earlier updates)').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('New features before they reach Stable, built from alpha builds that passed every test.')).toBeTruthy();
    expect(screen.getByText(/Latest: v0\.28\.0-beta\.1/)).toBeTruthy();
  });

  it('warns on alpha that the builds are experimental and a shared space needs the same alpha', () => {
    mockHook(status({ channel: 'alpha', channels: ['stable', 'beta', 'alpha'], latest: { version: '0.22.0-alpha.3', publishedAt: null } }));
    render(<AboutTab />);
    expect(channel('Alpha (internal, daily)').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/Early builds for testing\. Things may break; your brain stays compatible only while everyone in a shared space runs the same alpha\./)).toBeTruthy();
    expect(screen.getByText(/Latest: v0\.22\.0-alpha\.3/)).toBeTruthy();
  });

  it('shows why a check moved the cockpit to beta', () => {
    mockHook(status({ channel: 'beta', notice: 'Alpha is for internal accounts only. This cockpit now gets beta updates.' }));
    render(<AboutTab />);
    expect(screen.getByRole('status').textContent).toBe('Alpha is for internal accounts only. This cockpit now gets beta updates.');
  });

  it('shows no notice when nothing moved', () => {
    render(<AboutTab />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('AboutTab › Updates', () => {
  it('asks for no GitHub token: updates come through the EML account', () => {
    render(<AboutTab />);
    expect(screen.queryByText('GitHub')).toBeNull();
    expect(screen.queryByPlaceholderText(/github_pat_/)).toBeNull();
  });

  it('shows why there are no updates without an account login', () => {
    mockHook(status({ error: 'Sign in to your EML account (Settings › Account) to get updates.' }));
    render(<AboutTab />);
    expect(screen.getByText('Sign in to your EML account (Settings › Account) to get updates.')).toBeTruthy();
  });
});

const runtime = (current: string | null) => ({ channel: 'latest', autoUpdate: true, current, previous: null, lastCheckAt: null, lastResult: null });
const PROVIDER = (id: string, label: string, version: string | null, settings: Record<string, unknown> | null = null) => ({
  id, label, version, problem: null, problemHint: '', runtime: runtime(version), signedIn: true, isDefault: id === 'claude', settings,
});

describe('AboutTab › Agent CLIs', () => {
  it('shows each agent CLI\'s version next to the app update, with Check now', () => {
    providers = [PROVIDER('claude', 'Claude Code', '2.1.332'), PROVIDER('codex', 'Codex', '0.174.0', { sandboxNetwork: false, reasoningEffort: 'default' }), PROVIDER('qwen', 'Qwen Code', null)];
    render(<AboutTab />);
    const claude = screen.getByRole('region', { name: 'Claude Code' });
    expect(within(claude).getByText('Version 2.1.332')).toBeTruthy();
    expect(within(claude).getByRole('button', { name: 'Check now' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Codex (beta)' })).getByText('Version 0.174.0')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Qwen Code (beta)' })).getByRole('button', { name: 'Set up now' })).toBeTruthy();
  });

  it('leaves Codex\'s network and reasoning effort to each agent (Settings › Agents)', () => {
    providers = [PROVIDER('codex', 'Codex', '0.174.0', { sandboxNetwork: false, reasoningEffort: 'default' })];
    render(<AboutTab />);
    const codex = screen.getByRole('region', { name: 'Codex (beta)' });
    expect(within(codex).queryByRole('switch', { name: /Network/ })).toBeNull();
    expect(within(codex).queryByRole('radiogroup', { name: /reasoning effort/i })).toBeNull();
  });
});
