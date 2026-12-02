// The list: the same columns as sections, one row per task, every row on one line (decision
// tasks-list-one-line-rows): title | status cell (the "Waiting · …" text or the red "!" note first, then the status
// line, then steps) | mission | who | time. Only as wide as --size-v2-list (mockup TasksListV2).
import { type Board, type BoardTask, NEEDS_OK, taskName } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import { Bang, ColumnGlyph, Mission, WorkerChip } from './parts';
import { timeOf } from './TaskCard';
import { missionOf, redNote, statusText, stepsText, type V2Column, waitingText, workerOf } from './tasksModel';

export function TasksList({ board, columns, agents, now, movedId, onOpen }: {
  board: Board;
  columns: Array<{ key: V2Column; name: string; tasks: BoardTask[] }>;
  agents: ReadonlySet<string>;
  now: number;
  movedId: string | null;
  onOpen: (task: BoardTask) => void;
}) {
  return (
    <div className="w-full max-w-(--size-v2-list) py-2">
      {columns.filter((c) => c.tasks.length > 0).map((col) => (
        <section key={col.key} aria-label={col.name}>
          <h2 className="m-0 mt-2 flex h-8 items-center gap-2 border-b border-border px-5 text-body font-semibold">
            <ColumnGlyph column={col.key} />
            {col.name}
            <span className="text-ui font-medium tabular-nums text-(--color-v2-faint)">{col.tasks.length}</span>
          </h2>
          {col.tasks.map((t) => <Row key={`${t.spaceId}:${t.id}`} task={t} board={board} agents={agents} now={now} moved={movedId === t.id} onOpen={onOpen} />)}
        </section>
      ))}
    </div>
  );
}

function Row({ task, board, agents, now, moved, onOpen }: { task: BoardTask; board: Board; agents: ReadonlySet<string>; now: number; moved: boolean; onOpen: (task: BoardTask) => void }) {
  const wait = waitingText(task, board.viewer);
  const note = redNote(task);
  const status = statusText(task, now);
  const steps = stepsText(task);
  return (
    <button type="button" data-task={task.id} onClick={() => onOpen(task)}
      className={cn('grid h-9 w-full grid-cols-(--grid-v2-list-row) items-center gap-4 border-b border-border px-5 text-left hover:bg-card', FOCUS, wait?.you && 'shadow-(--shadow-v2-you)', moved && 'animate-arrive')}>
      <span className="min-w-0 truncate text-body font-medium">{taskName(task)}</span>
      <span className="flex min-w-0 items-center gap-1.5 overflow-hidden text-ui whitespace-nowrap text-muted-foreground">
        {wait && <><span className={cn('shrink-0 font-medium', wait.you ? 'text-you-ink' : 'text-muted-foreground')}>{wait.text}</span>{(note || status || steps) && <span aria-hidden className="text-(--color-v2-faint)">·</span>}</>}
        {note && <span className="flex shrink-0 items-center gap-1.5"><Bang />{note}</span>}
        {!note && status && <span className="min-w-0 truncate">{status}</span>}
        {task.needsOk && <span className="shrink-0 font-medium text-you-ink">· {NEEDS_OK}</span>}
        {steps && <span className="shrink-0 text-caption font-medium tabular-nums text-(--color-v2-faint)">{steps}</span>}
      </span>
      <Mission name={missionOf(board, task)} />
      <span className="flex min-w-0"><WorkerChip worker={workerOf(task, board.viewer, agents)} /></span>
      <span className="truncate text-right text-caption whitespace-nowrap tabular-nums text-(--color-v2-faint)">{timeOf(task, now)}</span>
    </button>
  );
}
