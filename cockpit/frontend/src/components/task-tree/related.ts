// A task's Related block: the whole tree it is in, from the root down. Pure, so the rules are tested without a
// browser. Same links as the tasks card's trees (taskTree.ts): parentId first, else originId.
import { closedAsTask, OPEN_STATUSES, taskName, type Board, type BoardTask } from '@/lib/task-board';
import { byTurn, taskState, type NodeState, type TaskLike } from '@/components/tasks-card/taskTree';

import { stateIconOf, stoppedRun, type StateIconKind } from './StateIcon';

/** A row's state: the board's, except a task whose agent stopped says so, as the Inbox does. */
export const rowState = (task: TaskLike): NodeState => (stoppedRun(task) ? { icon: 'stopped', hue: 'stopped', hollow: false, label: 'Stopped' } : taskState(task));

export interface RelatedTask {
  id: string;
  title: string;
  state: NodeState;
  /** Its state icon in the task column. */
  icon: StateIconKind;
  /** How it hangs from the row above it. */
  rel: 'sub' | 'spun' | null;
  /** The board's task, to open in the task view; missing for a closed ancestor it does not list (only its engram opens). */
  task?: BoardTask;
}

export interface RelatedNode extends RelatedTask {
  open: boolean;
  children: RelatedNode[];
}

export interface Related {
  root: RelatedNode;
  /** Of the whole tree, whatever is folded. */
  total: number;
  done: number;
}

/** A chain longer than this is a loop in the data. */
const MAX_DEPTH = 32;
/** From this many tasks on, done branches fold to one line. */
export const FOLD_FROM = 15;

const upOf = (t: Pick<TaskLike, 'parentId' | 'originId'>) => t.parentId ?? t.originId ?? null;
const relOf = (t: Pick<TaskLike, 'parentId' | 'originId'>): 'sub' | 'spun' | null => (t.parentId ? 'sub' : t.originId ? 'spun' : null);

/** Null when the task has no origin and no children. */
export function relatedOf(task: TaskLike, board: Pick<Board, 'tasks' | 'lineage'> & { closed?: Board['closed'] }): Related | null {
  const all = new Map<string, { like: TaskLike; task?: BoardTask }>();
  for (const t of board.lineage ?? []) if (t.spaceId === task.spaceId) all.set(t.id, { like: { ...t } });
  for (const c of board.closed ?? []) if (c.spaceId === task.spaceId) { const t = closedAsTask(c); all.set(t.id, { like: t, task: t }); }
  for (const t of board.tasks) if (t.spaceId === task.spaceId) all.set(t.id, { like: t, task: t });
  if (!all.has(task.id)) all.set(task.id, { like: task });

  const kids = new Map<string, string[]>();
  for (const { like } of all.values()) { const up = upOf(like); if (up) kids.set(up, [...(kids.get(up) ?? []), like.id]); }

  let root = task.id;
  const above = new Set([root]);
  for (let i = 0; i < MAX_DEPTH; i++) {
    const up = upOf(all.get(root)!.like);
    if (!up || above.has(up) || !all.has(up)) break;
    above.add(up);
    root = up;
  }

  let total = 0, done = 0;
  const placed = new Set<string>();
  const node = (id: string, depth: number): RelatedNode => {
    placed.add(id);
    const { like, task: t } = all.get(id)!;
    const open = OPEN_STATUSES.has(like.status);
    total += 1;
    if (!open) done += 1;
    const children = depth >= MAX_DEPTH ? [] : (kids.get(id) ?? []).filter((k) => !placed.has(k)).map((k) => node(k, depth + 1));
    // Open ones first, the person's turn before the agent's, the rest as the board lists them.
    children.sort(byTurn);
    return { id, title: taskName(like), state: rowState(like), icon: stateIconOf(like), rel: relOf(like), ...(t ? { task: t } : {}), open, children };
  };
  const tree = node(root, 0);
  return total === 1 ? null : { root: tree, total, done };
}

/** A branch that is done to its last task, and without the task that is open in the panel. */
export const isDoneBranch = (n: RelatedNode, current: string): boolean => !n.open && n.id !== current && n.children.every((c) => isDoneBranch(c, current));
/** A row and what hangs from it. */
export interface Branch { children: Branch[] }
export const sizeOf = (n: Branch): number => 1 + n.children.reduce((sum, c) => sum + sizeOf(c), 0);
