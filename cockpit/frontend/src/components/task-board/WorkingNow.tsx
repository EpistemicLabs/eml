// The Inbox's Running and Next runs: pinned under the
// Inbox list on every width, always in view, each under a grey band. Running: the agents working now on every space,
// its band says how many; a row is one line: the agent's tile with its pulsing dot, the task, the space. Next runs: the
// three tasks whose schedule runs soonest; a row is one line: a dotted ring (planned, as "next" in the task's
// timeline), the task, when it runs and which agent. "All schedules ›" opens Tasks › Routines. A row opens next to the
// list as an Inbox item does. Grey: agents working need nothing. Who, where and what kind sit in a row's tooltip.
// A session waiting for a command it started is a Running row too.
import type { ReactNode } from 'react';
import { ChevronUp } from 'lucide-react';

import { StateIcon } from '@/components/task-tree/StateIcon';
import { agentName, type BoardTask, repeats, repeatsText, taskName, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import type { WorkingRow } from '@/lib/working-now';
import { AgentTile, FOCUS } from '@/shared/view/ui';

import { BAND } from './parts';

/** A one-line run row: the tile or state icon | the task | where or when, as wide as its text. */
const ROW = cn('grid h-(--size-v2-run-row) max-md:h-(--target-touch) w-full shrink-0 grid-cols-(--grid-inbox-run) items-center gap-2 px-3.5 text-left text-ui hover:bg-muted/40 aria-[current=true]:bg-muted/60', FOCUS);
const TITLE = 'min-w-0 truncate text-foreground';
const AFTER = 'whitespace-nowrap text-(--color-v2-faint) tabular-nums';

/** A pinned band under the Inbox list: the name, then what the section adds (a count, a link). */
function Band({ name, id, children }: { name: string; id?: string; children?: ReactNode }) {
  return (
    <header className={cn(BAND, 'h-(--size-v2-band) max-md:h-(--target-touch) shrink-0 px-3.5')}>
      <h2 id={id} className="m-0 text-ui font-semibold">{name}</h2>
      {children}
    </header>
  );
}

const kindLabel = (row: WorkingRow) => (row.kind === 'member' ? `on ${row.member}'s cockpit` : row.kind);

/** The space a Running row works in: its task's, else where the session sits. */
const spaceOf = (row: WorkingRow) => row.task?.spaceName || row.where;

export function Running({ rows, current, onOpen, headingId }: {
  rows: WorkingRow[];
  /** The band's heading id, for a sheet it names. */
  headingId?: string;
  /** The row open next to the list. */
  current: string | null;
  onOpen: (row: WorkingRow) => void;
}) {
  return (
    <aside aria-label="Running" className="-mt-px flex max-h-(--size-inbox-running) shrink-0 flex-col">
      <Band name="Running" id={headingId}>
        <span className="font-normal tabular-nums text-(--color-v2-faint)">{rows.length}</span>
      </Band>
      <div className="min-h-0 overflow-y-auto">
        {rows.length === 0 && <p className="m-0 px-3.5 py-2 text-ui text-muted-foreground">No agent is working</p>}
        {rows.map((row) => (
          <button key={row.key} type="button" onClick={() => onOpen(row)} aria-current={current === row.key || undefined}
            title={[row.agent, row.where, kindLabel(row)].filter(Boolean).join(' · ')} className={ROW}>
            <AgentTile name={row.agent} working label={`${row.agent}, working`} />
            <span className={TITLE}>{row.name}</span>
            <span className={AFTER}>{spaceOf(row)}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}

/** How many next runs the Inbox shows; Tasks › Routines has them all. */
export const NEXT_RUNS_SHOWN = 3;

/** When a next run runs and which agent runs it: "13:00 · Atlas", "6 Dec 08:00 · Otto". */
export const runLine = (task: Pick<BoardTask, 'nextRunAt' | 'delegate'>, now: number): string =>
  [when(task.nextRunAt, now), task.delegate ? agentName(task.delegate) : ''].filter(Boolean).join(' · ');

/**
 * The Inbox's Next runs, under Running (Dominik 2026-12-04): the three tasks whose schedule runs soonest, on every
 * space, one line each: a dotted ring, the task, when and which agent. Where and how it repeats are in the tooltip.
 * "All schedules ›" in the band opens Tasks › Routines, when the page gives a way there.
 */
export function NextRuns({ tasks, now, current, onOpen, onAllSchedules }: {
  tasks: BoardTask[];
  now: number;
  /** The task open next to the list. */
  current: string | null;
  onOpen: (task: BoardTask) => void;
  /** Opens every schedule (Tasks › Routines); without it the band has no link. */
  onAllSchedules?: () => void;
}) {
  return (
    <aside aria-label="Next runs" className="-mt-px flex shrink-0 flex-col">
      <Band name="Next runs">
        <span className="flex-1" />
        {onAllSchedules && (
          <button type="button" onClick={onAllSchedules}
            className={cn('min-h-(--target-min) text-ui font-normal text-muted-foreground underline underline-offset-2 hover:text-foreground', FOCUS)}>
            All schedules<span aria-hidden> ›</span>
          </button>
        )}
      </Band>
      {tasks.length === 0
        ? <p className="m-0 px-3.5 py-2 text-ui text-muted-foreground">Nothing scheduled</p>
        : tasks.slice(0, NEXT_RUNS_SHOWN).map((task) => (
          <button key={task.id} type="button" onClick={() => onOpen(task)} aria-current={current === task.id || undefined}
            title={[task.spaceName, repeats(task) ? repeatsText(task.schedule) : 'Once'].filter(Boolean).join(' · ')} className={ROW}>
            <StateIcon kind="planned" className="justify-self-center" />
            <span className={TITLE}>{taskName(task)}</span>
            <time className={AFTER}>{runLine(task, now)}</time>
          </button>
        ))}
    </aside>
  );
}

/**
 * The phone Inbox's pinned Running bar (decision phone-inbox-layout, mockup v4): Running and Next runs folded into one
 * bar at the bottom, "Running 3" over the next run, which opens both in a bottom sheet. Grey as their bands: nothing to do.
 */
export function RunningBar({ rows, next, now, onOpen }: { rows: WorkingRow[]; next: BoardTask | undefined; now: number; onOpen: () => void }) {
  const line = next ? `Next ${[when(next.nextRunAt, now), taskName(next), next.delegate ? agentName(next.delegate) : ''].filter(Boolean).join(' · ')}` : 'Nothing scheduled';
  return (
    <button type="button" aria-haspopup="dialog" onClick={onOpen} aria-label={`Running ${rows.length}. ${line}. Show running and next runs`}
      className={cn('flex min-h-(--size-phone-bar) w-full items-center gap-2.5 border-t border-border bg-(--color-v2-band) py-1 pr-1 pl-3.5 text-left text-ui', FOCUS)}>
      <StateIcon kind={rows.length > 0 ? 'working' : 'planned'} className={cn('mx-1', rows.length > 0 && 'animate-(--animate-v2-pulse)')} />
      <span className="flex min-w-0 flex-1 flex-col leading-4">
        <b className="font-semibold">{rows.length > 0 ? `Running ${rows.length}` : 'No agent is working'}</b>
        <span className="truncate text-(--color-v2-faint)">{line}</span>
      </span>
      <span aria-hidden className="grid size-(--target-touch) shrink-0 place-items-center text-muted-foreground"><ChevronUp className="size-4" strokeWidth={1.8} /></span>
    </button>
  );
}
