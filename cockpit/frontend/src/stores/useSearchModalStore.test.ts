// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import { clearSearchPick, pickSearchFile, pickSearchTask, resetSearchModal, setSearchChat, useSearchModal } from './useSearchModalStore';

afterEach(() => resetSearchModal());

describe('what the search window keeps', () => {
  it('keeps the pick after its reader is gone', () => {
    const first = renderHook(() => useSearchModal());
    act(() => pickSearchTask({ id: 't1', spaceId: 'main' }));
    first.unmount();
    expect(renderHook(() => useSearchModal()).result.current.pick).toMatchObject({ kind: 'task', taskId: 't1', spaceId: 'main' });
  });

  it('starts a new pick at the task, and counts every pick of the same one anew', () => {
    const { result } = renderHook(() => useSearchModal());
    act(() => pickSearchTask({ id: 't1', spaceId: 'main' }));
    const first = result.current.pick;
    act(() => setSearchChat(true));
    expect(result.current.chat).toBe(true);
    act(() => pickSearchTask({ id: 't1', spaceId: 'main' }));
    expect(result.current.chat).toBe(false);
    expect(result.current.pick).not.toEqual(first);
    act(() => pickSearchFile('/w/a.csv'));
    expect(result.current.pick).toEqual({ kind: 'file', path: '/w/a.csv' });
  });

  it('forgets the pick on the way back to the list, and on a reset', () => {
    const { result } = renderHook(() => useSearchModal());
    act(() => pickSearchFile('/w/a.csv'));
    act(() => clearSearchPick());
    expect(result.current.pick).toBeNull();
    act(() => { pickSearchFile('/w/a.csv'); setSearchChat(true); resetSearchModal(); });
    expect(result.current).toEqual({ pick: null, chat: false });
  });
});
