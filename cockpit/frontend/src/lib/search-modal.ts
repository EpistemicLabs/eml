// The search window's rules (components/search/CommandPalette.tsx): which missions it lists, which task and
// mission a file belongs to, and what a kept pick is now. Pure, so they are tested without a browser.
import { matchesWords } from '@/components/search/paletteSearch';
import type { RecentFile } from '@/components/media/files';
import { count } from '@/lib/count';
import type { MissionRef } from '@/lib/open-task';
import { projectIdOfBrain } from '@/lib/project-lead';
import { type Board, type BoardTask, closedAsTask, OPEN_STATUSES } from '@/lib/task-board';

/** What the list is narrowed to: all tasks, or one mission's tasks and files. */
export type SearchFilter = null | { kind: 'tasks' } | ({ kind: 'mission' } & MissionRef);

export interface MissionRow {
  id: string;
  spaceId: string;
  name: string;
  /** How many open tasks it has, in words; null for none. */
  openText: string | null;
}

/** The missions whose name holds every word. */
export function missionRows(board: Pick<Board, 'projects' | 'tasks'>, words: string[]): MissionRow[] {
  return board.projects.filter((p) => matchesWords(words, p.name)).map((p) => {
    const open = board.tasks.filter((t) => t.spaceId === p.spaceId && t.project === p.id && OPEN_STATUSES.has(t.status)).length;
    return { id: p.id, spaceId: p.spaceId, name: p.name, openText: open > 0 ? count(open, 'open task') : null };
  });
}

/** The task, open or closed, whose session named the file. */
export function taskOfFile(file: Pick<RecentFile, 'sessionId'>, board: Pick<Board, 'tasks' | 'closed'>): BoardTask | null {
  const holds = (t: { sessionIds: string[] }) => t.sessionIds.includes(file.sessionId);
  const open = board.tasks.find(holds);
  if (open) return open;
  const closed = board.closed?.find(holds);
  return closed ? closedAsTask(closed) : null;
}

/** The mission a file belongs to: its task's, else the one the session's project stands for. */
export function missionOfFile(file: Pick<RecentFile, 'sessionId' | 'projectId' | 'spaceId'>, board: Pick<Board, 'projects' | 'tasks' | 'closed'>): MissionRef | null {
  const task = taskOfFile(file, board);
  if (task) return task.project ? { spaceId: task.spaceId, id: task.project } : null;
  const project = board.projects.find((p) => p.spaceId === file.spaceId && projectIdOfBrain(p.id) === file.projectId);
  return project ? { spaceId: project.spaceId, id: project.id } : null;
}

/** The picked task as the board has it now; null once it left the board. */
export function resolvePick(pick: { taskId: string; spaceId: string }, board: Pick<Board, 'tasks' | 'closed'>): BoardTask | null {
  const same = (t: { id: string; spaceId: string }) => t.id === pick.taskId && t.spaceId === pick.spaceId;
  const open = board.tasks.find(same);
  if (open) return open;
  const closed = board.closed?.find(same);
  return closed ? closedAsTask(closed) : null;
}
