// The task tree of an opened task (decision 3eace208, item 5 as amended 4 Dec): the whole tree it is in, from the root,
// every level, drawn like the tasks card's (solid line = sub-task, dashed = spun off). Each row is its state icon,
// title and state word, on one line; the open task is marked, every other row opens that task here.
// Done branches stay hidden until Show done. A task alone (no parent, no origin, no sub-tasks) has no tree: it would
// only repeat the title.
import { useId, useMemo, useState, type ReactElement } from 'react';

import { type Board, type BoardTask } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { LABEL, LINK, Tree, TreeItem } from '@/shared/view/ui';
import { StateIcon } from '@/components/task-tree/StateIcon';
import { lineOf, relWord, TaskNodeContent } from '@/components/task-tree/TaskNodeContent';
import { isDoneBranch, relatedOf, type RelatedNode, type RelatedTask } from '@/components/task-tree/related';

/** A row's name is read out on every arrow key. */

export function TaskRelated({ task, board, onOpen, onAddStep }: {
  task: BoardTask;
  board: Pick<Board, 'tasks' | 'lineage'> & { closed?: Board['closed'] };
  onOpen: (item: RelatedTask) => void;
  /** Opens the New task window for a step of this task (a sub-task, fixed). Left out where no step can be added. */
  onAddStep?: () => void;
}) {
  const related = useMemo(() => relatedOf(task, board), [task, board]);
  const [showDone, setShowDone] = useState(false);
  // Two panels can show a task tree at once (the Inbox's and the search window's).
  const labelId = useId();
  const root = related?.root ?? null;
  const hidden = useMemo(() => {
    let count = 0;
    const walk = (n: RelatedNode) => { for (const c of n.children) { if (isDoneBranch(c, task.id)) count += 1; else walk(c); } };
    if (root) walk(root);
    return count;
  }, [root, task.id]);
  if (!root && !onAddStep) return null;

  const row = (n: RelatedNode, top: boolean): ReactElement => {
    const here = n.id === task.id;
    const children = n.children.filter((c) => showDone || !isDoneBranch(c, task.id)).map((c) => row(c, false));
    return (
      <TreeItem
        key={n.id}
        line={top ? undefined : lineOf(n.rel)}
        label={[here ? `This task, ${n.title}` : n.title, n.state.label, top ? '' : relWord(n.rel)].filter(Boolean).join(', ')}
        selected={here}
        onSelect={here ? undefined : () => onOpen(n)}
        expanded={children.length > 0 ? true : undefined}
        foldable={false}
        content={<TaskNodeContent state={n.state} title={n.title} muted={!n.open} icon={<StateIcon kind={n.icon} />} aside={n.state.label} />}
      >
        {children}
      </TreeItem>
    );
  };

  return (
    <section aria-labelledby={labelId} className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <h3 id={labelId} className={LABEL}>Task tree</h3>
        {related && <span className="ml-auto text-caption tabular-nums text-muted-foreground">{related.done} of {related.total} done</span>}
        {hidden > 0 || showDone ? (
          <button type="button" aria-pressed={showDone} className={cn(LINK, 'text-caption')} onClick={() => setShowDone((s) => !s)}>{showDone ? 'Hide done' : 'Show done'}</button>
        ) : null}
      </div>
      {root && <Tree label="Task tree">{row(root, true)}</Tree>}
      {onAddStep && <button type="button" className={cn(LINK, 'self-start')} onClick={onAddStep}>+ Add task</button>}
    </section>
  );
}

