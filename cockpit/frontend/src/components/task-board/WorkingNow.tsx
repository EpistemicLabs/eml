// The Inbox's Running and Next runs: pinned under the
// Inbox list on every width, each under a grey band with its count; in the Inbox column each folds with its arrow, and
// every member's cockpit remembers its own choice (open at first). Both follow the Inbox's space filter. Running: the
// agents working now, its band says how many; a row is one line: the agent's tile with its pulsing dot, the task, the
// space. Next runs: the three tasks whose schedule runs soonest; a row is one line: a dotted ring (planned, as "next"
// in the task's timeline), the task, when it runs and which agent. "All schedules ›" opens Tasks › Routines. A row
// opens next to the list as an Inbox item does. Grey: agents working need nothing. Who, where and what kind sit in a row's tooltip.
// A session waiting for a command it started is a Running row too.
import { type ReactNode, useState } from 'react';
import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react';

import { StateIcon } from '@/components/task-tree/StateIcon';
import { agentName, type BoardTask, repeats, repeatsText, taskName, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import type { WorkingRow } from '@/lib/working-now';
import { AgentTile, FOCUS } from '@/shared/view/ui';

import { BAND } from './parts';

/** A one-line run row: the tile or state icon | the task | where or when, as wide as its text. */
const ROW = cn('grid h-(--size-v2-run-row) max-md:h-(--target-touch) w-full shrink-0 grid-cols-(--grid-inbox-run) items-center gap-2 px-3.5 text-left text-ui hover:bg-(--color-v2-hover) aria-[current=true]:bg-(--color-v2-selected)', FOCUS);
const TITLE = 'min-w-0 truncate text-foreground';
const AFTER = 'whitespace-nowrap text-(--color-v2-faint) tabular-nums';

/**
 * Whether Running or Next runs is folded on this cockpit (Dominik 2026-12-07): open by default, so they stay in view
 * until someone folds them; each member's cockpit keeps its own choice. Folded, the band still shows the count.
 */
const FOLDS_KEY = 'cockpit-inbox-run-folds';
type RunFold = 'running' | 'next';
function readFolded(): Set<RunFold> {
  try { return new Set(JSON.parse(localStorage.getItem(FOLDS_KEY) ?? '[]') as RunFold[]); } catch { return new Set(); }
}
export function useRunFold(name: RunFold): { open: boolean; toggle: () => void } {
  const [folded, setFolded] = useState(readFolded);
  const toggle = () => setFolded((now) => {
    const next = readFolded();
    if (next.has(name)) next.delete(name); else next.add(name);
    try { localStorage.setItem(FOLDS_KEY, JSON.stringify([...next])); } catch { /* per viewer only */ }
    return next;
  });
  return { open: !folded.has(name), toggle };
}

/**
 * A pinned band under the Inbox list: the name and its count, then what the section adds (a link). With `fold` the
 * name and count are one button with the arrow, as Unread answers has it.
 */
function Band({ name, id, count, fold, children }: { name: string; id?: string; count?: number; fold?: { open: boolean; toggle: () => void }; children?: ReactNode }) {
  const Chevron = fold?.open === false ? ChevronRight : ChevronDown;
  const label = (
    <>
      {fold && <Chevron aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
      <h2 id={id} className="m-0 text-ui font-semibold">{name}</h2>
      {count !== undefined && <span className="font-normal tabular-nums text-(--color-v2-faint)">{count}</span>}
    </>
  );
  return (
    <header className={cn(BAND, 'h-(--size-v2-band) max-md:h-(--target-touch) shrink-0 px-3.5')}>
      {fold
        ? <button type="button" aria-expanded={fold.open} onClick={fold.toggle} className={cn('flex min-w-0 flex-1 items-center gap-2 self-stretch text-left', FOCUS)}>{label}</button>
        : label}
      {children}
    </header>
  );
}

const kindLabel = (row: WorkingRow) => (row.kind === 'member' ? `on ${row.member}'s cockpit` : row.kind);

/** The space a Running row works in: its task's, else where the session sits. */
const spaceOf = (row: WorkingRow) => row.task?.spaceName || row.where;

export function Running({ rows, current, onOpen, headingId, foldable = false }: {
  rows: WorkingRow[];
  /** The Inbox column folds it (the phone sheet shows it whole). */
  foldable?: boolean;
  /** The band's heading id, for a sheet it names. */
  headingId?: string;
  /** The row open next to the list. */
  current: string | null;
  onOpen: (row: WorkingRow) => void;
}) {
  const fold = useRunFold('running');
  const open = !foldable || fold.open;
  return (
    <aside aria-label="Running" className="-mt-px flex max-h-(--size-inbox-running) shrink-0 flex-col">
      <Band name="Running" id={headingId} count={rows.length} {...(foldable ? { fold } : {})} />
      {open && <div className="min-h-0 overflow-y-auto">
        {rows.length === 0 && <p className="m-0 px-3.5 py-2 text-ui text-muted-foreground">No agent is working</p>}
        {rows.map((row) => (
          <button key={row.key} type="button" onClick={() => onOpen(row)} aria-current={current === row.key || undefined}
            title={[row.agent, row.where, kindLabel(row)].filter(Boolean).join(' · ')} className={ROW}>
            {/* No pulsing dot: every row under Running works (Dominik 2026-12-10). */}
            <AgentTile name={row.agent} label={`${row.agent}, working`} />
            <span className={TITLE}>{row.name}</span>
            {/* A run on another member's cockpit says whose, in view (Dominik 2026-12-07). */}
            <span className={AFTER}>{row.kind === 'member' && row.member ? `${agentName(row.member)} · ${spaceOf(row)}` : spaceOf(row)}</span>
          </button>
        ))}
      </div>}
    </aside>
  );
}

/** How many next runs the Inbox shows; Tasks › Routines has them all. */
export const NEXT_RUNS_SHOWN = 3;

/** When a next run runs and which agent runs it: "13:00 · Atlas", "6 Dec 08:00 · Otto". */
export const runLine = (task: Pick<BoardTask, 'nextRunAt' | 'agent'>, now: number): string =>
  [when(task.nextRunAt, now), task.agent ? agentName(task.agent) : ''].filter(Boolean).join(' · ');

/**
 * The Inbox's Next runs, under Running (Dominik 2026-12-04): the three tasks whose schedule runs soonest, in the
 * Inbox's space (every space by default), one line each: a dotted ring, the task, when and which agent. Where and how
 * it repeats are in the tooltip.
 * "All schedules ›" in the band opens Tasks › Routines, when the page gives a way there.
 */
export function NextRuns({ tasks, now, current, onOpen, onAllSchedules, foldable = false }: {
  tasks: BoardTask[];
  /** The Inbox column folds it (the phone sheet shows it whole). */
  foldable?: boolean;
  now: number;
  /** The task open next to the list. */
  current: string | null;
  onOpen: (task: BoardTask) => void;
  /** Opens every schedule (Tasks › Routines); without it the band has no link. */
  onAllSchedules?: () => void;
}) {
  const fold = useRunFold('next');
  const open = !foldable || fold.open;
  return (
    <aside aria-label="Next runs" className="-mt-px flex shrink-0 flex-col">
      <Band name="Next runs" count={tasks.length} {...(foldable ? { fold } : {})}>
        {!foldable && <span className="flex-1" />}
        {onAllSchedules && (
          <button type="button" onClick={onAllSchedules}
            className={cn('min-h-(--target-min) text-ui font-normal text-muted-foreground underline underline-offset-2 hover:text-foreground', FOCUS)}>
            All schedules<span aria-hidden> ›</span>
          </button>
        )}
      </Band>
      {!open ? null : tasks.length === 0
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
  const line = next ? `Next ${[when(next.nextRunAt, now), taskName(next), next.agent ? agentName(next.agent) : ''].filter(Boolean).join(' · ')}` : 'Nothing scheduled';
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
