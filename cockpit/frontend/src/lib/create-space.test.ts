import { describe, expect, it } from 'vitest';

import { initialCreateSpace } from './create-space';

const spaces = [
  { id: 'main', main: true },
  { id: 'work', main: false },
  { id: 'side', main: false },
];

describe('the space a new project starts in', () => {
  it('is the requested space', () => {
    expect(initialCreateSpace('side', spaces, 'work')).toBe('side');
  });

  it('is the active space when none is requested', () => {
    expect(initialCreateSpace(undefined, spaces, 'work')).toBe('work');
    expect(initialCreateSpace(null, spaces, 'work')).toBe('work');
  });

  it('is the active space when the requested one no longer exists', () => {
    expect(initialCreateSpace('gone', spaces, 'work')).toBe('work');
  });

  it('is main, by its id, when main is active: the pane store keys it as null', () => {
    expect(initialCreateSpace(undefined, spaces, null)).toBe('main');
    expect(initialCreateSpace('main', spaces, 'work')).toBe('main');
  });

  it('is the first space when neither the request nor the active space is known', () => {
    expect(initialCreateSpace('gone', [{ id: 'work', main: false }, { id: 'side', main: false }], 'old')).toBe('work');
  });

  it('is the only space there is', () => {
    expect(initialCreateSpace(undefined, [{ id: 'main', main: true }], null)).toBe('main');
    expect(initialCreateSpace('gone', [{ id: 'main', main: true }], 'old')).toBe('main');
  });

  it('is none while no space is known yet', () => {
    expect(initialCreateSpace('work', [], 'work')).toBeNull();
  });
});
