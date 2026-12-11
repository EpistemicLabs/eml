import { beforeEach, describe, expect, it, vi } from 'vitest';

// Closing a desk, the last one of its space too (task close-last-desk-of-a-space): the space shown
// stands on its own, a space may have no desk, and a desk is made only when something needs one.

const storage = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
});
vi.stubGlobal('window', { localStorage: globalThis.localStorage, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true });

const OTHER = 'other-space';
const STORAGE_KEY = 'cockpit-pane-layout';

let store: typeof import('./usePaneStore');

beforeEach(async () => {
  vi.resetModules();
  storage.clear();
  store = await import('./usePaneStore');
  store.setEmptyPaneTest((pane) => !pane.projectId);
});

const reload = async () => {
  vi.resetModules();
  store = await import('./usePaneStore');
};

describe('closing a desk', () => {
  it('closes the last desk of a space and keeps that space shown, with no desk', () => {
    const only = store.getActiveDeskId();
    store.removeDesk(only);
    expect(store.getDesks()).toHaveLength(0);
    expect(store.getActiveSpaceId()).toBeNull();
    expect(store.getActiveDesk()).toBeUndefined();
    expect(store.getActiveDeskId()).toBe('');
    expect(store.getActivePaneId()).toBe('');
  });

  it('goes to the neighbour desk of the same space while the space has one', () => {
    const first = store.getActiveDeskId();
    const second = store.createDesk({ name: 'Desk 2', spaceId: null });
    store.removeDesk(second);
    expect(store.getActiveDeskId()).toBe(first);
  });

  it('never jumps to a desk of another space', () => {
    store.openSessionInSpace(OTHER, { surface: 'session', projectId: 'p', sessionId: 's-other' });
    const otherDesk = store.getActiveDeskId();
    store.activateSpace(null);
    store.removeDesk(store.getActiveDeskId());
    expect(store.getActiveSpaceId()).toBeNull();
    expect(store.getActiveDeskId()).toBe('');
    expect(store.getDesks().map((d) => d.id)).toEqual([otherDesk]);
  });

  it('closing a desk of a space not shown leaves the desk shown alone', () => {
    const main = store.getActiveDeskId();
    const other = store.createDesk({ name: 'Desk 1', spaceId: OTHER });
    store.activateDesk(main);
    store.removeDesk(other);
    expect(store.getActiveDeskId()).toBe(main);
    expect(store.getActiveSpaceId()).toBeNull();
  });
});

describe('a space with no desk', () => {
  it('is shown without a desk being made for it', () => {
    const count = store.getDesks().length;
    store.activateSpace(OTHER);
    expect(store.getActiveSpaceId()).toBe(OTHER);
    expect(store.getDesks()).toHaveLength(count);
    expect(store.getActiveDeskId()).toBe('');
  });

  it('gets a desk when a session opens in it, and shows it', () => {
    store.activateSpace(OTHER);
    store.openInPane({ surface: 'session', projectId: 'p', sessionId: 's-1' });
    const desk = store.getActiveDesk();
    expect(desk?.spaceId).toBe(OTHER);
    expect(desk?.name).toBe('Desk 1');
    expect(desk?.panes.some((pane) => pane.sessionId === 's-1')).toBe(true);
  });

  it('gets a desk when a worker lands in it, shown since nothing else was', () => {
    store.removeDesk(store.getActiveDeskId());
    const paneId = store.addWorkerPane({ fromSessionId: null, projectId: 'p', title: null, sessionId: 'w-1' });
    const desk = store.getActiveDesk();
    expect(desk?.spaceId).toBeNull();
    expect(desk?.panes.map((pane) => pane.id)).toEqual([paneId]);
  });

  it('makes a desk with ensureActiveDesk only when none is shown', () => {
    const shown = store.getActiveDeskId();
    expect(store.ensureActiveDesk().id).toBe(shown);
    store.removeDesk(shown);
    const made = store.ensureActiveDesk();
    expect(made.spaceId).toBeNull();
    expect(store.getActiveDeskId()).toBe(made.id);
  });
});

describe('the layout after a reload', () => {
  it('stays empty when every desk was closed', async () => {
    store.activateSpace(OTHER);
    store.removeDesk(store.getDesks()[0].id);
    expect(JSON.parse(storage.get(STORAGE_KEY)!).desks).toEqual([]);
    await reload();
    expect(store.getDesks()).toHaveLength(0);
    expect(store.getActiveSpaceId()).toBe(OTHER);
    expect(store.getActiveDeskId()).toBe('');
  });

  it('keeps a space shown with no desk while other spaces have desks', async () => {
    store.createDesk({ name: 'Desk 1', spaceId: OTHER });
    store.activateSpace(null);
    store.removeDesk(store.getActiveDeskId());
    await reload();
    expect(store.getActiveSpaceId()).toBeNull();
    expect(store.getActiveDeskId()).toBe('');
    expect(store.getDesks()).toHaveLength(1);
  });

  it('falls back to the default desk when stored desks are all broken', async () => {
    storage.set(STORAGE_KEY, JSON.stringify({ desks: [{ broken: true }], activeDeskId: 'x', activeSpaceId: null }));
    await reload();
    expect(store.getDesks()).toHaveLength(1);
    expect(store.getActiveDesk()?.name).toBe('Desk 1');
  });
});
