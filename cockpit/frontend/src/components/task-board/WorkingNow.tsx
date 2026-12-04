// The Inbox's Running (decisions 5b787b23, 94981205, redesign-slice-3-inplace-build-choices): the agents working now
// on every space, pinned under the Inbox list on every width, set off by a grey band with no dot; it can be shown or
// hidden. A row is alpha's Working now row: the agent's letter, the task, where, what kind, how long, and the status
// line or the command it waits for. It opens next to the list as an Inbox item does. Grey: agents working need nothing.
// A session waiting for a command it started is a row too, with the working hue but no pulse.
import { cn } from '@/lib/utils';
import { commandLine, type WorkingRow, workingCount, workingFor } from '@/lib/working-now';
import { Chip, Dot, FOCUS, LABEL } from '@/shared/view/ui';

import { ColumnGlyph } from './parts';

function Letter({ row }: { row: WorkingRow }) {
  return (
    <span title={row.agent} className="relative inline-grid size-6 shrink-0 place-items-center rounded-full bg-status-agent text-ui font-bold text-background">
      {row.letter}
      <span className="absolute -right-0.5 -bottom-0.5 inline-grid rounded-full bg-card p-px"><Dot hue="agent" live={!row.command} /></span>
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
      <header className={cn(LABEL, 'flex h-7 shrink-0 items-center gap-2 bg-muted pr-1.5 pl-3 text-foreground')}>
        <ColumnGlyph column="running" className="size-3.5" />
        <h2 className="m-0 shrink-0 text-caption font-semibold">Running</h2>
        <span className="truncate font-medium tabular-nums text-muted-foreground">{workingCount(rows)}</span>
        <button type="button" onClick={onToggle} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} running`}
          className={cn('ml-auto rounded-md px-1.5 text-caption font-medium normal-case tracking-normal text-muted-foreground hover:text-foreground', FOCUS)}>
          {open ? 'Hide' : 'Show'}
        </button>
      </header>
      {open && (
        <div className="min-h-0 overflow-y-auto">
          {rows.length === 0 && <p className="m-0 px-3 py-2 text-ui text-muted-foreground">No agent is working</p>}
          {rows.map((row) => (
            <button
              key={row.key}
              type="button"
              onClick={() => onOpen(row)}
              aria-current={current === row.key || undefined}
              className={cn('grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 border-t border-border px-3 py-2 text-left first:border-t-0 hover:bg-muted/60 aria-[current=true]:bg-muted', FOCUS)}
            >
              <Letter row={row} />
              <span className="truncate text-ui font-semibold">{row.name}</span>
              <span className="col-start-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted-foreground">
                {row.where && <span className="min-w-0 truncate">{row.where}</span>}
                <Chip>{kindLabel(row)}</Chip>
                {row.since && !row.command && <time title="Working since the turn started" className="tabular-nums">{workingFor(row.since, now)}</time>}
              </span>
              <span className="col-start-2 line-clamp-1 text-caption text-muted-foreground">
                {row.command ? commandLine(row.command, now) : row.waiting ?? (row.step ? <><span className="font-medium text-foreground">Now:</span> {row.step}</> : 'No status line yet')}
              </span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
