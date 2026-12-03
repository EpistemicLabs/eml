// The header over the task board (decisions 32f29f95, bc4bd937): one quiet row with "Tasks", the tabs Mine · Team ·
// Routines, then Space, people (Team and Routines), Show done (Mine and Team: it slides the Done panel in), a thin
// divider and one button for the other of board or list (Mine and Team). No counts. While a task is open in a tab the window's columns carry their own
// headers, so there is none (decision 5b787b23). Nor in the Inbox: its list column has the header.
import { openTasks } from '@/components/top-bar/taskPages';
import { peopleOf, resolveFilter, type TasksTab, useTaskBoard } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS, PageHeader } from '@/shared/view/ui';
import { openItemIn, setDonePanel, useTaskBoardPage } from '@/stores/useTaskBoardPageStore';
import { setTaskFilter, useTaskFilter } from '@/stores/useTaskFilterStore';
import { useTaskView } from '@/stores/useTaskViewStore';

import { LayoutSwitch, PeopleFilter, SpaceFilter, ToggleFilter } from './FilterBar';

export const TASKS_TABS: ReadonlyArray<[TasksTab, string]> = [['mine', 'Mine'], ['team', 'Team'], ['routines', 'Routines']];

/**
 * Mine · Team · Routines, underlined when picked, the same in the page header and in the open-task window's left
 * column (decision ui-time-formats). In the page header a pick shows that tab and closes an open task; the window
 * passes its own onPick, which switches the list and keeps the task open.
 */
export function TasksTabs({ view, onPick = openTasks }: { view: string; onPick?: (tab: TasksTab) => void }) {
  return (
    <div role="tablist" aria-label="Tasks view" className="flex h-full gap-4.5">
      {TASKS_TABS.map(([tab, label]) => (
        <button key={tab} type="button" role="tab" aria-selected={view === tab} onClick={() => onPick(tab)}
          className={cn('flex h-full items-center border-b-2 border-transparent text-body text-muted-foreground hover:text-foreground aria-selected:border-foreground aria-selected:font-medium aria-selected:text-foreground', FOCUS)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function TasksPageHeader() {
  const { view } = useTaskView();
  const page = useTaskBoardPage();
  // The Inbox has no page header: "Inbox" and its space filter head its list column (decision 5b787b23).
  if (view === 'inbox' || openItemIn(page, view)) return null;
  return (
    <PageHeader title="Tasks">
      <TasksTabs view={view} />
      <span className="flex-1" />
      <TasksFilters tab={view} />
    </PageHeader>
  );
}

/** The tab's filters; on a phone a wrapping row under the board's own tabs, without the view switch (board only). */
export function TasksFilters({ tab, compact = false }: { tab: TasksTab; compact?: boolean }) {
  const { data: board } = useTaskBoard();
  const raw = useTaskFilter();
  const { done } = useTaskBoardPage();
  if (!board) return null;
  const filter = resolveFilter(raw, board.spaces);
  return (
    <div className={cn('flex items-center gap-1', compact && 'flex-wrap')}>
      <SpaceFilter spaceId={filter.spaceId} spaces={board.spaces} onChange={(spaceId) => setTaskFilter({ spaceId })} />
      {tab !== 'mine' && <PeopleFilter people={filter.people} options={peopleOf(board)} viewer={board.viewer} onChange={(people) => setTaskFilter({ people })} />}
      {tab !== 'routines' && (
        <>
          <ToggleFilter label="Show done" title="Show what was done in the last 7 days" on={done} onChange={setDonePanel} />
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
