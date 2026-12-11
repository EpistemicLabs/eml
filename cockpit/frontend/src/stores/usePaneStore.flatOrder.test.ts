// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Desks are one free order across spaces; ⌘1–9 and ⌘K number them by that list, on a phone too.
// moveDesk (the old grouped move) stays within a space.

const spaces = [
  { id: 'main', name: 'Main', main: true, agent: null, upgrade: null, shared: false },
  { id: 'eml', name: 'EML', main: false, agent: null, upgrade: null, shared: false },
];

afterEach(() => { localStorage.clear(); vi.resetModules(); vi.unstubAllGlobals(); });

async function setup(wide: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767px)' ? !wide : false,
    addEventListener: () => {}, removeEventListener: () => {},
  }));
  const store = await import('./usePaneStore');
  const { paneSpaceKey } = await import('./useSpaceStore');
  const { orderedDesks } = await import('@/components/top-bar/shortcuts');
  const first = store.getDesks()[0];
  const a2 = store.createDesk({ name: 'A2', spaceId: first.spaceId });
  const b1 = store.createDesk({ name: 'B1', spaceId: paneSpaceKey(spaces[1]) });
  const names = () => store.getDesks().map((d) => d.name);
  const ordered = () => orderedDesks(store.getDesks(), spaces).map((d) => d.name);
  return { store, first, a2, b1, names, ordered };
}

describe('the flat desk order', () => {
  it('moves a desk next to a desk of another space', async () => {
    const { store, first, b1, names } = await setup(true);
    store.moveDeskFlat(b1, first.id, 'before');
    expect(names()).toEqual(['B1', first.name, 'A2']);
  });

  it('numbers ⌘K by the flat list on a wide window', async () => {
    const { store, first, b1, ordered } = await setup(true);
    store.moveDeskFlat(b1, first.id, 'after');
    expect(ordered()).toEqual([first.name, 'B1', 'A2']);
  });

  it('leaves out desks of a space the cockpit no longer knows, as the old sidebar does', async () => {
    const { store, ordered } = await setup(true);
    store.createDesk({ name: 'Gone', spaceId: 'deleted-space' });
    expect(ordered()).not.toContain('Gone');
  });

  it('numbers ⌘K by the flat list on a phone too', async () => {
    const { store, first, b1, ordered } = await setup(false);
    store.moveDeskFlat(b1, first.id, 'after');
    expect(ordered()).toEqual([first.name, 'B1', 'A2']);
  });

  it('leaves moveDesk within one space', async () => {
    const { store, first, b1, names } = await setup(false);
    store.moveDesk(b1, first.id, 'before');
    expect(names()).toEqual([first.name, 'A2', 'B1']);
  });
});
