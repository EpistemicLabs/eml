// Routines (decision e02ee820): one table of the tasks with repeating times, sorted by the next run, no sections,
// only as wide as its content needs. A failed last run carries the red state icon (decision 6112ec0e). Space and people
// narrow it (decision 48f64fbb). Routines show only here, never on the Mine or Team board (decision b4bcdaad).
import { useMemo } from 'react';

import { StateIcon } from '@/components/task-tree/StateIcon';
import { projectNameOf } from '@/lib/open-task';
import { agentsOf, type Board, type BoardTask, resolveFilter, routineRows, taskName, workerOf } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { Empty, FOCUS } from '@/shared/view/ui';
import { useTaskFilter } from '@/stores/useTaskFilterStore';

import { Mission, WorkerChip } from './parts';

const ROW = 'grid grid-cols-(--grid-routines-row) items-center gap-4 px-5 max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-2';
const WIDE = 'max-md:hidden';

export function RoutinesView({ board, now, onOpen }: { board: Board; now: number; onOpen: (task: BoardTask) => void }) {
  const filter = resolveFilter(useTaskFilter(), board.spaces);
  const rows = useMemo(() => routineRows(board, filter, now), [board, filter, now]);
  const agents = useMemo(() => agentsOf(board), [board]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div role="table" aria-label="Routines" className="w-full max-w-(--container-routines) py-1">
        <div role="row" className={cn(ROW, 'h-8.5 border-b border-border text-caption font-semibold text-muted-foreground')}>
          <span role="columnheader" className="max-md:order-2">Next run</span>
          <span role="columnheader" className="max-md:order-1">Routine</span>
          <span role="columnheader" className={WIDE}>Repeats</span>
          <span role="columnheader" className={WIDE}>Last run</span>
          <span role="columnheader" className={WIDE}>Mission</span>
          <span role="columnheader" className={WIDE}>Who</span>
        </div>
        {rows.length === 0 && <div className="px-5 py-4"><Empty>No routines.</Empty></div>}
        {rows.map((r) => (
          <button key={`${r.task.spaceId}/${r.task.id}`} type="button" role="row" data-task={r.task.id} onClick={() => onOpen(r.task)}
            className={cn(ROW, 'h-10 w-full border-b border-border text-left hover:bg-(--color-v2-hover)', FOCUS)}>
            <span role="cell" className={cn('flex items-center gap-1.5 whitespace-nowrap text-ui tabular-nums max-md:order-2', r.running ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
              {r.running && <StateIcon kind="working" />}
              {r.next}
            </span>
            <span role="cell" className="truncate text-body font-medium max-md:order-1"><span aria-hidden>↻ </span><span>{taskName(r.task)}</span></span>
            <span role="cell" title={r.repeats} className={cn(WIDE, 'truncate text-ui text-muted-foreground')}>{r.repeats}</span>
            <span role="cell" title={r.last} className={cn(WIDE, 'flex min-w-0 items-center gap-1.5 text-ui text-muted-foreground')}>
              {r.failed && <StateIcon kind="stopped" label="Last run failed" />}
              <span className="truncate">{r.last}</span>
            </span>
            <span role="cell" className={cn(WIDE, 'min-w-0')}><Mission name={projectNameOf(board, r.task)} /></span>
            <span role="cell" className={cn(WIDE, 'flex min-w-0')}><WorkerChip worker={workerOf(r.task, board.viewer, agents)} /></span>
          </button>
        ))}
      </div>
    </div>
  );
}
