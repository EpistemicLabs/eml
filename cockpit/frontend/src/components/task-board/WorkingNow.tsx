// The Inbox's Running (decisions 5b787b23, 94981205, redesign-slice-3-inplace-build-choices): the agents working now
// on every space, pinned under the Inbox list on every width, set off by a grey band with no dot; it can be shown or
// hidden; its band says only how many. A row looks like an Inbox row (option P): the agent's letter in the sign square,
// the task, how long, and the status line or the command it waits for; where and what kind sit in its tooltip. It opens
// next to the list as an Inbox item does. Grey: agents working need nothing.
// A session waiting for a command it started is a row too, with the working hue but no pulse.
import { cn } from '@/lib/utils';
import { commandLine, type WorkingRow, workingFor } from '@/lib/working-now';
import { Dot, FOCUS, LABEL } from '@/shared/view/ui';

import { ColumnGlyph } from './parts';

/** The agent's letter in the Inbox row's sign square (option P), neutral: agents working need nothing; a dot at its corner pulses while it works. */
function Letter({ row }: { row: WorkingRow }) {
  return (
    <span aria-hidden title={row.agent} className="relative row-span-2 grid size-5 place-items-center self-start rounded-md border border-border bg-card text-caption font-semibold text-foreground">
      {row.letter}
      <span className="absolute -right-1 -bottom-1 inline-grid rounded-full bg-card p-px"><Dot hue="agent" live={!row.command} /></span>
    </span>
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
    <aside aria-label="Running" className="flex max-h-(--size-inbox-running) shrink-0 flex-col border-t border-border">
      <header className={cn(LABEL, 'flex h-7 shrink-0 items-center gap-2 bg-(--color-v2-sidebar) pr-1.5 pl-3 text-foreground')}>
        <ColumnGlyph column="running" className="size-3.5" />
        <h2 className="m-0 text-caption font-semibold">Running</h2>
        <span className="font-medium tabular-nums text-muted-foreground">{rows.length}</span>
        <button type="button" onClick={onToggle} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} running`}
          className={cn('ml-auto rounded-md px-1.5 text-caption font-medium normal-case tracking-normal text-muted-foreground hover:text-foreground', FOCUS)}>
          {open ? 'Hide' : 'Show'}
        </button>
      </header>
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
                  title={[row.where, kindLabel(row)].filter(Boolean).join(' · ')}
                  className={cn('grid w-full grid-cols-(--grid-inbox-row) gap-x-2.5 gap-y-px rounded-lg px-3 py-2.5 text-left hover:bg-muted/40 aria-[current=true]:bg-muted/60', FOCUS)}
                >
                  <Letter row={row} />
                  <span className="col-start-2 row-start-1 line-clamp-2 min-w-0 text-body leading-4.5 font-medium break-words text-foreground">{row.name}</span>
                  <span className="col-start-3 row-span-2 row-start-1 self-start text-right text-caption leading-4.5 whitespace-nowrap text-(--color-v2-faint) tabular-nums">
                    {row.since && !row.command && <time title="Working since the turn started">{workingFor(row.since, now)}</time>}
                  </span>
                  <span className="col-start-2 row-start-2 min-w-0 truncate text-ui text-(--color-v2-faint)">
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
