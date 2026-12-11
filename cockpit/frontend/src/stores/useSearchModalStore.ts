// What the search window shows beside its list: the picked task or file. The window unmounts what it shows when it is
// closed, so this lives outside it: opening it again shows the last pick. Memory only; a reload starts fresh. Same
// module-store pattern as useTaskBoardPageStore.
import { useSyncExternalStore } from 'react';

/** `openedAt`: a new one with every pick, also of the same task (TaskPanel shows the asking session again). */
export type SearchPick =
  | { kind: 'task'; taskId: string; spaceId: string; openedAt: number }
  | { kind: 'file'; path: string };

export interface SearchModal {
  pick: SearchPick | null;
  /** On a phone: the picked task shows its chat full screen. A new pick starts at the task. */
  chat: boolean;
}

const INITIAL: SearchModal = { pick: null, chat: false };

let state: SearchModal = INITIAL;
let picks = 0;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function update(next: SearchModal): void {
  state = next;
  for (const listener of listeners) listener();
}

export function pickSearchTask(task: { id: string; spaceId: string }): void {
  picks += 1;
  update({ pick: { kind: 'task', taskId: task.id, spaceId: task.spaceId, openedAt: picks }, chat: false });
}

export function pickSearchFile(path: string): void {
  update({ pick: { kind: 'file', path }, chat: false });
}

/** Back to the list. */
export function clearSearchPick(): void {
  update(INITIAL);
}

export function setSearchChat(on: boolean): void {
  if (state.chat !== on) update({ ...state, chat: on });
}

/** Back to a fresh visit; for tests. */
export function resetSearchModal(): void {
  update(INITIAL);
}

export function getSearchModal(): SearchModal {
  return state;
}

export function useSearchModal(): SearchModal {
  return useSyncExternalStore(subscribe, () => state);
}
