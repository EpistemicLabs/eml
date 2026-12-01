// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { useCockpitShortcuts } from '@/components/top-bar/useCockpitShortcuts';

import { setTasksCardPlace, setTasksCardShown, toggleTasksCard, useTasksCard } from './useTasksCardStore';

afterEach(() => { cleanup(); act(() => setTasksCardPlace('left')); });

const key = (k: string) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

describe('the tasks card place', () => {
  it('sits next to the sidebar by default and is remembered', () => {
    const { result } = renderHook(() => useTasksCard());
    expect(result.current).toEqual({ place: 'left', shown: true, collapsed: false });
    act(() => setTasksCardPlace('right'));
    expect(JSON.parse(localStorage.getItem('cockpit-tasks-card')!)).toEqual({ place: 'right', shown: true, collapsed: false });
  });

  it('collapses and opens again where it was with G then T', () => {
    act(() => setTasksCardPlace('right'));
    const { result } = renderHook(() => { useCockpitShortcuts(() => {}); return useTasksCard(); });
    act(() => { key('g'); key('t'); });
    expect(result.current).toEqual({ place: 'right', shown: true, collapsed: true });
    act(() => { key('g'); key('t'); });
    expect(result.current).toEqual({ place: 'right', shown: true, collapsed: false });
  });

  it('comes back open with the shortcut after Settings hid it', () => {
    act(() => { toggleTasksCard(); setTasksCardShown(false); toggleTasksCard(); });
    expect(renderHook(() => useTasksCard()).result.current).toMatchObject({ shown: true, collapsed: false });
  });

  it('reads back that it was collapsed', async () => {
    localStorage.setItem('cockpit-tasks-card', JSON.stringify({ place: 'left', shown: true, collapsed: true }));
    vi.resetModules();
    const fresh = await import('./useTasksCardStore');
    expect(renderHook(() => fresh.useTasksCard()).result.current.collapsed).toBe(true);
  });

  it('shows again when a place is picked', () => {
    act(() => setTasksCardShown(false));
    act(() => setTasksCardPlace('left'));
    const { result } = renderHook(() => useTasksCard());
    expect(result.current.shown).toBe(true);
  });
});
