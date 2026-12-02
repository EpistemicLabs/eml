// A task card on the new board (decision tasks-card-fields-v2, mockup TasksBoardV2 with footer G), top to bottom:
// "↳ parent"; title (one line); "Waiting · …" (orange when it waits on the viewer, with an orange stripe); the status
// line (one line); while an agent works a bar without numbers, and the open steps; "from …"; a footer with the
// mission, one worker chip and the time; the red "!" note when it is stuck. No due or high chip, no command note.
import { type Board, type BoardTask, cardTime, NEEDS_OK, originName, taskName, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import { Bang, Mission, WorkerChip } from './parts';
import { missionOf, parentName, redNote, statusText, stepsText, v2Column, waitingText, workerOf } from './tasksModel';

/** The time on a card: alpha's (the event that put it there, or the next run); a closed task when it closed. */
export function timeOf(task: BoardTask, now: number): string {
  if (task.closedAt) return `closed ${when(task.closedAt, now)}`;
  return cardTime(task, now)?.label ?? '';
}

export interface CardProps {
  task: BoardTask;
  board: Board;
  agents: ReadonlySet<string>;
  now: number;
  moved?: boolean;
  onOpen: (task: BoardTask) => void;
}

export function TaskCard({ task, board, agents, now, moved, onOpen }: CardProps) {
  const column = v2Column(task);
  const parent = parentName(task, board);
  const wait = waitingText(task, board.viewer);
  const status = statusText(task, now);
  const note = redNote(task);
  const steps = stepsText(task);
  const from = originName(task, board);
  const done = column === 'done';
  return (
    <button type="button" data-task={task.id} onClick={() => onOpen(task)}
      className={cn('flex w-full min-w-0 flex-col gap-1 rounded-lg border border-border bg-card px-2.5 py-2 text-left hover:border-border-strong', FOCUS, wait?.you && 'shadow-(--shadow-v2-you)', moved && 'animate-arrive')}>
      {parent && <span className="min-w-0 truncate text-caption text-(--color-v2-faint)">↳ {parent}</span>}
      <span className={cn('min-w-0 truncate text-body font-medium', done && 'text-(--color-v2-faint)')}>{taskName(task)}</span>
      {wait && <span className={cn('min-w-0 truncate text-ui font-medium', wait.you ? 'text-you-ink' : 'text-muted-foreground')}>{wait.text}</span>}
      {status && <span className="min-w-0 truncate text-ui text-muted-foreground">{status}</span>}
      {task.needsOk && <span className="min-w-0 truncate text-ui font-medium text-you-ink">{NEEDS_OK}</span>}
      {column === 'running' && <span aria-label="An agent is working" className="block h-(--size-v2-bar) overflow-hidden rounded-full bg-muted"><span className="block h-full w-2/5 bg-foreground" /></span>}
      {steps && <span className="text-caption font-medium tabular-nums text-(--color-v2-faint)">{steps}</span>}
      {from && <span className="min-w-0 truncate text-caption text-(--color-v2-faint)">from {from}</span>}
      <span className="mt-0.5 flex min-w-0 items-center gap-1.5 border-t border-border pt-1.5">
        <Mission name={missionOf(board, task)} className="flex-1 basis-0" />
        <WorkerChip worker={workerOf(task, board.viewer, agents)} />
        <span className="flex-1 basis-0 truncate text-right text-caption whitespace-nowrap tabular-nums text-(--color-v2-faint)">{timeOf(task, now)}</span>
      </span>
      {note && <span className="flex items-center gap-1.5 border-t border-dashed border-border pt-1 text-caption text-muted-foreground"><Bang />{note}</span>}
    </button>
  );
}
