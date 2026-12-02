// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The "New interface" switch: default off, stored per browser, never on a phone-sized window.

let compact = false;
beforeEach(() => {
  compact = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767px)' ? compact : false,
    addEventListener: () => {}, removeEventListener: () => {},
  }));
});
afterEach(() => { localStorage.clear(); vi.resetModules(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('the new interface switch', () => {
  it('is off by default', async () => {
    const store = await import('./useNewInterfaceStore');
    expect(store.getNewInterface()).toBe(false);
    expect(store.isNewInterfaceActive()).toBe(false);
  });

  it('is stored when switched on and removed when switched off', async () => {
    const store = await import('./useNewInterfaceStore');
    store.setNewInterface(true);
    expect(localStorage.getItem(store.NEW_INTERFACE_KEY)).toBe('1');
    expect(store.isNewInterfaceActive()).toBe(true);
    store.setNewInterface(false);
    expect(localStorage.getItem(store.NEW_INTERFACE_KEY)).toBeNull();
  });

  it('is read back after a reload', async () => {
    localStorage.setItem('cockpit-new-interface', '1');
    expect((await import('./useNewInterfaceStore')).getNewInterface()).toBe(true);
  });

  it('is never active on a phone-sized window, though the setting stays on', async () => {
    localStorage.setItem('cockpit-new-interface', '1');
    compact = true;
    const store = await import('./useNewInterfaceStore');
    expect(store.getNewInterface()).toBe(true);
    expect(store.isNewInterfaceActive()).toBe(false);
  });

  it('reloads the page only after the notice has shown', async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    Object.defineProperty(window, 'location', { value: { reload }, configurable: true });
    const store = await import('./useNewInterfaceStore');
    store.reloadForNewInterface();
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(store.NEW_INTERFACE_RELOAD_MS);
    expect(reload).toHaveBeenCalledOnce();
  });
});
