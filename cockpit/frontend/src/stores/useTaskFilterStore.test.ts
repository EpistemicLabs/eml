// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { DEFAULT_TASK_FILTER, setTaskFilter, useTaskFilter } from './useTaskFilterStore';

afterEach(() => { cleanup(); act(() => setTaskFilter(DEFAULT_TASK_FILTER)); localStorage.clear(); });

describe('the Tasks page filter', () => {
  it('starts in all spaces, with everyone, the board, and Done and Backlog hidden', () => {
    const { result } = renderHook(() => useTaskFilter());
    expect(result.current).toEqual({ spaceId: null, people: null, showDone: false, showBacklog: false, layout: 'board' });
  });

  it('keeps the other picks when one changes and remembers them all', () => {
    const { result } = renderHook(() => useTaskFilter());
    act(() => setTaskFilter({ spaceId: 'ebisu' }));
    act(() => setTaskFilter({ showDone: true, layout: 'list' }));
    act(() => setTaskFilter({ people: ['dominik'] }));
    const picked = { spaceId: 'ebisu', people: ['dominik'], showDone: true, showBacklog: false, layout: 'list' };
    expect(result.current).toEqual(picked);
    expect(JSON.parse(localStorage.getItem('cockpit-task-board-filter')!)).toEqual(picked);
  });

  it('comes back after a reload; an entry from before the tabs keeps its space; a broken one falls back to the default', async () => {
    localStorage.setItem('cockpit-task-board-filter', JSON.stringify({ everyone: true, spaceId: 'atlas' }));
    vi.resetModules();
    expect(renderHook((await import('./useTaskFilterStore')).useTaskFilter).result.current).toEqual({ ...DEFAULT_TASK_FILTER, spaceId: 'atlas' });
    localStorage.setItem('cockpit-task-board-filter', '{not json');
    vi.resetModules();
    expect(renderHook((await import('./useTaskFilterStore')).useTaskFilter).result.current).toEqual(DEFAULT_TASK_FILTER);
  });
});
