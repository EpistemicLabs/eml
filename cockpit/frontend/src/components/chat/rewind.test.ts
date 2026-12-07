import { describe, expect, it } from 'vitest';

import { setTimeZoneForTest } from '@/lib/time-zone';

import { clockTime, imagesLine, UNREADABLE, pointDetail, pointsOf, restoreChoices, rewindResultOf, type FileRestore } from './rewind';

const CHANGES: FileRestore = { state: 'changes', files: ['/w/a.ts', '/w/b.ts'], insertions: 12, deletions: 3 };

describe('the host\'s rewind frames', () => {
  it('reads the points, and a point whose files can\'t be read as conversation only', () => {
    expect(pointsOf({ type: 'rewind_points', opId: 'o', more: true, points: [{ id: 'u1', text: 'hi', time: '2026-12-07T08:21:00.000Z', code: CHANGES }, { id: 'u0', text: 'first', time: null }, { text: 'no id' }] })).toEqual({
      points: [{ id: 'u1', text: 'hi', time: '2026-12-07T08:21:00.000Z', code: CHANGES }, { id: 'u0', text: 'first', time: null, code: { state: 'unavailable', files: [], insertions: 0, deletions: 0 } }],
      more: true,
    });
    expect(pointsOf({ type: 'rewind_points' })).toBeNull();
  });

  it('reads a result, and anything it does not know as one to try again', () => {
    expect(rewindResultOf({ ok: true, restored: { text: 'hi', files: [{ id: 'f', name: 'a.pdf', size: 3 }, { id: 2 }], images: 1 }, code: CHANGES })).toEqual({ ok: true, restored: { text: 'hi', files: [{ id: 'f', name: 'a.pdf', size: 3 }], images: 1 }, code: CHANGES });
    expect(rewindResultOf({ ok: false, reason: 'refused', retryable: false, message: 'Couldn\'t rewind.' })).toEqual({ ok: false, reason: 'refused', retryable: false, message: 'Couldn\'t rewind.' });
    expect(rewindResultOf({ ok: false, reason: 'later', message: 'x' })).toEqual(UNREADABLE);
    expect(rewindResultOf({ ok: false, reason: 'still_running', retryable: true, message: 'Try again.' })).toMatchObject({ reason: 'still_running', retryable: true });
    expect(rewindResultOf({ ok: false, reason: 'withdraw_failed', retryable: true, message: 'Try again.' })).toMatchObject({ reason: 'withdraw_failed' });
    expect(rewindResultOf({ ok: false, reason: 'failed', retryable: false, message: 'Check the chat.' })).toMatchObject({ reason: 'failed' });
    expect(rewindResultOf({ ok: false, reason: 'stopped', retryable: false, message: 'Stopped.', restored: { text: 'and the date', files: [], images: 0 } })).toEqual({ ok: false, reason: 'stopped', retryable: false, message: 'Stopped.', restored: { text: 'and the date', files: [], images: 0 } });
  });
});

describe('how the menu words a point', () => {
  it('says what restoring the files would do', () => {
    expect(pointDetail(CHANGES)).toBe('2 files to restore');
    expect(pointDetail({ ...CHANGES, files: ['/w/a.ts'] })).toBe('1 file to restore');
    expect(pointDetail({ state: 'none', files: [], insertions: 0, deletions: 0 })).toBe('No file changes since');
    expect(pointDetail({ state: 'unavailable', files: [], insertions: 0, deletions: 0 })).toBe('Conversation only');
  });

  it('offers the files only when they changed, the usual choice first', () => {
    expect(restoreChoices(CHANGES)).toEqual(['both', 'conversation', 'code']);
    expect(restoreChoices({ state: 'none', files: [], insertions: 0, deletions: 0 })).toEqual(['conversation']);
  });

  it('names the time as a clock reads it, in the user\'s time zone', () => {
    setTimeZoneForTest('Asia/Bangkok');
    expect(clockTime('2026-12-07T01:21:00.000Z')).toBe('08:21');
    setTimeZoneForTest(null);
    expect(clockTime(null)).toBeNull();
  });

  it('asks for images again, since only their count came back', () => {
    expect([imagesLine(0), imagesLine(1), imagesLine(2)]).toEqual([null, 'The message had an image. Paste it again.', 'The message had 2 images. Paste them again.']);
  });
});
