// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

// The Brain page: Needs you first, then a column per day, the filters in one row above; a mission filter covers its
// sub-missions.

const fx = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>>, full: false }));

const entry = (id: string, type: string, created_at: string, scope = 'mission.code', extra: Record<string, unknown> = {}) => ({
  id, type, scope, title: id, content: id, status: 'active', created_at, updated_at: created_at,
  ingested_by: 'dominik', agent: 'motti', tags: [], subjects: [], review_due: false, ...extra,
});

vi.mock('@/lib/api', () => ({
  brainGet: async (path: string, params: Record<string, unknown> = {}) => {
    fx.calls.push({ path, ...params });
    if (path === '/missions') return { missions: [
      { id: 'main', name: 'EML Main', status: 'active', parent_mission: null },
      { id: 'code', name: 'EML Code', status: 'active', parent_mission: 'main' },
      { id: 'old', name: 'Old site', status: 'archived', parent_mission: null },
    ] };
    if (path === '/subjects') return { subjects: [] };
    if (path === '/list' && params.review_due === 'true') return { count: 1, engrams: [entry('old-rule', 'rule', '2026-10-29T10:00:00Z', 'mission.code', { review_due: true })] };
    if (path === '/list' && fx.full) {
      const n = Number(params.limit);
      return { count: n, engrams: Array.from({ length: n }, (_, i) => entry(`task-${i}`, 'task', new Date(Date.UTC(2026, 11, 7) - i * 60_000).toISOString())) };
    }
    if (path === '/list') return { count: 4, engrams: [
      entry('brain-page-purpose', 'decision', '2026-12-07T03:00:00Z'),
      entry('a-task', 'task', '2026-12-07T02:00:00Z'),
      entry('session-log', 'log', '2026-12-06T10:00:00Z'),
      entry('inbox-row-layout', 'decision', '2026-12-05T10:00:00Z'),
    ] };
    return {};
  },
  brainPost: async () => ({}),
}));
vi.mock('@/lib/time-zone', async (importOriginal) => ({ ...(await importOriginal<object>()), userTimeZone: () => 'UTC' }));

import BrainBoard from './BrainBoard';
import { getBrainFilter, resetBrainFilter, setBrainFilter } from '@/stores/useBrainFilterStore';

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><BrainBoard /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => { fx.calls = []; try { localStorage.clear(); } catch { /* none */ } resetBrainFilter(); });
afterEach(() => cleanup());

describe('the Brain page', () => {
  it('shows Due for review first, then a column per day; tasks never, logs only when switched on', async () => {
    show();
    const needs = await screen.findByRole('region', { name: 'Due for review' });
    expect(await within(needs).findByText('old-rule')).toBeTruthy();
    expect(await screen.findByText('brain-page-purpose')).toBeTruthy();
    const columns = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'));
    expect(columns[0]).toBe('Due for review');
    expect(columns.slice(1)).toEqual(['7 Dec', '5 Dec']);
    expect(screen.queryByText('a-task')).toBeNull();
    expect(screen.queryByText('session-log')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'log' }));
    expect(await screen.findByText('session-log')).toBeTruthy();
  });

  it('asks the brain once per scope of a mission and its sub-missions', async () => {
    setBrainFilter({ mission: 'main' });
    show();
    await screen.findByText('brain-page-purpose');
    const scopes = fx.calls.filter((c) => c.path === '/list' && !c.review_due).map((c) => c.scope);
    expect(new Set(scopes)).toEqual(new Set(['mission.main', 'mission.code']));
  });

  it('shows everything when a remembered mission is not in this space, and says so in the filter', async () => {
    setBrainFilter({ mission: 'elsewhere' });
    show();
    await screen.findByText('brain-page-purpose');
    expect(screen.getByRole('button', { name: 'Mission: All missions' })).toBeTruthy();
    const scopes = fx.calls.filter((c) => c.path === '/list' && !c.review_due).map((c) => c.scope);
    expect(scopes.every((s) => s === undefined)).toBe(true);
  });

  it('offers older days when a full page held nothing to show', async () => {
    fx.full = true;
    setBrainFilter({ hidden: ['decision', 'rule', 'note', 'reference', 'event', 'learning', 'status', 'log'] });
    show();
    expect(await screen.findByRole('button', { name: 'Older days ›' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Older days ›' }));
    await screen.findByRole('button', { name: 'Older days ›' });
    expect(fx.calls.some((c) => c.path === '/list' && c.limit === 600)).toBe(true);
    fx.full = false;
  });

  it('lists archived missions apart in the Mission filter', async () => {
    show();
    await screen.findByText('brain-page-purpose');
    fireEvent.click(screen.getByRole('button', { name: 'Mission: All missions' }));
    const menu = screen.getByRole('menu', { name: 'Mission' });
    const items = within(menu).getAllByRole('menuitemradio').map((i) => i.textContent);
    expect(items).toEqual(['All missions', 'EML Main', '↳ EML Code', 'No mission', 'Old site']);
    expect(within(menu).getByText('Archived')).toBeTruthy();
  });

  it('remembers the filters but not the search', () => {
    setBrainFilter({ view: 'type', q: 'release', status: 'all' });
    const saved = JSON.parse(localStorage.getItem('cockpit-brain-filter') ?? '{}');
    expect(saved).toMatchObject({ view: 'type', status: 'all' });
    expect(saved.q).toBeUndefined();
    resetBrainFilter();
    expect(getBrainFilter()).toMatchObject({ view: 'day', status: 'active', mission: null, hidden: ['log'] });
  });
});
