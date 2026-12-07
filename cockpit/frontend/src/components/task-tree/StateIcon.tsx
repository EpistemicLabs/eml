// The state icon of a task: one shape per state, colour only where the viewer is needed (green) or something stopped
// (red). The task column, its tree, its timeline and the Inbox's Next runs use it.
import { cn } from '@/lib/utils';
import { OPEN_STATUSES } from '@/lib/task-board';
import { taskState, type TaskLike } from '@/components/tasks-card/taskTree';

export type StateIconKind = 'you' | 'stopped' | 'working' | 'quiet' | 'planned' | 'done' | 'dropped';

/** you: waits for you · stopped: stopped or stuck · working · quiet · planned · done · dropped or replaced. */
export function stateIconOf(task: TaskLike): StateIconKind {
  if (task.status === 'resolved') return 'done';
  if (!OPEN_STATUSES.has(task.status)) return 'dropped';
  // Its agent's run stopped: the board calls that the viewer's move (needs_you), the column shows it red.
  if (stoppedRun(task)) return 'stopped';
  const { hue } = taskState(task);
  if (hue === 'you') return 'you';
  if (hue === 'stopped') return 'stopped';
  if (task.turn === 'agent_working') return 'working';
  // A planned task with a step under way is in progress (decision runner-starts-steps-regardless-of-parent).
  if (task.status === 'planned' && !task.stepStarted) return 'planned';
  return 'quiet';
}

/** The task's agent stopped (its run failed): what the Inbox calls "Stopped". */
export const stoppedRun = (task: Pick<TaskLike, 'status' | 'group' | 'waitingOn'>): boolean =>
  OPEN_STATUSES.has(task.status) && (task.group === 'failed' || task.waitingOn?.kind === 'stopped');

const COLOUR: Record<StateIconKind, string> = {
  you: 'text-status-you',
  stopped: 'text-status-stopped',
  working: 'animate-(--animate-v2-pulse) text-foreground',
  quiet: 'text-(--color-v2-faint)',
  planned: 'text-(--color-v2-faint)',
  done: 'text-(--color-v2-faint)',
  dropped: 'text-(--color-v2-faint)',
};

/**
 * Drawn on a 12-unit grid at --size-state-icon. you and stopped: a ring with a dot inside, in their hue · working: a
 * smaller filled dot that pulses · quiet: a ring · planned: a dotted ring · done: a ring with a tick · dropped: a ring
 * struck through. The quiet shapes are in the faint grey.
 */
export function StateIcon({ kind, className }: { kind: StateIconKind; className?: string }) {
  const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 } as const;
  return (
    <svg aria-hidden viewBox="0 0 12 12" data-kind={kind} className={cn('block size-(--size-state-icon) shrink-0', COLOUR[kind], className)}>
      {kind === 'working' ? <circle cx="6" cy="6" r="4" fill="currentColor" />
        : kind === 'planned' ? <circle cx="6" cy="6" r="5" {...stroke} strokeDasharray="1.2 1.8" strokeLinecap="round" />
          : <circle cx="6" cy="6" r="5" {...stroke} />}
      {(kind === 'you' || kind === 'stopped') && <circle cx="6" cy="6" r="2.5" fill="currentColor" />}
      {kind === 'done' && <path d="M3.7 6.2 5.3 7.8 8.4 4.4" {...stroke} strokeLinecap="round" strokeLinejoin="round" />}
      {kind === 'dropped' && <path d="M2.6 9.4 9.4 2.6" {...stroke} strokeLinecap="round" />}
    </svg>
  );
}
