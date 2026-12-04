// The content of a task row in every task tree (the tasks card, a task's Related block): its state dot,
// its title and an optional caption at the end. One place, so a change to how a task row reads applies
// everywhere a tree shows tasks.
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { Dot, type TreeLine } from '@/shared/view/ui';
import type { NodeState } from '@/components/tasks-card/taskTree';

/** How a task hangs from the row above it: a sub-task by a solid line, a spun-off task by a dashed one. */
export function lineOf(rel: 'sub' | 'spun' | null | undefined): TreeLine | undefined {
  return rel === 'spun' ? 'dashed' : rel === 'sub' ? 'solid' : undefined;
}

/** The words for that line, for a caption or a screen reader. */
export function relWord(rel: 'sub' | 'spun' | null | undefined): string {
  return rel === 'spun' ? 'spun off' : rel === 'sub' ? 'sub-task' : '';
}

export function TaskNodeContent({ state, title, muted = false, aside, below, icon }: {
  state: NodeState;
  /** Drawn instead of the state dot (the task column's state icon). */
  icon?: ReactNode;
  title: ReactNode;
  /** The title in the muted colour (done); the row's name says why. */
  muted?: boolean;
  /** A short caption at the end of the row: the pane it is open in, or how it relates. */
  aside?: ReactNode;
  /** A line under the title: a step's latest result in a Related block. */
  below?: ReactNode;
}) {
  const name = <span className={cn('min-w-0 flex-1 truncate font-medium', muted ? 'text-muted-foreground' : 'text-foreground')}>{title}</span>;
  const end = aside && <span className="flex-shrink-0 truncate text-caption font-normal text-muted-foreground">{aside}</span>;
  // Two lines: the dot stays on the first, where the tree's connector ends.
  const tall = Boolean(below);
  return (
    <span className={cn('flex min-w-0 flex-1 gap-2', tall ? 'items-start py-1' : 'items-center')}>
      <span className={cn('flex shrink-0', tall && 'h-lh items-center')}>{icon ?? <Dot hue={state.hue} hollow={state.hollow} />}</span>
      {below
        // The caption stays beside the title and the line below has the whole width.
        ? <span className="flex min-w-0 flex-1 flex-col gap-1"><span className="flex min-w-0 items-center gap-2">{name}{end}</span>{below}</span>
        : name}
      {!below && end}
    </span>
  );
}

/** The legend for those lines, next to a tree's heading. */
export function TreeLegend() {
  return (
    <span aria-hidden className="flex items-center gap-2.5 text-caption text-muted-foreground">
      <span className="flex items-center gap-1"><span className="w-4 border-t border-border-strong" />sub-task</span>
      <span className="flex items-center gap-1"><span className="w-4 border-t border-dashed border-border-strong" />spun off</span>
    </span>
  );
}
