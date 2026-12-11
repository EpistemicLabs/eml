import { describe, expect, it } from 'vitest';

import type { Board, BoardTask } from '@/lib/task-board';

import { missionOfFile, missionRows, resolvePick, taskOfFile } from './search-modal';

const task = (id: string, patch: Partial<BoardTask> = {}): BoardTask => ({
  id, spaceId: 'main', spaceName: 'Main', project: 'acme', title: id, status: 'active', parentId: null, updatedAt: null,
  turn: null, coverage: { ok: true, how: 'working' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, ...patch,
});
const board = {
  projects: [{ spaceId: 'main', id: 'acme', name: 'Acme', goal: null }, { spaceId: 'main', id: 'web', name: 'Website', goal: null }, { spaceId: 'main', id: 'quiet', name: 'Quiet', goal: null }],
  tasks: [
    task('rescue', { sessionIds: ['s-rescue'] }),
    task('invoice', { status: 'planned' }),
    task('shipped', { status: 'resolved' }),
    task('pricing', { project: 'web' }),
    task('loose', { project: null, sessionIds: ['s-loose'] }),
  ],
  closed: [{ id: 'audit', spaceId: 'main', spaceName: 'Main', project: 'web', title: 'audit', status: 'resolved', closedAt: '2026-11-01T10:00:00Z', parentId: null, originId: null, sessionIds: ['s-audit'] }],
} as unknown as Board;

describe('missions in the search', () => {
  it('counts a mission\'s open tasks only, and says nothing where it has none', () => {
    expect(missionRows(board, []).map((m) => [m.name, m.openText])).toEqual([['Acme', '2 open tasks'], ['Website', '1 open task'], ['Quiet', null]]);
  });

  it('keeps to the missions whose name holds every word', () => {
    expect(missionRows(board, ['web']).map((m) => m.id)).toEqual(['web']);
    expect(missionRows(board, ['web', 'acme'])).toEqual([]);
  });
});

describe('the task and mission of a file', () => {
  const file = (sessionId: string, projectId: string | null = null, spaceId = 'main') => ({ sessionId, projectId, spaceId });

  it('takes the task whose session named it, open or closed, and that task\'s mission', () => {
    expect(taskOfFile(file('s-rescue'), board)?.id).toBe('rescue');
    expect(taskOfFile(file('s-audit'), board)?.id).toBe('audit');
    expect(missionOfFile(file('s-rescue', 'bp-web'), board)).toEqual({ spaceId: 'main', id: 'acme' });
    expect(missionOfFile(file('s-audit'), board)).toEqual({ spaceId: 'main', id: 'web' });
  });

  it('takes the mission of the session\'s project where no task holds the session', () => {
    expect(taskOfFile(file('s-none', 'bp-web'), board)).toBeNull();
    expect(missionOfFile(file('s-none', 'bp-web'), board)).toEqual({ spaceId: 'main', id: 'web' });
    // The same project id in another space is not this mission.
    expect(missionOfFile(file('s-none', 'bp-web', 'other'), board)).toBeNull();
  });

  it('has neither where the task has no mission or the project is none of the missions', () => {
    expect(missionOfFile(file('s-loose', 'bp-web'), board)).toBeNull();
    expect(missionOfFile(file('s-none', 'folder-project'), board)).toBeNull();
    expect(missionOfFile(file('s-none'), board)).toBeNull();
  });
});

describe('the picked task on the board', () => {
  it('is the open one, else the closed one as a task, else gone', () => {
    expect(resolvePick({ taskId: 'rescue', spaceId: 'main' }, board)?.status).toBe('active');
    expect(resolvePick({ taskId: 'audit', spaceId: 'main' }, board)).toMatchObject({ id: 'audit', status: 'resolved', turn: null });
    expect(resolvePick({ taskId: 'deleted', spaceId: 'main' }, board)).toBeNull();
    expect(resolvePick({ taskId: 'rescue', spaceId: 'other' }, board)).toBeNull();
  });
});
