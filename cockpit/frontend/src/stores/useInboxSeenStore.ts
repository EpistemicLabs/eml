// Which Inbox items the viewer has had open (decision inbox-row-layout, Dominik 2026-12-03): a row keeps its orange
// stripe until it was open once, by a click or because the Inbox opened it by itself; an item only leaves the Inbox
// once it is dealt with, so the stripe tells what is new. Remembered in this browser only (another device shows the
// items as new); keys of items no longer in the Inbox are dropped. Same module-store pattern as useTaskFilterStore.
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'cockpit-inbox-seen';

function load(): ReadonlySet<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

let state = load();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function update(next: ReadonlySet<string>): void {
  state = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...next])); } catch { /* per-viewer only */ }
  for (const listener of listeners) listener();
}

/** These items were open: their stripe goes. */
export function markInboxSeen(keys: string[]): void {
  if (keys.every((k) => state.has(k))) return;
  update(new Set([...state, ...keys]));
}

/** Forget the items that left the Inbox. */
export function keepInboxSeen(keys: ReadonlySet<string>): void {
  if ([...state].every((k) => keys.has(k))) return;
  update(new Set([...state].filter((k) => keys.has(k))));
}

export function getInboxSeen(): ReadonlySet<string> {
  return state;
}

/** Back to nothing seen; for tests. */
export function resetInboxSeen(): void {
  update(new Set());
}

export function useInboxSeen(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => state);
}
