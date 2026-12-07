// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Brain picks its space with tabs carrying each space's review count; Tasks switches Now and Plan.

const fx = vi.hoisted(() => ({ activated: [] as Array<string | null>, resets: 0 }));

vi.mock('@/stores/usePaneStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useActiveSpaceId: () => null,
  activateSpace: (key: string | null) => { fx.activated.push(key); },
}));
vi.mock('@/stores/useBrainFilterStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resetBrainFilter: () => { fx.resets++; },
}));
vi.mock('@/lib/useReviewCounts', () => ({
  useReviewCounts: () => ({
    bySpace: new Map([['main', 3], ['eml', 0]]),
    total: 3,
    spaces: [{ id: 'main', name: 'Wildfang', main: true }, { id: 'eml', name: 'Private', main: false }],
  }),
}));

import { getTaskView, setTaskView } from '@/stores/useTaskViewStore';

import { BrainPageHeader } from '@/components/brain/BrainPageHeader';
import { MissionsPage } from '@/components/missions/MissionsPage';
import { TasksPageHeader } from '@/components/task-board/TasksPageHeader';

beforeEach(() => { fx.activated = []; fx.resets = 0; try { localStorage.clear(); } catch { /* none */ } });
afterEach(() => cleanup());

describe('the Brain page', () => {
  it('has a tab per space, each with its own review count', () => {
    render(<BrainPageHeader />);
    const tabs = within(screen.getByRole('tablist', { name: 'Space' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Wildfang3', 'Private']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText('3 to review')).toBeTruthy();
  });

  it('opens another space\'s brain from its tab, and goes back to the start on its own', () => {
    render(<BrainPageHeader />);
    fireEvent.click(screen.getByRole('tab', { name: 'Private' }));
    expect(fx.activated).toEqual(['eml']);
    fireEvent.click(screen.getByRole('tab', { name: /Wildfang/ }));
    expect(fx.resets).toBe(1);
  });
});

describe('the Tasks page', () => {
  it('switches between Mine, Team and Routines; the filters follow the tab', () => {
    setTaskView('mine');
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}><TasksPageHeader /></QueryClientProvider>);
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Routines' }));
    expect(getTaskView()).toBe('routines');
    expect(screen.getByRole('tab', { name: 'Routines' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Team' }));
    expect(getTaskView()).toBe('team');
  });

  it('shows no page header for the Inbox: its list column carries "Inbox"', () => {
    setTaskView('inbox');
    const { container } = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}><TasksPageHeader /></QueryClientProvider>);
    expect(container.innerHTML).toBe('');
  });
});

describe('the Missions page', () => {
  it('keeps its header while its missions load', () => {
    render(<QueryClientProvider client={new QueryClient()}><MissionsPage /></QueryClientProvider>);
    expect(screen.getByRole('heading', { name: 'Missions' })).toBeTruthy();
    expect(screen.queryByText('Coming soon')).toBeNull();
  });
});
