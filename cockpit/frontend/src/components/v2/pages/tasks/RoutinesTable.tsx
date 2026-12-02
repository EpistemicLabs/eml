// The Routines tab: one table, Next run · Routine · Repeats · Last run · Mission · Who, sorted by the next run, no
// sections and no grouping, only as wide as --size-v2-routines (decision routines-tab-flat-by-next-run, mockup
// TasksRoutinesV2). A routine's runs show only here; when one needs the viewer it goes to the Inbox.
import { Repeat } from 'lucide-react';

import { type Board, type BoardTask, taskName } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import { Bang, Mission, WorkerChip } from './parts';
import { missionOf, type RoutineRow, workerOf } from './tasksModel';

const ROW = 'grid w-full grid-cols-(--grid-v2-routine-row) items-center gap-4 px-5';

export function RoutinesTable({ board, rows, agents, onOpen }: { board: Board; rows: RoutineRow[]; agents: ReadonlySet<string>; onOpen: (task: BoardTask) => void }) {
  return (
    <div role="table" aria-label="Routines" className="w-full max-w-(--size-v2-routines) py-1">
      <div role="row" className={cn(ROW, 'h-8 border-b border-border text-caption font-semibold text-(--color-v2-faint)')}>
        {['Next run', 'Routine', 'Repeats', 'Last run', 'Mission', 'Who'].map((h) => <span key={h} role="columnheader">{h}</span>)}
      </div>
      {rows.length === 0 && <p className="m-0 px-5 py-3 text-ui text-muted-foreground">No routines here.</p>}
      {rows.map((r) => (
        <button key={`${r.task.spaceId}:${r.task.id}`} type="button" role="row" onClick={() => onOpen(r.task)}
          className={cn(ROW, 'h-10 border-b border-border text-left hover:bg-card', FOCUS)}>
          <span role="cell" className={cn('flex min-w-0 items-center gap-1.5 truncate text-ui tabular-nums', r.running ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
            {r.running && <i aria-hidden className="size-(--size-v2-dot) shrink-0 animate-(--animate-v2-pulse) rounded-full bg-foreground" />}
            {r.next}
          </span>
          <span role="cell" className="flex min-w-0 items-center gap-1.5 text-body font-medium">
            <Repeat aria-hidden className="size-3.5 shrink-0 text-(--color-v2-faint)" strokeWidth={1.8} />
            <span className="min-w-0 truncate">{taskName(r.task)}</span>
          </span>
          <span role="cell" className="min-w-0 truncate text-ui text-muted-foreground">{r.rhythm}</span>
          <span role="cell" className="flex min-w-0 items-center gap-1.5 text-ui text-muted-foreground">
            {r.failed && <Bang />}
            <span className="min-w-0 truncate">{r.last}</span>
          </span>
          <span role="cell" className="min-w-0"><Mission name={missionOf(board, r.task)} /></span>
          <span role="cell" className="flex min-w-0"><WorkerChip worker={workerOf(r.task, board.viewer, agents)} /></span>
        </button>
      ))}
      <p className="m-0 px-5 py-3.5 text-ui text-(--color-v2-faint)">A routine is a task that repeats. Its runs show up only here; when one needs you, it goes to the Inbox.</p>
    </div>
  );
}
