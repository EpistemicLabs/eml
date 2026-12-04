import { beforeEach, describe, expect, it } from 'vitest';

import { getTaskBoardPage, openItemIn, resetTaskBoardPage, setFold, setInboxPick, setOpenItem } from './useTaskBoardPageStore';

beforeEach(() => resetTaskBoardPage());

describe('the task board page store', () => {
  it('starts with nothing open, Unread left to the Inbox, Running shown, the Backlog folded and no Inbox pick answered, Done closed', () => {
    expect(getTaskBoardPage()).toEqual({ open: null, folds: { unread: null, working: true, next: true, backlog: false }, inboxPick: null, done: false });
  });

  it('keeps each fold as it was set', () => {
    setFold('unread', false);
    setFold('working', false);
    setFold('next', false);
    expect(getTaskBoardPage().folds).toEqual({ unread: false, working: false, next: false, backlog: false });
  });

  it('remembers the Inbox pick it answered until a fresh visit', () => {
    setInboxPick(3);
    expect(getTaskBoardPage().inboxPick).toBe(3);
    resetTaskBoardPage();
    expect(getTaskBoardPage().inboxPick).toBeNull();
  });

  it('shows the open item only in the view it was opened in', () => {
    setOpenItem({ sessionId: 's1' }, 'inbox');
    expect(openItemIn(getTaskBoardPage(), 'inbox')).toEqual({ sessionId: 's1' });
    expect(openItemIn(getTaskBoardPage(), 'mine')).toBeNull();
    setOpenItem({ taskId: 't1', sessionId: 's2' }, 'mine');
    expect(openItemIn(getTaskBoardPage(), 'inbox')).toBeNull();
    setOpenItem(null, 'mine');
    expect(getTaskBoardPage().open).toBeNull();
  });
});
