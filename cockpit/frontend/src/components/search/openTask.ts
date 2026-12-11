// What ⌘K leaves on the desk: opening the search window from elsewhere (Search in the sidebar, the tasks card) and
// closing it when a desk is shown, starting a session on a task that has none, and the toast that stays after the window has closed. A start is navigation only:
// nothing is written to the brain, and Undo puts the desk back.
import { useSyncExternalStore } from 'react';

import { passDraft } from '@/components/task-board/MessageBox';
import type { MissionRef } from '@/lib/open-task';
import type { SearchFilter } from '@/lib/search-modal';
import { projectIdOfBrain } from '@/lib/project-lead';
import { archiveSession, stopSession } from '@/lib/session-actions';
import { type BoardTask, type StartOutcome, startTaskSession, taskName } from '@/lib/task-board';
import { durationMs } from '@/lib/time';
import type { ToastMessage } from '@/shared/view/ui/Toast';
import {
  activateDesk, activatePane, activateSpace, ensureActiveDesk, getActiveDeskId, getActivePaneId,
  getActiveSpaceId, removeDesk, getDesks,
} from '@/stores/usePaneStore';

/** The search window opens, narrowed as its detail's `filter` says. */
export const TASK_SEARCH_EVENT = 'cockpit:task-search';
const open = (filter: SearchFilter) => { window.dispatchEvent(new CustomEvent(TASK_SEARCH_EVENT, { detail: { filter } })); };
/** As ⌘K opens it. */
export function openSearchWindow(): void {
  open(null);
}
/** Narrowed to the tasks: all of them, or one mission's. */
export function openTaskSearch(mission: MissionRef | null = null): void {
  open(mission ? { kind: 'mission', ...mission } : { kind: 'tasks' });
}

/** Something else shows a session on a desk: the window must not stay over it. */
export const SEARCH_CLOSE_EVENT = 'cockpit:search-close';
export function closeSearchWindow(): void {
  window.dispatchEvent(new CustomEvent(SEARCH_CLOSE_EVENT));
}

let toast: ToastMessage | null = null;
const listeners = new Set<() => void>();
const say = (message: ToastMessage | null) => { toast = message; for (const l of listeners) l(); };
export function useOpenTaskToast(): [ToastMessage | null, (id: string) => void] {
  const message = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => toast);
  return [message, (id) => { if (toast?.id === id) say(null); }];
}

/** A passing word on the desk, such as why a task could not start. */
export function tellOnDesk(text: string): void {
  say({ id: crypto.randomUUID(), text, ms: durationMs('--duration-toast-undo') });
}

/** The desk's toast for a task's actions: with an action it stays until `until`, else as long as an Undo does. */
export function offerOnDesk(text: string, action?: ToastMessage['action'], until?: string): void {
  say({ id: crypto.randomUUID(), text, action, until, ms: durationMs(action ? '--duration-toast-undo' : '--duration-toast') });
}

/** Why a start did not happen, on the desk: the host's refusal, or that it may have started anyway. */
export function tellStartProblem(outcome: StartOutcome, title: string): void {
  if (outcome.kind === 'refused') tellOnDesk(outcome.message);
  if (outcome.kind === 'unknown') tellOnDesk(`The cockpit host did not answer. A session on ${title} may have started; check the task before starting it again.`);
}

/** Ending a session this start made (Undo): stopped first, since the host keeps a working session, then archived. */
async function endSession(sessionId: string): Promise<string | null> {
  return (await stopSession(sessionId)) ?? archiveSession(sessionId);
}

/** Tasks being started right now: a second click on one waits for the first instead of starting another session. */
const starting = new Set<string>();

/** Where the user is: the space, the desk shown and its focused pane. */
export interface DeskOrigin { paneId: string; deskId: string; spaceKey: string | null }
export const deskOrigin = (): DeskOrigin => ({ paneId: getActivePaneId(), deskId: getActiveDeskId(), spaceKey: getActiveSpaceId() });

/**
 * Start a session on a task that has none, on the desk shown; one is made when its space has none open. `origin`:
 * where Undo and a refused start go back to.
 */
export async function startOnDesk(task: BoardTask, origin: DeskOrigin): Promise<void> {
  const key = `${task.spaceId}:${task.id}`;
  if (starting.has(key)) return;
  const title = taskName(task);
  const back = () => {
    activateSpace(origin.spaceKey);
    if (getDesks().some((d) => d.id === origin.deskId)) activateDesk(origin.deskId);
    if (origin.paneId) activatePane(origin.paneId);
  };
  const existingDesks = new Set(getDesks().map((d) => d.id));
  // A space with no desk open gets one here, and a failed start takes it away again.
  const deskId = ensureActiveDesk().id;
  const dropDesk = () => { if (!existingDesks.has(deskId)) removeDesk(deskId); };

  // The host starts one with the task bound, in the chat. A failure starts nothing and puts the desk back.
  const prompt = `Work on task ${task.id} ("${title}") together with the user. Start by saying where it stands and what you would do next.`;
  const projectId = task.project ? projectIdOfBrain(task.project) : null;
  starting.add(key);
  try {
    const outcome = await startTaskSession(task, { ...(projectId ? { projectId } : {}), prompt, title, deskId });
    // The host may have queued the session: the desk stays for it, and nothing invites a second start.
    if (outcome.kind === 'unknown') { tellStartProblem(outcome, title); return; }
    if (outcome.kind === 'refused') {
      dropDesk();
      back();
      tellStartProblem(outcome, title);
      return;
    }
    const started = outcome.sessionId;
    const text = `Started a session on ${title}.`;
    // Without the session's id there is nothing Undo could end.
    if (!started) { tellOnDesk(text); return; }
    // What was written to the task before it had a session waits in the new chat, unsent.
    passDraft(task.id, started);
    offerOnDesk(text, {
      label: 'Undo',
      run: () => {
        void (async () => {
          const error = await endSession(started);
          if (error) { tellOnDesk(`${title} keeps running: ${error}`); return; }
          dropDesk();
          back();
        })();
      },
    });
  } finally {
    starting.delete(key);
  }
}
