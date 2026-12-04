// The Inbox's Running (decisions 5b787b23, 94981205, redesign-slice-3-inplace-build-choices): the agents working now
// on every space, pinned under the Inbox list on every width, set off by a grey band with no dot; it can be shown or
// hidden; its band says only how many. A row looks like an Inbox row (option P): the agent's letter in the sign square,
// the task, how long, and the status line or the command it waits for; where and what kind sit in its tooltip. It opens
// next to the list as an Inbox item does. Grey: agents working need nothing.
// A session waiting for a command it started is a row too. The sign square shows what kind of session it is.
import { Bot, Clock, LayoutGrid, User } from 'lucide-react';

import { agentName, type BoardColumn, type BoardTask, isDue, repeats, repeatsText, taskName, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { commandLine, type WorkingRow, workingFor } from '@/lib/working-now';
import { Chip, FOCUS } from '@/shared/view/ui';

import { BAND, ColumnGlyph } from './parts';

/** What kind of session works, as the Inbox row's sign square (option P): a desk's, a worker's, or another member's. */
const KIND_ICON = { desk: LayoutGrid, worker: Bot, member: User } as const;
const KIND_NAME = { desk: 'On a desk', worker: 'Worker', member: 'On another cockpit' } as const;

function KindSign({ row }: { row: WorkingRow }) {
  const Icon = KIND_ICON[row.kind];
  return (
    <span aria-hidden title={KIND_NAME[row.kind]} className={SIGN}>
      <Icon className="size-3" strokeWidth={2} />
    </span>
  );
}

const SIGN = 'row-span-2 grid size-5 place-items-center self-start rounded-md border border-border bg-card text-muted-foreground';
const ROW = cn('grid w-full grid-cols-(--grid-inbox-row) gap-x-2.5 gap-y-px rounded-lg px-3 py-2.5 text-left hover:bg-muted/40 aria-[current=true]:bg-muted/60', FOCUS);
const TITLE = 'col-start-2 row-start-1 line-clamp-2 min-w-0 text-body leading-4.5 font-medium break-words text-foreground';
const TIME = 'col-start-3 row-span-2 row-start-1 self-start text-right text-caption leading-4.5 whitespace-nowrap text-(--color-v2-faint) tabular-nums';
const LINE = 'col-start-2 row-start-2 min-w-0 truncate text-ui text-(--color-v2-faint)';

/** A pinned fold's band under the Inbox list: glyph, name, how many, and Hide / Show. */
function Band({ column, name, count, open, onToggle }: { column: BoardColumn; name: string; count: number; open: boolean; onToggle: () => void }) {
  return (
    <header className={cn(BAND, 'h-7.5 shrink-0 pr-1.5 pl-3')}>
      <ColumnGlyph column={column} className="size-3.5" />
      <h2 className="m-0 text-ui font-semibold">{name}</h2>
      <span className="text-caption font-medium tabular-nums text-muted-foreground">{count}</span>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${name.toLowerCase()}`}
        className={cn('ml-auto rounded-md px-1.5 text-caption font-medium text-muted-foreground hover:text-foreground', FOCUS)}>
        {open ? 'Hide' : 'Show'}
      </button>
    </header>
  );
}

const kindLabel = (row: WorkingRow) => (row.kind === 'member' ? `on ${row.member}'s cockpit` : row.kind);

export function Running({ rows, now, current, open, onToggle, onOpen }: {
  rows: WorkingRow[];
  now: number;
  /** The row open next to the list. */
  current: string | null;
  open: boolean;
  onToggle: () => void;
  onOpen: (row: WorkingRow) => void;
}) {
  return (
    <aside aria-label="Running" className="flex max-h-(--size-inbox-running) shrink-0 flex-col">
      <Band column="running" name="Running" count={rows.length} open={open} onToggle={onToggle} />
      {open && (
        <div className="min-h-0 overflow-y-auto">
          {rows.length === 0 && <p className="m-0 px-3 py-2 text-ui text-muted-foreground">No agent is working</p>}
          {rows.length > 0 && (
            <div className="flex flex-col p-1.5">
              {rows.map((row) => (
                // Laid out as an Inbox row (option P): sign, the task on up to two lines, how long in the time column,
                // one faint line with what it does now. Where it runs and what kind is in the row's tooltip.
                <button
                  key={row.key}
                  type="button"
                  onClick={() => onOpen(row)}
                  aria-current={current === row.key || undefined}
                  title={[row.agent, row.where, kindLabel(row)].filter(Boolean).join(' · ')}
                  className={ROW}
                >
                  <KindSign row={row} />
                  <span className={TITLE}>{row.name}</span>
                  <span className={TIME}>
                    {row.since && !row.command && <time title="Working since the turn started">{workingFor(row.since, now)}</time>}
                  </span>
                  <span className={LINE}>
                    {/* A run on another member's cockpit says whose (Dominik 2026-12-04). */}
                    {row.kind === 'member' && row.member && <Chip className="mr-1.5 align-[1px]">{agentName(row.member)}'s cockpit</Chip>}
                    {row.command ? commandLine(row.command, now) : row.waiting ?? row.step ?? 'No status line yet'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

/** How many next runs the Inbox shows; the Tasks page's Scheduled has them all. */
export const NEXT_RUNS_SHOWN = 3;

/**
 * The Inbox's Next runs, under Running (Dominik 2026-12-04): the three tasks whose schedule runs soonest, on every
 * space, laid out as Inbox rows: a clock in the sign square, the task, when it runs (due when it is past), and how it
 * repeats. The band counts all of them. A row opens the task next to the list.
 */
export function NextRuns({ tasks, now, current, open, onToggle, onOpen }: {
  tasks: BoardTask[];
  now: number;
  /** The task open next to the list. */
  current: string | null;
  open: boolean;
  onToggle: () => void;
  onOpen: (task: BoardTask) => void;
}) {
  return (
    <aside aria-label="Next runs" className="-mt-px flex shrink-0 flex-col">
      <Band column="scheduled" name="Next runs" count={tasks.length} open={open} onToggle={onToggle} />
      {open && (
        tasks.length === 0
          ? <p className="m-0 px-3 py-2 text-ui text-muted-foreground">Nothing scheduled</p>
          : (
            <div className="flex flex-col p-1.5">
              {tasks.slice(0, NEXT_RUNS_SHOWN).map((task) => (
                <button key={task.id} type="button" onClick={() => onOpen(task)} aria-current={current === task.id || undefined}
                  title={task.spaceName || undefined} className={ROW}>
                  <span aria-hidden className={SIGN}><Clock className="size-3" strokeWidth={2} /></span>
                  <span className={TITLE}>{taskName(task)}</span>
                  <time className={TIME}>{isDue(task.nextRunAt, now) ? 'due ' : ''}{when(task.nextRunAt, now)}</time>
                  <span className={LINE}>{repeats(task) ? repeatsText(task.schedule) : 'Once'}</span>
                </button>
              ))}
            </div>
          )
      )}
    </aside>
  );
}
