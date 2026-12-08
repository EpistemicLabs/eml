// Which missions the viewer has folded on the Missions page: their sub-missions are hidden until opened again.
// Remembered in this browser only. Same module-store pattern as useInboxSeenStore.
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'cockpit-missions-collapsed';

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

/** Fold or unfold a mission's sub-missions. */
export function toggleMissionCollapsed(key: string): void {
  const next = new Set(state);
  if (next.has(key)) next.delete(key); else next.add(key);
  update(next);
}

/** Back to everything unfolded; for tests. */
export function resetMissionsCollapsed(): void {
  update(new Set());
}

export function useMissionsCollapsed(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => state);
}
