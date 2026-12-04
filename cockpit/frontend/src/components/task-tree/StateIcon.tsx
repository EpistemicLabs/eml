// The state icon of a task in the task column (decision 3eace208): one shape per state, no colour but the red of "you
// are needed". Only the task column uses it so far; the rest of the cockpit follows in task 2e98a694.
import { cn } from '@/lib/utils';
import { OPEN_STATUSES } from '@/lib/task-board';
import { taskState, type TaskLike } from '@/components/tasks-card/taskTree';

export type StateIconKind = 'you' | 'working' | 'quiet' | 'planned' | 'done' | 'dropped';

/** you: needed or stopped (red dot) · working (pulsing dot) · quiet (circle) · planned (dotted) · done (tick) · dropped or replaced (stroke). */
export function stateIconOf(task: TaskLike): StateIconKind {
  if (task.status === 'resolved') return 'done';
  if (!OPEN_STATUSES.has(task.status)) return 'dropped';
  const { hue } = taskState(task);
  if (hue === 'you' || hue === 'stopped') return 'you';
  if (task.turn === 'agent_working') return 'working';
  if (task.status === 'planned') return 'planned';
  return 'quiet';
}

/** Drawn on a 12-unit grid at the size of a caption's dot; strokes in the muted ink, the "you" dot in its status colour. */
export function StateIcon({ kind, className }: { kind: StateIconKind; className?: string }) {
  const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 } as const;
  return (
    <svg aria-hidden viewBox="0 0 12 12" className={cn('block size-3 shrink-0', kind === 'you' ? 'text-status-you' : kind === 'working' ? 'animate-(--animate-v2-pulse) text-foreground' : 'text-muted-foreground', className)}>
      {kind === 'you' || kind === 'working' ? <circle cx="6" cy="6" r="5" fill="currentColor" />
        : kind === 'planned' ? <circle cx="6" cy="6" r="5" {...stroke} strokeDasharray="1.2 1.8" strokeLinecap="round" />
          : <circle cx="6" cy="6" r="5" {...stroke} />}
      {kind === 'done' && <path d="M3.7 6.2 5.3 7.8 8.4 4.4" {...stroke} strokeLinecap="round" strokeLinejoin="round" />}
      {kind === 'dropped' && <path d="M2.6 9.4 9.4 2.6" {...stroke} strokeLinecap="round" />}
    </svg>
  );
}
