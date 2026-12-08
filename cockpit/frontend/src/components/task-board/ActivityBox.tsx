// The activity box of an opened task: one box under the
// owner line that says each thing once, as one timeline in every state: what happened last (the agent's last report),
// now, and what happens next. Now is what is asked when the viewer is needed: an own Inbox item on the task that is
// not parked (what it is and since when, what is asked), or a task nobody started, nobody is on, or whose channel
// waits for the OK (neededOf), with the buttons (ActionBar); Next is then what the main button does. Otherwise now is
// who · state · one time, with its buttons (Bring back, Start) and, on a closed task, Reopen; Next is
// the next step and when someone looks again. The ground says whose move it is, without a border: the green tint
// when it is the viewer's, the red tint when an agent stopped or a step stalled, the grey band otherwise.
import type { ReactNode } from 'react';

import { askKey, type BoardTask, cardLine, CLOSED_STATUSES, type InboxItem, nextLine, notStarted, nowLine, type PanelBar, readableTimes, stateName, taskName, when } from '@/lib/task-board';
import { LINK } from '@/shared/view/ui';
import { cn } from '@/lib/utils';
import { StateIcon, stateIconOf, type StateIconKind } from '@/components/task-tree/StateIcon';

import { ActionBar, type BarAction } from './ActionBar';

/** The first line of a red box, by what the Inbox item is; the time goes beside it. */
const ASKS: Record<InboxItem['kind'], string> = {
  question: 'Waiting for your answer',
  review: 'Waiting for your review',
  do: 'Your move',
  stopped: 'Stopped',
  stalled: 'A step is stalled',
  // A contact has no task, so no task's box shows it.
  contact: 'A new contact on WhatsApp',
};

/** Whose move the box shows: the viewer's, something stopped, or nobody's in particular. */
export type BoxTone = 'you' | 'stopped' | 'quiet';
const GROUND: Record<BoxTone, string> = { you: 'bg-(--color-v2-you-tint)', stopped: 'bg-(--color-v2-stopped-tint)', quiet: 'bg-(--color-v2-band)' };
const INK: Record<BoxTone, string> = { you: 'text-you-ink', stopped: 'text-stopped-ink', quiet: 'text-foreground' };
/** The Inbox items that say something stopped: an agent's run, or a step nobody is on. */
const STOPPED_ASKS: ReadonlySet<InboxItem['kind']> = new Set(['stopped', 'stalled']);

/** A panel bar that offers nothing and says nothing worth a line. */
export const quietBar = (bar: PanelBar): boolean => !bar.main && !bar.decide && !bar.gotIt && !bar.later && bar.effect === 'Nothing to do.';

/**
 * The viewer is needed without an Inbox item of theirs: nobody started the task, its chat waits for them, its chats are
 * closed (idle), nothing starts its agent, nobody can move it, or a new channel
 * address of it waits for the OK. The first line, and what alpha says about it. Null: none of these.
 */
export function neededOf(task: BoardTask, now: number): { head: string; text: string } | null {
  if (CLOSED_STATUSES.has(task.status) || task.turn === 'parked' || task.pending) return null;
  if (notStarted(task)) return { head: 'Not started', text: cardLine(task, now) };
  if (task.place === 'with_you' || task.place === 'idle' || task.place === 'not_running') return { head: stateName(task), text: cardLine(task, now) };
  if (task.place === 'nobody' || task.group === 'nobody') return { head: 'Nobody on it', text: cardLine(task, now) };
  if (task.needsOk) return { head: 'Waiting for your OK', text: 'New channel addresses want to wake this task. Messages for it wait, and its repeating times and Run now are held, until you approve them under Schedule.' };
  return null;
}

/** An ask's text without its "Review:" prefix; several questions (" · ") as their list. */
export function askParts(text: string): string[] {
  return text.replace(/^Review:\s*/, '').split(' · ').map((p) => p.trim()).filter(Boolean);
}

export function ActivityBox({ task, viewer, now, ask, bar, busy, onAct, parkedAt, lines, closedPart, commandNote, tasks = [], onOpenTask, onAnswer }: {
  task: BoardTask;
  /** The board's tasks: a wait's why that names one shows it as a link. */
  tasks?: readonly BoardTask[];
  onOpenTask?: (task: BoardTask) => void;
  viewer: string;
  now: number;
  /** The viewer's own Inbox item on the task (ownItem). */
  ask: { item: InboxItem; parked: boolean } | null;
  /** The panel's buttons; null on a closed task. */
  bar: PanelBar | null;
  busy: boolean;
  onAct: (action: BarAction) => Promise<void>;
  /** When a parked task comes back (parkedUntil). */
  parkedAt: string | null;
  /** Lines the ask brings along: a step's news, another session that asks this. */
  lines?: ReactNode;
  /** A closed task's Reopen, or why it can't be reopened. */
  closedPart?: ReactNode;
  /** A command its session started still runs. */
  commandNote: string | null;
  /** On a phone: opens the chat with the cursor in its reply box, offered on a question. */
  onAnswer?: () => void;
}) {
  const closed = Boolean(closedPart);
  const asked = !closed && ask && !ask.parked && bar !== null ? ask : null;
  const needed = !closed && !ask ? neededOf(task, now) : null;
  const happened = task.statusLine;

  let tone: BoxTone = 'quiet';
  let head: ReactNode;
  let text: ReactNode = null;
  let next: string | null = null;
  // The buttons; their effect is the Next step, not a line under them.
  let buttons: PanelBar | null = null;
  if (asked) {
    tone = STOPPED_ASKS.has(asked.item.kind) ? 'stopped' : 'you';
    head = <>{ASKS[asked.item.kind]} <span className="font-normal tabular-nums text-muted-foreground">· {asked.item.kind === 'stopped' ? '' : 'since '}{when(asked.item.since, now)}</span></>;
    const parts = askParts(asked.item.text);
    text = parts.length > 1
      ? <ol aria-label="Questions" className="m-0 flex list-decimal flex-col gap-1 pl-5">{parts.map((p, i) => <li key={i}>{p}</li>)}</ol>
      : parts.length === 1 ? <p className="m-0">{parts[0]}</p> : null;
    buttons = bar;
    next = bar!.effect;
  } else if (needed) {
    // Nobody on it is stuck, so red like the tree's icon; not started and the OK are the viewer's move.
    tone = stateIconOf(task) === 'stopped' ? 'stopped' : 'you';
    head = needed.head;
    text = <p className="m-0">{needed.text}</p>;
    if (bar && !quietBar(bar)) { buttons = bar; next = bar.effect; }
  } else {
    const nowPoint = nowLine(task, viewer, now, parkedAt, tasks);
    const outcome = closed ? task.outcome : undefined;
    head = (
      <>
        {nowPoint.text}
        {nowPoint.blocking && (
          <> <button type="button" onClick={() => onOpenTask?.(nowPoint.blocking!)} className={cn(LINK, 'font-semibold')}>{taskName(nowPoint.blocking)}</button></>
        )}
        {nowPoint.time && <span className="font-normal tabular-nums text-ui text-muted-foreground"> · {nowPoint.time}</span>}
        {outcome && <span className="font-normal text-ui text-muted-foreground"> · {outcome}</span>}
      </>
    );
    text = nowPoint.note && <p className="m-0 text-ui text-muted-foreground">{nowPoint.note}</p>;
    if (bar && !quietBar(bar)) buttons = bar;
    next = [closed ? null : nextLine(task, nowPoint.look), buttons?.effect].filter(Boolean).join(' ') || null;
  }
  const icon: StateIconKind = tone === 'quiet' ? stateIconOf(task) : tone;
  // On a phone a question gets Answer in chat as its one filled button (decision phone-inbox-layout).
  const answer = asked?.item.kind === 'question' ? onAnswer : undefined;
  const hasButtons = buttons && (buttons.main || buttons.decide || buttons.gotIt || buttons.later || answer);

  return (
    <section aria-label="Activity" data-tone={tone} className={cn('rounded-lg p-3 text-body', GROUND[tone])}>
      <ol className="m-0 flex list-none flex-col p-0">
        {happened && (
          <Point icon="quiet" line>
            <span className="text-ui"><time className="tabular-nums text-muted-foreground">{when(happened.at, now)} · </time>{readableTimes(happened.now, now)}</span>
          </Point>
        )}
        <Point icon={icon} line={Boolean(next)} aria-current="step">
          <div className="flex min-w-0 flex-col gap-2">
            <b className={cn('font-semibold', INK[tone])}>{head}</b>
            {text}
            {lines}
            {commandNote && <p className="m-0 text-ui text-muted-foreground">{commandNote}</p>}
            {hasButtons && <ActionBar key={`bar-${task.id}-${ask ? askKey(ask.item) : ''}`} bar={buttons!} now={now} busy={busy} onAct={onAct} onAnswer={answer} showEffect={false} />}
            {closedPart}
          </div>
        </Point>
        {next && (
          <Point icon="planned">
            <span className="text-ui"><span className="text-muted-foreground">Next · </span>{next}</span>
          </Point>
        )}
      </ol>
    </section>
  );
}

/** One point of the timeline; `line` draws the guide down to the next one. */
function Point({ icon, line = false, children, ...rest }: { icon: StateIconKind; line?: boolean; children: ReactNode; 'aria-current'?: 'step' }) {
  return (
    <li className={cn('relative grid grid-cols-[auto_minmax(0,1fr)] gap-2.5', line && 'pb-2.5')} {...rest}>
      {line && <span aria-hidden className="absolute top-4 -bottom-0.5 left-1.5 w-px bg-border-strong" />}
      <span className="flex h-lh items-center justify-center"><StateIcon kind={icon} /></span>
      {children}
    </li>
  );
}
