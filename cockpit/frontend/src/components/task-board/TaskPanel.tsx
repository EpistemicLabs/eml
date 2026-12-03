// A task opened from the board: the task on the left, its session's chat on the right, two flat columns with a
// one-row header each (decision 5b787b23): the task's mission breadcrumb and its ⋯ menu; the chat's partner, mode,
// session switcher, Open on desk and ×. Right under Now sit the few buttons the task calls for (ActionBar; panelBar
// decides), and the ⋯ menu has the rest: Hand over…, Open on desk, Close as done, Not needed. Answering, asking for changes and going on are writing in the chat; without a session the
// message box starts one. When someone looks again is edited at its line (NextLook), the owner by Take it, steps by
// Add step. A closed task keeps its chat: writing there reopens it or starts a follow-up, and Reopen still reopens without a message.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Flag, Sparkle, X } from 'lucide-react';

import { SessionChat } from '@/components/ui/session-chat';
import { TaskJournal } from '@/components/task-sections';
import type { AllSession } from '@/components/sidebar/allSessions';
import { sessionDisplayName } from '@/components/sidebar/utils';
import { useEngramPanel } from '@/lib/engram-panel';
import { projectNameOf } from '@/lib/open-task';
import { useEngram } from '@/lib/queries';
import { agentName, askKey, type Board, type BoardTask, cardLine, earlierRunLine, messageHint, ownItem, panelBar, SESSION_ORDER, sessionState, waitingLine, CLOSED_STATUSES, closedAsTask, type ContinueHow, continueMode, dueLabel, type HandOverMode, hasOpenSteps, type InboxItem, type Telling, hueOf, repeats, type ScheduleAction, originName, readable, readableTimes, stateName, taskMode, taskName, useBound, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { commandsNote } from '@/lib/working-now';
import { Chip, FIELD, FOCUS, HUE, LABEL, LINK, Menu, type MenuItem, MINI, PRIMARY } from '@/shared/view/ui';
import { paneSpaceKey, type SpaceInfo } from '@/stores/useSpaceStore';
import { markSeen, useTurnStore } from '@/stores/useTurnStateStore';

import { ActionBar, type BarAction } from './ActionBar';
import { ContinueComposer } from './ContinueComposer';
import { MessageBox, passDraft } from './MessageBox';
import { NextLook } from './NextLook';
import { AgentBadge, FromOrigin } from './parts';
import { ScheduleSection } from './ScheduleSection';
import { TaskRelated } from './TaskRelated';
import { TaskThreads } from './TaskThreads';

export const TASK_TITLE_ID = 'task-board-title';
/** The surface id the board's chat goes by (scroll and draft are kept per surface). */
export const TASK_BOARD_PANE_ID = 'tasks';
export const CHAT_ID = 'task-board-chat';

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

/** Put the cursor in the chat's composer: answering is typing to the session. */
export function focusReply(): void {
  document.querySelector<HTMLTextAreaElement>(`#${CHAT_ID} textarea`)?.focus();
}

/** How a closed task ended, in a word. */
const ENDED: Record<string, string> = { resolved: 'Done', invalidated: 'Dropped', superseded: 'Replaced' };

export function TaskPanel({ task, board, now, sessions, sessionsLoaded = true, spaces, sessionId, ask: openedAsk, openedAt, acting = false, onClose, onOpenTask, onHandOver, onBar, onTell, onTake, onAddStep, desk, onCloseDone, onDrop, onEndSchedule, onSchedule, onReopen, onContinue }: {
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
  /** The Inbox row it was opened from (its wait's id). */
  ask?: string;
  /** Closes the task: the × in the chat's toolbar, as on a desk pane. */
  onClose: () => void;
  onOpenTask: (task: BoardTask) => void;
  onHandOver: (task: BoardTask, mode: HandOverMode) => void;
  /** The bar's buttons, on the viewer's own ask (none on a task that asks nothing). */
  onBar: (task: BoardTask, action: BarAction, item: InboxItem | null) => Promise<void>;
  /** Write on a task without a session: one starts with the text. True once it is on its way. */
  onTell: (task: BoardTask, telling: Telling, opId: string) => Promise<boolean>;
  /** Become the owner of a task nobody owns. */
  onTake: (task: BoardTask) => void;
  /** Add a planned step. True once it is there. */
  onAddStep: (task: BoardTask, title: string, opId: string) => Promise<boolean>;
  /** Where a session is open on a desk, and how to move it there and back. */
  desk: { nameOf: (sessionId: string) => string | null; open: (session: AllSession) => void; back: (sessionId: string) => void };
  /** Close an open task as done; on a task with repeating times, end them with it. */
  onCloseDone: (task: BoardTask) => void;
  /** Close an open task as not needed (dropped). */
  onDrop: (task: BoardTask) => void;
  /** End a scheduled task's schedule and close it as done. */
  onEndSchedule: (task: BoardTask) => void;
  /** The schedule's controls and this cockpit's settings for the task: each applies at once, without Undo. True once done. */
  onSchedule?: (task: BoardTask, action: ScheduleAction) => Promise<boolean>;
  /** Reopen a closed task (owner only), with an optional reason for its journal. */
  onReopen: (task: BoardTask, reason: string) => void;
  /** Writing in a closed task's chat: reopen it with the message, or start a follow-up. False: the text stays in the input. */
  onContinue: (task: BoardTask, text: string, how: ContinueHow, restore: () => void) => Promise<boolean>;
}) {
  const [reason, setReason] = useState('');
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
  const hue = hueOf(task);
  const closed = CLOSED_STATUSES.has(task.status);
  // The viewer's own ask: the row they opened, else the first that is live. The panel reads it, not the task's most urgent wait.
  const asking = !closed && Boolean(ask);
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
  const bar = closed ? null : panelBar(task, ask, board.viewer, now, { bound: bound.data?.length ?? 0, others, elsewhere });
  const spaceAgents = board.spaces.find((s) => s.id === task.spaceId)?.agents ?? [];
  // What the box says is about the ask only where the ask's own session is the one shown.
  const hint = messageHint(task, !ask?.item.sessionId || !current || ask.item.sessionId === current.id ? ask : null, spaceAgents[0]);
  // A step below it saved something after it asked: what the answer is about may have changed.
  const news = ask?.item.news;
  const openStep = (id: string) => {
    const open = board.tasks.find((t) => t.id === id && t.spaceId === task.spaceId);
    const done = open ? undefined : board.closed?.find((t) => t.id === id && t.spaceId === task.spaceId);
    if (open) onOpenTask(open);
    else if (done) onOpenTask(closedAsTask(done));
    else go(id);
  };
  // What it asks, unless Now says it already; a stalled step's text only says that it stalled.
  const plain = (text: string | undefined) => (text ?? '').replace(/^Review:\s*/, '').replace(/\.$/, '');
  const askText = bar && ask && !ask.parked && ask.item.kind !== 'stalled' && plain(ask.item.text) !== plain(task.statusLine?.now) ? ask.item.text.replace(/^Review:\s*/, '') : '';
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
    if (askSession && !document.getElementById(CHAT_ID)?.contains(document.activeElement)) setPick(askSession);
  }, [shownAsk, askSession, openedAt]);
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
  const menu: MenuItem[] = closed ? [] : [
    { label: 'Hand over…', onSelect: () => onHandOver(task, 'now') },
    current && onDesk !== null
      ? { label: 'Bring back here', onSelect: () => desk.back(current.id) }
      : { label: 'Open on desk', disabled: !current, onSelect: () => { if (current) desk.open(current); } },
    { label: 'Close as done', disabled: cannotClose || acting, onSelect: () => onCloseDone(task) },
    { label: 'Not needed', disabled: cannotClose || acting, onSelect: () => onDrop(task), destructive: true },
  ];
  const menuNote = held ? 'It has open steps: close or move them first.' : cannotClose ? `Its routine is ${task.owner}'s to end.` : null;


  // A closed task: how it ended, and Reopen, or why it can't be reopened here.
  const parent = task.parentId ? board.tasks.find((t) => t.id === task.parentId) ?? board.closed?.find((c) => c.id === task.parentId) : undefined;
  const mine = !task.owner || task.owner === board.viewer;
  const reopen = closed && (
    <div aria-label="Closed" className="flex flex-col gap-2 rounded-xl border border-border px-3 py-2.5 text-body">
      <div>
        <b className="font-semibold">{ENDED[task.status] ?? 'Closed'}</b>
        {(task.closedAt ?? closedEntry?.closedAt) && <span className="tabular-nums text-muted-foreground"> · {when((task.closedAt ?? closedEntry?.closedAt)!, now)}</span>}
        {(task.outcome ?? closedEntry?.outcome) && <span className="text-muted-foreground"> · {task.outcome ?? closedEntry?.outcome}</span>}
      </div>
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
        <span className="text-caption text-muted-foreground">It comes back as active with its owner{task.delegate ? `, delegate ${agentName(task.delegate)}` : ''}{task.checkpoint ? ` and checkpoint ${task.checkpoint}` : ''}. No agent starts; you can undo for 8 s.</span>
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
  const partner = (current ? runOf(current.id)?.agent : null) ?? task.delegate ?? spaceAgents[0];
  const sessionLabel = (id: string) => `${agentName(task.runs?.find((r) => r.id === id)?.agent ?? task.delegate)} · ${stateOf(id)}`;
  const earlierShown = current && !own.some((s) => s.id === current.id) ? earlier.find((r) => r.id === current.id) : undefined;
  const sessionItems: MenuItem[] = [
    ...own.map((s) => ({ label: sessionLabel(s.id), icon: s.id === current?.id ? Check : undefined, onSelect: () => setPick(s.id) })),
    // Another member's session: seen here, opened only on that member's cockpit.
    ...remote.map((r) => ({ label: `${agentName(r.agent ?? task.delegate)} · ${sessionState(task, r.id, false, r)} · ${agentName(r.member)}'s cockpit`, disabled: true, onSelect: () => {} })),
    ...earlier.map((r) => {
      const opens = r.here && sessions.some((s) => s.id === r.id);
      return { label: `${earlierRunLine(r, now)}${r.here ? '' : ` · on ${agentName(r.member)}'s cockpit`}`, icon: current?.id === r.id ? Check : undefined, disabled: !opens,
        onSelect: () => setPick(current?.id === r.id ? null : r.id) };
    }),
  ];
  const switcher = own.length > 1 || remote.length > 0 || earlier.length > 0;
  const shownSession = current ? (earlierShown ? `earlier · ${when(earlierShown.startedAt, now)}` : sessionLabel(current.id)) : remote.length > 0 ? 'on another cockpit' : 'no session';
  // The task's header: its mission, and its parent when it is a step.
  const mission = projectNameOf(board, task) || task.spaceName;
  const parentTask = task.parentId ? board.tasks.find((t) => t.id === task.parentId && t.spaceId === task.spaceId) : undefined;
  const parentName = task.parentId ? (parentTask ? taskName(parentTask) : (() => { const c = board.closed?.find((x) => x.id === task.parentId); return c ? taskName(c) : null; })()) : null;

  return (
    <>
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto bg-card lg:grid-cols-(--grid-task) lg:overflow-hidden">
        <section aria-label="Task" className="flex min-w-0 flex-col border-b border-border lg:min-h-0 lg:border-b-0 lg:border-r">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pl-4 pr-2">
            <nav aria-label="Mission" className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden whitespace-nowrap text-ui text-muted-foreground">
              <Flag aria-hidden className="size-3 shrink-0" />
              <span className="min-w-0 truncate">{mission}</span>
              {parentName && (
                <>
                  <span aria-hidden>›</span>
                  {parentTask
                    ? <button type="button" onClick={() => onOpenTask(parentTask)} className={cn('min-w-0 truncate hover:text-foreground', FOCUS)}>{parentName}</button>
                    : <span className="min-w-0 truncate">{parentName}</span>}
                </>
              )}
            </nav>
            {menu.length > 0 && (
              <Menu label="More task actions" items={menu}
                footer={menuNote ? <p className="px-2 pt-1 pb-1.5 text-caption text-muted-foreground">{menuNote}</p> : undefined} />
            )}
          </div>
          <div className="flex flex-col gap-3 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
            <div className="flex flex-wrap items-center gap-2">
              <Chip hue={hue}>{ask?.parked ? 'Parked' : task.group === 'nobody' && !task.place ? 'nobody on it' : stateName(task)}</Chip>
              {task.priority === 'high' && <Chip hue="stopped">high</Chip>}
              {task.due && (() => { const d = dueLabel(task.due, now); return <Chip hue={d.overdue ? 'stopped' : 'mark'}>{d.text}</Chip>; })()}
              {task.checkpoint && <Chip>checkpoint {task.checkpoint}</Chip>}
            </div>
            <h2 id={TASK_TITLE_ID} tabIndex={-1} data-autofocus className={cn('m-0 text-display font-semibold tracking-title text-balance', FOCUS)}>{taskName(task)}</h2>
            {task.goal && (
              <div aria-label="Goal" className="flex flex-col gap-0.5">
                <span className={LABEL}>Goal</span>
                <span className="text-body">{task.goal}</span>
              </div>
            )}
            <details className="group text-ui text-muted-foreground">
              <summary className={cn('inline-flex cursor-pointer list-none gap-1.5', FOCUS)}>
                <span aria-hidden className="inline-block transition-transform duration-(--duration-fast) group-open:rotate-90">›</span>
                {task.spaceName} · {project?.name ?? (task.project ? readable(task.project) : 'No project')}
              </summary>
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 tabular-nums text-caption">
                <span>project.{task.project ?? '–'}</span><span>{task.status}</span><span>{task.id}</span>
              </div>
            </details>
            {(() => {
              const from = originName(task, board);
              if (!from || !task.originId) return null;
              const open = board.tasks.find((t) => t.id === task.originId && t.spaceId === task.spaceId);
              return <FromOrigin name={from} className="text-ui" onOpen={() => (open ? onOpenTask(open) : go(task.originId!))} />;
            })()}
            {task.statusLine && (
              // Where it stands: the newest handoff's Result and Next (host domain/status-line.ts).
              <div aria-label="Where it stands" className="flex flex-col gap-0.5 rounded-xl bg-background px-3 py-2 text-body">
                <div className="flex items-baseline justify-between gap-2">
                  <span><b className="font-semibold">Now:</b> {readableTimes(task.statusLine.now, now)}</span>
                  <time className="shrink-0 whitespace-nowrap tabular-nums text-caption text-muted-foreground">{when(task.statusLine.at, now)}</time>
                </div>
                {task.statusLine.next && <span className="text-ui text-muted-foreground">Next: {task.statusLine.next}</span>}
              </div>
            )}
            {askText && <p className="m-0 text-body">{askText}</p>}
            {otherChat && <p className="m-0 text-ui text-muted-foreground">Another session asks this: <button type="button" className={LINK} onClick={() => setPick(askSession!)}>open its chat</button>.</p>}
            {bar && news && (
              <button type="button" onClick={() => openStep(news.taskId)}
                className={cn('min-h-(--target-min) -mx-1 max-w-full self-start rounded px-1 py-0.5 text-left text-ui font-medium break-words text-you-ink underline underline-offset-2 max-md:min-h-(--target-touch)', FOCUS)}>
                A step has news since this {ask?.item.kind === 'do' ? 'ask' : 'question'} · {readable(news.name)} · <span className="tabular-nums">{when(news.at, now)}</span>
              </button>
            )}
            {bar && <ActionBar key={`bar-${task.id}-${ask ? askKey(ask.item) : ''}`} bar={bar} now={now} busy={acting} onAct={(action) => onBar(task, action, ask?.item ?? null)} />}
            <TaskThreads key={`threads-${task.id}`} taskId={task.id} />
            {/* Where it came from and what came out of it; a closed ancestor isn't on the board, so its engram opens.
                Its key differs from the journal's: siblings sharing a key make React leave copies of the block behind. */}
            <TaskRelated key={`related-${task.id}`} task={task} board={board} now={now} onOpen={(r) => (r.task ? onOpenTask(r.task) : go(r.id))} onAddStep={closed ? undefined : (title, opId) => onAddStep(task, title, opId)} />
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 rounded-xl border border-border px-3 py-2.5 text-body">
              <dt className={LABEL}>Owner</dt>
              <dd className="m-0 flex flex-wrap items-baseline gap-2">{task.owner ? (task.owner === board.viewer ? 'You' : task.owner) : <><span className="text-muted-foreground">nobody</span>{!closed && <button type="button" className={LINK} onClick={() => onTake(task)}>Take it</button>}</>}</dd>
              <dt className={LABEL}>Delegate</dt>
              <dd className="m-0 flex flex-wrap items-center gap-2">
                {task.delegate ? <AgentBadge handle={task.delegate} /> : <span className="text-muted-foreground">not delegated</span>}
                {task.group === 'mission' && <span className="text-ui text-muted-foreground">until the goal is reached</span>}
              </dd>
              {task.waitingOn && !closed && !task.heldReview && (
                <>
                  <dt className={LABEL}>Waiting on</dt>
                  <dd className="m-0 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-ui">
                    <span className="line-clamp-1 min-w-0">{waitingLine(task, board.viewer)}</span>
                    {task.waitingOn.since && <span className="whitespace-nowrap tabular-nums text-muted-foreground">· since {when(task.waitingOn.since, now)}</span>}
                  </dd>
                </>
              )}
              {!closed && onSchedule && (
                <>
                  <dt className={LABEL}>Next look</dt>
                  <dd className="m-0 min-w-0"><NextLook key={`look-${task.id}`} mine={!task.owner || task.owner === board.viewer} cannotClose={cannotClose || acting} task={task} viewer={board.viewer} now={now} onAct={(a) => onSchedule(task, a)} onEndSchedule={() => onEndSchedule(task)} canSet={Boolean(task.delegate) || spaceAgents.length > 0} /></dd>
                </>
              )}
            </dl>

            {!closed && onSchedule && <ScheduleSection task={task} now={now} onAct={onSchedule} onAddTime={(t) => onHandOver(t, 'schedule')} />}

            {!closed && !asking && task.group !== 'own' && task.turn !== 'review' ? (
              <div className={cn('rounded-xl border px-3 py-2.5 text-body', HUE[hue].tint, HUE[hue].edge)}>
                <div className={cn(LABEL, 'mb-1', HUE[hue].ink)}>{task.group === 'nobody' && !task.place ? 'Nobody on it' : stateName(task)}</div>
                {cardLine(task, now)}
                {commandNote && <p className="m-0 mt-1 text-ui text-muted-foreground">{commandNote}</p>}
              </div>
            ) : !closed && commandNote ? <p className="m-0 text-ui text-muted-foreground">{commandNote}</p> : null}

            {reopen}
            {broughtBack}
            {engram.data && <TaskJournal key={`journal-${task.id}`} engram={engram.data} relationHref={hrefFor} foldable />}
          </div>
        </section>

        <section aria-label="Session" id={CHAT_ID} className="flex min-h-0 min-w-0 flex-col">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pl-4 pr-2">
            <Sparkle aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate text-body font-semibold">{agentName(partner)}</span>
            <span className="shrink-0 text-ui text-muted-foreground">{taskMode(task) === 'alone' ? 'works alone' : 'with you'}</span>
            {switcher && (
              <Menu label="Sessions on it" items={sessionItems} align="start"
                className="size-auto inline-flex h-7 w-auto min-w-0 max-w-56 gap-1 border border-border px-2 tabular-nums text-ui">
                <span className="min-w-0 truncate">{shownSession}</span>
                <ChevronDown aria-hidden className="size-3 shrink-0" />
              </Menu>
            )}
            <span className="flex-1" />
            {current && (onDesk !== null
              ? <button type="button" title={`Also on desk ${onDesk}`} className={MINI} onClick={() => desk.back(current.id)}>Bring back here</button>
              : <button type="button" className={MINI} onClick={() => desk.open(current)}>Open on desk</button>)}
            <button type="button" aria-label="Close" title="Close" onClick={onClose}
              className={cn('grid size-(--target-min) shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/8 hover:text-foreground', FOCUS)}>
              <X aria-hidden className="size-4" />
            </button>
          </div>
          {current ? (
            <SessionChat key={current.id} paneId={TASK_BOARD_PANE_ID} projectId={current.__projectId ?? null} sessionId={current.id} session={current} spaceId={spaceKey(current.spaceId)} placeholder={hint} {...(closed ? { composer: composer || <ClosedNote task={task} pending={Boolean(task.pending)} /> } : {})} />
          ) : (
            <>
            <div className="m-auto flex max-w-dialog flex-col items-center gap-3 px-5 py-10 text-center text-body text-muted-foreground">
              <b className="text-foreground">{closed ? 'No session on this task.' : remote.length > 0 ? 'Its session runs on another cockpit.' : 'No session on this task.'}</b>
              {closed ? (goOn?.primary === 'reopen' ? 'Write below to reopen it: a session starts with your message.' : null)
                : remote.length > 0 ? 'Only the member it runs for can write in it.'
                  : `Write below: ${agentName(task.delegate ?? spaceAgents[0])} starts with your message${ask ? ', what it asks' : ''} and the journal.`}
            </div>
            {composer}
            {!closed && remote.length === 0 && (sessionsLoaded || task.sessionIds.length === 0) && <MessageBox key={`message-${task.id}`} taskId={task.id} placeholder={hint} onSend={(message, opId) => onTell(task, { how: 'message', message }, opId)} />}
            </>
          )}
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
