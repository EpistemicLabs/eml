// The Tasks screen on tokens v2 (mockup v4): three views (Inbox · Now · Plan), picked in the top bar.
// A task opens over the view it was clicked in (Inbox: split next to the list). Glass only on the
// control layer; content on solid surfaces; colour only for Needs you and stopped.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ProjectActions } from '@/components/projects/useProjectActions';
import type { AllSession } from '@/components/sidebar/allSessions';
import { useAllSessions } from '@/components/sidebar/useAllSessions';
import type { ProjectsBySpace } from '@/hooks/useProjectsState';
import { projectIdOfBrain } from '@/lib/project-lead';
import { markSessionRead, restoreSessionRead } from '@/lib/session-actions';
import { addStep, agentName, approve, askKey, newOpId, type Board, type BoardTask, type InboxItem, type Keep, changeRecord, closeTask, closedAsTask, type ContinueHow, continueTask, endSchedule, followUpTask, gotIt, markDone, removeWake, repeats, rescheduleWake, setWake, reopenTask, type CommandAnswer, handOver, type HandOverInput, type HandOverMode, pauseSchedule, removeTime, resumeSchedule, reviewDone, runNow, type ScheduleAction, scheduleDone, snooze, takeTask, taskName, tell, type Telling, undo, useTaskBoard, when } from '@/lib/task-board';
import { durationMs } from '@/lib/time';
import { useTimeZone } from '@/lib/time-zone';
import { answerTime, readBefore, unreadAnswers, unreadFoldOpen } from '@/lib/unread-answers';
import { cn } from '@/lib/utils';
import { nextRuns, type WorkingRow, workingNow } from '@/lib/working-now';
import { Sheet } from '@/shared/view/ui/Sheet';
import { Toast, type ToastMessage } from '@/shared/view/ui/Toast';
import { addPaneToDesk, addWorkerPane, ensureDeskBySlug, getActiveDesk, getActiveSpaceId, removePane, useDesks } from '@/stores/usePaneStore';
import { paneSpaceKey, switchSpace, useSpaces } from '@/stores/useSpaceStore';
import { openItemIn, type OpenItem, setFold, setOpenItem, useTaskBoardPage } from '@/stores/useTaskBoardPageStore';
import { clearTaskPanelRequest, getTaskView, setTaskView, taskPanelRequestTask, useTaskPanelRequest, useTaskView, type TaskView } from '@/stores/useTaskViewStore';
import { useTurnStore } from '@/stores/useTurnStateStore';
import { useCompactLayout } from '@/hooks/useCompactLayout';
import { BUTTON, FOCUS, LABEL, PRIMARY } from '@/shared/view/ui';

import type { BarAction } from './ActionBar';
import { InboxView, type UnreadProps } from './InboxView';
import { HandOverDialog } from './HandOverDialog';
import { KeepDialog } from './KeepDialog';
import { NowBoard } from './NowBoard';
import { PlanView } from './PlanView';
import { SessionPanel } from './SessionPanel';
import { UnreadDot } from './parts';
import { WorkingFold, WorkingStrip } from './WorkingNow';
import { focusReply, TaskPanel, TASK_TITLE_ID } from './TaskPanel';

type View = TaskView;
const VIEWS: Array<[View, string]> = [['inbox', 'Inbox'], ['now', 'Now'], ['plan', 'Plan']];
/** Relative times ("asked 10:27", "in 3 days") are worked out again this often. */
const NOW_TICK_MS = 30_000;
/** How long after its undo window a follow-up's panel still opens on its own once the board has it. */
const FOLLOW_UP_WAIT_MS = 60_000;
/** How long Mark all read can be undone: as long as the host's commands (8 s). */
const UNREAD_UNDO_MS = 8_000;
/** Open something in the view that is shown now; it stays open when the board is left and shown again. */
const setOpen = (item: OpenItem | null) => setOpenItem(item, getTaskView());
/** How long an action's buttons wait for the board to show its effect: a board that does not answer never holds them. */
const SHOWN_WAIT_MS = 5_000;
const shownOrLate = (shown: Promise<unknown>) => Promise.race([shown, new Promise((r) => { window.setTimeout(r, SHOWN_WAIT_MS); })]);
/** The chat of a task just opened needs a moment before its input is there. */
const REPLY_FOCUS_MS = 100;
/** A row read here is hidden by its answer: a newer answer of the same session shows again. */
const readKey = (session: AllSession) => `${session.id}@${answerTime(session)}`;

/** What a view drawn in place of Now and Plan gets from the board (the new interface's Tasks page). */
export interface TaskBoardViewApi {
  board: Board;
  now: number;
  /** Opens the task's panel over the view, as a card on Now does. */
  openTask: (task: BoardTask) => void;
  /** The task that moved last: its card arrives with a short animation. */
  movedId: string | null;
  /** The open task's id, if one is open. */
  openId: string | null;
  /** The open task's panel (task and chat): the view lays it out; no sheet opens over it. Null while none is open. */
  panel: ReactNode | null;
  /** Closes the open task. */
  closeTask: () => void;
}

/** What the new interface's Inbox gets from the board: the view's api, the Inbox's items, Unread and Running, with today's handlers. */
export interface TaskBoardInboxApi extends TaskBoardViewApi {
  /** Opens an Inbox item as a click on a row does: its task, the session that asks, the cursor in a question's chat. */
  openItem: (item: InboxItem) => void;
  /** The ask the open task was opened from (its ask key), if any. */
  openAsk: string | null;
  /** The session the open task or a session on its own was opened on, if any. */
  openSessionId: string | null;
  unread: UnreadProps;
  /** Working now: this cockpit's working sessions and other members' runs. */
  working: WorkingRow[];
  openWorking: (row: WorkingRow) => void;
  /** The working row that is open, if any. */
  currentWorking: string | null;
  /** Running shown or hidden (the Inbox's Working now fold, kept across reloads). */
  runningOpen: boolean;
  onToggleRunning: () => void;
}

/**
 * `projects` and `projectActions`: Plan's project list and its actions (both live in AppContent, so the launcher's add-project works anywhere).
 * `renderView`: drawn instead of Now and Plan, edge to edge, and it lays out an open task's panel itself (no sheet, the panel in the new
 * look); the Inbox, the panel's content and the dialogs stay the board's. Without it nothing changes.
 * `renderInbox`: drawn instead of the Inbox, likewise edge to edge with the open panel in the new look. Without it nothing changes.
 */
export function TaskBoard({ projects, projectActions, renderView, renderInbox }: { projects?: ProjectsBySpace; projectActions?: ProjectActions; renderView?: (api: TaskBoardViewApi) => ReactNode; renderInbox?: (api: TaskBoardInboxApi) => ReactNode } = {}) {
  const { data: board, error, refetch } = useTaskBoard();
  const { sessions } = useAllSessions(true);
  const spaces = useSpaces();
  const desks = useDesks();
  // The view is picked in the top bar (TaskViewSwitch, G then I / N / P); on a phone in the board's own tabs.
  const { view, picks } = useTaskView();
  const compact = useCompactLayout();
  const page = useTaskBoardPage();
  // Every time on the board shows in the user's time zone: a change of it shows at once.
  useTimeZone();
  const open = openItemIn(page, view);
  const [dialog, setDialog] = useState<{ taskId: string; mode: HandOverMode } | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const { turns } = useTurnStore();
  // The Unread fold: a toggle by hand holds until a reload (the store); rows read here leave at once, before the list refetches.
  const unreadPicked = page.folds.unread;
  const [readHere, setReadHere] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), NOW_TICK_MS); return () => window.clearInterval(t); }, []);
  useEffect(() => { if (board) setNow(Date.now()); }, [board]);

  // Every pick of a view, the same one again too, closes an open task.
  const seenPicks = useRef(picks);
  useEffect(() => { if (picks !== seenPicks.current) { seenPicks.current = picks; setOpen(null); } }, [picks]);

  // A closed task older than the board's lists that someone asked for (the tasks card's Show done): the panel shows it.
  const [requested, setRequested] = useState<BoardTask | null>(null);
  // A closed task opens in the panel too (Reopen lives there); an open one wins while a reopen is in its undo window.
  const byId = useMemo(() => new Map([
    ...(requested ? [[requested.id, requested] as const] : []),
    ...(board?.closed ?? []).map((c) => [c.id, closedAsTask(c)] as const),
    ...(board?.tasks ?? []).map((t) => [t.id, t] as const),
  ]), [board, requested]);
  const task = open?.taskId ? byId.get(open.taskId) : undefined;
  // A session with no task on the board: it opens on its own where a task would.
  const sessionOnly = open && !task ? open.sessionId : undefined;
  const say = useCallback((text: string, action?: ToastMessage['action'], until?: string) => setToast({ id: crypto.randomUUID(), text, action, until, ms: durationMs('--duration-toast') }), []);

  const closePanel = useCallback(() => setOpen(null), []);
  // The cursor goes into a question's chat a moment after it opens, unless something else was opened by then.
  const replyFocus = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(replyFocus.current), []);
  const openTask = useCallback((t: BoardTask, sessionId?: string, ask?: string) => {
    window.clearTimeout(replyFocus.current);
    // The task's journal and chat load from its own space.
    const space = spaces.find((s) => s.id === t.spaceId);
    if (space && paneSpaceKey(space) !== getActiveSpaceId()) switchSpace(space);
    setOpen({ taskId: t.id, ...(sessionId ? { sessionId } : {}), ...(ask ? { ask } : {}) });
  }, [spaces]);

  // ⌘K or the tasks card asked for a task's panel: open it once the board has it.
  const panelRequest = useTaskPanelRequest();
  useEffect(() => {
    if (!panelRequest || !board) return;
    const extra = taskPanelRequestTask();
    const t = byId.get(panelRequest) ?? extra ?? undefined;
    clearTaskPanelRequest();
    if (t && t === extra) setRequested(extra);
    if (t) openTask(t);
  }, [panelRequest, board, byId, openTask]);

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

  // A follow-up started from a closed task's chat: its panel opens once the board has the new task.
  const [followUpOf, setFollowUpOf] = useState<{ taskId: string; spaceId: string; since: number; until: number } | null>(null);
  useEffect(() => {
    if (!followUpOf || !board) return;
    if (Date.now() > followUpOf.until) { setFollowUpOf(null); return; }
    const made = board.tasks.filter((t) => t.originId === followUpOf.taskId && t.spaceId === followUpOf.spaceId && Date.parse(t.updatedAt ?? '') >= followUpOf.since)
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))[0];
    if (made) { setFollowUpOf(null); openTask(made); }
  }, [board, followUpOf, openTask]);

  const continueFrom = useCallback(async (t: BoardTask, text: string, how: ContinueHow, restore: () => void) => {
    const answer = how === 'reopen' ? await continueTask(t, text) : await followUpTask(t, text);
    answered(answer, how === 'reopen'
      ? 'Reopened: its session gets your message once Undo is over.'
      : 'Follow-up started: a new task linked to this one opens once Undo is over.', restore);
    if (answer.ok && how === 'follow_up') {
      // Only tasks made after this send count: an older follow-up of the same task must not open instead.
      setFollowUpOf({ taskId: t.id, spaceId: t.spaceId, since: Date.parse(answer.undoUntil), until: Date.parse(answer.undoUntil) + FOLLOW_UP_WAIT_MS });
      window.setTimeout(() => { void refetch(); }, Math.max(0, Date.parse(answer.undoUntil) - Date.now()) + 1000);
    }
    return answer.ok;
  }, [answered, refetch]);

  const submitHandOver = useCallback(async (t: BoardTask, input: HandOverInput, desk: { id: string } | { name: string } | null) => {
    setDialog(null);
    const answer = await handOver(t, input);
    const name = agentName(input.delegate);
    if (!answer.ok || input.mode !== 'together') {
      answered(answer, input.mode === 'now' ? `Delegated to ${name} with checkpoint ${input.checkpoint}. You stay the owner.` : `Scheduled: ${name} starts then. The card is in Agent scheduled.`);
      return;
    }
    // Work on it now: the session opens in the chosen desk, with the brief the host answered with. Take over: the
    // task's own session opens there instead.
    const deskId = desk && 'id' in desk ? desk.id : ensureDeskBySlug(`task-${t.title}`, { name: desk?.name ?? taskName(t) });
    const space = spaces.find((s) => s.id === t.spaceId);
    if (answer.sessionId) {
      const own = sessions?.find((s) => s.id === answer.sessionId);
      const ownPane = addPaneToDesk(deskId, { sessionId: answer.sessionId, projectId: own?.__projectId ?? (t.project ? projectIdOfBrain(t.project) : null), paneView: 'chat' });
      answered(answer, `Taken over: its session is open in desk ${input.desk}.`, () => removePane(ownPane));
      return;
    }
    const paneId = t.project ? addWorkerPane({
      fromSessionId: null, projectId: projectIdOfBrain(t.project), title: taskName(t), deskId, taskId: t.id,
      prompt: [answer.brief, `Work on task ${t.id} ("${taskName(t)}") together with the user, who owns it. Start by saying where it stands and what you would do next. When the work is done, hand it over for review; close the task only when the user tells you to.`,
        // Reopened on the board: what closed with it comes back only on the owner's yes.
        t.reopenedWith?.length ? `The task was reopened. These closed with it and are not back yet: ${t.reopenedWith.map((i) => `${i.type} ${i.title ?? i.id} (${i.id})`).join('; ')}. Ask the user which still hold, and bring those back with eml_update status active.` : null,
      ].filter(Boolean).join('\n\n'),
      ...(space ? { spaceId: paneSpaceKey(space) } : {}),
    }) : null;
    answered(answer, `Opened in desk ${input.desk}.`, () => { if (paneId) removePane(paneId); });
  }, [answered, spaces, sessions]);

  // Parking puts the snooze on the task's wait in the brain, so it holds on every device and for every member.
  const park = useCallback(async (item: InboxItem, until: string) => {
    const said = until === 'open' ? 'Parked with no date: bring it back from the Inbox\'s Parked fold.' : until === 'now' ? 'Brought back.' : `Parked until ${when(until, Date.now())}.`;
    await answered(await snooze(item, until), said);
  }, [answered]);

  /** What acts at once and has no Undo: the answer said, a refusal in the host's words. True once done. */
  const atOnce = useCallback(async (answer: CommandAnswer, done: string, wait = true) => {
    const shown = refetch();
    say(answer.ok ? done : answer.message);
    if (wait) await shownOrLate(shown);
    return answer.ok;
  }, [refetch, say]);

  const tellAgent = useCallback(async (t: BoardTask, telling: Telling, opId: string) => {
    const agent = agentName(t.delegate ?? board?.spaces.find((s) => s.id === t.spaceId)?.agents[0]);
    const done = telling.how === 'decide' ? `${agent} is told to decide and goes on.` : telling.how === 'again' ? `${agent} tries again.` : `Sent: ${agent} starts with it.`;
    // A written message is free again as soon as the host has it: its box does not act on the ask shown.
    return atOnce(await tell(t, telling, opId), done, telling.how !== 'message');
  }, [atOnce, board?.spaces]);

  /** The panel's bar, on the viewer's own ask. After what takes a row out of the Inbox, the panel stays on the task. */
  const onBar = useCallback(async (t: BoardTask, action: BarAction, item: InboxItem | null) => {
    if (action.kind === 'start') setDialog({ taskId: t.id, mode: 'now' });
    else if (action.kind === 'approve') {
      const check = t.schedule?.at;
      await closing(t, (k) => approve(t, item?.waitId, k), repeats(t) ? 'Run approved. The task stays open.' : check ? `Approved. The check ${when(check, Date.now())} stays.` : 'Approved: closed as done.');
    } else if (action.kind === 'bring_back') {
      await park(item ?? { key: `task:${t.id}@`, kind: 'question', space: t.spaceId, title: t.title, text: '', since: '', taskId: t.id }, 'now');
    } else if (!item) return;
    else if (action.kind === 'later') await park(item, action.until);
    else if (action.kind === 'got_it') await atOnce(await gotIt(item), 'Got it: out of your Inbox, the task stays open.');
    else if (action.kind === 'done') {
      const by = item.checkBack?.by && item.checkBack.by !== board?.viewer ? item.checkBack.by : undefined;
      const agent = t.delegate ?? by;
      await atOnce(await markDone(item), item.sessionId || t.delegate ? `Done: ${agent ? agentName(agent) : 'the agent'} is told.` : 'Done: the reminder is off.');
    } else await tellAgent(t, { how: action.kind, waitId: item.waitId ?? '' }, newOpId());
  }, [closing, park, atOnce, tellAgent, board?.viewer]);

  const unreadSessions = useMemo(
    () => (board && sessions ? unreadAnswers(sessions, board, turns, now).filter((s) => !readHere.has(readKey(s))) : []),
    [board, sessions, turns, now, readHere],
  );

  /** Opening an unread answer reads it, and it opens as the Inbox opens its items: with its task, or on its own. */
  const openUnread = useCallback((session: AllSession) => {
    setReadHere((prev) => new Set(prev).add(readKey(session)));
    void markSessionRead(session.id);
    const t = session.taskId ? byId.get(session.taskId) : undefined;
    if (t?.sessionIds.includes(session.id)) { openTask(t, session.id); return; }
    const space = spaces.find((s) => s.id === session.spaceId);
    if (space && paneSpaceKey(space) !== getActiveSpaceId()) switchSpace(space);
    setOpen({ sessionId: session.id });
  }, [byId, openTask, spaces]);

  // Working now: this cockpit's working sessions (live turn state) and other members' runs from the board.
  const working = useMemo(() => (board ? workingNow(sessions ?? [], turns, board, spaces) : []), [board, sessions, turns, spaces]);
  const upcoming = useMemo(() => (board ? nextRuns(board) : []), [board]);

  /** A working row opens as an Inbox item does: with its task when the task lists the session, else the session on its own. */
  const openWorking = useCallback((row: WorkingRow) => {
    if (row.task && (!row.sessionId || row.task.sessionIds.includes(row.sessionId))) { openTask(row.task, row.sessionId ?? undefined); return; }
    const session = sessions?.find((s) => s.id === row.sessionId);
    if (!session) return;
    const space = spaces.find((s) => s.id === session.spaceId);
    if (space && paneSpaceKey(space) !== getActiveSpaceId()) switchSpace(space);
    setOpen({ sessionId: session.id });
  }, [openTask, sessions, spaces]);

  const markAllRead = useCallback(() => {
    const before = readBefore(unreadSessions);
    const keys = unreadSessions.map(readKey);
    setReadHere((prev) => new Set([...prev, ...keys]));
    void Promise.all(before.map((b) => markSessionRead(b.id)));
    say(`${before.length} marked read.`, {
      label: 'Undo',
      run: () => {
        setReadHere((prev) => { const next = new Set(prev); for (const k of keys) next.delete(k); return next; });
        void Promise.all(before.map((b) => restoreSessionRead(b.id, b))).then((errors) => {
          const error = errors.find(Boolean);
          say(error ?? 'Undone. They are unread again.');
        });
      },
    }, new Date(Date.now() + UNREAD_UNDO_MS).toISOString());
  }, [unreadSessions, say]);

  if (!board) {
    return (
      <div className="flex flex-1 items-center justify-center bg-background p-6 text-body text-muted-foreground">
        {error ? <span>{(error as Error).message} <button type="button" className={BUTTON} onClick={() => void refetch()}>Try again</button></span> : 'Loading the tasks…'}
      </div>
    );
  }

  const openItem = (item: InboxItem) => {
    const t = item.taskId ? byId.get(item.taskId) : undefined;
    if (!t) return;
    openTask(t, item.sessionId, askKey(item));
    // A question is answered in the chat, so the cursor is there. Not on a phone, where the keyboard would cover it.
    if (item.kind === 'question' && !item.until && !compact) replyFocus.current = window.setTimeout(focusReply, REPLY_FOCUS_MS);
  };
  const confirmKeep = async (kept: Keep) => {
    if (!keeping) return;
    setKeepQueue((q) => q.slice(1));
    await oneAtATime(keeping.task.id, async () => answered(await keeping.close(kept), keeping.done));
  };
  // A view drawn in place of Now and Plan, or of the Inbox, lays out the open task itself.
  const ownView = Boolean(renderView) && view !== 'inbox';
  const ownInbox = Boolean(renderInbox) && view === 'inbox';
  const v2 = ownView || ownInbox;
  const split = view === 'inbox' && !ownInbox && Boolean(task || sessionOnly);
  const unread: UnreadProps = {
    sessions: unreadSessions,
    spaces,
    open: unreadFoldOpen(unreadPicked, board.inbox.length),
    onToggle: () => setFold('unread', !unreadFoldOpen(unreadPicked, board.inbox.length)),
    onOpen: openUnread,
    onMarkAllRead: markAllRead,
  };
  const currentWorking = working.find((r) => (r.sessionId ? r.sessionId === (open?.sessionId ?? sessionOnly) : r.task?.id === task?.id))?.key ?? null;
  const workingFold = (
    <WorkingFold open={page.folds.working} onToggle={() => setFold('working', !page.folds.working)} rows={working} next={upcoming} now={now} current={split ? currentWorking : null} onOpen={openWorking} onOpenTask={(t) => openTask(t)} onShowNow={() => setTaskView('now')} />
  );
  const panel = task ? (
    <TaskPanel
      key={task.id}
      task={task}
      frame={v2 ? 'v2' : undefined}
      board={board}
      now={now}
      sessions={sessions ?? []}
      sessionsLoaded={sessions !== null && sessions !== undefined}
      spaces={spaces}
      sessionId={open?.sessionId}
      ask={open?.ask}
      onOpenTask={(t) => openTask(t)}
      onHandOver={(t, mode) => setDialog({ taskId: t.id, mode })}
      acting={acting.has(task.id)}
      openedAt={open}
      onBar={(t, action, item) => oneAtATime(t.id, () => onBar(t, action, item))}
      onTell={tellAgent}
      onTake={async (t) => { await atOnce(await takeTask(t), 'It is yours now.'); }}
      onAddStep={async (t, title, opId) => atOnce(await addStep(t, title, opId), `Step added: ${title}`, false)}
      desk={{
        nameOf: (id) => desks.find((d) => d.panes.some((p) => p.sessionId === id))?.name ?? null,
        open: (session) => {
          const desk = getActiveDesk();
          const pane = addPaneToDesk(desk.id, { sessionId: session.id, projectId: session.__projectId ?? null, paneView: 'chat' });
          say(`The chat is on desk ${desk.name} too.`, { label: 'Undo', run: () => removePane(pane) });
        },
        back: (id) => { for (const d of desks) for (const p of d.panes) if (p.sessionId === id) removePane(p.id); say('The chat is back next to the task.'); },
      }}
      onCloseDone={(t) => void oneAtATime(t.id, () => closeDone(t))}
      onEndSchedule={(t) => void oneAtATime(t.id, () => endTaskSchedule(t))}
      onSchedule={scheduleAct}
      onDrop={(t) => void oneAtATime(t.id, () => drop(t))}
      onReopen={async (t, reason) => answered(await reopenTask(t, reason), 'Reopened: active again, nothing started. Hand it over when an agent should go on.')}
      onContinue={continueFrom}
      onClose={closePanel}
    />
  ) : sessionOnly ? (
    <SessionPanel key={sessionOnly} session={sessions?.find((s) => s.id === sessionOnly)} board={board} spaces={spaces} onClose={closePanel} {...(v2 ? { frame: 'v2' as const } : {})} />
  ) : null;
  const dialogTask = dialog ? byId.get(dialog.taskId) : undefined;
  const spaceAgents = (t: BoardTask) => {
    const agents = board.spaces.find((s) => s.id === t.spaceId)?.agents ?? [];
    return t.delegate && agents.includes(t.delegate) ? [t.delegate, ...agents.filter((a) => a !== t.delegate)] : agents;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background">
      {ownInbox && renderInbox ? renderInbox({
        board, now, openTask: (t) => openTask(t), movedId: board.events[0]?.taskId ?? null, openId: task?.id ?? null, panel, closeTask: closePanel,
        openItem, openAsk: open?.ask ?? null, openSessionId: open?.sessionId ?? null, unread, working, openWorking, currentWorking,
        runningOpen: page.folds.working, onToggleRunning: () => setFold('working', !page.folds.working),
      }) : ownView && renderView ? renderView({ board, now, openTask: (t) => openTask(t), movedId: board.events[0]?.taskId ?? null, openId: task?.id ?? null, panel, closeTask: closePanel }) : (<>
      {/* An open task in the Inbox fills the height, with the same gap below as above; the list beside it scrolls on its own.
          Wide: the shell's gap on every side and between the columns, as around the sidebar and between desk panes. */}
      <div className={cn('flex w-full flex-col gap-4', compact ? 'px-4 pt-3' : 'px-(--gap-shell) pt-(--gap-shell)', split ? (compact ? 'min-h-0 flex-1 pb-3' : 'min-h-0 flex-1 pb-(--gap-shell)') : 'pb-10')}>
        {compact && <ControlBar board={board} unread={unreadSessions.length} view={open && !split ? null : view} onView={setTaskView} />}
        {split ? (
          <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-1 gap-4 lg:grid-cols-(--grid-inbox-split) lg:gap-(--gap-shell)">
            <div className="hidden min-h-0 min-w-0 overflow-y-auto lg:block">
              <InboxView board={board} now={now} compact currentTaskId={task?.id ?? null} unread={unread} working={workingFold} onOpen={openItem} onOpenTask={(t) => openTask(t)} />
            </div>
            <section aria-labelledby={TASK_TITLE_ID} className="flex min-h-(--size-split-panel-min) min-w-0 flex-col gap-2.5">
              {panel}
            </section>
          </div>
        ) : view === 'inbox' ? (
          <div className="flex min-w-0 flex-col gap-4">
            {/* Wide: the list's last fold. Narrow: a strip of cards above it, gone while nothing works. */}
            <div className="min-w-0 lg:hidden"><WorkingStrip rows={working} now={now} onOpen={openWorking} /></div>
            <InboxView board={board} now={now} compact={false} currentTaskId={null} unread={unread} working={workingFold} onOpen={openItem} onOpenTask={(t) => openTask(t)} />
          </div>
        ) : view === 'now' ? (
          <NowBoard board={board} now={now} onOpen={(t) => openTask(t)} movedId={board.events[0]?.taskId ?? null} />
        ) : (
          <PlanView board={board} now={now} onOpen={(t) => openTask(t)} onCloseTask={(t) => void drop(t)} onEndSchedule={(t) => void endTaskSchedule(t)} projects={projects} projectActions={projectActions} />
        )}
      </div>
      </>)}

      <Sheet open={Boolean(panel && !split && !v2)} onClose={closePanel} labelledBy={TASK_TITLE_ID}>{!split && !v2 && panel}</Sheet>

      {dialog && dialogTask && (
        <HandOverDialog
          task={dialogTask}
          mode={dialog.mode}
          agents={spaceAgents(dialogTask)}
          desks={desks.filter((d) => d.spaceId === (spaces.find((s) => s.id === dialogTask.spaceId) ? paneSpaceKey(spaces.find((s) => s.id === dialogTask.spaceId)!) : null)).map((d) => ({ id: d.id, name: d.name }))}
          now={now}
          onClose={() => setDialog(null)}
          onAnswerFirst={() => { setDialog(null); window.requestAnimationFrame(focusReply); }}
          onSubmit={(input, desk) => void submitHandOver(dialogTask, input, desk)}
        />
      )}
      {keeping && <KeepDialog key={keeping.task.id} task={keeping.task} onClose={() => setKeepQueue((q) => q.slice(1))} onConfirm={(kept) => void confirmKeep(kept)} />}
      <Toast message={toast} onDone={(id) => setToast((t) => (t?.id === id ? null : t))} />
    </div>
  );
}

/** On a phone the top bar is not there: the board switches its views itself. */
function ControlBar({ board, unread, view, onView }: { board: Board; unread: number; view: View | null; onView: (v: View) => void }) {
  return (
    <header className="glass sticky top-2 z-(--z-sticky) flex flex-wrap items-center gap-x-5 gap-y-2.5 rounded-2xl py-2 pl-4 pr-2.5 max-lg:static">
      <span className="text-title font-bold tracking-title">Tasks</span>
      <div role="tablist" aria-label="Views" className="inline-flex gap-0.5 rounded-xl bg-foreground/8 p-1">
        {VIEWS.map(([v, label]) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => onView(v)}
            className={cn('flex min-h-(--target-comfortable) items-center gap-2 rounded-lg px-3 text-heading font-medium text-muted-foreground aria-selected:bg-card aria-selected:text-foreground aria-selected:shadow-raised', FOCUS)}>
            {label}
            {v === 'inbox' && board.counts.inbox > 0 && <span title={`${board.counts.inbox} waiting for you: questions, results to review, agents that stopped`} className="rounded-full bg-muted-foreground/12 px-1.5 text-caption tabular-nums text-foreground">{board.counts.inbox}</span>}
            {v === 'inbox' && unread > 0 && <UnreadDot count={unread} />}
          </button>
        ))}
      </div>
    </header>
  );
}
