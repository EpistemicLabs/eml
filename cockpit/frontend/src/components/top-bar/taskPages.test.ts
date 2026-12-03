// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { getTaskView, setTaskView } from '@/stores/useTaskViewStore';

import { openInbox, openTasks } from './taskPages';
import { openTaskView } from './useCockpitShortcuts';

describe('Tasks returns to the tab shown last', () => {
  beforeEach(() => {
    localStorage.clear();
    setTaskView('mine');
  });

  it('after the sidebar\'s Inbox', () => {
    setTaskView('team');
    openInbox();
    openTasks();
    expect(getTaskView()).toBe('team');
  });

  it('also when the tab or the Inbox was opened by ⌘., a G-chord or ⌘K (openTaskView)', () => {
    openTaskView('routines');
    openTaskView('inbox');
    openTasks();
    expect(getTaskView()).toBe('routines');
  });

  it('Mine when no tab was shown before', () => {
    openTaskView('inbox');
    localStorage.clear();
    openTasks();
    expect(getTaskView()).toBe('mine');
  });
});
