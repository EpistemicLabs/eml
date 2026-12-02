// The new Tasks page's picks (slice 2): its tab (Mine · Team · Routines), Board or List, whether the Done column
// shows (decision page-header-quiet-controls: remembered per person) and the people filter of Team and Routines.
// Kept per viewer (the board's viewer handle), so two members on one browser keep their own. The space filter is
// the board's shared one (useTaskFilterStore). Same module-store pattern as the other stores.
import { useSyncExternalStore } from 'react';

export type V2TasksTab = 'mine' | 'team' | 'routines';
export type V2TasksLayout = 'board' | 'list';

export interface V2TasksPicks {
  tab: V2TasksTab;
  layout: V2TasksLayout;
  showDone: boolean;
  /** The people filter: null is Everyone, else the picked handles. */
  people: string[] | null;
}

export const DEFAULT_V2_TASKS: V2TasksPicks = { tab: 'mine', layout: 'board', showDone: false, people: null };

const keyOf = (viewer: string) => `cockpit-v2-tasks:${viewer}`;

function load(viewer: string): V2TasksPicks {
  try {
    const raw = JSON.parse(localStorage.getItem(keyOf(viewer)) ?? 'null') as Partial<V2TasksPicks> | null;
    if (!raw || typeof raw !== 'object') return DEFAULT_V2_TASKS;
    return {
      tab: raw.tab === 'team' || raw.tab === 'routines' ? raw.tab : 'mine',
      layout: raw.layout === 'list' ? 'list' : 'board',
      showDone: raw.showDone === true,
      people: Array.isArray(raw.people) && raw.people.every((p) => typeof p === 'string') ? raw.people : null,
    };
  } catch {
    return DEFAULT_V2_TASKS;
  }
}

const states = new Map<string, V2TasksPicks>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function getV2Tasks(viewer: string): V2TasksPicks {
  let s = states.get(viewer);
  if (!s) { s = load(viewer); states.set(viewer, s); }
  return s;
}

export function setV2Tasks(viewer: string, patch: Partial<V2TasksPicks>): void {
  const next = { ...getV2Tasks(viewer), ...patch };
  states.set(viewer, next);
  try { localStorage.setItem(keyOf(viewer), JSON.stringify(next)); } catch { /* a convenience */ }
  for (const listener of listeners) listener();
}

/** The picks of this viewer; before the board names one, the defaults. */
export function useV2Tasks(viewer: string | undefined): V2TasksPicks {
  return useSyncExternalStore(subscribe, () => (viewer ? getV2Tasks(viewer) : DEFAULT_V2_TASKS));
}

/** For tests: forget what was loaded. */
export function resetV2TasksForTests(): void {
  states.clear();
}
