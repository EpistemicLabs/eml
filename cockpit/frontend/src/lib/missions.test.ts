import { describe, expect, it } from 'vitest';

import { countsLine, journalOf, kpiFieldsOf, kpiOf, kpiValue, type Mission, missionTree, tasksIn, updateOf, withSubMissions, withUnit } from './missions';
import type { Board, BoardTask } from './task-board';
import type { Engram } from './types';

const mission = (id: string, o: Partial<Mission> = {}): Mission => ({
  id, name: id, status: 'active', mode: 'grows', goal: null, intent: null, kpi: null, milestones: null, owner: null, agent: null, autonomy: null, parent_mission: null, follows: null, workspaces: [], started_at: null, ended_at: null,
  metadata: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', spaceId: 's1', spaceName: 'Main', ...o,
});

const task = (id: string, project: string | null, o: Partial<BoardTask> = {}): BoardTask => ({
  id, spaceId: 's1', spaceName: 'Main', project, title: id, status: 'active', parentId: null, updatedAt: '2026-12-06T10:00:00Z',
  turn: 'agent_working', coverage: {} as BoardTask['coverage'], urgency: 0, important: false, sessionIds: [], working: true,
  nextRunAt: null, hasSchedule: false, ...o,
});

describe('kpiOf', () => {
  it('reads the KPI from the brain\'s kpi field and works out the share of the way', () => {
    expect(kpiOf({ label: 'Weekly installs', value: 41, target: 100, start: 20 }))
      .toEqual({ label: 'Weekly installs', due: null, measure: { value: '41', target: '100', start: '20', pct: 26, amount: '41', share: '26%' } });
  });
  it('shows any progress as at least <1%, and >99% until the target is reached', () => {
    expect(kpiOf({ value: 3, target: 1000, unit: 'Users' })?.measure).toMatchObject({ amount: '3', value: '3 Users', target: '1,000 Users', share: '<1%' });
    expect(kpiOf({ value: 0, target: 1000 })?.measure?.share).toBe('0%');
    expect(kpiOf({ value: 999, target: 1000 })?.measure?.share).toBe('>99%');
  });
  it('counts a falling target too (hours down from 14 to 4)', () => {
    expect(kpiOf({ value: 9, target: 4, start: 14, unit: 'h' })?.measure?.pct).toBe(50);
  });
  it('keeps the share between 0 and 100', () => {
    expect(kpiOf({ value: 120, target: 100 })?.measure?.pct).toBe(100);
    expect(kpiOf({ value: -5, target: 100 })?.measure?.pct).toBe(0);
  });
  it('a target date alone is a KPI; nothing at all is none', () => {
    expect(kpiOf({ due: '2027-03-31' })).toEqual({ label: 'KPI', measure: null, due: '2027-03-31' });
    expect(kpiOf({ label: 'Launch', target: 1, due: '2027-03-31T00:00:00Z' })?.due).toBe('2027-03-31');
    expect(kpiOf(null)).toBeNull();
    expect(kpiOf({ label: 'only a name' })).toBeNull();
  });
  it('writes the unit after the number', () => {
    expect(withUnit(99.95, '%')).toBe('99.95%');
    expect(withUnit(1000, 'sign-ups')).toBe('1,000 sign-ups');
  });
});

describe('kpiValue', () => {
  const none = { label: '', unit: '', start: '', value: '', target: '', due: '' };
  it('needs a target, a target date, or both', () => {
    expect(kpiValue(none).error).toBe('A mission needs a KPI: a target to reach, a target date, or both.');
    expect(kpiValue({ ...none, due: '2027-03-31' })).toEqual({ kpi: { due: '2027-03-31' } });
    expect(kpiValue({ ...none, start: '3', due: '2027-03-31' }).error).toBe('A KPI with a start or current value needs a target.');
  });
  it('defaults the start to 0 and the current value to the start, as numbers', () => {
    expect(kpiValue({ ...none, unit: '%', start: '20', target: '80' })).toEqual({ kpi: { unit: '%', start: 20, value: 20, target: 80 } });
    expect(kpiValue({ ...none, value: '1,5', target: '3' }).kpi?.value).toBe(1.5);
  });
  it('refuses a number it cannot read and a date that is none', () => {
    expect(kpiValue({ ...none, value: '1,500', target: '2000' }).error).toBe('Current value must be a plain number, like 40 or 99.5.');
    expect(kpiValue({ ...none, due: 'March' }).error).toBe('The target date is a date, like 2027-03-31.');
  });
  it('reads the fields back as text', () => {
    expect(kpiFieldsOf({ value: 41, target: 100, due: '2027-03-31' })).toEqual({ label: '', unit: '', start: '', value: '41', target: '100', due: '2027-03-31' });
  });
});

describe('missionTree', () => {
  it('puts sub-missions under their parent, newest first, and leaves archived ones out', () => {
    const ms = [mission('a'), mission('b'), mission('a1', { parent_mission: 'a' }), mission('a2', { parent_mission: 'a' }), mission('old', { status: 'archived' })];
    const activity: Record<string, number> = { 's1/a': 1, 's1/b': 5, 's1/a1': 2, 's1/a2': 3 };
    const nodes = missionTree(ms, (k) => activity[k] ?? 0);
    expect(nodes.map((n) => [n.mission.id, n.depth])).toEqual([['b', 0], ['a', 0], ['a2', 1], ['a1', 1]]);
  });
  it('never takes a parent from another space', () => {
    const nodes = missionTree([mission('a'), mission('x', { spaceId: 's2', parent_mission: 'a' })], () => 0);
    expect(nodes.every((n) => n.depth === 0)).toBe(true);
  });
  it('shows missions caught in a parent cycle instead of losing them', () => {
    const nodes = missionTree([mission('a', { parent_mission: 'b' }), mission('b', { parent_mission: 'a' })], () => 0);
    expect(nodes).toHaveLength(2);
  });
});

describe('a mission and its sub-missions', () => {
  it('counts a sub-mission’s tasks into its parent', () => {
    const nodes = missionTree([mission('a'), mission('a1', { parent_mission: 'a' })], () => 0);
    const board = { tasks: [task('t1', 'a'), task('t2', 'a1'), task('t3', 'other')] } as Pick<Board, 'tasks'>;
    expect(tasksIn(board, withSubMissions('s1/a', nodes)).map((t) => t.id)).toEqual(['t1', 't2']);
    expect(tasksIn(board, withSubMissions('s1/a1', nodes)).map((t) => t.id)).toEqual(['t2']);
  });
  it('says the counts without zero parts', () => {
    expect(countsLine({ needYou: 0, running: 0, total: 0 })).toBe('No open tasks');
    expect(countsLine({ needYou: 1, running: 0, total: 1 })).toBe('1 task');
    expect(countsLine({ needYou: 0, running: 2, total: 31 })).toBe('2 running · 31 tasks');
  });
});

describe('updateOf', () => {
  it('reads state and next step, and marks an agent', () => {
    const e = { id: 'u', content: 'long text', properties: { state: 'v0.26 out', next_step: 'invite users' }, ingested_by: 'dominik', agent: 'motti', created_at: '2026-12-04T00:00:00Z' } as unknown as Engram & { agent: string };
    expect(updateOf(e)).toEqual({ id: 'u', state: 'v0.26 out', next: 'invite users', by: 'motti', agent: true, at: '2026-12-04T00:00:00Z' });
  });
});

describe('journalOf', () => {
  it('lists turn changes, ended sessions and closed tasks of the mission, newest first', () => {
    const board = {
      tasks: [task('t1', 'a', { earlierRuns: [{ id: 'r', member: 'dominik', agent: 'motti', startedAt: null, endedAt: '2026-12-05T10:00:00Z', endReason: 'finished', result: 'Mock ready', here: true }] }), task('t2', 'b')],
      events: [{ at: '2026-12-06T09:00:00Z', taskId: 't1', spaceId: 's1', from: 'agent_working', to: 'review' }, { at: '2026-12-06T09:30:00Z', taskId: 't2', spaceId: 's1', from: null, to: 'review' }],
      closed: [{ id: 'c1', spaceId: 's1', spaceName: 'Main', project: 'a', title: 'Old', status: 'resolved', closedAt: '2026-12-04T08:00:00Z', outcome: 'Shipped', parentId: null, originId: null, sessionIds: [] }],
    } as unknown as Pick<Board, 'tasks' | 'closed' | 'events'>;
    expect(journalOf(board, new Set(['s1/a'])).map((j) => `${j.task}: ${j.what}`)).toEqual(['t1: now review', 't1: Motti: Mock ready', 'Old: done: Shipped']);
  });
});
