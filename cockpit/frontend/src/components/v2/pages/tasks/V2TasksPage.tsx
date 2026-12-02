// The new Tasks page (slice 2): Mine (default), Team and Routines under one quiet header row. Mine and Team show the
// six state columns as a board or a list; Routines one flat table. It draws inside today's task board (its
// renderView): a click opens the task as list · task · chat, with the same task panel and every action it has today.
import { type ReactNode, useMemo } from 'react';

import type { ProjectActions } from '@/components/projects/useProjectActions';
import { TaskBoard, type TaskBoardViewApi } from '@/components/task-board/TaskBoard';
import type { ProjectsBySpace } from '@/hooks/useProjectsState';
import { resolveFilter, useTaskBoard } from '@/lib/task-board';
import { setTaskFilter, useTaskFilter } from '@/stores/useTaskFilterStore';
import { setV2Tasks, useV2Tasks } from '@/stores/useV2TasksStore';

import { RoutinesTable } from './RoutinesTable';
import { SideList } from './SideList';
import { TaskWindow } from './TaskWindow';
import { TasksBoard } from './TasksBoard';
import { EVERYONE, TasksHeader } from './TasksHeader';
import { TasksList } from './TasksList';
import { agentsOf, boardColumns, inPeople, peopleOf, routineRows } from './tasksModel';

export function V2TasksPage({ projects, projectActions }: { projects?: ProjectsBySpace; projectActions?: ProjectActions }) {
  const board = useTaskBoard().data;
  const viewer = board?.viewer;
  const picks = useV2Tasks(viewer);
  const spaces = useMemo(() => board?.spaces ?? [], [board]);
  const { spaceId } = resolveFilter(useTaskFilter(), spaces);
  const people = useMemo(() => (board ? peopleOf(board) : []), [board]);
  const picked = useMemo(() => (picks.people ? new Set(picks.people) : null), [picks.people]);
  const set = (patch: Parameters<typeof setV2Tasks>[1]) => { if (viewer) setV2Tasks(viewer, patch); };

  const pickPerson = (handle: string) => {
    if (handle === EVERYONE) { set({ people: null }); return; }
    const next = new Set(picked ?? []);
    if (next.has(handle)) next.delete(handle); else next.add(handle);
    set({ people: next.size ? [...next] : null });
  };

  const header = (
    <TasksHeader spaces={spaces} spaceId={spaceId} people={people} picked={picked} tab={picks.tab} layout={picks.layout} showDone={picks.showDone}
      onTab={(tab) => set({ tab })} onSpace={(id) => setTaskFilter({ spaceId: id })} onPerson={pickPerson}
      onShowDone={() => set({ showDone: !picks.showDone })} onLayout={(layout) => set({ layout })} />
  );

  const renderView = ({ board: b, now, openTask, movedId, openId, panel, closeTask }: TaskBoardViewApi): ReactNode => {
    const agents = agentsOf(b);
    const routines = picks.tab === 'routines' ? routineRows(b.tasks.filter((t) => (!spaceId || t.spaceId === spaceId) && inPeople(t, picked)), now) : null;
    const columns = picks.tab === 'routines' ? null : boardColumns(b, now, { tab: picks.tab, spaceId, people: picked, showDone: picks.showDone });
    // An open task: the tab's list, the task and its chat, each with its own header; no page header (mockup Prototype).
    if (panel) {
      return (
        <TaskWindow onClose={closeTask} panel={panel}
          side={<SideList tab={picks.tab} onTab={(tab) => set({ tab })} viewer={b.viewer} columns={columns ?? undefined} routines={routines ?? undefined} openId={openId} onOpen={openTask} onBack={closeTask} />} />
      );
    }
    const body = routines ? <div className="flex-1 bg-card"><RoutinesTable board={b} rows={routines} agents={agents} onOpen={openTask} /></div>
      : picks.layout === 'list' ? <div className="flex-1 bg-card"><TasksList board={b} columns={columns!} agents={agents} now={now} movedId={movedId} onOpen={openTask} /></div>
        : <TasksBoard board={b} columns={columns!} agents={agents} now={now} movedId={movedId} onOpen={openTask} />;
    return <>{header}{body}</>;
  };


  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      {/* Until the board is there, its header alone; after that the view draws it (an open task has none). */}
      {!board && header}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <TaskBoard projects={projects} projectActions={projectActions} renderView={renderView} />
      </div>
    </div>
  );
}
