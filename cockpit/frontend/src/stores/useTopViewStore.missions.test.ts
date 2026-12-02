// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

// The new interface's Missions page is a top view, but a reload never lands on it (it is empty for now).

afterEach(() => { localStorage.clear(); vi.resetModules(); });

describe('the Missions top view', () => {
  it('shows, but is not stored: a reload lands on the view before it', async () => {
    const store = await import('./useTopViewStore');
    store.setTopView('brain');
    store.setTopView('missions');
    expect(store.getTopView()).toBe('missions');
    expect(localStorage.getItem('cockpit-top-view')).toBe('brain');
    vi.resetModules();
    expect((await import('./useTopViewStore')).getTopView()).toBe('brain');
  });

  it('is not restored from storage either', async () => {
    localStorage.setItem('cockpit-top-view', 'missions');
    expect((await import('./useTopViewStore')).getTopView()).toBe('desks');
  });
});
