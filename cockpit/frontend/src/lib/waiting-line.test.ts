import { describe, expect, it } from 'vitest';

import { runLine } from './task-board';
import { placeShort, placeText, roomText, rowText } from './waiting-line';

describe('the waiting line in words', () => {
  const cap = { reason: 'cap' as const, running: 5, cap: 5 };

  it('says the position and why nothing starts', () => {
    expect(placeText({ position: 2, ...cap })).toBe('Waits for a free place, 2nd in line: 5 of 5 sessions are running');
    expect(placeText({ position: 1, reason: 'memory', running: 2, cap: 5 })).toBe('Waits for a free place, next in line: too little free memory');
    expect(placeText({ position: 1, reason: null, running: 2, cap: 5 })).toBe('Waits for a free place, next in line');
    expect(placeShort({ position: 3, ...cap })).toBe('waits for a free place, 3rd in line');
  });

  it('says that more run than the limit', () => {
    expect(roomText({ reason: 'cap', running: 7, cap: 5 })).toBe('7 sessions are running, the limit is 5');
    expect(roomText({ reason: 'cap', running: 4, cap: 5 })).toBe('every place is taken');
    expect(roomText({ reason: null, running: 7, cap: 5 })).toBeNull();
  });

  it.each([[2, '2nd'], [3, '3rd'], [4, '4th'], [11, '11th'], [12, '12th'], [13, '13th'], [21, '21st'], [22, '22nd'], [111, '111th']])('%i is %s', (n, text) => {
    expect(placeShort({ position: n, ...cap })).toContain(`${text} in line`);
  });

  it('names a row, and what it is when it has no name', () => {
    expect(rowText({ key: 'a', name: 'Daily brief', kind: 'schedule' })).toBe('Daily brief · scheduled run');
    expect(rowText({ key: 'a', name: null, kind: 'message' })).toBe('message for a stopped session');
  });

  it('a run that waits says so, without the technical note; any other keeps its note', () => {
    const run = { status: 'waiting', outcome: null, trigger: 'manual', startedAt: null, finishedAt: null, dueAt: '2026-11-30T08:30:00.000Z', session: null, note: 'no room: too little free memory, or the running cap with every session busy' };
    const line = (patch: object) => runLine({ ...run, ...patch } as never, Date.parse('2026-11-30T09:00:00.000Z')).text;
    expect(line({})).toMatch(/waiting for a free place$/);
    expect(line({ note: 'its session was busy' })).toMatch(/ · waiting · its session was busy$/);
    expect(line({ status: 'failed' })).toContain('no room');
  });
});
