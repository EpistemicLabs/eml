/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { cronWords, unrunText, yourTimes } from './task-board';

// cronWords is a port of the host's cronInWords (host src/domain/run-text.ts): a session and the page must say a
// repeating time in the same words. Both are held to one list, which the host's tests/run-text.test.ts reads too.
const FIXTURE = join(import.meta.dirname, '../../../host/tests/fixtures/cron-words.json');

describe('cronWords and the host\'s cronInWords', () => {
  it('give the same words for every cron of the shared list', () => {
    const { cases } = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { cases: Array<[string, string | null]> };
    expect(cases.length).toBeGreaterThan(30);
    expect(cases.map(([cron]) => [cron, cronWords(cron)])).toEqual(cases);
  });
});

describe('a repeating time in the user\'s zone', () => {
  const berlin = { crons: [], time_zone: 'Europe/Berlin' };
  it.each<[string, string, string, string, string | null]>([
    ['the day before the clocks change', '0 8 * * *', '2027-03-27T06:00:00Z', 'Asia/Bangkok', '14:00'],
    ['the day they change', '0 8 * * *', '2027-03-28T06:00:00Z', 'Asia/Bangkok', '13:00'],
    ['an hour skipped that day, beside one that is not', '30 2,8 * * *', '2027-03-28T06:00:00Z', 'Asia/Bangkok', '07:30 and 13:30'],
    ['the next day here', '0 22 * * *', '2026-11-30T06:00:00Z', 'Asia/Bangkok', '04:00 the next day'],
    ['the day before here', '0 2 * * *', '2026-11-30T06:00:00Z', 'America/New_York', '20:00 the day before'],
    ['the user\'s own zone', '0 8 * * *', '2026-11-30T06:00:00Z', 'Europe/Berlin', null],
    ['every hour', '15 * * * *', '2026-11-30T06:00:00Z', 'Asia/Bangkok', null],
    ['several minutes', '0,30 8 * * *', '2026-11-30T06:00:00Z', 'Asia/Bangkok', null],
    ['more than six hours', '0 1-7 * * *', '2026-11-30T06:00:00Z', 'Asia/Bangkok', null],
  ])('%s', (_what, cron, day, zone, text) => {
    expect(yourTimes(cron, berlin, Date.parse(day), zone)).toBe(text);
  });

  it('reads a schedule without a zone in UTC, as the host does', () => {
    expect(yourTimes('0 8 * * *', { crons: [] }, Date.parse('2026-11-30T06:00:00Z'), 'Asia/Bangkok')).toBe('15:00');
  });

  it('says nothing for a zone this browser does not know', () => {
    expect(yourTimes('0 8 * * *', { crons: [], time_zone: 'Mars/Olympus' }, 0, 'Asia/Bangkok')).toBeNull();
  });
});

describe('how many runs never ran', () => {
  it.each([[undefined, null], [{ skipped: 0, missed: 0 }, null], [{ skipped: 1, missed: 0 }, '1 skipped of the runs kept'], [{ skipped: 0, missed: 2 }, '2 missed of the runs kept']])('%j', (unrun, text) => {
    expect(unrunText(unrun)).toBe(text);
  });
});
