// The header over the task board (decisions 32f29f95, bc4bd937): one quiet row with "Tasks", the tabs Mine · Team ·
// Routines, then Space, people (Team and Routines), Show done and Show backlog (Mine and Team), a thin divider and
// board or list (Mine and Team). No counts. While a task is open in a tab the window's columns carry their own
// headers, so there is none (decision 5b787b23). The Inbox keeps its own title.
import { openTasks } from '@/components/top-bar/taskPages';
import { peopleOf, resolveFilter, type TasksTab, useTaskBoard } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS, PageHeader } from '@/shared/view/ui';
import { openItemIn, useTaskBoardPage } from '@/stores/useTaskBoardPageStore';
import { setTaskFilter, useTaskFilter } from '@/stores/useTaskFilterStore';
import { useTaskView } from '@/stores/useTaskViewStore';

import { LayoutSwitch, PeopleFilter, SpaceFilter, ToggleFilter } from './FilterBar';

export const TASKS_TABS: ReadonlyArray<[TasksTab, string]> = [['mine', 'Mine'], ['team', 'Team'], ['routines', 'Routines']];

export function TasksPageHeader() {
  const { view } = useTaskView();
  const page = useTaskBoardPage();
  if (view === 'inbox') return <PageHeader title="Inbox" />;
  if (openItemIn(page, view)) return null;
  return (
    <PageHeader title="Tasks">
      <div role="tablist" aria-label="Tasks view" className="flex h-full gap-4.5">
        {TASKS_TABS.map(([tab, label]) => (
          <button key={tab} type="button" role="tab" aria-selected={view === tab} onClick={() => openTasks(tab)}
            className={cn('flex h-full items-center border-b-2 border-transparent text-body text-muted-foreground hover:text-foreground aria-selected:border-foreground aria-selected:font-medium aria-selected:text-foreground', FOCUS)}>
            {label}
          </button>
        ))}
      </div>
      <span className="flex-1" />
      <TasksFilters tab={view} />
    </PageHeader>
  );
}

/** The tab's filters; on a phone a wrapping row under the board's own tabs, without the view switch (board only). */
export function TasksFilters({ tab, compact = false }: { tab: TasksTab; compact?: boolean }) {
  const { data: board } = useTaskBoard();
  const raw = useTaskFilter();
  if (!board) return null;
  const filter = resolveFilter(raw, board.spaces);
  return (
    <div className={cn('flex items-center gap-1', compact && 'flex-wrap')}>
      <SpaceFilter spaceId={filter.spaceId} spaces={board.spaces} onChange={(spaceId) => setTaskFilter({ spaceId })} />
      {tab !== 'mine' && <PeopleFilter people={filter.people} options={peopleOf(board)} viewer={board.viewer} onChange={(people) => setTaskFilter({ people })} />}
      {tab !== 'routines' && (
        <>
          <ToggleFilter kind="done" label="Show done" title="Show the Done column (last 7 days)" on={filter.showDone} onChange={(showDone) => setTaskFilter({ showDone })} />
          <ToggleFilter kind="backlog" label="Show backlog" title="Show the Backlog: open and parked tasks nobody touched for 4 weeks" on={filter.showBacklog} onChange={(showBacklog) => setTaskFilter({ showBacklog })} />
          {!compact && (
            <>
              <span aria-hidden className="mx-1.5 h-4.5 w-px bg-border" />
              <LayoutSwitch layout={filter.layout} onChange={(layout) => setTaskFilter({ layout })} />
            </>
          )}
        </>
      )}
    </div>
  );
}
