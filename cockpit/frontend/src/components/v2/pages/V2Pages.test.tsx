// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// Brain picks its space with tabs carrying each space's review count; Tasks switches Now and Plan.

const fx = vi.hoisted(() => ({ activated: [] as Array<string | null>, resets: 0 }));

vi.mock('@/stores/usePaneStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useActiveSpaceId: () => null,
  activateSpace: (key: string | null) => { fx.activated.push(key); },
}));
vi.mock('@/lib/brain-nav', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  reset: () => { fx.resets++; },
}));
vi.mock('@/components/v2/useReviewCounts', () => ({
  useReviewCounts: () => ({
    bySpace: new Map([['main', 3], ['eml', 0]]),
    total: 3,
    spaces: [{ id: 'main', name: 'Wildfang', main: true }, { id: 'eml', name: 'Private', main: false }],
  }),
}));
vi.mock('@/components/brain/BrainDashboard', () => ({ default: () => <div>dashboard</div> }));
vi.mock('@/components/task-board/TaskBoard', () => ({ TaskBoard: () => <div>board</div> }));

import { getTaskView, setTaskView } from '@/stores/useTaskViewStore';

import { V2BrainPage, V2MissionsPage, V2TasksPage } from './V2Pages';

beforeEach(() => { fx.activated = []; fx.resets = 0; try { localStorage.clear(); } catch { /* none */ } });
afterEach(() => cleanup());

describe('the Brain page', () => {
  it('has a tab per space, each with its own review count', () => {
    render(<V2BrainPage />);
    const tabs = within(screen.getByRole('tablist', { name: 'Space' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Wildfang3', 'Private']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText('3 to review')).toBeTruthy();
  });

  it('opens another space\'s brain from its tab, and goes back to the dashboard on its own', () => {
    render(<V2BrainPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'Private' }));
    expect(fx.activated).toEqual(['eml']);
    fireEvent.click(screen.getByRole('tab', { name: /Wildfang/ }));
    expect(fx.resets).toBe(1);
  });
});

describe('the Tasks page', () => {
  it('switches between Now and Plan', () => {
    setTaskView('now');
    render(<V2TasksPage projects={{}} projectActions={{} as never} />);
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(getTaskView()).toBe('plan');
    expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('true');
  });

  it('is the Inbox page while the board shows the Inbox', () => {
    setTaskView('inbox');
    render(<V2TasksPage projects={{}} projectActions={{} as never} />);
    expect(screen.getByRole('heading', { name: 'Inbox' })).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
  });
});

describe('the Missions page', () => {
  it('is empty until missions have content', () => {
    render(<V2MissionsPage />);
    expect(screen.getByRole('heading', { name: 'Missions' })).toBeTruthy();
  });
});
