// The Tasks page's picks: the space (shared with the Inbox), the people Team and Routines show, Show done,
// Show backlog and board or list. They stay when the viewer goes to the Inbox, a desk or reloads. Same
// module-store pattern as useTaskViewStore; remembered per viewer (this browser).
import { useSyncExternalStore } from 'react';

import type { TaskFilter } from '@/lib/task-board';

const STORAGE_KEY = 'cockpit-task-board-filter';
export const DEFAULT_TASK_FILTER: TaskFilter = { spaceId: null, people: null, showDone: false, showBacklog: false, layout: 'board' };

/** A filter saved before the tabs (Owner Me or Everyone) keeps only its space. */
function load(): TaskFilter {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<TaskFilter> | null;
    return {
      spaceId: typeof raw?.spaceId === 'string' && raw.spaceId ? raw.spaceId : null,
      people: Array.isArray(raw?.people) && raw.people.every((p) => typeof p === 'string') ? raw.people : null,
      showDone: raw?.showDone === true,
      showBacklog: raw?.showBacklog === true,
      layout: raw?.layout === 'list' ? 'list' : 'board',
    };
  } catch {
    return DEFAULT_TASK_FILTER;
  }
}

let state = load();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function getTaskFilter(): TaskFilter {
  return state;
}

export function setTaskFilter(patch: Partial<TaskFilter>): void {
  state = { ...state, ...patch };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* per-viewer only */ }
  for (const listener of listeners) listener();
}

export function useTaskFilter(): TaskFilter {
  return useSyncExternalStore(subscribe, () => state);
}
