// Running, pinned to the bottom of the Inbox's left column (decisions inbox-left-column-and-headers,
// redesign-slice-3-build-choices): the agents working now on every space, set off by a grey band, no dot in the
// heading; it can be shown or hidden. A row shows what alpha's Working now shows: the task, who runs it, how long,
// and the status line or the command it waits for. A row opens as an Inbox item does.
import { commandLine, type WorkingRow, workingCount, workingFor } from '@/lib/working-now';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import { runningWho } from './inboxModel';

export function RunningBox({ rows, now, open, current, onToggle, onOpen }: {
  rows: WorkingRow[];
  now: number;
  open: boolean;
  /** The row that is open. */
  current: string | null;
  onToggle: () => void;
  onOpen: (row: WorkingRow) => void;
}) {
  return (
    <aside aria-label="Running" className="flex max-h-(--size-v2-running-max) shrink-0 flex-col border-t border-border bg-(--color-v2-column)">
      <header className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border bg-(--color-v2-picked) pr-1.5 pl-3.5">
        <h2 className="m-0 text-caption font-semibold tracking-wide text-(--color-v2-faint) uppercase">Running</h2>
        <span className="text-caption tabular-nums text-(--color-v2-faint)">{workingCount(rows)}</span>
        <button type="button" onClick={onToggle} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} running`}
          className={cn('ml-auto rounded-md px-1.5 text-caption font-medium text-muted-foreground hover:text-foreground', FOCUS)}>
          {open ? 'Hide' : 'Show'}
        </button>
      </header>
      {open && (
        <div className="min-h-0 overflow-y-auto py-1">
          {rows.length === 0 && <p className="m-0 px-3.5 py-1.5 text-ui text-muted-foreground">No agent is working</p>}
          {rows.map((row) => (
            <button key={row.key} type="button" aria-current={current === row.key} onClick={() => onOpen(row)}
              className={cn('flex w-full min-w-0 flex-col py-1 pr-3 pl-3.5 text-left hover:bg-muted aria-[current=true]:bg-muted', FOCUS)}>
              <span className="flex min-w-0 items-center gap-1.5 text-ui">
                <span aria-hidden className={cn('size-(--size-v2-dot) shrink-0 rounded-full', row.command ? 'bg-(--color-v2-faint)' : 'animate-(--animate-v2-pulse) bg-foreground')} />
                <span className="min-w-0 flex-1 truncate">{row.name}</span>
                <span className="shrink-0 truncate text-muted-foreground">{runningWho(row)}</span>
                {row.since && !row.command && <time title="Working since the turn started" className="shrink-0 text-caption tabular-nums text-(--color-v2-faint)">{workingFor(row.since, now)}</time>}
              </span>
              <span className="truncate pl-3 text-caption text-muted-foreground">
                {row.command ? commandLine(row.command, now) : row.waiting ?? (row.step ? `Now: ${row.step}` : 'No status line yet')}
              </span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
