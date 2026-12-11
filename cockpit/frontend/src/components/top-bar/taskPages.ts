// Tasks and Inbox: both are the task board (useTaskViewStore). Tasks shows its Mine, Team or Routines tab;
// Inbox is its own page. Tasks returns to whichever tab was shown last: the store remembers it on every switch,
// also by ⌘., the G-chords and ⌘K.
import { openTaskView } from '@/components/top-bar/useCockpitShortcuts';
import type { TasksTab } from '@/lib/task-board';
import { getTaskBoardPage, setOpenItem } from '@/stores/useTaskBoardPageStore';
import { lastTasksTab, switchTaskView } from '@/stores/useTaskViewStore';

export function openTasks(view: TasksTab = lastTasksTab()): void {
  openTaskView(view);
}

/** The open-task window's tabs: that tab's list, the open task moves along and stays open. */
export function switchTasksKeepingOpen(view: TasksTab): void {
  const page = getTaskBoardPage();
  if (page.open) setOpenItem(page.open.item, view);
  switchTaskView(view);
}

export function openInbox(): void {
  openTaskView('inbox');
}
