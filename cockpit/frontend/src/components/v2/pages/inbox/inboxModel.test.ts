import { describe, expect, it } from 'vitest';

import type { InboxItem } from '@/lib/task-board';
import type { WorkingRow } from '@/lib/working-now';

import { askLine, firstOpenable, inboxRows, isCurrent, KIND_WORD, kindOf, rowKey, runningWho } from './inboxModel';

const item = (patch: Partial<InboxItem> = {}): InboxItem => ({ key: 'k', kind: 'question', space: 'main', title: 't', text: 'Ask?', since: '2026-12-02T10:00:00Z', taskId: 't', ...patch });
const row = (patch: Partial<WorkingRow> = {}): WorkingRow => ({ key: 'r', sessionId: 's', task: undefined, letter: 'N', agent: 'Nova', name: 'Run', where: 'Main', kind: 'desk', since: null, step: null, waiting: null, command: null, ...patch });

describe('the Inbox model', () => {
  it('words and colours the five kinds, and reads an unknown kind as a question', () => {
    expect(Object.entries(KIND_WORD).map(([k, v]) => `${k}:${v.word}:${v.tone}`)).toEqual([
      'question:question:you', 'do:Your move:you', 'review:review:review', 'stopped:stopped:stopped', 'stalled:step stalled:stopped',
    ]);
    expect(kindOf(item({ kind: 'later' as InboxItem['kind'] }))).toEqual({ word: 'question', tone: 'you' });
  });

  it('keeps the host\'s order and filters by space; all spaces with none picked', () => {
    const items = [item({ key: 'a', space: 'main' }), item({ key: 'b', space: 'team' }), item({ key: 'c', space: 'main' })];
    expect(inboxRows(items, null).map((i) => i.key)).toEqual(['a', 'b', 'c']);
    expect(inboxRows(items, 'main').map((i) => i.key)).toEqual(['a', 'c']);
  });

  it('opens first the first row whose task is on the board', () => {
    const items = [item({ key: 'a', taskId: undefined }), item({ key: 'b', taskId: 'gone' }), item({ key: 'c', taskId: 'here' })];
    expect(firstOpenable(items, (id) => id === 'here')?.key).toBe('c');
    expect(firstOpenable(items, () => false)).toBeNull();
  });

  it('marks the open row by its ask, so two waits of one task do not both light up', () => {
    const a = item({ key: 'task:t@1', waitId: 'w1' });
    const b = item({ key: 'task:t@2', waitId: 'w2' });
    expect([isCurrent(a, 't', 'w1'), isCurrent(b, 't', 'w1')]).toEqual([true, false]);
    expect([isCurrent(a, 't', null), isCurrent(a, 'x', null), isCurrent(a, null, null)]).toEqual([true, false, false]);
    expect(rowKey(a)).not.toBe(rowKey(b));
  });

  it('drops the "Review:" before a result to review', () => {
    expect(askLine(item({ text: 'Review: three mails built.' }))).toBe('three mails built.');
    expect(askLine(item({ text: 'Refund or a new tent?' }))).toBe('Refund or a new tent?');
  });

  it('says who runs it: the agent, or the member on whose cockpit', () => {
    expect(runningWho(row())).toBe('Nova');
    expect(runningWho(row({ kind: 'worker' }))).toBe('Nova');
    expect(runningWho(row({ kind: 'member', member: 'Lasse' }))).toBe("on Lasse's cockpit");
  });
});
