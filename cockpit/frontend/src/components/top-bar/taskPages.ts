// Tasks and Inbox: both are the task board (useTaskViewStore). Tasks shows its Mine, Team or Routines tab;
// Inbox is its own page. Tasks returns to whichever tab was shown last.
import { openTaskView } from '@/components/top-bar/useCockpitShortcuts';
import type { TasksTab } from '@/lib/task-board';
import { getTaskBoardPage, setOpenItem } from '@/stores/useTaskBoardPageStore';
import { getTaskView, switchTaskView } from '@/stores/useTaskViewStore';

const LAST_KEY = 'cockpit-v2-tasks-view';
const TABS: readonly TasksTab[] = ['mine', 'team', 'routines'];

function lastTasksView(): TasksTab {
  const current = getTaskView();
  if (current !== 'inbox') return current;
  try {
    const saved = localStorage.getItem(LAST_KEY);
    return TABS.find((t) => t === saved) ?? 'mine';
  } catch { return 'mine'; }
}

export function openTasks(view: TasksTab = lastTasksView()): void {
  try { localStorage.setItem(LAST_KEY, view); } catch { /* a convenience */ }
  openTaskView(view);
}

/** The open-task window's tabs: that tab's list, the open task moves along and stays open. */
export function switchTasksKeepingOpen(view: TasksTab): void {
  try { localStorage.setItem(LAST_KEY, view); } catch { /* a convenience */ }
  const page = getTaskBoardPage();
  if (page.open) setOpenItem(page.open.item, view);
  switchTaskView(view);
}

export function openInbox(): void {
  const current = getTaskView();
  if (current !== 'inbox') {
    try { localStorage.setItem(LAST_KEY, current); } catch { /* a convenience */ }
  }
  openTaskView('inbox');
}
