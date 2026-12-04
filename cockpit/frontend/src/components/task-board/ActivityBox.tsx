// The activity box of an opened task (decision f2e826a6, change list 207bf82e): one box under the owner line that says
// each thing once. Red when the viewer is needed: an own Inbox item on the task that is not parked (what it is and
// since when, what is asked), or a task nobody started, nobody is on, or whose channel waits for the OK (neededOf);
// then the buttons (ActionBar) and one effect line. Grey otherwise, a small timeline: what happened
// (the agent's last report), now (who · state · one time) and next (the next step, when someone looks again), with
// the buttons alpha has there (Bring back, Start) and, on a closed task, Reopen.
import type { ReactNode } from 'react';

import { askKey, type BoardTask, cardLine, CLOSED_STATUSES, type InboxItem, nextLine, notStarted, nowLine, type PanelBar, readableTimes, taskName, when } from '@/lib/task-board';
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
};

const RED = 'flex flex-col gap-1.5 rounded-xl border border-status-you/40 bg-status-you/10 px-3 py-2.5 text-body';

/** A panel bar that offers nothing and says nothing worth a line. */
export const quietBar = (bar: PanelBar): boolean => !bar.main && !bar.decide && !bar.gotIt && !bar.later && bar.effect === 'Nothing to do.';

/**
 * The viewer is needed without an Inbox item of theirs: nobody started the task, nobody is on it, or a new channel
 * address of it waits for the OK. The first line, and what alpha says about it. Null: none of these.
 */
export function neededOf(task: BoardTask, now: number): { head: string; text: string } | null {
  if (CLOSED_STATUSES.has(task.status) || task.turn === 'parked' || task.pending) return null;
  if (notStarted(task)) return { head: 'Not started', text: cardLine(task, now) };
  if (task.place === 'nobody' || task.group === 'nobody') return { head: 'Nobody on it', text: cardLine(task, now) };
  if (task.needsOk) return { head: 'Waiting for your OK', text: 'New channel addresses want to wake this task. Messages for it wait, and its repeating times and Run now are held, until you approve them under Schedule.' };
  return null;
}

/** An ask's text without its "Review:" prefix; several questions (" · ") as their list. */
export function askParts(text: string): string[] {
  return text.replace(/^Review:\s*/, '').split(' · ').map((p) => p.trim()).filter(Boolean);
}

export function ActivityBox({ task, viewer, now, ask, bar, busy, onAct, parkedAt, lines, closedPart, commandNote, tasks = [], onOpenTask }: {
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
}) {
  const closed = Boolean(closedPart);
  const red = !closed && Boolean(ask && !ask.parked) && bar !== null;
  if (red && ask && bar) {
    const parts = askParts(ask.item.text);
    return (
      <section aria-label="Activity" className={RED}>
        <div className="flex items-start gap-2 font-semibold text-you-ink">
          <StateIcon kind="you" className="mt-1.5" />
          <span>{ASKS[ask.item.kind]} <span className="font-normal tabular-nums text-muted-foreground">· {ask.item.kind === 'stopped' ? '' : 'since '}{when(ask.item.since, now)}</span></span>
        </div>
        {parts.length > 1 ? (
          <ol className="m-0 flex list-decimal flex-col gap-0.5 pl-5">{parts.map((p, i) => <li key={i}>{p}</li>)}</ol>
        ) : parts.length === 1 ? <p className="m-0">{parts[0]}</p> : null}
        {lines}
        {commandNote && <p className="m-0 text-ui text-muted-foreground">{commandNote}</p>}
        <ActionBar key={`bar-${task.id}-${askKey(ask.item)}`} bar={bar} now={now} busy={busy} onAct={onAct} />
      </section>
    );
  }

  const needed = !closed && !ask ? neededOf(task, now) : null;
  if (needed) {
    return (
      <section aria-label="Activity" className={RED}>
        <div className="flex items-start gap-2 font-semibold text-you-ink">
          <StateIcon kind="you" className="mt-1.5" />
          <span>{needed.head}</span>
        </div>
        <p className="m-0">{needed.text}</p>
        {lines}
        {commandNote && <p className="m-0 text-ui text-muted-foreground">{commandNote}</p>}
        {bar && !quietBar(bar) && <ActionBar key={`bar-${task.id}`} bar={bar} now={now} busy={busy} onAct={onAct} />}
      </section>
    );
  }

  const nowPoint = nowLine(task, viewer, now, parkedAt, tasks);
  const next = closed ? null : nextLine(task, nowPoint.look);
  const happened = task.statusLine;
  const icon: StateIconKind = stateIconOf(task);
  const outcome = closed ? task.outcome : undefined;
  return (
    <section aria-label="Activity" className="flex flex-col gap-2 rounded-xl border border-border bg-muted px-3 py-2.5 text-body">
      <ol className="m-0 flex list-none flex-col p-0">
        {happened && (
          <Point icon="quiet" line>
            <span className="text-ui"><time className="tabular-nums text-muted-foreground">{when(happened.at, now)} · </time>{readableTimes(happened.now, now)}</span>
          </Point>
        )}
        <Point icon={icon} line={Boolean(next)} aria-current="step">
          <span>
            <b className="font-semibold">{nowPoint.text}</b>
            {nowPoint.blocking && (
              <> <button type="button" onClick={() => onOpenTask?.(nowPoint.blocking!)} className={cn(LINK, 'font-semibold')}>{taskName(nowPoint.blocking)}</button></>
            )}
            {nowPoint.time && <span className="tabular-nums text-ui text-muted-foreground"> · {nowPoint.time}</span>}
            {outcome && <span className="text-ui text-muted-foreground"> · {outcome}</span>}
            {nowPoint.note && <span className="block text-ui text-muted-foreground">{nowPoint.note}</span>}
            {commandNote && <span className="block text-ui text-muted-foreground">{commandNote}</span>}
          </span>
        </Point>
        {next && (
          <Point icon="planned">
            <span className="text-ui"><span className="text-muted-foreground">Next · </span>{next}</span>
          </Point>
        )}
      </ol>
      {lines}
      {bar && !quietBar(bar) && <ActionBar key={`bar-${task.id}-${ask ? askKey(ask.item) : ''}`} bar={bar} now={now} busy={busy} onAct={onAct} />}
      {closedPart}
    </section>
  );
}

/** One point of the grey timeline; `line` draws the guide down to the next one. */
function Point({ icon, line = false, children, ...rest }: { icon: StateIconKind; line?: boolean; children: ReactNode; 'aria-current'?: 'step' }) {
  return (
    <li className={cn('relative grid grid-cols-[auto_minmax(0,1fr)] gap-2', line && 'pb-2')} {...rest}>
      {line && <span aria-hidden className="absolute top-4 -bottom-0.5 left-1.5 w-px bg-border-strong" />}
      <span className="flex h-lh items-center justify-center"><StateIcon kind={icon} /></span>
      {children}
    </li>
  );
}
