import { describe, expect, it } from 'vitest';

import type { AllSession } from '@/components/sidebar/allSessions';
import type { TurnInfo } from '@/stores/useTurnStateStore';

import type { BoardTask, InboxItem } from './task-board';
import { answerLine, readBefore, sessionSpace, unreadAnswers, unreadFoldOpen } from './unread-answers';

const NOW = Date.parse('2026-02-01T12:00:00.000Z');
const EARLY = '2026-02-01T09:00:00.000Z';
const LATE = '2026-02-01T11:00:00.000Z';
const READ = '2026-02-01T11:30:00.000Z';

const session = (id: string, fields: Partial<AllSession> = {}): AllSession => ({
  id, spaceId: 'space', state: 'ended', createdAt: EARLY, lastActivity: EARLY,
  attention: { kind: 'done', reason: `Answer of ${id}`, at: LATE },
  ...fields,
});
const item = (fields: Partial<InboxItem>): InboxItem => ({ key: 'k', kind: 'question', space: 'space', title: 't', text: '', since: LATE, ...fields });
const empty = { inbox: [] as InboxItem[], snoozed: [] as InboxItem[], tasks: [] as BoardTask[] };
const ids = (list: AllSession[]) => list.map((s) => s.id);
const pick = (sessions: AllSession[], board = empty, turns: Record<string, TurnInfo> = {}, spaceId: string | null = null) => ids(unreadAnswers(sessions, board, turns, NOW, spaceId));

describe('sessionSpace', () => {
  it('is the space of the session\'s task, else its own', () => {
    expect(sessionSpace(session('s', { spaceId: 'b' }), { spaceId: 'a' })).toBe('a');
    expect(sessionSpace(session('s', { spaceId: 'b' }), undefined)).toBe('b');
  });
});

describe('unreadAnswers', () => {
  it('lists only the picked space\'s answers, and every space\'s with none picked', () => {
    const sessions = [session('here', { spaceId: 'work' }), session('there', { spaceId: 'home' })];
    expect(pick(sessions, empty, {}, 'work')).toEqual(['here']);
    expect(pick(sessions, empty, {}, 'home')).toEqual(['there']);
    expect(pick(sessions, empty, {}, null)).toEqual(['here', 'there']);
    expect(pick(sessions, empty, {}, 'shop')).toEqual([]);
  });

  it('files a session that works on a task under the task\'s space, else under its own', () => {
    const board = { ...empty, tasks: [{ id: 'task-a', spaceId: 'a' } as BoardTask] };
    const sessions = [session('on-task', { spaceId: 'b', taskId: 'task-a' }), session('own', { spaceId: 'b' }), session('task-gone', { spaceId: 'b', taskId: 'elsewhere' })];
    expect(pick(sessions, board, {}, 'a')).toEqual(['on-task']);
    expect(pick(sessions, board, {}, 'b')).toEqual(['own', 'task-gone']);
  });

  it('lists a session whose answer nobody opened, and drops it once read', () => {
    expect(pick([session('a')])).toEqual(['a']);
    expect(pick([session('a', { readAt: READ })])).toEqual([]);
  });

  it('lists a finished turn that left no report until it is seen', () => {
    expect(pick([session('a', { attention: null, resultAt: LATE })])).toEqual(['a']);
    expect(pick([session('a', { attention: null, resultAt: null, readAt: READ })])).toEqual([]);
  });

  it('a new answer after the last read brings it back', () => {
    expect(pick([session('a', { readAt: EARLY })])).toEqual(['a']);
  });

  it('leaves out what is not an answer: questions, reviews, failures, a session at work', () => {
    expect(pick([
      session('q', { attention: { kind: 'question', reason: null, at: LATE } }),
      session('r', { attention: { kind: 'review', reason: null, at: LATE } }),
      session('f', { attention: { kind: 'failed', reason: null, at: LATE } }),
      session('w', { state: 'running' }),
    ], empty, { w: { state: 'working', since: LATE } })).toEqual([]);
  });

  it('leaves out archived and worker sessions', () => {
    expect(pick([
      session('archived', { archivedAt: LATE }),
      session('worker', { worker: true, parentSessionId: 'p' }),
    ])).toEqual([]);
  });

  it('keeps a worker whose task the owner took back, and leaves out one that still works on its own', () => {
    expect(pick([
      session('taken-back', { worker: true, alone: false }),
      session('on-its-own', { worker: true, alone: true }),
    ])).toEqual(['taken-back']);
  });

  it('keeps a session the user split off another one: it is theirs, not a worker', () => {
    expect(pick([session('split', { parentSessionId: 'p' })])).toEqual(['split']);
  });

  it('leaves out a session the Inbox already lists, by its own item or its task', () => {
    const board = { inbox: [item({ sessionId: 'own' }), item({ taskId: 'task-1' })], snoozed: [item({ taskId: 'task-2' })], tasks: [] };
    expect(pick([session('own'), session('same-task', { taskId: 'task-1' }), session('snoozed-task', { taskId: 'task-2' }), session('free', { taskId: 'task-3' })], board))
      .toEqual(['free']);
  });

  it('puts the newest answer first', () => {
    expect(pick([
      session('old', { attention: { kind: 'done', reason: null, at: EARLY } }),
      session('new', { attention: { kind: 'done', reason: null, at: LATE } }),
    ])).toEqual(['new', 'old']);
  });
});

describe('answerLine', () => {
  it('is the reply\'s own line first', () => {
    expect(answerLine(session('a', { lastReply: 'The fold is merged.', attention: { kind: 'done', reason: 'Report ready.', at: LATE } }))).toBe('The fold is merged.');
  });

  it('is the first line of the reported status without a reply line, or "Answered" without either', () => {
    expect(answerLine(session('a', { attention: { kind: 'done', reason: 'Report ready.\nMore below.', at: LATE } }))).toBe('Report ready.');
    expect(answerLine(session('a', { attention: null, resultAt: LATE }))).toBe('Answered');
  });
});

describe('readBefore', () => {
  it('keeps the read state each session had, for Undo', () => {
    expect(readBefore([session('a', { readAt: EARLY, resultAt: LATE }), session('b')]))
      .toEqual([{ id: 'a', readAt: EARLY, resultAt: LATE }, { id: 'b', readAt: null, resultAt: null }]);
  });
});

describe('unreadFoldOpen', () => {
  it('is folded while something needs you and open when nothing does', () => {
    expect(unreadFoldOpen(null, 2)).toBe(false);
    expect(unreadFoldOpen(null, 0)).toBe(true);
  });

  it('a toggle by hand wins for the visit', () => {
    expect(unreadFoldOpen(true, 2)).toBe(true);
    expect(unreadFoldOpen(false, 0)).toBe(false);
  });
});
