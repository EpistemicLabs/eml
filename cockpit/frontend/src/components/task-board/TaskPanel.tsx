// A task opened from the board: the task on the left, its session's chat on the right, two flat columns with a
// one-row header each (decision 5b787b23): the task's mission (no parent) and its ⋯ menu; the chat's partner,
// session switcher, Open on desk and ×. The task column (change list 207bf82e): the full title, Owner · Agent · Mode,
// one activity box (ActivityBox: what is asked with the few buttons the task calls for, panelBar decides; else what
// happened, now and next), the task tree, and the folds (TaskFolds). The mode is changed at its chip in the Owner ·
// Agent · Mode row; the chat header has none (decision 381698a1). The ⋯ menu has what concerns the task as a whole
// (decision 4e85c9b7): Park ▸, Remove wait, Close as done, Not needed. Answering, asking for changes and going on are
// writing in the chat; without a session the message box starts one. When the task comes back is said and changed in
// Details' Schedule block (ScheduleSection, decision f06cea3c), the owner by Take it. A closed task keeps its chat: writing there reopens it or starts a follow-up, and
// Reopen still reopens without a message. On a phone (mockup v4) the task and its chat are two full screens: the task with "‹" back to where it came from (Inbox, Search) and a Chat bar at its bottom, the chat (PhoneChat, as on a desk) with "‹" back.
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Check, ChevronDown, Flag, SquarePlay } from 'lucide-react';

import { CloseTool, DeskTool } from '@/components/ui/pane-tools';
import { SessionChat } from '@/components/ui/session-chat';
import { ChatBar, PhoneChat } from '@/components/chat/PhoneChat';
import type { AllSession } from '@/components/sidebar/allSessions';
import { sessionDisplayName } from '@/components/sidebar/utils';
import { useEngramPanel } from '@/lib/engram-panel';
import { projectNameOf } from '@/lib/open-task';
import { useEngram } from '@/lib/queries';
import { autonomyLabel } from '@/lib/autonomy';
import { agentName, askKey, ownAgent, type Board, type BoardTask, earlierRunLine, messageHint, ownItem, panelBar, SESSION_ORDER, sessionState, CLOSED_STATUSES, closedAsTask, type ContinueHow, continueMode, type ModeStart, hasOpenSteps, modeWords, type InboxItem, type Telling, repeats, type ScheduleAction, readable, reviewOutcome, snoozeLabel, snoozeTimes, taskName, useBound, when, parkedUntil } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { commandsNote } from '@/lib/working-now';
import { answerLine, answerTime } from '@/lib/unread-answers';
import { AgentTile, FIELD, FOCUS, LABEL, LINK, Menu, type MenuItem, PHONE_ICON, PhoneBack, PhoneHeader, PhoneLayer, PhoneScreen, PRIMARY } from '@/shared/view/ui';
import { setOpenChat, useTaskBoardPage } from '@/stores/useTaskBoardPageStore';
import { paneSpaceKey, type SpaceInfo } from '@/stores/useSpaceStore';
import { markSeen, useTurnStore } from '@/stores/useTurnStateStore';

import { ActivityBox } from './ActivityBox';
import type { BarAction } from './ActionBar';
import { ModeChip } from './ModeChip';
import { ContinueComposer } from './ContinueComposer';
import { MessageBox, passDraft } from './MessageBox';
import { PickTime } from './PickTime';
import { ScheduleSection } from './ScheduleSection';
import { TaskRelated } from './TaskRelated';
import { TaskFolds } from './TaskFolds';

export const TASK_TITLE_ID = 'task-board-title';
/** The surface id the board's chat goes by (scroll and draft are kept per surface). */
export const TASK_BOARD_PANE_ID = 'tasks';
export const CHAT_ID = 'task-board-chat';

/** The panel's two columns on a wide screen, and the one-row header each has; the search window draws its own in them. */
export const PANEL_COLUMNS = 'grid min-h-0 flex-1 grid-cols-1 bg-card lg:grid-cols-(--grid-task)';
export const PANEL_HEADER = 'flex h-11 shrink-0 items-center gap-2 border-b border-border pl-4 pr-2';

/** Where a panel is shown. Two panels can be on screen at once, so each has its own ids, chat surface and phone state. */
export interface TaskSurface {
  titleId: string;
  chatId: string;
  /** The surface id its chat goes by (scroll and draft are kept per surface). */
  paneId: string;
  /** Where "‹" on the phone's task screen leads. */
  backLabel: string;
  /** On a phone: the chat screen is in front of the task. */
  chatOpen: boolean;
  setChatOpen: (on: boolean) => void;
}

/**
 * Looking at a session here is looking at it, as on its desk: its finished turn counts as seen.
 * Opening it counts at once; a turn that finishes while it is shown only with the window in front.
 */
export function useSeenWhileShown(sessionId: string | null): void {
  const since = useTurnStore().turns[sessionId ?? '']?.since;
  useEffect(() => { if (sessionId) markSeen([sessionId]); }, [sessionId]);
  useEffect(() => {
    if (!sessionId) return;
    const run = () => { if (document.visibilityState === 'visible' && document.hasFocus()) markSeen([sessionId]); };
    run();
    window.addEventListener('focus', run);
    document.addEventListener('visibilitychange', run);
    return () => { window.removeEventListener('focus', run); document.removeEventListener('visibilitychange', run); };
  }, [sessionId, since]);
}

/** Put the cursor in that chat's composer: answering is typing to the session. */
export function focusReply(chat: RefObject<HTMLElement | null>): void {
  chat.current?.querySelector('textarea')?.focus();
}

/**
 * On a phone the chat is a screen of its own over the task: show it, then put the cursor in its reply box. It is mounted
 * already, so both happen in the same tap and iOS raises the keyboard.
 */
export function showReply(chat: RefObject<HTMLElement | null>, setChatOpen: (on: boolean) => void): void {
  flushSync(() => setChatOpen(true));
  focusReply(chat);
}

export function TaskPanel({ task, board, now, sessions, sessionsLoaded = true, spaces, sessionId, ask: openedAsk, openedAt, acting = false, phone = false, onClose, onOpenTask, onSwitchMode, onBar, onTell, onTake, onRemoveWait, onPark, onAddStep, desk, onCloseDone, onDrop, onSchedule, onReopen, onContinue, surface, chatRef: chat }: {
  task: BoardTask;
  board: Board;
  now: number;
  sessions: AllSession[];
  /** The list of sessions is there: before that, a task's session may only not be known yet. */
  sessionsLoaded?: boolean;
  spaces: SpaceInfo[];
  /** Open on this session (the Inbox item that asked), not the newest. */
  sessionId?: string;
  /** What was opened, a new one with every click. */
  openedAt?: unknown;
  /** An action on it is under way: nothing else is clickable until the board shows its effect. */
  acting?: boolean;
  /** A phone: the task and its chat are two full screens (mockup v4), not two columns. */
  phone?: boolean;
  /** The Inbox row it was opened from (its wait's id). */
  ask?: string;
  /** Closes the task: the × in the chat's toolbar, as on a desk pane. */
  onClose: () => void;
  onOpenTask: (task: BoardTask) => void;
  /** Open the New task window on it to switch its mode: Autonomous… (now or at a time) or with you. */
  onSwitchMode: (task: BoardTask, mode: ModeStart) => void;
  /** The bar's buttons, on the viewer's own ask (none on a task that asks nothing). */
  onBar: (task: BoardTask, action: BarAction, item: InboxItem | null) => Promise<void>;
  /** Its owner takes a wait on someone outside off the task. */
  onRemoveWait?: (task: BoardTask, waitId: string) => void;
  /** Its owner parks the whole task until an instant or 'open', or brings it back ('now'). */
  onPark?: (task: BoardTask, until: string) => void;
  /** Write on a task without a session: one starts with the text. True once it is on its way. */
  onTell: (task: BoardTask, telling: Telling, opId: string) => Promise<boolean>;
  /** Become the owner of a task nobody owns. */
  onTake: (task: BoardTask) => void;
  /** Add a planned step. True once it is there. */
  /** + Add step in the task tree: the New task window, a step of this task. */
  onAddStep?: (task: BoardTask) => void;
  /**
   * Where a session is open on a desk, and how to move it there and back. With `start`, an open task without a session
   * offers to start one on a desk.
   */
  desk: { nameOf: (sessionId: string) => string | null; open: (session: AllSession) => void; back: (sessionId: string) => void; start?: (task: BoardTask) => void };
  /** Close an open task as done; on a task with repeating times, end them with it. */
  onCloseDone: (task: BoardTask) => void;
  /** Close an open task as not needed (dropped). */
  onDrop: (task: BoardTask) => void;
  /** The schedule's controls and this cockpit's settings for the task: each applies at once, without Undo. True once done. */
  onSchedule?: (task: BoardTask, action: ScheduleAction) => Promise<boolean>;
  /** Reopen a closed task (owner only), with an optional reason for its journal. */
  onReopen: (task: BoardTask, reason: string) => void;
  /** Writing in a closed task's chat: reopen it with the message, or start a follow-up. False: the text stays in the input. */
  onContinue: (task: BoardTask, text: string, how: ContinueHow, restore: () => void) => Promise<boolean>;
  /** Left out: the task board's own. */
  surface?: TaskSurface;
  /** The chat column, for putting the cursor in its reply box (focusReply). */
  chatRef: RefObject<HTMLElement | null>;
}) {
  const [reason, setReason] = useState('');
  // ⋯ › Park › Pick a date…: the date and time fields under the Owner · Agent · Mode row.
  const [parkPicking, setParkPicking] = useState(false);
  const taskMenuButton = useRef<HTMLButtonElement>(null);
  const boardChatOpen = useTaskBoardPage().chat;
  const { titleId, chatId, paneId, backLabel, chatOpen, setChatOpen } = surface
    ?? { titleId: TASK_TITLE_ID, chatId: CHAT_ID, paneId: TASK_BOARD_PANE_ID, backLabel: 'Inbox', chatOpen: boardChatOpen, setChatOpen: setOpenChat };
  const { hrefFor, go } = useEngramPanel();
  const spaceKey = (id: string) => { const space = spaces.find((s) => s.id === id); return space ? paneSpaceKey(space) : null; };
  const engram = useEngram(task.id);
  const runOf = (id: string) => task.runs?.find((r) => r.id === id);
  const stateOf = (id: string) => sessionState(task, id, Boolean(sessions.find((s) => s.id === id)?.archivedAt), runOf(id));
  // By what needs the viewer: a question or a review first, then a silent one, working, idle, done; newest within.
  const own = sessions.filter((s) => task.sessionIds.includes(s.id))
    .sort((a, b) => SESSION_ORDER[stateOf(a.id)] - SESSION_ORDER[stateOf(b.id)] || String(b.lastActivity ?? '').localeCompare(String(a.lastActivity ?? '')));
  const remote = (task.runs ?? []).filter((r) => !r.here && !task.sessionIds.includes(r.id));
  const ask = ownItem(task, board, { ask: openedAsk, sessionId });
  // From the first render on: what a first render shows counts as seen, and gets the text written before.
  const [pick, setPick] = useState<string | null>(sessionId ?? ask?.item.sessionId ?? null);
  const earlier = task.earlierRuns ?? [];
  // An earlier session of this cockpit opens its chat again; it is put away, so it is not among the open ones.
  const current = own.find((s) => s.id === pick) ?? sessions.find((s) => s.id === pick && earlier.some((r) => r.id === s.id)) ?? own[0];
  useSeenWhileShown(current?.id ?? null);
  const project = board.projects.find((p) => p.spaceId === task.spaceId && p.id === task.project);
  const closed = CLOSED_STATUSES.has(task.status);
  // Its session's turn is over while a command it started runs: one line beside the real state.
  const commandNote = commandsNote(task, now);
  // A task closed in the Done window comes from the board's tasks; when and why it can't reopen are in its closed entry.
  const closedEntry = closed ? board.closed?.find((c) => c.id === task.id && c.spaceId === task.spaceId) : undefined;
  const blocked = task.blocked ?? closedEntry?.blocked;
  // A replaced task goes on in the task that replaced it: its sessions moved there (host application/follow-replacement.ts).
  const replacedById = task.replacedBy ?? closedEntry?.replacedBy;
  const replacement = replacedById ? board.tasks.find((t) => t.id === replacedById && t.spaceId === task.spaceId) ?? board.closed?.find((c) => c.id === replacedById && c.spaceId === task.spaceId) : undefined;
  const openReplacement = replacement && 'turn' in replacement ? replacement : undefined;
  const replacementLink = replacement && (
    <button type="button" className={cn('underline underline-offset-2', FOCUS)} onClick={() => onOpenTask('turn' in replacement ? replacement : closedAsTask(replacement))}>{taskName(replacement)}</button>
  );
  const goOn = closed && !task.pending && !openReplacement ? continueMode({ owner: task.owner, closedAt: task.closedAt ?? closedEntry?.closedAt ?? null, blocked }, board.viewer, now) : null;
  const composer = openReplacement ? (
    <p className="m-0 shrink-0 border-t border-border p-3 text-ui text-muted-foreground">
      Replaced by {replacementLink}: write there, its sessions go on in it.
    </p>
  ) : goOn && <ContinueComposer mode={goOn} onSend={(text, how, restore) => onContinue(task, text, how, restore)} />;
  // It has repeating times: the task closes only by ending them. A wake-up alone ends with the task.
  const scheduled = repeats(task);
  const bound = useBound(task, !closed && !scheduled && !task.schedule?.at && ask?.item.kind === 'review');
  // The session to speak to is another member's: the one that asked, or the only ones there are. A reminder of the viewer's own has none.
  const elsewhere = ask?.item.sessionId ? remote.some((r) => r.id === ask.item.sessionId) : ask?.item.kind !== 'do' && own.length === 0 && remote.length > 0;
  const others = board.inbox.filter((i) => i.taskId === task.id && i.space === task.spaceId && i.kind !== 'stalled' && (!ask || askKey(i) !== askKey(ask.item))).length;
  const taskSpace = board.spaces.find((s) => s.id === task.spaceId);
  const spaceAgents = taskSpace?.agents ?? [];
  const ownSpaceAgent = ownAgent(taskSpace);
  const bar = closed ? null : panelBar(task, ask, board.viewer, now, { bound: bound.data?.length ?? 0, others, elsewhere, spaceAgent: ownSpaceAgent });
  // What the box says is about the ask only where the ask's own session is the one shown.
  const hint = messageHint(task, !ask?.item.sessionId || !current || ask.item.sessionId === current.id ? ask : null, ownSpaceAgent);
  // A step below it saved something after it asked: what the answer is about may have changed.
  const news = ask?.item.news;
  const openStep = (id: string) => {
    const open = board.tasks.find((t) => t.id === id && t.spaceId === task.spaceId);
    const done = open ? undefined : board.closed?.find((t) => t.id === id && t.spaceId === task.spaceId);
    if (open) onOpenTask(open);
    else if (done) onOpenTask(closedAsTask(done));
    else go(id);
  };
  // The shown ask became another one (the first was answered elsewhere): its session is shown, unless someone is writing in
  // the chat; then the line says where the answer belongs.
  const shownAsk = ask ? askKey(ask.item) : null;
  const askSession = ask?.item.sessionId;
  // What was opened, also the same row again, shows its session, else the one that asks: the answer goes to it.
  useEffect(() => { setPick(sessionId ?? askSession ?? null); }, [sessionId, openedAt]); // the ask may change later: the effect below
  const lastShown = useRef({ ask: shownAsk, openedAt });
  useEffect(() => {
    const before = lastShown.current;
    lastShown.current = { ask: shownAsk, openedAt };
    // What was just opened says itself which session it shows.
    if (before.openedAt !== openedAt || before.ask === shownAsk) return;
    if (askSession && !chat.current?.contains(document.activeElement)) setPick(askSession);
  }, [shownAsk, askSession, openedAt, chat]);
  // The question's session is gone (archived, deleted, or its record lost) while the question is still open: answering
  // starts a new one. Only once the list of sessions is there, else it may only not be known yet.
  const sessionEnded = !closed && sessionsLoaded && ask?.item.kind === 'question' && Boolean(askSession)
    && !own.some((s) => s.id === askSession) && !remote.some((r) => r.id === askSession);
  const otherChat = Boolean(askSession && current && askSession !== current.id && own.some((s) => s.id === askSession));
  // An earlier session is only looked at: the text stays for a new one.
  const openNow = own.some((s) => s.id === current?.id) ? current!.id : null;
  // A chat that is on screen already does not read a draft again: one looked at as an earlier session keeps its own.
  const viewed = useRef<string | null>(null);
  if (current && !openNow) viewed.current = current.id;
  else if (viewed.current !== current?.id) viewed.current = null;
  // What was written before there was a session goes into its chat, as long as that holds no text of its own.
  useMemo(() => { if (openNow && !closed && viewed.current !== openNow) passDraft(task.id, openNow); }, [openNow, closed, task.id]);
  const onDesk = current ? desk.nameOf(current.id) : null;
  const held = hasOpenSteps(task);
  // What the host would refuse at the click is not offered to click: open steps, and ending someone else's routine.
  const cannotClose = held || (scheduled && Boolean(task.owner) && task.owner !== board.viewer);
  // The ⋯ menu holds what concerns the task as a whole (decision 4e85c9b7): Park ▸ and Remove wait, then Close as done and
  // Not needed. Park parks the whole task: its owner's, only while it asks the viewer nothing (the box parks an ask), and
  // not while parked (Resume is the box's) or while its agent works on it. Close as done is left out where the box's own
  // main button closes the task. The mode and its settings are the mode chip's.
  const canPark = Boolean(onPark) && task.owner === board.viewer && !ask && task.turn !== 'parked' && task.turn !== 'agent_working';
  const boxCloses = bar?.main === 'accept_review' && reviewOutcome(task) === 'close';
  const times = snoozeTimes(now);
  const waits = onRemoveWait && task.owner === board.viewer ? task.outsideWaits ?? [] : [];
  const menu: MenuItem[] = closed ? [] : [
    ...(canPark ? [{ label: 'Park', items: [
      { label: snoozeLabel('tomorrow', times.tomorrow), disabled: acting, onSelect: () => onPark!(task, times.tomorrow) },
      { label: snoozeLabel('monday', times.monday), disabled: acting, onSelect: () => onPark!(task, times.monday) },
      { label: 'Pick a date…', disabled: acting, onSelect: () => setParkPicking(true) },
      { label: 'No date', disabled: acting, onSelect: () => onPark!(task, 'open') },
    ] }] : []),
    // A wait on someone outside that no longer holds (an old blocker, say): its owner takes it off.
    ...waits.map((w) => ({ label: `Remove wait: ${w.why?.trim() || w.who}`, disabled: acting, onSelect: () => onRemoveWait!(task, w.id) })),
    ...(boxCloses ? [] : [{ label: 'Close as done', disabled: cannotClose || acting, onSelect: () => onCloseDone(task) }]),
    { label: 'Not needed', disabled: cannotClose || acting, onSelect: () => onDrop(task), destructive: true },
  ];
  // The first of Close as done / Not needed is set apart from Park and Remove wait above it.
  const firstClosing = menu.findIndex((i) => i.label === 'Close as done' || i.label === 'Not needed');
  if (firstClosing > 0) menu[firstClosing] = { ...menu[firstClosing], divider: true };
  const menuNote = held ? 'It has open sub-tasks: close or move them first.' : cannotClose ? `Its routine is ${task.owner}'s to end.` : null;


  // A closed task: Reopen, or why it can't be reopened here. How it ended is the activity box's now line.
  const parent = task.parentId ? board.tasks.find((t) => t.id === task.parentId) ?? board.closed?.find((c) => c.id === task.parentId) : undefined;
  const mine = !task.owner || task.owner === board.viewer;
  const reopen = closed && (
    <div aria-label="Closed" className="flex flex-col gap-2">
      {blocked === 'superseded' ? (
        <span className="text-ui text-muted-foreground">{replacementLink ? <>Replaced by {replacementLink}: go on there.</> : 'Another task replaced it: go on there.'}</span>
      ) : blocked === 'parent_closed' ? (
        <span className="text-ui text-muted-foreground">
          Its parent{parent ? <> <button type="button" className={cn('underline underline-offset-2', FOCUS)} onClick={() => onOpenTask('turn' in parent ? parent : closedAsTask(parent))}>{taskName(parent)}</button></> : null} is closed: reopen the parent first.
        </span>
      ) : !mine ? (
        <span className="text-ui text-muted-foreground">Only its owner ({task.owner}) can reopen it.</span>
      ) : (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); onReopen(task, reason); setReason(''); }}>
          <input type="text" aria-label="Why reopen (optional)" placeholder="Why reopen? (optional)" value={reason} maxLength={500}
            onChange={(e) => setReason(e.target.value)} className={cn(FIELD, 'min-w-0 flex-1 basis-48')} />
          <button type="submit" className={PRIMARY}>Reopen</button>
        </form>
      )}
      {!blocked && mine && (
        <span className="text-caption text-muted-foreground">It comes back as active with its owner{task.agent ? `, agent ${agentName(task.agent)}` : ''}{task.checkpoint ? ` and autonomy level "${autonomyLabel(task.checkpoint)}"` : ''}. No agent starts; you can undo for 8 s.</span>
      )}
    </div>
  );
  const broughtBack = !closed && task.reopenedWith && task.reopenedWith.length > 0 && (
    <div aria-label="Closed with it" className="rounded-xl border border-border px-3 py-2.5 text-body">
      <div className={cn(LABEL, 'mb-1')}>Closed with it, not back yet</div>
      <ul className="m-0 list-none p-0 text-ui">
        {task.reopenedWith.map((i) => <li key={i.id}>{i.type} · {i.title ? readable(i.title) : i.id}</li>)}
      </ul>
      <div className="mt-1 text-caption text-muted-foreground">Say in the chat which of them still hold, and the agent brings those back.</div>
    </div>
  );

  // The chat's header: who the viewer talks to, how the task runs, which session is shown.
  const partner = (current ? runOf(current.id)?.agent : null) ?? task.agent ?? ownSpaceAgent;
  // The tile pulses while the shown session's agent works: its live turn, else what the board knows of its run.
  const liveTurn = useTurnStore().turns[current?.id ?? '']?.state;
  const partnerWorks = current ? liveTurn === 'working' || (liveTurn === undefined && stateOf(current.id) === 'working') : false;
  const sessionLabel = (id: string) => `${agentName(task.runs?.find((r) => r.id === id)?.agent ?? task.agent)} · ${stateOf(id)}`;
  const earlierShown = current && !own.some((s) => s.id === current.id) ? earlier.find((r) => r.id === current.id) : undefined;
  const sessionItems: MenuItem[] = [
    ...own.map((s) => ({ label: sessionLabel(s.id), icon: s.id === current?.id ? Check : undefined, onSelect: () => setPick(s.id) })),
    // Another member's session: seen here, opened only on that member's cockpit.
    ...remote.map((r) => ({ label: `${agentName(r.agent ?? task.agent)} · ${sessionState(task, r.id, false, r)} · ${agentName(r.member)}'s cockpit`, disabled: true, onSelect: () => {} })),
    ...earlier.map((r) => {
      const opens = r.here && sessions.some((s) => s.id === r.id);
      return { label: `${earlierRunLine(r, now)}${r.here ? '' : ` · on ${agentName(r.member)}'s cockpit`}`, icon: current?.id === r.id ? Check : undefined, disabled: !opens,
        onSelect: () => setPick(current?.id === r.id ? null : r.id) };
    }),
  ];
  const switcher = own.length > 1 || remote.length > 0 || earlier.length > 0;
  const shownSession = current ? (earlierShown ? `earlier · ${when(earlierShown.startedAt, now)}` : sessionLabel(current.id)) : remote.length > 0 ? 'on another cockpit' : 'no session';
  // The task's header: its mission only, also for a step (Dominik 2026-12-03); the parent is in Related.
  const mission = projectNameOf(board, task) || task.spaceName;
  const missionNav = (
    <nav aria-label="Mission" className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden whitespace-nowrap text-ui text-muted-foreground">
      <Flag aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{mission}</span>
    </nav>
  );
  const taskMenu = menu.length > 0 && (
    <Menu label="More task actions" items={menu} buttonRef={taskMenuButton} className={cn(phone && PHONE_ICON)}
      footer={menuNote ? <p className="px-2 pt-1 pb-1.5 text-caption text-muted-foreground">{menuNote}</p> : undefined} />
  );
  // On a phone the question's one filled button opens the chat with the cursor in its reply box.
  const answerInChat = phone && !elsewhere ? () => showReply(chat, setChatOpen) : undefined;
  const taskBody = (
    <>
      <h2 id={titleId} tabIndex={-1} data-autofocus className={cn('m-0 text-title font-semibold tracking-title text-balance break-words', FOCUS)}>{taskName(task)}</h2>
      <div aria-label="Owner, agent and mode" className="-mt-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-ui text-muted-foreground">
        <span className="flex flex-wrap items-baseline gap-x-1.5">
          Owner{' '}
          {task.owner
            ? <b className="font-medium text-foreground">{task.owner === board.viewer ? 'You' : task.owner}</b>
            : <>nobody{!closed && <button type="button" className={LINK} onClick={() => onTake(task)}>Take it</button>}</>}
        </span>
        <span aria-hidden>·</span>
        <span className="flex flex-wrap items-baseline gap-x-1.5">
          Agent <b className="font-medium text-foreground">{task.agent ? agentName(task.agent) : '—'}</b>
        </span>
        <span aria-hidden>·</span>
        {/* The mode with what changes it (ModeChip); a closed task only says it. */}
        <span className="flex flex-wrap items-baseline gap-x-1">
          Mode
          {closed ? <b className="font-medium text-foreground">{modeWords(task)}</b>
            : <ModeChip taskId={task.id} sessionId={current?.id ?? null} bare board={board} task={task} onAutonomous={() => onSwitchMode(task, 'autonomous')} />}
        </span>
        {task.group === 'mission' && ask && !ask.parked && <span>· until the goal is reached</span>}
      </div>
      {parkPicking && canPark && (
        <PickTime label="Park until: pick a date" start={snoozeTimes(now).tomorrow} now={now} busy={acting}
          onPick={(at) => { setParkPicking(false); onPark!(task, at); }}
          onCancel={() => { setParkPicking(false); taskMenuButton.current?.focus(); }} />
      )}
      <ActivityBox task={closed ? { ...task, closedAt: task.closedAt ?? closedEntry?.closedAt ?? null, outcome: task.outcome ?? closedEntry?.outcome } : task}
        viewer={board.viewer} now={now} ask={closed ? null : ask} bar={bar} busy={acting} onAct={(action) => onBar(task, action, ask?.item ?? null)}
        parkedAt={parkedUntil(task, board.snoozed)} commandNote={closed ? null : commandNote} closedPart={reopen || undefined}
        tasks={board.tasks} onOpenTask={onOpenTask} onAnswer={answerInChat}
        lines={<>
          {otherChat && <p className="m-0 text-ui text-muted-foreground">Another session asks this: <button type="button" className={LINK} onClick={() => setPick(askSession!)}>open its chat</button>.</p>}
          {bar && news && (
            <button type="button" onClick={() => openStep(news.taskId)}
              className={cn('min-h-(--target-min) -mx-1 max-w-full self-start rounded px-1 py-0.5 text-left text-ui font-medium break-words text-you-ink underline underline-offset-2 max-md:min-h-(--target-touch)', FOCUS)}>
              A step has news since this {ask?.item.kind === 'do' ? 'ask' : 'question'} · {readable(news.name)} · <span className="tabular-nums">{when(news.at, now)}</span>
            </button>
          )}
        </>} />
      {/* The tree it is in; a closed ancestor isn't on the board, so its engram opens. Its key differs from the
          journal's: siblings sharing a key make React leave copies of the block behind. */}
      <TaskRelated key={`related-${task.id}`} task={task} board={board} onOpen={(r) => (r.task ? onOpenTask(r.task) : go(r.id))} {...(!closed && onAddStep ? { onAddStep: () => onAddStep(task) } : {})} />
      <TaskFolds key={`folds-${task.id}`} task={task} engram={engram.data} projectName={project?.name} now={now} relationHref={hrefFor} broughtBack={broughtBack || null}
        schedule={!closed && onSchedule ? <ScheduleSection key={`schedule-${task.id}`} task={task} viewer={board.viewer} now={now} mine={mine} canSet={Boolean(task.agent) || spaceAgents.length > 0} onAct={onSchedule} onAddTime={(t) => onSwitchMode(t, 'schedule')} /> : null} />
    </>
  );
  // No session here or elsewhere: where the desk can start one, the tool says so.
  const start = !closed && !current && remote.length === 0 && (sessionsLoaded || task.sessionIds.length === 0) ? desk.start : undefined;
  const deskTool = current ? <DeskTool onDesk={onDesk} onOpen={() => desk.open(current)} onBack={() => desk.back(current.id)} />
    : start && <DeskTool onDesk={null} onOpen={() => start(task)} onBack={() => {}} openLabel="Start on desk" openIcon={SquarePlay} />;
  const chatBody = current ? (
    <SessionChat key={current.id} paneId={paneId} projectId={current.__projectId ?? null} sessionId={current.id} session={current} spaceId={spaceKey(current.spaceId)} placeholder={hint} {...(closed ? { composer: composer || <ClosedNote task={task} pending={Boolean(task.pending)} /> } : {})} />
  ) : (
    <>
    <div aria-label="No session" className="m-4 mb-auto flex flex-col gap-2 rounded-lg bg-(--color-v2-band) p-3 text-ui text-muted-foreground">
      <b className="text-body font-semibold text-foreground">{sessionEnded ? 'This session has ended' : closed ? 'No session on this task.' : remote.length > 0 ? 'Its session runs on another cockpit.' : 'No session on this task.'}</b>
      {sessionEnded ? `Its question is still open. Answer below: ${agentName(task.agent ?? ownSpaceAgent)} starts a new session with the task's journal and your answer.`
        : closed ? (goOn?.primary === 'reopen' ? 'Write below to reopen it: a session starts with your message.' : null)
          : remote.length > 0 ? 'Only the member it runs for can write in it.'
            : `Write below: ${agentName(task.agent ?? ownSpaceAgent)} starts with your message${ask ? ', what it asks' : ''} and the journal.`}
    </div>
    {composer}
    {!closed && remote.length === 0 && (sessionsLoaded || task.sessionIds.length === 0) && <MessageBox key={`message-${task.id}`} taskId={task.id} placeholder={hint} onSend={(message, opId) => onTell(task, { how: 'message', message }, opId)} />}
    </>
  );

  if (phone) {
    // A phone (mockup v4): the task full screen, "‹" back, and the chat bar pinned under it; the chat is a screen
    // of its own over the task, "‹" back to it. Both stay mounted.
    const partnerName = agentName(partner);
    const answeredAt = current ? answerTime(current) : null;
    const chatLine = current
      ? [partnerWorks ? 'Working' : answeredAt ? `Turn ended ${when(answeredAt, now)}` : null, current.lastReply ? answerLine(current) : null].filter(Boolean).join(' · ') || shownSession
      : remote.length > 0 ? 'Its session runs on another cockpit' : 'No session yet · write to start one';
    return (
      <div className="relative flex min-h-0 flex-1">
        <PhoneLayer shown={!chatOpen}>
          <PhoneScreen label="Task"
            header={<PhoneHeader leading={<PhoneBack label={backLabel} onClick={onClose} />} trailing={taskMenu}>{missionNav}</PhoneHeader>}
            footer={<ChatBar agent={partnerName} working={partnerWorks} line={chatLine} onOpen={() => setChatOpen(true)} />}>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">{taskBody}</div>
          </PhoneScreen>
        </PhoneLayer>
        <PhoneLayer shown={chatOpen}>
          <PhoneChat id={chatId} ref={chat} leading={<PhoneBack ariaLabel="Back to the task" onClick={() => setChatOpen(false)} />}
            agent={partnerName} working={partnerWorks} name={partnerName} subtitle={`agent · ${shownSession}`}
            taskId={task.id} sessionId={current?.id ?? null} desk={deskTool}
            menu={switcher && <Menu label="Sessions on this task" items={sessionItems} className={PHONE_ICON}
              header={<p className="px-2 pt-1 pb-0.5 text-caption font-semibold text-(--color-v2-faint)">Sessions on this task</p>} />}>
            {chatBody}
          </PhoneChat>
        </PhoneLayer>
      </div>
    );
  }

  return (
    <>
      <div className={cn(PANEL_COLUMNS, 'overflow-y-auto lg:overflow-hidden')}>
        <section aria-label="Task" className="flex min-w-0 flex-col border-b border-border lg:min-h-0 lg:border-b-0 lg:border-r">
          <div className={PANEL_HEADER}>
            {missionNav}
            {taskMenu}
          </div>
          <div className="flex flex-col gap-3 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
            {taskBody}
          </div>
        </section>

        <section aria-label="Session" id={chatId} ref={chat} className="flex min-h-0 min-w-0 flex-col">
          <div className={PANEL_HEADER}>
            <AgentTile name={agentName(partner)} working={partnerWorks} />
            <span className="truncate text-body font-semibold">{agentName(partner)}</span>
            {switcher && (
              <Menu label="Sessions on it" items={sessionItems} align="start"
                className="size-auto inline-flex h-(--target-min) w-auto min-w-0 max-w-56 gap-1 px-2 tabular-nums text-ui text-muted-foreground hover:bg-(--color-v2-hover) hover:text-foreground">
                <span className="min-w-0 truncate">{shownSession}</span>
                <ChevronDown aria-hidden className="size-3 shrink-0" />
              </Menu>
            )}
            <span className="flex-1" />
            <span className="flex shrink-0 items-center gap-0.5">
              {deskTool}
              <CloseTool label="Close" onClick={onClose} />
            </span>
          </div>
          {chatBody}
        </section>
      </div>
    </>
  );
}

/** Under a closed task's chat when writing can't go on from here: being reopened, or not the viewer's. */
function ClosedNote({ task, pending }: { task: BoardTask; pending: boolean }) {
  return (
    <p className="m-0 shrink-0 border-t border-border p-3 text-ui text-muted-foreground">
      {pending ? 'Reopening… the chat takes your message once it is open.' : `Only its owner (${task.owner}) can go on with this task.`}
    </p>
  );
}
