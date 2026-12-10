import { describe, expect, it } from 'vitest';

import { groupItems, type ChatItem } from './chat-state';
import { earlierStart, initialStart, startIncluding } from './chat-window';

const user = (id: string): ChatItem => ({ type: 'user', id, text: id, queued: false, images: [] });
const read = (id: string): ChatItem => ({ type: 'tool', id, name: 'Read', toolKind: 'read', title: id, input: {}, status: 'completed', output: '' });
// Five groups: a, b, the two reads as one, c, d.
const groups = groupItems([user('a'), user('b'), read('t1'), read('t2'), user('c'), user('d')]);

describe('the window over a long chat', () => {
  it('starts at the last n groups, or at the first when there are no more', () => {
    expect(initialStart(groups, 7)).toBe(0);
    expect(initialStart(groups, 5)).toBe(0);
    expect(initialStart(groups, 2)).toBe(3);
    expect(initialStart([], 100)).toBe(0);
  });

  it('reaches back to the group that holds an item, also one folded inside it', () => {
    expect(startIncluding(groups, 't2', 4)).toBe(2);
    expect(startIncluding(groups, 'a', 4)).toBe(0);
  });

  it('stays where it is for an item already shown, or one it does not know', () => {
    expect(startIncluding(groups, 'd', 3)).toBe(3);
    expect(startIncluding(groups, 'nothing', 3)).toBe(3);
  });

  it('finds an item in a line the cockpit wrote and in the steps read with it', () => {
    const lines = groupItems([
      user('a'),
      { ...user('s1'), origin: { kind: 'schedule', at: 0 } } as ChatItem,
      { type: 'steps_read', id: 'steps:s1', at: 0, count: 1, same: false, lines: ['- x'] },
      user('b'),
    ]);
    expect(startIncluding(lines, 's1', 2)).toBe(1);
    expect(startIncluding(lines, 'steps:s1', 2)).toBe(1);
  });

  it('goes back a step at a time and stops at the first group', () => {
    expect(earlierStart(200, 50)).toBe(150);
    expect(earlierStart(30, 50)).toBe(0);
  });
});
