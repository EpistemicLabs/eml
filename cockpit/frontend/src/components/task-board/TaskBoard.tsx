// The task board: the Inbox, and the Tasks page's tabs Mine · Team · Routines (decision bc4bd937), picked in the
// sidebar and the page header. A task opened from a tab opens as a window on a wide screen: the tab's list, the
// task and its chat side by side (decision 5b787b23); on a phone it slides in over the tab. The Inbox opens it
// next to its list: the Inbox is always the window list · task · chat on a wide screen, and a pick of it opens its
// newest item (decision redesign-slice-3-inplace-build-choices). Colour only for what waits on the viewer and what is stuck.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { AllSession } from '@/components/sidebar/allSessions';
import { useAllSessions } from '@/components/sidebar/useAllSessions';
import { projectIdOfBrain } from '@/lib/project-lead';
import { markSessionRead, restoreSessionRead } from '@/lib/session-actions';
import { addStep, agentName, ownAgent, acceptReview, askKey, newOpId, resolveFilter, type Board, type BoardTask, type InboxItem, type Keep, changeRecord, closeTask, closedAsTask, type ContinueHow, continueTask, endSchedule, followUpTask, gotIt, markDone, removeWake, repeats, rescheduleWake, setWake, reopenTask, type CommandAnswer, handOver, type HandOverInput, type HandOverMode, PARK_WAIT_ID, parkTask, pauseSchedule, removeTime, removeWait, resumeSchedule, reviewDone, reviewOutcome, runNow, type ScheduleAction, scheduleDone, snooze, takeTask, taskName, tell, type Telling, undo, useTaskBoard, when, BOARD_KEY } from '@/lib/task-board';
import { durationMs } from '@/lib/time';
import { useTimeZone } from '@/lib/time-zone';
import { answerTime, readBefore, unreadAnswers, unreadFoldOpen } from '@/lib/unread-answers';
import { cn } from '@/lib/utils';
import { nextRuns, type WorkingRow, workingNow } from '@/lib/working-now';
import { Sheet } from '@/shared/view/ui/Sheet';
import { Toast, type ToastMessage } from '@/shared/view/ui/Toast';
import { addPaneToDesk, addWorkerPane, ensureActiveDesk, ensureDeskBySlug, getActiveSpaceId, removePane, showSpace, useDesks } from '@/stores/usePaneStore';
import { paneSpaceKey, useSpaces } from '@/stores/useSpaceStore';
import { getTaskBoardPage, openItemIn, type OpenItem, setDonePanel, setFold, setInboxPick, setOpenItem, useTaskBoardPage } from '@/stores/useTaskBoardPageStore';
import { setTaskFilter, useTaskFilter } from '@/stores/useTaskFilterStore';
import { clearTaskPanelRequest, getTaskView, setTaskView, taskPanelRequestTask, useTaskPanelRequest, useTaskView, type TaskView } from '@/stores/useTaskViewStore';
import { useTurnStore } from '@/stores/useTurnStateStore';
import { useCompactLayout, useSideBySide } from '@/hooks/useCompactLayout';
import { BUTTON, FOCUS, PhoneLayer } from '@/shared/view/ui';

import type { BarAction } from './ActionBar';
import { firstOpenable, InboxView, inboxRows, isCurrent, seenKey, type UnreadProps } from './InboxView';
import { keepInboxSeen, markInboxSeen, useInboxSeen } from '@/stores/useInboxSeenStore';
import { HandOverDialog } from './HandOverDialog';
import { KeepDialog } from './KeepDialog';
import { DonePanel, NowBoard, TaskWindowList } from './NowBoard';
import { RoutinesView } from './RoutinesView';
import { SessionPanel } from './SessionPanel';
import { ContactPanel } from './ContactPanel';
import { TaskColumnSkeleton } from './TaskColumnSkeleton';
import { TASKS_TABS, TasksFilters } from './TasksPageHeader';
import { UnreadDot } from './parts';
import { focusReply, showReply, TaskPanel, TASK_TITLE_ID } from './TaskPanel';

type View = TaskView;
const VIEWS: Array<[View, string]> = [['inbox', 'Inbox'], ...TASKS_TABS];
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

export function TaskBoard() {
  const { data: board, error, refetch } = useTaskBoard();
  const client = useQueryClient();
  const { sessions } = useAllSessions(true);
  const spaces = useSpaces();
  const desks = useDesks();
  // The view is picked in the sidebar and the page header (G then I / N / P); on a phone in the board's own tabs.
  const { view, picks } = useTaskView();
  const compact = useCompactLayout();
  // The Inbox opens an item by itself only where the list and the task fit side by side.
  const sideBySide = useSideBySide();
  const rawFilter = useTaskFilter();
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

  // Every pick of a Tasks tab, the same one again too, closes an open task. The Inbox answers its picks below.
  const seenPicks = useRef(picks);
  // The Done panel closes on every pick too.
  useEffect(() => { if (picks !== seenPicks.current) { seenPicks.current = picks; setDonePanel(false); if (getTaskView() !== 'inbox') setOpen(null); } }, [picks]);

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
  // An open task in a Tasks tab on a wide screen is a window with no page header; Escape closes it, as the slide-over did.
  const windowOpen = view !== 'inbox' && !compact && Boolean(open);
  useEffect(() => {
    if (!windowOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (e.key !== 'Escape' || e.defaultPrevented || target?.closest('input, textarea, select, [contenteditable="true"], .xterm, [role="dialog"], [role="menu"]')) return;
      closePanel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [windowOpen, closePanel]);
  // A task opened in the window takes the focus on its title, as the slide-over did: the keyboard starts in it.
  const openTaskId = open?.taskId;
  useEffect(() => {
    if (!windowOpen || !openTaskId) return;
    const frame = window.requestAnimationFrame(() => document.getElementById(TASK_TITLE_ID)?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [windowOpen, openTaskId]);
  // The cursor goes into a question's chat a moment after it opens, unless something else was opened by then.
  const replyFocus = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(replyFocus.current), []);
  const openTask = useCallback((t: BoardTask, sessionId?: string, ask?: string) => {
    window.clearTimeout(replyFocus.current);
    // The task's journal and chat load from its own space. A space with no desk gets none from this: only its data shows.
    const space = spaces.find((s) => s.id === t.spaceId);
    if (space && paneSpaceKey(space) !== getActiveSpaceId()) showSpace(paneSpaceKey(space));
    setOpen({ taskId: t.id, ...(sessionId ? { sessionId } : {}), ...(ask ? { ask } : {}) });
  }, [spaces]);

  /** An Inbox item opens its task on the item's session and ask; a new contact opens on its own, with no task. */
  const openItem = useCallback((item: InboxItem, focus = true) => {
    if (item.contact) {
      setOpen({ contact: { ref: item.contact.ref, space: item.space } });
      return;
    }
    const t = item.taskId ? byId.get(item.taskId) : undefined;
    if (!t) return;
    openTask(t, item.sessionId, askKey(item));
    // A question is answered in the chat, so a click puts the cursor there; opening by itself does not (shortcuts
    // would type into it). Not on a phone, where the keyboard would cover it.
    if (focus && item.kind === 'question' && !item.until && !compact) replyFocus.current = window.setTimeout(focusReply, REPLY_FOCUS_MS);
  }, [byId, openTask, compact]);

  // The Inbox's list: the items of the space picked in the filter shared with Tasks, newest first.
  const inboxSpace = board ? resolveFilter(rawFilter, board.spaces).spaceId : null;
  const rows = useMemo(() => (board ? inboxRows(board.inbox, inboxSpace) : []), [board, inboxSpace]);
  const panelRequest = useTaskPanelRequest();
  // A pick of the Inbox (sidebar, ⌘., G then I, ⌘K) opens the newest item of the list, or leaves the middle empty
  // when there is none; coming back from a desk is no pick and keeps what was open. Picking another space opens its
  // newest item, unless the open one is in it. Where list and task don't fit side by side, nothing opens by itself.
  const seenSpace = useRef(rawFilter.spaceId);
  useEffect(() => {
    if (view !== 'inbox' || !board) return;
    const picked = getTaskBoardPage().inboxPick !== picks;
    const spaceMoved = rawFilter.spaceId !== seenSpace.current;
    seenSpace.current = rawFilter.spaceId;
    if (!picked && !spaceMoved) return;
    if (picked) setInboxPick(picks);
    // A task asked for with ⌘K opens instead.
    if (panelRequest) return;
    if (compact || !sideBySide) { if (picked) setOpen(null); return; }
    const first = firstOpenable(rows, (id) => byId.has(id));
    if (!picked) {
      const current = openItemIn(getTaskBoardPage(), 'inbox');
      if ((current?.taskId && rows.some((r) => r.taskId === current.taskId)) || (current?.contact && rows.some((r) => isCurrent(r, null, null, current.contact ?? null))) || !first) return;
    }
    if (first) openItem(first, false);
    else setOpen(null);
  }, [view, board, picks, rawFilter.spaceId, rows, byId, openItem, compact, sideBySide, panelRequest]);

  // What was open in the Inbox, by a click or by itself, is seen: its stripe goes. Items that left are forgotten.
  const seen = useInboxSeen();
  const openAsk = open?.ask ?? null;
  const openContact = open?.contact ?? null;
  useEffect(() => {
    if (view !== 'inbox' || (!openTaskId && !openContact)) return;
    const shown = rows.filter((r) => isCurrent(r, openTaskId ?? null, openAsk, openContact));
    if (shown.length) markInboxSeen(shown.map(seenKey));
  }, [view, rows, openTaskId, openAsk, openContact]);
  useEffect(() => {
    if (board) keepInboxSeen(new Set([...board.inbox, ...board.snoozed].map(seenKey)));
  }, [board]);

  // ⌘K or the tasks card asked for a task's panel: open it once the board has it.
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
    const said = until === 'open' ? 'Parked with no date: find it under Tasks › Parked.' : until === 'now' ? 'Brought back.' : `Parked until ${when(until, Date.now())}.`;
    await answered(await snooze(item, until), said);
  }, [answered]);

  // Parking the whole task: every wait on it, so it shows under Parked whatever it waits on; its owner's call.
  const parkWhole = useCallback(async (t: BoardTask, until: string) => {
    const said = until === 'open' ? 'Parked with no date: find it under Tasks › Parked.' : until === 'now' ? 'Brought back.' : `Parked until ${when(until, Date.now())}.`;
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
    const agent = agentName(t.delegate ?? ownAgent(board?.spaces.find((s) => s.id === t.spaceId)));
    const done = telling.how === 'decide' ? `${agent} is told to decide and goes on.` : telling.how === 'again' ? `${agent} tries again.` : `Sent: ${agent} starts with it.`;
    // A written message is free again as soon as the host has it: its box does not act on the ask shown.
    return atOnce(await tell(t, telling, opId), done, telling.how !== 'message');
  }, [atOnce, board?.spaces]);

  /** The panel's bar, on the viewer's own ask. After what takes a row out of the Inbox, the panel stays on the task. */
  const onBar = useCallback(async (t: BoardTask, action: BarAction, item: InboxItem | null) => {
    if (action.kind === 'start') setDialog({ taskId: t.id, mode: 'now' });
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
      const agent = t.delegate ?? by;
      await atOnce(await markDone(item), item.sessionId || t.delegate ? `Done: ${agent ? agentName(agent) : 'the agent'} is told.` : 'Done: the reminder is off.');
    } else await tellAgent(t, { how: action.kind, waitId: item.waitId ?? '' }, newOpId());
  }, [closing, park, parkWhole, atOnce, tellAgent, board?.viewer]);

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
    if (space && paneSpaceKey(space) !== getActiveSpaceId()) showSpace(paneSpaceKey(space));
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
    if (space && paneSpaceKey(space) !== getActiveSpaceId()) showSpace(paneSpaceKey(space));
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

  // The first load: the task column's skeleton, which says so when it takes long; its Try again drops the hanging
  // request, as a refetch alone joins it. An error says what went wrong.
  if (!board) {
    return error ? (
      <div className="flex flex-1 items-center justify-center bg-background p-6 text-body text-muted-foreground">
        <span>{(error as Error).message} <button type="button" className={BUTTON} onClick={() => void refetch()}>Try again</button></span>
      </div>
    ) : (
      <div className="flex min-h-0 flex-1 bg-card">
        <div className="flex min-h-0 w-full flex-col lg:max-w-task-pane lg:border-r lg:border-border"><TaskColumnSkeleton onRetry={() => void client.cancelQueries({ queryKey: BOARD_KEY }).then(() => refetch())} /></div>
      </div>
    );
  }

  const confirmKeep = async (kept: Keep) => {
    if (!keeping) return;
    setKeepQueue((q) => q.slice(1));
    await oneAtATime(keeping.task.id, async () => answered(await keeping.close(kept), keeping.done));
  };
  const unread: UnreadProps = {
    sessions: unreadSessions,
    open: unreadFoldOpen(unreadPicked, board.inbox.length),
    onToggle: () => setFold('unread', !unreadFoldOpen(unreadPicked, board.inbox.length)),
    onOpen: openUnread,
    onMarkAllRead: markAllRead,
  };
  const currentWorking = working.find((r) => (r.sessionId ? r.sessionId === (open?.sessionId ?? sessionOnly) : r.task?.id === task?.id))?.key ?? null;
  const deskActions = {
    nameOf: (id: string) => desks.find((d) => d.panes.some((p) => p.sessionId === id))?.name ?? null,
    open: (session: AllSession) => {
      // The desk shown; one is made when its space has none open.
      const desk = ensureActiveDesk();
      const pane = addPaneToDesk(desk.id, { sessionId: session.id, projectId: session.__projectId ?? null, paneView: 'chat' });
      say(`The chat is on desk ${desk.name} too.`, { label: 'Undo', run: () => removePane(pane) });
    },
    back: (id: string) => { for (const d of desks) for (const p of d.panes) if (p.sessionId === id) removePane(p.id); say('The chat is back next to the task.'); },
  };
  const panel = task ? (
    <TaskPanel
      key={task.id}
      task={task}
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
      onPark={(t, until) => void oneAtATime(t.id, () => parkWhole(t, until))}
      onRemoveWait={(t, waitId) => void oneAtATime(t.id, async () => { await atOnce(await removeWait(t, waitId), 'The wait is removed.'); })}
      onAddStep={async (t, title, opId) => atOnce(await addStep(t, title, opId), `Step added: ${title}`, false)}
      desk={deskActions}
      onCloseDone={(t) => void oneAtATime(t.id, () => closeDone(t))}
      onEndSchedule={(t) => void oneAtATime(t.id, () => endTaskSchedule(t))}
      onSchedule={scheduleAct}
      onDrop={(t) => void oneAtATime(t.id, () => drop(t))}
      onReopen={async (t, reason) => answered(await reopenTask(t, reason), 'Reopened: active again, nothing started. Hand it over when an agent should go on.')}
      onContinue={continueFrom}
      onClose={closePanel}
      phone={compact && view === 'inbox'}
    />
  ) : sessionOnly ? (
    <SessionPanel key={sessionOnly} session={sessions?.find((s) => s.id === sessionOnly)} board={board} spaces={spaces} desk={deskActions} onClose={closePanel} phone={compact && view === 'inbox'} />
  ) : openContact ? (
    <ContactPanel key={`${openContact.space}/${openContact.ref}`} contactRef={openContact.ref} spaceId={openContact.space} board={board} now={now} phone={compact && view === 'inbox'} onClose={closePanel}
      onDone={(text) => { say(text); closePanel(); void refetch(); }} />
  ) : null;
  const dialogTask = dialog ? byId.get(dialog.taskId) : undefined;
  const spaceAgents = (t: BoardTask) => {
    const agents = board.spaces.find((s) => s.id === t.spaceId)?.agents ?? [];
    return t.delegate && agents.includes(t.delegate) ? [t.delegate, ...agents.filter((a) => a !== t.delegate)] : agents;
  };

  const dialogs = (
    <>
      {dialog && dialogTask && (
        <HandOverDialog
          task={dialogTask}
          mode={dialog.mode}
          agents={spaceAgents(dialogTask)}
          own={ownAgent(board?.spaces.find((s) => s.id === dialogTask.spaceId))}
          desks={desks.filter((d) => d.spaceId === (spaces.find((s) => s.id === dialogTask.spaceId) ? paneSpaceKey(spaces.find((s) => s.id === dialogTask.spaceId)!) : null)).map((d) => ({ id: d.id, name: d.name }))}
          now={now}
          onClose={() => setDialog(null)}
          onAnswerFirst={() => { setDialog(null); if (compact && view === 'inbox') showReply(); else window.requestAnimationFrame(focusReply); }}
          onSubmit={(input, desk) => void submitHandOver(dialogTask, input, desk)}
        />
      )}
      {keeping && <KeepDialog key={keeping.task.id} task={keeping.task} onClose={() => setKeepQueue((q) => q.slice(1))} onConfirm={(kept) => void confirmKeep(kept)} />}
      <Toast message={toast} onDone={(id) => setToast((t) => (t?.id === id ? null : t))} />
    </>
  );

  if (view !== 'inbox') {
    const tabView = view === 'routines'
      ? <RoutinesView board={board} now={now} onOpen={(t) => openTask(t)} />
      : <NowBoard board={board} now={now} tab={view} compact={compact} onOpen={(t) => openTask(t)} movedId={board.events[0]?.taskId ?? null} />;
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        {compact ? (
          // A phone: the board's own tabs, the filters wrapping under them, board only; a task slides in over it.
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <div className="flex flex-col gap-3 px-4 pt-3 pb-10">
              <ControlBar board={board} unread={unreadSessions.length} view={open ? null : view} onView={setTaskView} />
              <TasksFilters tab={view} compact />
              {tabView}
            </div>
          </div>
        ) : windowOpen ? (
          <div className="flex min-h-0 flex-1">
            <TaskWindowList board={board} now={now} tab={view} current={task} onOpen={(t) => openTask(t)} onBack={closePanel} />
            <section aria-labelledby={TASK_TITLE_ID} className="flex min-h-0 min-w-0 flex-1 flex-col">{panel}</section>
          </div>
        ) : tabView}
        <Sheet open={compact && Boolean(panel)} onClose={closePanel} labelledBy={TASK_TITLE_ID}>{compact && panel}</Sheet>
        <DonePanel board={board} now={now} tab={view} onOpen={(t) => openTask(t)} />
        {dialogs}
      </div>
    );
  }

  const list = (
    <InboxView
      board={board}
      rows={rows}
      spaceId={inboxSpace}
      onSpace={(spaceId) => setTaskFilter({ spaceId })}
      now={now}
      compact={compact}
      openTaskId={task?.id ?? null}
      openAsk={open?.ask ?? null}
      openContact={openContact}
      openSessionId={panel ? (open?.sessionId ?? null) : null}
      seen={seen}
      unread={unread}
      running={{ rows: working, current: panel ? currentWorking : null, onOpen: openWorking }}
      next={{ tasks: upcoming, current: panel && !currentWorking ? (task?.id ?? null) : null, onOpen: (t) => openTask(t) }}
      onOpen={(item) => openItem(item)}
      onAllSchedules={() => setTaskView('routines')}
    />
  );
  // The Inbox is the window list · task · chat, flat like the Tasks window; × leaves the middle empty. On a phone
  // (mockup v4) the list fills the screen and a tapped item opens over it full screen, "‹ Inbox" back to the list,
  // which stays mounted under it so it keeps its scroll. The sidebar's drawer switches the views.
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      {compact ? (
        <div className="relative flex min-h-0 flex-1">
          <PhoneLayer shown={!panel}>{list}</PhoneLayer>
          {panel && <PhoneLayer shown>{panel}</PhoneLayer>}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {list}
          {panel
            ? <section aria-labelledby={TASK_TITLE_ID} className="flex min-h-0 min-w-0 flex-1 flex-col">{panel}</section>
            : <div role="region" aria-label="Nothing open" className="min-w-0 flex-1 bg-card" />}
        </div>
      )}
      {dialogs}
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
            {v === 'inbox' && board.counts.inbox > 0 && <span title={`${board.counts.inbox} waiting for you: questions, results to review, agents that stopped, new contacts`} className="rounded-full bg-muted-foreground/12 px-1.5 text-caption tabular-nums text-foreground">{board.counts.inbox}</span>}
            {v === 'inbox' && unread > 0 && <UnreadDot count={unread} />}
          </button>
        ))}
      </div>
    </header>
  );
}
