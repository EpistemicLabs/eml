// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { useCockpitShortcuts } from '@/components/top-bar/useCockpitShortcuts';
import { getActiveDeskId } from '@/stores/usePaneStore';

import { setTasksCardShown, toggleTasksCard, useTasksCardShown } from './useTasksCardStore';

afterEach(() => { cleanup(); act(() => { setTasksCardShown('d1', false); setTasksCardShown('d2', false); setTasksCardShown(getActiveDeskId(), false); }); });

const key = (k: string) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

describe('the tasks card per desk', () => {
  it('is off at first and switches per desk, remembered', () => {
    const one = renderHook(() => useTasksCardShown('d1'));
    const two = renderHook(() => useTasksCardShown('d2'));
    expect(one.result.current).toBe(false);
    act(() => toggleTasksCard('d1'));
    expect(one.result.current).toBe(true);
    expect(two.result.current).toBe(false);
    expect(JSON.parse(localStorage.getItem('cockpit-tasks-card-desks')!)).toEqual(['d1']);
  });

  it('switches on the desk in front with G then T', () => {
    const desk = getActiveDeskId();
    const { result } = renderHook(() => { useCockpitShortcuts(() => {}); return useTasksCardShown(desk); });
    act(() => { key('g'); key('t'); });
    expect(result.current).toBe(true);
    act(() => { key('g'); key('t'); });
    expect(result.current).toBe(false);
  });

  it('reads back the desks it shows on', async () => {
    localStorage.setItem('cockpit-tasks-card-desks', JSON.stringify(['d2']));
    vi.resetModules();
    const fresh = await import('./useTasksCardStore');
    expect(renderHook(() => fresh.useTasksCardShown('d2')).result.current).toBe(true);
  });
});
