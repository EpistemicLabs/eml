// The Related block of an opened task: the whole tree it is in, from the root, every level, drawn like the tasks card's
// (solid line = sub-task, dashed = spun off). The open task is marked; every other row opens that task here. In a big
// tree the branches that are done fold to one line each, which opens on a click.
import { useMemo, useRef, useState, type ReactElement } from 'react';

import { type Board, type BoardTask, newOpId, TASK_NAME_MAX, when } from '@/lib/task-board';
import { escapes } from '@/lib/escapes';
import { cn } from '@/lib/utils';
import { FIELD, LABEL, LINK, MINI, Tree, TreeItem } from '@/shared/view/ui';
import { lineOf, relWord, TaskNodeContent, TreeLegend } from '@/components/task-tree/TaskNodeContent';
import { FOLD_FROM, isDoneBranch, relatedOf, type RelatedNode, type RelatedTask, sizeOf } from '@/components/task-tree/related';

/** A row's name is read out on every arrow key. */
const shortened = (text: string): string => (text.length > 120 ? `${text.slice(0, 119)}…` : text);

export const RELATED_LABEL_ID = 'task-related-label';

export function TaskRelated({ task, board, now = Date.now(), onOpen, onAddStep }: {
  task: BoardTask;
  board: Pick<Board, 'tasks' | 'lineage'> & { closed?: Board['closed'] };
  now?: number;
  onOpen: (item: RelatedTask) => void;
  /** Adds a step of the task; true once it is there. Left out on a closed task. */
  onAddStep?: (title: string, opId: string) => Promise<boolean>;
}) {
  const related = useMemo(() => relatedOf(task, board), [task, board]);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  const folds = (related?.total ?? 0) >= FOLD_FROM;

  const row = (n: RelatedNode, root: boolean): ReactElement => {
    const here = n.id === task.id;
    const done = folds ? n.children.filter((c) => isDoneBranch(c, task.id)) : [];
    const open = unfolded.has(n.id);
    const children = n.children.filter((c) => !done.includes(c)).map((c) => row(c, false));
    if (done.length > 0) {
      const words = `${done.reduce((sum, c) => sum + sizeOf(c), 0)} done`;
      children.push(
        <TreeItem key="done" line="solid" label={`${words}, ${open ? 'hide' : 'show'}`}
          onSelect={() => setUnfolded((prev) => { const next = new Set(prev); if (open) next.delete(n.id); else next.add(n.id); return next; })}
          content={<span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">{open ? '▾' : '▸'} {words}</span>} />,
        ...(open ? done.map((c) => row(c, false)) : []),
      );
    }
    const aside = root ? '' : relWord(n.rel);
    // An open step's latest result; a closed one's is a click away.
    const latest = !root && n.open && n.rel === 'sub' ? n.task?.latest : undefined;
    const at = latest && when(latest.at, now);
    const result = latest && `${at} · ${latest.text}`;
    return (
      <TreeItem
        key={n.id}
        line={root ? undefined : lineOf(n.rel)}
        label={[here ? `This task, ${n.title}` : n.title, n.state.label, aside, result && shortened(result)].filter(Boolean).join(', ')}
        selected={here}
        onSelect={here ? undefined : () => onOpen(n)}
        expanded={children.length > 0 ? true : undefined}
        foldable={false}
        content={<TaskNodeContent state={n.state} title={n.title} muted={!n.open} aside={[n.state.label, aside].filter(Boolean).join(' · ')}
          below={result && <span title={latest.text} className="block truncate text-ui font-normal text-muted-foreground"><span className="tabular-nums">{at}</span> · {latest.text}</span>} />}
      >
        {children}
      </TreeItem>
    );
  };

  return (
    <section aria-labelledby={RELATED_LABEL_ID} className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <h3 id={RELATED_LABEL_ID} className={LABEL}>Related</h3>
        {related && <span className="flex items-center gap-3 text-caption text-muted-foreground"><span className="tabular-nums">{related.done} of {related.total} done</span><TreeLegend /></span>}
      </div>
      {related
        ? <Tree label="Related tasks">{row(related.root, true)}</Tree>
        : (
          <p className="m-0 flex min-h-(--target-comfortable) items-center rounded-lg border border-dashed border-border px-2 py-1 text-ui text-muted-foreground">
            No parent, sub-tasks or spun-off tasks. Split one off from the chat.
          </p>
        )}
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
