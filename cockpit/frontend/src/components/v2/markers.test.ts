import { describe, expect, it } from 'vitest';

import { markerLabel, navMarker, sessionMarker, strongest } from './markers';

// One marker per row, the most important wins: "!" > asks you > working > new.

describe('a session\'s marker', () => {
  it('is "!" for a failed session still to look at', () => {
    expect(sessionMarker({ failed: true, turn: 'done', unseenDone: true })).toEqual({ kind: 'stopped' });
    expect(sessionMarker({ failed: true, turn: 'waiting', unseenDone: false })).toEqual({ kind: 'stopped' });
  });

  it('reads a failed session that was looked at by its turn, as today', () => {
    expect(sessionMarker({ failed: true, turn: 'done', unseenDone: false })).toEqual({ kind: 'none' });
    expect(sessionMarker({ failed: true, turn: 'working', unseenDone: false })).toEqual({ kind: 'working' });
  });

  it('asks you while it waits, works while it works, is new while finished unseen', () => {
    expect(sessionMarker({ failed: false, turn: 'waiting', unseenDone: false })).toEqual({ kind: 'asks', count: 1 });
    expect(sessionMarker({ failed: false, turn: 'working', unseenDone: false })).toEqual({ kind: 'working' });
    expect(sessionMarker({ failed: false, turn: 'done', unseenDone: true })).toEqual({ kind: 'new' });
    expect(sessionMarker({ failed: false, turn: 'idle', unseenDone: false })).toEqual({ kind: 'none' });
    expect(sessionMarker({ failed: false, turn: undefined, unseenDone: false })).toEqual({ kind: 'none' });
  });
});

describe('a desk\'s marker', () => {
  it('is the strongest of its sessions\'', () => {
    expect(strongest([{ kind: 'new' }, { kind: 'working' }])).toEqual({ kind: 'working' });
    expect(strongest([{ kind: 'working' }, { kind: 'asks', count: 1 }])).toEqual({ kind: 'asks', count: 1 });
    expect(strongest([{ kind: 'asks', count: 1 }, { kind: 'stopped' }, { kind: 'new' }])).toEqual({ kind: 'stopped' });
    expect(strongest([])).toEqual({ kind: 'none' });
  });

  it('adds up how many sessions ask', () => {
    expect(strongest([{ kind: 'asks', count: 1 }, { kind: 'working' }, { kind: 'asks', count: 1 }])).toEqual({ kind: 'asks', count: 2 });
    expect(markerLabel({ kind: 'asks', count: 2 }, 'desk')).toBe('2 sessions ask you');
    expect(markerLabel({ kind: 'asks', count: 1 }, 'desk')).toBe('1 session asks you');
  });
});

describe('a nav row\'s marker', () => {
  it('counts what asks you; without a count, a grey dot for something new', () => {
    expect(navMarker(4, true)).toEqual({ kind: 'asks', count: 4 });
    expect(navMarker(0, true)).toEqual({ kind: 'new' });
    expect(navMarker(0)).toEqual({ kind: 'none' });
  });
});
