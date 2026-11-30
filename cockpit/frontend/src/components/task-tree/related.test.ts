import { describe, expect, it } from 'vitest';

import type { BoardTask, ClosedTask, LineageTask } from '@/lib/task-board';

import { isDoneBranch, relatedOf, type RelatedNode } from './related';

const t = (patch: Partial<BoardTask>): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'task', status: 'active', parentId: null, updatedAt: null,
  turn: null, coverage: { ok: false, group: 'mine' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, ...patch,
});
const shape = (n: RelatedNode): unknown => (n.children.length ? [n.id, ...n.children.map(shape)] : n.id);

describe('relatedOf', () => {
  it('is null for a task with no origin and no children', () => {
    expect(relatedOf(t({ id: 'a' }), { tasks: [t({ id: 'a' }), t({ id: 'b' })] })).toBeNull();
  });

  it('is the whole tree from the root, every level and every branch, whichever task is open', () => {
    const top: LineageTask = { id: 'top', spaceId: 'main', project: 'acme', title: 'Top', status: 'resolved', parentId: null, originId: null };
    const closed: ClosedTask = { id: 'old', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'Old', status: 'resolved', closedAt: null, parentId: 'mid', originId: null, sessionIds: [] };
    const tasks = [t({ id: 'mid', parentId: 'top' }), t({ id: 'self', originId: 'mid' }), t({ id: 'deep', parentId: 'self' }), t({ id: 'aside', parentId: 'top' }), t({ id: 'else' }), t({ id: 'x', spaceId: 'x', parentId: 'self' })];
    for (const id of ['mid', 'self', 'deep', 'aside']) {
      const r = relatedOf(tasks.find((k) => k.id === id)!, { tasks, lineage: [top], closed: [closed] })!;
      expect(shape(r.root)).toEqual(['top', ['mid', ['self', 'deep'], 'old'], 'aside']);
      expect([r.done, r.total]).toEqual([2, 6]);
      expect(r.root.task).toBeUndefined();
      expect(r.root.children[0].children.map((c) => c.rel)).toEqual(['spun', 'sub']);
    }
  });

  it('lists open ones before done ones, the person\'s turn first', () => {
    const tasks = [t({ id: 'self' }), t({ id: 'old', parentId: 'self', status: 'resolved' }), t({ id: 'plan', parentId: 'self', status: 'planned' }), t({ id: 'run', parentId: 'self', turn: 'agent_working' }), t({ id: 'ask', originId: 'self', turn: 'needs_you', group: 'own' })];
    expect(relatedOf(tasks[0], { tasks })!.root.children.map((k) => k.id)).toEqual(['ask', 'run', 'plan', 'old']);
  });

  it('stops at a loop in the data', () => {
    const a = t({ id: 'a', parentId: 'b' });
    const b = t({ id: 'b', parentId: 'a' });
    expect(relatedOf(a, { tasks: [a, b] })!.total).toBe(2);
  });

  it('a branch is done to its last task, and never when it holds the open one', () => {
    const tasks = [t({ id: 'r' }), t({ id: 'd', parentId: 'r', status: 'resolved' }), t({ id: 'e', parentId: 'd', status: 'resolved' })];
    const branch = relatedOf(tasks[0], { tasks })!.root.children[0];
    expect([isDoneBranch(branch, 'r'), isDoneBranch(branch, 'e')]).toEqual([true, false]);
  });
});
