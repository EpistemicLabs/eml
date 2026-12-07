import { describe, expect, it } from 'vitest';

import { rovedTo, rovingStop } from './reply-roving';

const block = (n: number) => ({ block: n, open: false });
const question = (n: number) => ({ block: n, open: true });

describe('rovingStop', () => {
  it('is the first open question', () => {
    expect(rovingStop([block(0), question(1), question(2)], 0, false)).toBe(1);
  });

  it('is the block last focused when no question is open', () => {
    expect(rovingStop([block(0), block(1), block(2)], 2, false)).toBe(2);
  });

  it('falls back to the first block when the last focused one is gone', () => {
    expect(rovingStop([block(0), block(1)], 7, false)).toBe(0);
  });

  it('stays on the block last focused while the focus is inside the message, open or not', () => {
    expect(rovingStop([block(0), question(1)], 0, true)).toBe(0);
  });

  it('is the first open question while the focus is inside but no block holds it yet', () => {
    expect(rovingStop([block(0), question(1)], null, true)).toBe(1);
  });

  it('is the first block when none was focused and none is open', () => {
    expect(rovingStop([block(3), block(4)], null, false)).toBe(3);
  });

  it('is null for a message without blocks', () => {
    expect(rovingStop([], null, false)).toBeNull();
    expect(rovingStop([], 2, true)).toBeNull();
  });
});

describe('rovedTo', () => {
  it('moves one block down or up', () => {
    expect(rovedTo('ArrowDown', 0, 3)).toBe(1);
    expect(rovedTo('ArrowUp', 2, 3)).toBe(1);
  });

  it('goes to the first block on Home and the last on End', () => {
    expect(rovedTo('Home', 2, 3)).toBe(0);
    expect(rovedTo('End', 0, 3)).toBe(2);
  });

  it('is null where the key would stay on the block, so the key scrolls the view as it does elsewhere', () => {
    expect(rovedTo('ArrowDown', 2, 3)).toBeNull();
    expect(rovedTo('ArrowUp', 0, 3)).toBeNull();
    expect(rovedTo('Home', 0, 3)).toBeNull();
    expect(rovedTo('End', 2, 3)).toBeNull();
    expect(rovedTo('ArrowDown', 0, 1)).toBeNull();
  });

  it('is null for any other key', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', 'e', 'Tab', 'Enter']) expect(rovedTo(key, 1, 3)).toBeNull();
  });
});
