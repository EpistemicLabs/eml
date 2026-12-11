// What the buttons of a task panel do (TaskPanel), wherever it is shown: the task board and the search window call the
// same handlers, with their own toast, board and reply box. An answer shows as a toast with Undo while the host offers
// it, one action at a time on a task, and a close that has something tied to it asks first (KeepDialog).
import { type ComponentProps, useCallback, useEffect, useRef, useState } from 'react';

import type { AllSession } from '@/components/sidebar/allSessions';
import { openNewTask } from '@/lib/new-task';
import { projectIdOfBrain } from '@/lib/project-lead';
import { agentName, ownAgent, acceptReview, newOpId, type Board, type BoardTask, type InboxItem, type Keep, changeRecord, closeTask, type ContinueHow, continueTask, endSchedule, gotIt, markDone, removeWake, repeats, rescheduleWake, setWake, reopenTask, type CommandAnswer, type ModeStart, PARK_WAIT_ID, parkTask, pauseSchedule, removeTime, removeWait, resumeSchedule, reviewDone, reviewOutcome, runNow, type ScheduleAction, scheduleDone, snooze, takeTask, taskName, tell, type Telling, undo, when } from '@/lib/task-board';
import type { ToastMessage } from '@/shared/view/ui/Toast';
import { addPaneToDesk, type DeskState, ensureActiveDesk, getActiveSpaceId, removePane, showSpace } from '@/stores/usePaneStore';
import { paneSpaceKey, type SpaceInfo } from '@/stores/useSpaceStore';

import type { BarAction } from './ActionBar';
import { KeepDialog } from './KeepDialog';
import type { TaskPanel } from './TaskPanel';

/** A toast: what happened, with an action (Undo) offered until an instant. */
export type Say = (text: string, action?: ToastMessage['action'], until?: string) => void;

/** The chat of a task just opened needs a moment before its input is there: the reply focus waits this long. */
export const REPLY_FOCUS_MS = 100;
/** Relative times ("asked 10:27", "in 3 days") are worked out again this often. */
const NOW_TICK_MS = 30_000;
/** How long an action's buttons wait for the board to show its effect: a board that does not answer never holds them. */
const SHOWN_WAIT_MS = 5_000;
const shownOrLate = (shown: Promise<unknown>) => Promise.race([shown, new Promise((r) => { window.setTimeout(r, SHOWN_WAIT_MS); })]);

/** The time the board's relative times are said against: on every tick while `shown`, and with every new board. */
export function useBoardNow(board: Board | undefined, shown = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!shown) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => window.clearInterval(t);
  }, [shown]);
  useEffect(() => { if (board) setNow(Date.now()); }, [board]);
  return now;
}

/** The task's journal and chat load from its own space. A space with no desk gets none from this: only its data shows. */
export function showTaskSpace(task: Pick<BoardTask, 'spaceId'>, spaces: SpaceInfo[]): void {
  const space = spaces.find((s) => s.id === task.spaceId);
  if (space && paneSpaceKey(space) !== getActiveSpaceId()) showSpace(paneSpaceKey(space));
}

/** Where a session is open on a desk, and how to move it there and back. */
export function deskActions(desks: DeskState[], say: Say, afterOpen?: () => void) {
  return {
    nameOf: (id: string) => desks.find((d) => d.panes.some((p) => p.sessionId === id))?.name ?? null,
    open: (session: AllSession) => {
      // The desk shown; one is made when its space has none open.
      const desk = ensureActiveDesk();
      const pane = addPaneToDesk(desk.id, { sessionId: session.id, projectId: session.__projectId ?? null, paneView: 'chat' });
      say(`The chat is on desk ${desk.name} too.`, { label: 'Undo', run: () => removePane(pane) });
      afterOpen?.();
    },
    back: (id: string) => { for (const d of desks) for (const p of d.panes) if (p.sessionId === id) removePane(p.id); say('The chat is back next to the task.'); },
  };
}

/** Every action of a TaskPanel; what it shows, and where its desk tool leads, stays with the caller. */
export type TaskPanelActions = Pick<ComponentProps<typeof TaskPanel>,
  'onSwitchMode' | 'onBar' | 'onTell' | 'onTake' | 'onPark' | 'onRemoveWait' | 'onAddStep' | 'onCloseDone' | 'onSchedule' | 'onDrop' | 'onReopen' | 'onContinue'>;

export function useTaskPanelActions({ board, refetch, say, reply, phone }: {
  board: Board | undefined;
  refetch: () => Promise<unknown>;
  say: Say;
  /** The cursor into the panel's reply box; `show` first brings up the chat screen on a phone. */
  reply: { focus: () => void; show: () => void };
  /** The panel shows as two phone screens: the task, and its chat over it. */
  phone: boolean;
}) {
  /** Show a command's answer: an Undo toast until its deadline, or why it was refused. */
  const answered = useCallback(async (answer: CommandAnswer, done: string, afterUndo?: () => void) => {
    // Resolves once the board shows the effect: until then a second click would act on what was there before.
    const shown = refetch();
    if (!answer.ok) { say(answer.message); await shownOrLate(shown); return; }
    const carried = answer.carriedQuestion ? ' The open question went with it.' : '';
    say(`${done}${carried}`, {
      label: 'Undo',
      run: () => {
        void undo(answer.opId).then((u) => {
          void refetch();
          if (!u.ok) { say(u.message); return; }
          afterUndo?.();
          say('Undone. The task is back as it was.');
        });
      },
    }, answer.undoUntil);
    await shownOrLate(shown);
  }, [refetch, say]);

  // A close that is asked first which decisions and notes tied to the task stay valid.
  // Several tasks can be closing: their sheets come one after the other, the first one first.
  const [keepQueue, setKeepQueue] = useState<Array<{ task: BoardTask; close: (kept: Keep) => Promise<CommandAnswer>; done: string }>>([]);
  // The sheet holds its task: one that leaves the board meanwhile still gets its answer and holds up no other.
  const keeping = keepQueue[0] ?? null;
  const actingNow = useRef(new Set<string>());
  const [acting, setActing] = useState<ReadonlySet<string>>(() => new Set());
  /** One action at a time on a task, from the click until the board shows it. */
  const oneAtATime = useCallback(async (taskId: string, work: () => Promise<unknown>) => {
    if (actingNow.current.has(taskId)) return;
    const show = () => setActing(new Set(actingNow.current));
    actingNow.current.add(taskId);
    show();
    try { await work(); } finally { actingNow.current.delete(taskId); show(); }
  }, []);
  /** A close: the host refuses one with something tied to the task, and then the sheet asks and closes with the answer. */
  const closing = useCallback(async (t: BoardTask, close: (kept?: Keep) => Promise<CommandAnswer>, done: string) => {
    const answer = await close();
    if (!answer.ok && answer.code === 'bound_items') { setKeepQueue((q) => [...q, { task: t, close, done }]); return; }
    await answered(answer, done);
  }, [answered]);
  const endTaskSchedule = useCallback((t: BoardTask) => closing(t, (k) => endSchedule(t, k), 'Schedule ended, task closed.'), [closing]);
  const closeDone = useCallback((t: BoardTask) => (repeats(t) ? endTaskSchedule(t) : closing(t, (k) => reviewDone(t, k), 'Closed as done.')), [closing, endTaskSchedule]);
  const drop = useCallback((t: BoardTask) => closing(t, (k) => closeTask(t, { ...k, ...(repeats(t) ? { endSchedule: true } : {}) }), 'Closed: not needed.'), [closing]);

  /**
   * The schedule's controls and the settings this cockpit keeps for the task: they apply at once and cannot be undone,
   * so the answer is said without Undo, a refusal in the host's words.
   */
  const scheduleAct = useCallback(async (t: BoardTask, action: ScheduleAction) => {
    const answer = action.kind === 'pause' ? await pauseSchedule(t)
      : action.kind === 'resume' ? await resumeSchedule(t)
        : action.kind === 'run_now' ? await runNow(t)
          : action.kind === 'remove_time' ? await removeTime(t, action.cron)
            : action.kind === 'remove_wake' ? await removeWake(t)
              : action.kind === 'set_wake' ? await setWake(t, action.at)
              : action.kind === 'reschedule_wake' ? await rescheduleWake(t, action.at)
                : await changeRecord(t, action.change);
    void refetch();
    say(answer.ok ? scheduleDone(t, action) : answer.message);
    return answer.ok;
  }, [refetch, say]);

  // Start, Autonomous… and add time open the New task window on the task (lib/new-task.ts); it switches the mode itself.
  const startTask = useCallback((t: BoardTask, mode: ModeStart) => {
    openNewTask({ existing: {
      taskId: t.id, spaceId: t.spaceId, task: t,
      ...(mode === 'schedule' ? { mode: 'alone', when: 'schedule' } : mode === 'with_you' ? { mode: 'with_me' } : { mode: 'alone' }),
      onAnswerFirst: () => { if (phone) reply.show(); else window.requestAnimationFrame(reply.focus); },
    } });
  }, [phone, reply]);

  // Reopen sends the message to the task's session. A follow-up opens the New task window: spun off from this task,
  // the message its text.
  const continueFrom = useCallback(async (t: BoardTask, text: string, how: ContinueHow, restore: () => void) => {
    if (how === 'follow_up') {
      openNewTask({ text, spaceId: t.spaceId, ...(t.project ? { projectId: projectIdOfBrain(t.project) } : {}), partOf: { taskId: t.id, name: taskName(t), relation: 'spun', fixed: true } });
      return true;
    }
    const answer = await continueTask(t, text);
    answered(answer, 'Reopened: its session gets your message once Undo is over.', restore);
    return answer.ok;
  }, [answered]);

  // Parking puts the snooze on the task's wait in the brain, so it holds on every device and for every member.
  const park = useCallback(async (item: InboxItem, until: string) => {
    const said = until === 'open' ? 'Parked with no date: find it under Tasks › Parked.' : until === 'now' ? 'Resumed.' : `Parked until ${when(until, Date.now())}.`;
    await answered(await snooze(item, until), said);
  }, [answered]);

  // Parking the whole task: every wait on it, so it shows under Parked whatever it waits on; its owner's call.
  const parkWhole = useCallback(async (t: BoardTask, until: string) => {
    const said = until === 'open' ? 'Parked with no date: find it under Tasks › Parked.' : until === 'now' ? 'Resumed.' : `Parked until ${when(until, Date.now())}.`;
    await answered(await parkTask(t, until), said);
  }, [answered]);

  /** What acts at once and has no Undo: the answer said, a refusal in the host's words. True once done. */
  const atOnce = useCallback(async (answer: CommandAnswer, done: string, wait = true) => {
    const shown = refetch();
    say(answer.ok ? done : answer.message);
    if (wait) await shownOrLate(shown);
    return answer.ok;
  }, [refetch, say]);

  const tellAgent = useCallback(async (t: BoardTask, telling: Telling, opId: string) => {
    const agent = agentName(t.agent ?? ownAgent(board?.spaces.find((s) => s.id === t.spaceId)));
    const done = telling.how === 'decide' ? `${agent} is told to decide and goes on.` : telling.how === 'again' ? `${agent} tries again.` : `Sent: ${agent} starts with it.`;
    // A written message is free again as soon as the host has it: its box does not act on the ask shown.
    return atOnce(await tell(t, telling, opId), done, telling.how !== 'message');
  }, [atOnce, board?.spaces]);

  /** The panel's bar, on the viewer's own ask. After what takes a row out of the Inbox, the panel stays on the task. */
  const onBar = useCallback(async (t: BoardTask, action: BarAction, item: InboxItem | null) => {
    if (action.kind === 'start') startTask(t, 'autonomous');
    // New channel addresses: the OK the Schedule section used to give.
    else if (action.kind === 'allow') await scheduleAct(t, { kind: 'record', change: { kind: 'approve' } });
    else if (action.kind === 'accept_review') {
      const outcome = reviewOutcome(t);
      const done = outcome === 'run' ? 'Run approved. The task stays open.' : outcome === 'check' ? `Approved. The check ${when(t.schedule?.at, Date.now())} stays.` : 'Closed as done.';
      await closing(t, (k) => acceptReview(t, item?.waitId, k), done);
    } else if (action.kind === 'bring_back') {
      // A task its owner parked as a whole (no ask of theirs, or the step parking added) comes back as a whole; a parked ask by itself.
      if (t.turn === 'parked' && t.owner === board?.viewer && (!item || item.waitId === PARK_WAIT_ID)) await parkWhole(t, 'now');
      else await park(item ?? { key: `task:${t.id}@`, kind: 'question', space: t.spaceId, title: t.title, text: '', since: '', taskId: t.id }, 'now');
    } else if (!item) {
      if (action.kind === 'later') await parkWhole(t, action.until);
    }
    else if (action.kind === 'later') await park(item, action.until);
    else if (action.kind === 'got_it') await atOnce(await gotIt(item), 'Got it: out of your Inbox, the task stays open.');
    else if (action.kind === 'done') {
      const by = item.checkBack?.by && item.checkBack.by !== board?.viewer ? item.checkBack.by : undefined;
      const agent = (t.mode === 'autonomous' ? t.agent : undefined) ?? by;
      await atOnce(await markDone(item), item.sessionId || t.mode === 'autonomous' ? `Done: ${agent ? agentName(agent) : 'the agent'} is told.` : 'Done: the reminder is off.');
    } else await tellAgent(t, { how: action.kind, waitId: item.waitId ?? '' }, newOpId());
  }, [startTask, closing, park, parkWhole, atOnce, tellAgent, scheduleAct, board?.viewer]);

  const confirmKeep = async (kept: Keep) => {
    if (!keeping) return;
    setKeepQueue((q) => q.slice(1));
    await oneAtATime(keeping.task.id, async () => answered(await keeping.close(kept), keeping.done));
  };

  const panelProps: TaskPanelActions = {
    onSwitchMode: startTask,
    onBar: (t, action, item) => oneAtATime(t.id, () => onBar(t, action, item)),
    onTell: tellAgent,
    onTake: async (t) => { await atOnce(await takeTask(t), 'It is yours now.'); },
    onPark: (t, until) => void oneAtATime(t.id, () => parkWhole(t, until)),
    onRemoveWait: (t, waitId) => void oneAtATime(t.id, async () => { await atOnce(await removeWait(t, waitId), 'The wait is removed.'); }),
    onAddStep: (t) => openNewTask({ mode: 'only', spaceId: t.spaceId, ...(t.project ? { projectId: projectIdOfBrain(t.project) } : {}), partOf: { taskId: t.id, name: taskName(t), relation: 'sub', fixed: true } }),
    onCloseDone: (t) => void oneAtATime(t.id, () => closeDone(t)),
    onSchedule: scheduleAct,
    onDrop: (t) => void oneAtATime(t.id, () => drop(t)),
    onReopen: async (t, reason) => answered(await reopenTask(t, reason), 'Reopened: active again, nothing started. Start it, or switch it to autonomous, when its agent should go on.'),
    onContinue: continueFrom,
  };
  const keepDialog = keeping
    ? <KeepDialog key={keeping.task.id} task={keeping.task} onClose={() => setKeepQueue((q) => q.slice(1))} onConfirm={(kept) => void confirmKeep(kept)} />
    : null;

  return { panelProps, acting, startTask, keepDialog };
}
