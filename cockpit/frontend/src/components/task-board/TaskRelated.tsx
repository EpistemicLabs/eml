// The task tree of an opened task (decision 3eace208, item 5 as amended 4 Dec): the whole tree it is in, from the root,
// every level, drawn like the tasks card's (solid line = sub-task, dashed = spun off). Each row is its state icon,
// title and state word (Lasse 2026-12-04: the icons alone don't tell Scheduled, Parked and Nobody on it apart), an
// open sub-task's latest result under it; the open task is marked, every other row opens that task here.
// Done branches stay hidden until Show done.
import { useMemo, useRef, useState, type ReactElement } from 'react';

import { type Board, type BoardTask, newOpId, TASK_NAME_MAX, taskName, when } from '@/lib/task-board';
import { escapes } from '@/lib/escapes';
import { cn } from '@/lib/utils';
import { FIELD, LABEL, LINK, MINI, Tree, TreeItem } from '@/shared/view/ui';
import { StateIcon, stateIconOf } from '@/components/task-tree/StateIcon';
import { lineOf, relWord, TaskNodeContent } from '@/components/task-tree/TaskNodeContent';
import { isDoneBranch, relatedOf, type RelatedNode, type RelatedTask } from '@/components/task-tree/related';
import { taskState } from '@/components/tasks-card/taskTree';

/** A row's name is read out on every arrow key. */
const shortened = (text: string): string => (text.length > 120 ? `${text.slice(0, 119)}…` : text);

export const RELATED_LABEL_ID = 'task-related-label';

export function TaskRelated({ task, board, now = Date.now(), onOpen, onAddStep }: {
  task: BoardTask;
  board: Pick<Board, 'tasks' | 'lineage'> & { closed?: Board['closed'] };
  now?: number;
  onOpen: (item: RelatedTask) => void;
  /** Adds a step of the task; true once it is there. The task column leaves it out. */
  onAddStep?: (title: string, opId: string) => Promise<boolean>;
}) {
  const related = useMemo(() => relatedOf(task, board), [task, board]);
  const [showDone, setShowDone] = useState(false);
  // A task alone is its own tree of one.
  const root: RelatedNode = related?.root ?? { id: task.id, title: taskName(task), state: taskState(task), icon: stateIconOf(task), rel: null, task, open: true, children: [] };
  const hidden = useMemo(() => {
    let count = 0;
    const walk = (n: RelatedNode) => { for (const c of n.children) { if (isDoneBranch(c, task.id)) count += 1; else walk(c); } };
    walk(root);
    return count;
  }, [root, task.id]);

  const row = (n: RelatedNode, top: boolean): ReactElement => {
    const here = n.id === task.id;
    const children = n.children.filter((c) => showDone || !isDoneBranch(c, task.id)).map((c) => row(c, false));
    // An open step's latest result; a closed one's is a click away.
    const latest = !top && n.open && n.rel === 'sub' ? n.task?.latest : undefined;
    const at = latest && when(latest.at, now);
    const result = latest && `${at} · ${latest.text}`;
    return (
      <TreeItem
        key={n.id}
        line={top ? undefined : lineOf(n.rel)}
        label={[here ? `This task, ${n.title}` : n.title, n.state.label, top ? '' : relWord(n.rel), result && shortened(result)].filter(Boolean).join(', ')}
        selected={here}
        onSelect={here ? undefined : () => onOpen(n)}
        expanded={children.length > 0 ? true : undefined}
        foldable={false}
        content={<TaskNodeContent state={n.state} title={n.title} muted={!n.open} icon={<StateIcon kind={n.icon} />} aside={n.state.label}
          below={result && <span title={latest.text} className="block truncate text-ui font-normal text-muted-foreground"><span className="tabular-nums">{at}</span> · {latest.text}</span>} />}
      >
        {children}
      </TreeItem>
    );
  };

  return (
    <section aria-labelledby={RELATED_LABEL_ID} className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <h3 id={RELATED_LABEL_ID} className={LABEL}>Task tree</h3>
        {related && <span className="ml-auto text-caption tabular-nums text-muted-foreground">{related.done} of {related.total} done</span>}
        {hidden > 0 || showDone ? (
          <button type="button" aria-pressed={showDone} className={cn(LINK, 'text-caption', !related && 'ml-auto')} onClick={() => setShowDone((s) => !s)}>{showDone ? 'Hide done' : 'Show done'}</button>
        ) : null}
      </div>
      <Tree label="Task tree">{row(root, true)}</Tree>
      {onAddStep && <AddStep onAdd={onAddStep} />}
    </section>
  );
}

function AddStep({ onAdd }: { onAdd: (title: string, opId: string) => Promise<boolean> }) {
  const [title, setTitle] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const op = useRef(newOpId());
  const form = useRef<HTMLFormElement>(null);
  // The button comes back when the form goes: the focus goes to it, not to the page.
  const back = useRef(false);
  if (title === null) return <button type="button" autoFocus={back.current} className={cn(LINK, 'self-start')} onClick={() => setTitle('')}>+ Add step</button>;
  const write = (text: string) => { op.current = newOpId(); setTitle(text); };
  const leave = () => {
    // Only from inside the form: someone who went on to the chat keeps the cursor there.
    back.current = form.current?.contains(document.activeElement) ?? false;
    op.current = newOpId();
    setTitle(null);
  };
  const add = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    const ok = await onAdd(title.trim(), op.current);
    setBusy(false);
    if (ok) leave();
  };
  return (
    <form className="flex flex-wrap items-center gap-2" ref={form} onKeyDown={escapes(() => { if (!busy) leave(); })} onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <input autoFocus type="text" aria-label="Name of the step" placeholder="What has to be done?" maxLength={TASK_NAME_MAX} readOnly={busy} value={title} onChange={(e) => write(e.target.value)} className={cn(FIELD, 'min-w-0 flex-1')} />
      <button type="submit" className={MINI} disabled={!title.trim() || busy}>Add</button>
      <button type="button" className={MINI} disabled={busy} onClick={leave}>Cancel</button>
    </form>
  );
}
