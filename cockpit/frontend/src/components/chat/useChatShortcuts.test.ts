import { describe, expect, it } from 'vitest';

import { escapeOpensRewind, escapeStops, paneShortcut, REWIND_ESCAPE_MS, selectedText } from './useChatShortcuts';

describe('paneShortcut', () => {
  const press = (key: string, patch: object = {}) => paneShortcut({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...patch });

  it('takes Ctrl or Cmd with O and F', () => {
    expect(press('o', { ctrlKey: true })).toBe('expand');
    expect(press('F', { metaKey: true })).toBe('search');
  });

  it('leaves everything else alone', () => {
    expect(press('o')).toBeNull();
    expect(press('f', { ctrlKey: true, shiftKey: true })).toBeNull();
    expect(press('k', { ctrlKey: true })).toBeNull();
  });
});

describe('escapeStops', () => {
  const base = { running: true, activePane: true, handled: false, dialogOpen: false, inPane: true };

  it('stops a running turn in the active pane', () => {
    expect(escapeStops(base)).toBe(true);
  });

  it.each([
    ['nothing is running', { running: false }],
    ['another pane is active', { activePane: false }],
    ['a menu took the key', { handled: true }],
    ['a dialog is open', { dialogOpen: true }],
    ['the key landed elsewhere', { inPane: false }],
  ])('leaves it alone when %s', (_why, patch) => {
    expect(escapeStops({ ...base, ...patch })).toBe(false);
  });
});

describe('escapeOpensRewind', () => {
  const base = { rewind: true, running: false, handled: false, leftAt: 1_000, now: 1_000 + REWIND_ESCAPE_MS - 1 };

  it('opens the rewind menu on a second Esc soon after the first left the empty box', () => {
    expect(REWIND_ESCAPE_MS).toBe(500);
    expect(escapeOpensRewind(base)).toBe(true);
  });

  it.each([
    ['the runtime does not rewind', { rewind: false }],
    ['a turn runs', { running: true }],
    ['an inner layer took the key', { handled: true }],
    ['the box was not left by Esc', { leftAt: null }],
    ['the first Esc was too long ago', { now: 1_000 + REWIND_ESCAPE_MS + 1 }],
  ])('leaves it alone when %s', (_why, patch) => {
    expect(escapeOpensRewind({ ...base, ...patch })).toBe(false);
  });
});

describe('selectedText', () => {
  const inside = {} as Node;
  const outside = {} as Node;
  const log = { contains: (node: Node | null) => node === inside } as unknown as Element;
  const selection = (text: string, anchorNode: Node, focusNode: Node = anchorNode, isCollapsed = false) =>
    ({ isCollapsed, anchorNode, focusNode, toString: () => text });

  it('takes a selection inside the conversation', () => {
    expect(selectedText(selection('hello', inside), log)).toBe('hello');
  });

  it('ignores the rest', () => {
    expect(selectedText(null, log)).toBeNull();
    expect(selectedText(selection('hello', inside), null)).toBeNull();
    expect(selectedText(selection('', inside, inside, true), log)).toBeNull();
    expect(selectedText(selection('   ', inside), log)).toBeNull();
    expect(selectedText(selection('hello', outside), log)).toBeNull();
    expect(selectedText(selection('hello', inside, outside), log)).toBeNull();
  });
});
