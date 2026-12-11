// Finding an existing task (the search window, components/search/CommandPalette.tsx): which tasks a search
// shows, in what groups. Pure, so the rules are tested without a browser.
import { type Board, type BoardTask, closedAsTask, isYourMove, OPEN_STATUSES, readable, taskName } from '@/lib/task-board';

/** `closed`: the group of closed tasks, which can be reopened. */
export interface TaskGroup { name: string; tasks: BoardTask[]; closed?: boolean }

/** A mission is a project of one space: two spaces can use the same id. */
export interface MissionRef { spaceId: string; id: string }

/** A task's project as the board names it, or its id made readable. */
export function projectNameOf(board: Pick<Board, 'projects'>, task: BoardTask): string {
  return board.projects.find((p) => p.spaceId === task.spaceId && p.id === task.project)?.name ?? (task.project ? readable(task.project) : '');
}

const needsYou = isYourMove;

/**
 * The tasks a search finds: every word in the title, the anchor, the project's name or id, or the space. Open
 * tasks first, then the closed ones the board keeps (newest closed first), so a closed task can be found to reopen.
 * Nothing typed: what needs you first, then the other open tasks; closed ones only show for a search.
 */
export function searchTasks(board: Pick<Board, 'tasks' | 'projects' | 'closed'>, query: string, opts: { mission?: MissionRef } = {}): TaskGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const order = (a: BoardTask, b: BoardTask) => Number(needsYou(b)) - Number(needsYou(a)) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
  const matches = (t: BoardTask) => {
    if (opts.mission && (t.spaceId !== opts.mission.spaceId || t.project !== opts.mission.id)) return false;
    if (words.length === 0) return true;
    const hay = [taskName(t), t.title, projectNameOf(board, t), t.project ?? '', t.spaceName].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const found = board.tasks.filter((t) => OPEN_STATUSES.has(t.status) && matches(t)).sort(order);
  if (words.length > 0) {
    const openIds = new Set(found.map((t) => t.id));
    const closed = (board.closed ?? []).map(closedAsTask).filter((t) => !openIds.has(t.id) && matches(t))
      .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''));
    return [
      ...(found.length ? [{ name: 'Tasks', tasks: found }] : []),
      ...(closed.length ? [{ name: 'Closed', tasks: closed, closed: true }] : []),
    ];
  }
  return [
    { name: 'Your move', tasks: found.filter(needsYou) },
    { name: 'Other open tasks', tasks: found.filter((t) => !needsYou(t)) },
  ].filter((g) => g.tasks.length > 0);
}
