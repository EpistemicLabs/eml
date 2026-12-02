// Tasks and Inbox in the new interface: both live on today's task board (useTaskViewStore). Tasks is
// the new Tasks page, drawn in place of Now and Plan (either view shows it), and takes over the former
// Agents page (decision navigation-with-missions); Inbox is its own page.
import { openTaskView } from '@/components/top-bar/useCockpitShortcuts';
import { getTaskView, type TaskView } from '@/stores/useTaskViewStore';

const LAST_KEY = 'cockpit-v2-tasks-view';

function lastTasksView(): Exclude<TaskView, 'inbox'> {
  const current = getTaskView();
  if (current !== 'inbox') return current;
  try { return localStorage.getItem(LAST_KEY) === 'plan' ? 'plan' : 'now'; } catch { return 'now'; }
}

export function openTasks(view: Exclude<TaskView, 'inbox'> = lastTasksView()): void {
  try { localStorage.setItem(LAST_KEY, view); } catch { /* a convenience */ }
  openTaskView(view);
}

export function openInbox(): void {
  const current = getTaskView();
  if (current !== 'inbox') {
    try { localStorage.setItem(LAST_KEY, current); } catch { /* a convenience */ }
  }
  openTaskView('inbox');
}
