import { describe, expect, it } from 'vitest';

import type { Board, BoardTask } from '@/lib/task-board';

import { searchTasks } from './open-task';

const task = (id: string, patch: Partial<BoardTask> = {}): BoardTask => ({
  id, spaceId: 'eml', spaceName: 'EML', project: 'ui', title: id, status: 'active', parentId: null, updatedAt: '2026-11-20T10:00:00Z',
  turn: 'waiting_on_others', coverage: { ok: true, how: 'working' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, ...patch,
});

describe('searching open tasks', () => {
  const board = {
    tasks: [
      task('northwind-cancellation-rescue', { project: 'northwind', turn: 'needs_you', updatedAt: '2026-11-18T10:00:00Z' }),
      task('phone-close-button', { turn: 'review', updatedAt: '2026-11-21T10:00:00Z' }),
      task('cockpit-media-viewer', { status: 'planned', turn: null }),
      task('old-done', { status: 'resolved', turn: 'done' }),
    ],
    projects: [{ spaceId: 'eml', id: 'northwind', name: 'Northwind GmbH', goal: null }, { spaceId: 'eml', id: 'ui', name: 'EML UI/UX', goal: null }],
  } as unknown as Board;

  it('shows your move first when nothing is typed, then the other open tasks', () => {
    const groups = searchTasks(board, '');
    expect(groups.map((g) => [g.name, g.tasks.map((t) => t.id)])).toEqual([
      ['Your move', ['phone-close-button', 'northwind-cancellation-rescue']],
      ['Other open tasks', ['cockpit-media-viewer']],
    ]);
  });

  it('finds tasks by title words, customer or project name, and anchor', () => {
    expect(searchTasks(board, 'phone close')[0].tasks.map((t) => t.id)).toEqual(['phone-close-button']);
    expect(searchTasks(board, 'northwind gmbh')[0].tasks.map((t) => t.id)).toEqual(['northwind-cancellation-rescue']);
    expect(searchTasks(board, 'cockpit-media')[0].tasks.map((t) => t.id)).toEqual(['cockpit-media-viewer']);
    expect(searchTasks(board, 'nothing like this')).toEqual([]);
  });

  it('keeps to one mission when asked (the tasks card\'s more link), not its namesake in another space', () => {
    expect(searchTasks(board, '', { mission: { spaceId: 'other', id: 'northwind' } })).toEqual([]);
    expect(searchTasks(board, '', { mission: { spaceId: 'eml', id: 'northwind' } }).flatMap((g) => g.tasks.map((t) => t.id))).toEqual(['northwind-cancellation-rescue']);
  });

  it('finds closed tasks too, after the open ones and newest closed first, but only for a search', () => {
    const closed = (id: string, status: string, closedAt: string, project = 'ui') => ({ id, spaceId: 'eml', spaceName: 'EML', project, title: id, status, closedAt, parentId: null, originId: null, sessionIds: [] });
    const withClosed = { ...board, closed: [
      closed('phone-close-old-try', 'invalidated', '2026-11-10T10:00:00Z'),
      closed('phone-close-first', 'resolved', '2026-11-15T10:00:00Z'),
      closed('northwind-old', 'resolved', '2026-11-16T10:00:00Z', 'northwind'),
    ] } as unknown as Board;
    expect(searchTasks(withClosed, 'phone close').map((g) => [g.name, g.tasks.map((t) => t.id)])).toEqual([
      ['Tasks', ['phone-close-button']],
      ['Closed', ['phone-close-first', 'phone-close-old-try']],
    ]);
    expect(searchTasks(withClosed, 'old try').map((g) => g.name)).toEqual(['Closed']);
    expect(searchTasks(withClosed, 'old', { mission: { spaceId: 'eml', id: 'northwind' } }).flatMap((g) => g.tasks.map((t) => t.id))).toEqual(['northwind-old']);
    expect(searchTasks(withClosed, '').map((g) => g.name)).not.toContain('Closed');
  });
});
