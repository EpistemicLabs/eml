// Which task view is shown: the Inbox, or the Tasks page's Mine, Team or Routines tab. The sidebar
// and the page header switch it and the task board reads it, so both live outside the board. Same
// module-store pattern as useTopViewStore; remembered per viewer.
import { useSyncExternalStore } from 'react';

import type { BoardTask, TasksTab } from '@/lib/task-board';

export type TaskView = 'inbox' | TasksTab;

const STORAGE_KEY = 'cockpit-task-board-view';
/** The Tasks tab shown last, whichever way it was opened (sidebar, page header, ⌘., the G-chords, ⌘K). */
const LAST_TAB_KEY = 'cockpit-v2-tasks-view';
const TABS: readonly TasksTab[] = ['mine', 'team', 'routines'];
const isTaskView = (value: unknown): value is TaskView => value === 'inbox' || value === 'mine' || value === 'team' || value === 'routines';

/** A view saved before the Tasks page had tabs (Now, Plan) opens Mine. */
function load(): TaskView {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return isTaskView(raw) ? raw : 'mine';
  } catch {
    return 'mine';
  }
}

/** `picks` counts every pick, the same view again too: the board closes an open task on each. */
let state = { view: load(), picks: 0 };
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function getTaskView(): TaskView {
  return state.view;
}

function show(view: TaskView, picks: number): void {
  state = { view, picks };
  try {
    localStorage.setItem(STORAGE_KEY, view);
    if (view !== 'inbox') localStorage.setItem(LAST_TAB_KEY, view);
  } catch { /* per-viewer only */ }
  for (const listener of listeners) listener();
}

export function setTaskView(view: TaskView): void {
  show(view, state.picks + 1);
}

/** The Tasks tab to return to: the one shown, else the one shown last, else Mine. */
export function lastTasksTab(): TasksTab {
  if (state.view !== 'inbox') return state.view;
  try {
    const saved = localStorage.getItem(LAST_TAB_KEY);
    return TABS.find((t) => t === saved) ?? 'mine';
  } catch { return 'mine'; }
}

/**
 * Switch the view without a pick: the open-task window's tabs show another tab's list and keep the task open
 * (Dominik 2026-12-03). Every other switch is a pick (setTaskView).
 */
export function switchTaskView(view: TaskView): void {
  if (state.view === view) return;
  show(view, state.picks);
}

export function useTaskView(): { view: TaskView; picks: number } {
  return useSyncExternalStore(subscribe, () => state);
}

// A task to open in the board's panel from elsewhere (⌘K on a closed task, the tasks card's closed tasks and tasks without a session): the board
// takes it once it has loaded. `task`: the task itself, for a closed one older than the board's own lists.
let panelRequest: string | null = null;
let panelTask: BoardTask | null = null;
const panelListeners = new Set<() => void>();

/** Show the Tasks screen with this task open in its panel. */
export function requestTaskPanel(taskId: string, task?: BoardTask): void {
  panelRequest = taskId;
  panelTask = task?.id === taskId ? task : null;
  for (const listener of panelListeners) listener();
}

/** The board took the request (or it can't be shown). */
export function clearTaskPanelRequest(): void {
  if (panelRequest === null) return;
  panelRequest = null;
  panelTask = null;
  for (const listener of panelListeners) listener();
}

/** The task that came with the request, if any: the board opens it when its own lists don't hold the id. */
export function taskPanelRequestTask(): BoardTask | null {
  return panelTask;
}

export function useTaskPanelRequest(): string | null {
  return useSyncExternalStore((listener) => { panelListeners.add(listener); return () => { panelListeners.delete(listener); }; }, () => panelRequest);
}

// Where a task opened from another page goes back to: the Missions page names its mission, and the open-task window's
// "‹" returns there instead of to the tab's list. Cleared once the window closes.
/** `keys`: the mission's and its sub-missions' keys; the window's left column lists only their tasks. */
export interface TaskOrigin { name: string; keys: ReadonlySet<string>; back: () => void }
let origin: TaskOrigin | null = null;
const originListeners = new Set<() => void>();

export function setTaskOrigin(next: TaskOrigin | null): void {
  if (origin === next) return;
  origin = next;
  for (const listener of originListeners) listener();
}

export function useTaskOrigin(): TaskOrigin | null {
  return useSyncExternalStore((listener) => { originListeners.add(listener); return () => { originListeners.delete(listener); }; }, () => origin);
}
