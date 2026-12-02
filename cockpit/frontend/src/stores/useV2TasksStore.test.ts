// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { DEFAULT_V2_TASKS, resetV2TasksForTests, setV2Tasks, useV2Tasks } from './useV2TasksStore';

afterEach(() => { cleanup(); localStorage.clear(); resetV2TasksForTests(); });

describe('the new Tasks page picks', () => {
  it('start on Mine, as a board, without Done and with everyone', () => {
    expect(renderHook(() => useV2Tasks('dominik')).result.current).toEqual(DEFAULT_V2_TASKS);
    expect(renderHook(() => useV2Tasks(undefined)).result.current).toEqual(DEFAULT_V2_TASKS);
  });

  it('are kept per viewer and come back after a reload', () => {
    const { result } = renderHook(() => useV2Tasks('dominik'));
    act(() => setV2Tasks('dominik', { tab: 'team', layout: 'list', showDone: true, people: ['atlas'] }));
    expect(result.current).toEqual({ tab: 'team', layout: 'list', showDone: true, people: ['atlas'] });
    expect(renderHook(() => useV2Tasks('lasse')).result.current).toEqual(DEFAULT_V2_TASKS);
    resetV2TasksForTests();
    expect(renderHook(() => useV2Tasks('dominik')).result.current).toEqual({ tab: 'team', layout: 'list', showDone: true, people: ['atlas'] });
  });

  it('fall back to the defaults for a broken entry', () => {
    localStorage.setItem('cockpit-v2-tasks:dominik', '{not json');
    expect(renderHook(() => useV2Tasks('dominik')).result.current).toEqual(DEFAULT_V2_TASKS);
    localStorage.setItem('cockpit-v2-tasks:kim', JSON.stringify({ tab: 'nope', layout: 3, people: [1] }));
    expect(renderHook(() => useV2Tasks('kim')).result.current).toEqual(DEFAULT_V2_TASKS);
  });
});
