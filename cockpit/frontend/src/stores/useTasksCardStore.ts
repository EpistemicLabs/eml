// Which desks show the tasks card (Dominik 2026-12-04): it is switched per desk and is off on a desk at first. A pane's
// ⋯ menu, G then T and ⌘T (installed app) switch it on the desk in front. It always sits next to the sidebar; there is
// no rail any more. Same module-store pattern as useTaskViewStore; remembered per viewer.
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'cockpit-tasks-card-desks';

function load(): ReadonlySet<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

let shown = load();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function set(next: ReadonlySet<string>): void {
  shown = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...next])); } catch { /* per-viewer only */ }
  for (const listener of listeners) listener();
}

export function setTasksCardShown(deskId: string, on: boolean): void {
  // '' is no desk (the space shown has none open): nothing to switch.
  if (!deskId || shown.has(deskId) === on) return;
  const next = new Set(shown);
  if (on) next.add(deskId); else next.delete(deskId);
  set(next);
}

export const toggleTasksCard = (deskId: string): void => setTasksCardShown(deskId, !shown.has(deskId));

/** Whether the card shows on this desk. */
export function useTasksCardShown(deskId: string): boolean {
  return useSyncExternalStore(subscribe, () => shown.has(deskId));
}
