// Where the tasks card sits: next to the sidebar (the default), right of the desk, or hidden; and whether it
// is collapsed to a rail.
// Settings picks the place; ⌘T (installed app), G then T and its own button collapse it and open it again.
// Same module-store pattern as useTaskViewStore; remembered per viewer.
import { useSyncExternalStore } from 'react';

export type TasksCardPlace = 'left' | 'right';
export interface TasksCardState { place: TasksCardPlace; shown: boolean; collapsed: boolean }

const STORAGE_KEY = 'cockpit-tasks-card';
const DEFAULT: TasksCardState = { place: 'left', shown: true, collapsed: false };

function load(): TasksCardState {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<TasksCardState> | null;
    return {
      place: raw?.place === 'right' ? 'right' : 'left',
      shown: typeof raw?.shown === 'boolean' ? raw.shown : DEFAULT.shown,
      collapsed: raw?.collapsed === true,
    };
  } catch {
    return DEFAULT;
  }
}

let state = load();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function set(next: TasksCardState): void {
  state = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* per-viewer only */ }
  for (const listener of listeners) listener();
}

export const setTasksCardPlace = (place: TasksCardPlace): void => set({ ...state, place, shown: true });
export const setTasksCardShown = (shown: boolean): void => set({ ...state, shown });
/** Collapses or opens it; one that Settings hid comes back open. */
export const toggleTasksCard = (): void => set({ ...state, shown: true, collapsed: state.shown && !state.collapsed });

export function useTasksCard(): TasksCardState {
  return useSyncExternalStore(subscribe, () => state);
}
