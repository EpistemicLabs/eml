// What the task board shows besides its view: the folds on the Inbox and the task or session that
// is open. The board unmounts when a desk is shown, so this lives outside it: coming back finds it
// as it was left (2026-11-23). Memory only; a reload starts fresh. Same module-store pattern
// as useTaskViewStore.
import { useSyncExternalStore } from 'react';

import type { TaskView } from './useTaskViewStore';

/** A task (with the session to show, if one was picked), a session that has no task, or a new contact of the Inbox. */
/** `ask`: the Inbox row it was opened from (its wait's id), so the panel reads that ask among several. */
/** `contact`: a WhatsApp chat no task holds, in the space it was opened in. */
export type OpenItem =
  | { taskId: string; sessionId?: string; ask?: string; contact?: undefined }
  | { taskId?: undefined; sessionId: string; ask?: undefined; contact?: undefined }
  | { taskId?: undefined; sessionId?: undefined; ask?: undefined; contact: { ref: string; space: string } };

export type FoldName = 'unread' | 'backlog';

export interface TaskBoardPage {
  /** The open item and the view it was opened in: it shows again only there. */
  open: { item: OpenItem; view: TaskView } | null;
  /** null for Unread: nobody picked, so it follows the Inbox (open only when it is empty). */
  folds: { unread: boolean | null; backlog: boolean };
  /**
   * The last pick of the Inbox (useTaskViewStore's picks) the board answered by opening its newest item. Kept here so
   * that coming back from a desk is no pick and keeps what was open; a reload starts at null, so it opens again.
   */
  inboxPick: number | null;
  /** The Done panel of Mine or Team is open (decision 7a67113b). */
  done: boolean;
  /** On a phone: the open task shows its chat full screen, not the task (mockup v4). A new open item starts at the task. */
  chat: boolean;
}

const INITIAL: TaskBoardPage = { open: null, folds: { unread: null, backlog: false }, inboxPick: null, done: false, chat: false };

let state: TaskBoardPage = INITIAL;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function update(next: TaskBoardPage): void {
  state = next;
  for (const listener of listeners) listener();
}

export function setOpenItem(item: OpenItem | null, view: TaskView): void {
  update({ ...state, open: item ? { item, view } : null, chat: false });
}

export function setOpenChat(on: boolean): void {
  if (state.chat !== on) update({ ...state, chat: on });
}

export function setFold(name: FoldName, open: boolean): void {
  update({ ...state, folds: { ...state.folds, [name]: open } });
}

export function setDonePanel(open: boolean): void {
  if (state.done !== open) update({ ...state, done: open });
}

export function setInboxPick(picks: number): void {
  update({ ...state, inboxPick: picks });
}

/** The open item if it belongs to this view. */
export const openItemIn = (page: TaskBoardPage, view: TaskView): OpenItem | null =>
  page.open && page.open.view === view ? page.open.item : null;

export function getTaskBoardPage(): TaskBoardPage {
  return state;
}

/** Back to a fresh visit; for tests. */
export function resetTaskBoardPage(): void {
  update(INITIAL);
}

export function useTaskBoardPage(): TaskBoardPage {
  return useSyncExternalStore(subscribe, () => state);
}
