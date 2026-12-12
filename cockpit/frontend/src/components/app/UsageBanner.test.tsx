// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setTimeZoneForTest } from '@/lib/time-zone';
import { loadSpaces } from '@/stores/useSpaceStore';
import UsageBanner from './UsageBanner';

// The cockpit-wide banner of the plan limits (host GET /api/subscriptions/usage): a subscription a space runs on whose
// week or month is near or at its limit, with the spaces it holds up and the way to Settings.

const openSettings = vi.fn();
vi.mock('@/contexts/PaletteOpsContext', () => ({ usePaletteOps: () => ({ openSettings, refreshProjects: () => undefined }) }));

const NOW = Date.parse('2026-12-12T08:00:00Z');
const NONE = { claude: null, codex: null, qwen: null };
const SUBS = [
  { id: 'sub-max', cli: 'claude', kind: 'signin', name: 'Work Max', label: null, who: null, removable: false, removalProblem: null },
  { id: 'sub-go', cli: 'codex', kind: 'signin', name: 'ChatGPT Go', label: null, who: null, removable: false, removalProblem: null },
];
const SPACES = [
  { id: 'main-id', name: 'Main', main: true, use: { ...NONE, claude: 'sub-max', codex: 'sub-go' } },
  { id: 'research-id', name: 'Research', main: false, use: { ...NONE, claude: 'sub-max' } },
];
const week = (usedPercent: number, level: 'ok' | 'near' | 'reached') =>
  ({ key: 'seven_day', label: 'Week', usedPercent, resetsAt: Date.parse('2026-12-16T19:00:00Z'), long: true, level });

let usage: unknown[];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  setTimeZoneForTest('UTC');
  window.localStorage.clear();
  openSettings.mockReset();
  usage = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/subscriptions/usage') return Response.json({ usage });
    if (url === '/api/subscriptions') return Response.json({ subscriptions: SUBS });
    if (url === '/api/spaces') return Response.json({ spaces: SPACES });
    return Response.json({});
  }));
  await loadSpaces();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setTimeZoneForTest(null);
});

const show = async () => {
  await act(async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><UsageBanner /></QueryClientProvider>);
  });
};

describe('UsageBanner', () => {
  it('shows nothing while every long window is under 80 %', async () => {
    usage = [{ subscriptionId: 'sub-max', state: 'known', asOf: NOW, windows: [week(79, 'ok')] }];
    await show();
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/subscriptions/usage')).toBe(true));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says how much of the weekly limit is used, when it resets, and which spaces run on it', async () => {
    usage = [{ subscriptionId: 'sub-max', state: 'known', asOf: NOW, windows: [week(82, 'near')] }];
    await show();
    expect(await screen.findByText('Work Max has used 82 % of its weekly limit. It resets 16 Dec 19:00. Runs: Main and Research.')).toBeTruthy();
  });

  it('says a reached limit holds the spaces until it resets, for a month too', async () => {
    usage = [
      { subscriptionId: 'sub-max', state: 'known', asOf: NOW, windows: [week(100, 'reached')] },
      { subscriptionId: 'sub-go', state: 'known', asOf: NOW, windows: [{ key: 'primary', label: 'Month', usedPercent: 100, resetsAt: Date.parse('2027-01-05T09:00:00Z'), long: true, level: 'reached' }] },
    ];
    await show();
    expect(await screen.findByText('Work Max has reached its weekly limit until 16 Dec 19:00. Sessions in Main and Research can\'t run until then.')).toBeTruthy();
    expect(screen.getByText('ChatGPT Go has reached its monthly limit until 5 Jan 2027 09:00. Sessions in Main can\'t run until then.')).toBeTruthy();
  });

  it('says of a per-model limit only that the model can\'t be used, not that the sessions can\'t run', async () => {
    const opus = (usedPercent: number, level: 'near' | 'reached', resetsAt: number | null) =>
      ({ key: 'seven_day_opus', label: 'Week · Opus', usedPercent, resetsAt, long: true, level });
    usage = [{ subscriptionId: 'sub-max', state: 'known', asOf: NOW, windows: [opus(100, 'reached', Date.parse('2026-12-16T19:00:00Z'))] }];
    await show();
    expect(await screen.findByText('Work Max has reached its weekly Opus limit until 16 Dec 19:00. Opus can\'t be used in Main and Research until then.')).toBeTruthy();
    cleanup();
    usage = [{ subscriptionId: 'sub-max', state: 'known', asOf: NOW, windows: [opus(100, 'reached', null)] }];
    await show();
    expect(await screen.findByText('Work Max has reached its weekly Opus limit. Opus can\'t be used in Main and Research until it resets.')).toBeTruthy();
  });

  it('leaves out when it resets where that is not known', async () => {
    const unknown = (usedPercent: number, level: 'near' | 'reached') => ({ ...week(usedPercent, level), resetsAt: null });
    usage = [{ subscriptionId: 'sub-max', state: 'known', asOf: NOW, windows: [unknown(82, 'near')] }];
    await show();
    expect(await screen.findByText('Work Max has used 82 % of its weekly limit. Runs: Main and Research.')).toBeTruthy();
    cleanup();
    usage = [{ subscriptionId: 'sub-max', state: 'known', asOf: NOW, windows: [unknown(100, 'reached')] }];
    await show();
    expect(await screen.findByText('Work Max has reached its weekly limit. Sessions in Main and Research can\'t run until it resets.')).toBeTruthy();
  });

  it('opens Settings › Subscriptions & APIs', async () => {
    usage = [{ subscriptionId: 'sub-max', state: 'known', asOf: NOW, windows: [week(90, 'near')] }];
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Open Subscriptions & APIs' }));
    expect(openSettings).toHaveBeenCalledWith('subscriptions');
  });

  it('stays away once dismissed, until its level changes', async () => {
    usage = [{ subscriptionId: 'sub-max', state: 'known', asOf: NOW, windows: [week(90, 'near')] }];
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/Work Max has used/)).toBeNull();
    cleanup();
    await show();
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/subscriptions/usage').length).toBeGreaterThan(1));
    expect(screen.queryByText(/Work Max has used/)).toBeNull();
    cleanup();
    usage = [{ subscriptionId: 'sub-max', state: 'known', asOf: NOW, windows: [week(100, 'reached')] }];
    await show();
    expect(await screen.findByText(/Work Max has reached its weekly limit/)).toBeTruthy();
  });
});
