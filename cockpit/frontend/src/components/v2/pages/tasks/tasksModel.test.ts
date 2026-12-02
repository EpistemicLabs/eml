import { describe, expect, it } from 'vitest';

import type { Board, BoardTask, ClosedTask } from '@/lib/task-board';

import { boardColumns, doneLast7Days, inPeople, isMine, peopleOf, redNote, routineRows, statusText, stepsText, v2Column, waitingText, workerOf } from './tasksModel';

const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'cart', title: 'guest-checkout', status: 'active', parentId: null, updatedAt: ago(1),
  turn: 'agent_working', coverage: { ok: true, how: 'working' }, urgency: 0, important: false, sessionIds: [], working: true,
  nextRunAt: null, hasSchedule: false, owner: 'dominik', delegate: 'nova', ...patch,
});
const closed = (patch: Partial<ClosedTask> = {}): ClosedTask => ({
  id: 'c', spaceId: 'main', spaceName: 'Main', project: 'cart', title: 'old-task', status: 'resolved', closedAt: ago(48), parentId: null, originId: null, sessionIds: [], owner: 'dominik', ...patch,
});
const board = (tasks: BoardTask[], more: Partial<Board> = {}): Board => ({
  at: ago(0), viewer: 'dominik', spaces: [{ id: 'main', name: 'Main', agents: ['nova', 'kit'] }, { id: 'team', name: 'Team', agents: ['atlas'] }],
  projects: [{ spaceId: 'main', id: 'cart', name: 'Cart', goal: null }], tasks, inbox: [], snoozed: [], events: [], counts: { needsYou: 0, inbox: 0 }, ...more,
});
const agents = new Set(['nova', 'kit', 'atlas']);

describe('the six columns', () => {
  it('puts each turn in its column', () => {
    expect(v2Column(task({ turn: 'needs_you', group: 'asked', waitingOn: { who: 'dominik', kind: 'question' } }))).toBe('waiting');
    expect(v2Column(task({ turn: 'review' }))).toBe('waiting');
    expect(v2Column(task({ turn: 'waiting_on_others', waitingOn: { who: 'elif' } }))).toBe('waiting');
    expect(v2Column(task({ turn: 'agent_working' }))).toBe('running');
    expect(v2Column(task({ turn: 'agent_scheduled', group: 'at_time' }))).toBe('scheduled');
    expect(v2Column(task({ turn: 'parked' }))).toBe('parked');
    expect(v2Column(task({ turn: 'needs_you', place: 'nobody', group: 'nobody' }))).toBe('open');
    expect(v2Column(task({ turn: 'needs_you', place: 'not_started' }))).toBe('open');
    expect(v2Column(task({ turn: 'waiting_on_others' }))).toBe('open');
    expect(v2Column(task({ turn: 'done' }))).toBe('done');
  });

  it('keeps a task whose command still runs in Running, unless it also waits: then Waiting wins', () => {
    const commands = [{ description: 'Re-index', since: ago(1) }];
    expect(v2Column(task({ turn: 'needs_you', place: 'nobody', group: 'nobody', commands }))).toBe('running');
    expect(statusText(task({ turn: 'needs_you', place: 'nobody', group: 'nobody', commands }), NOW)).toBe('Command still running');
    expect(v2Column(task({ turn: 'needs_you', group: 'asked', waitingOn: { who: 'dominik', kind: 'question' }, commands }))).toBe('waiting');
  });

  it('leaves routines to the Routines tab', () => {
    expect(v2Column(task({ turn: 'agent_scheduled', group: 'routine', hasSchedule: true, schedule: { crons: ['0 9 * * *'] } }))).toBeNull();
    // A wake-up alone is no routine.
    expect(v2Column(task({ turn: 'agent_scheduled', group: 'at_time', hasSchedule: true, schedule: { at: ago(-2) } }))).toBe('scheduled');
  });
});

describe('the waiting line', () => {
  it('is orange when it waits on the viewer, and names the others', () => {
    expect(waitingText(task({ turn: 'needs_you', group: 'asked', waitingOn: { who: 'dominik', kind: 'question' } }), 'dominik')).toEqual({ text: 'Waiting · question', you: true });
    expect(waitingText(task({ turn: 'needs_you', group: 'asked', waitingOn: { who: 'dominik', kind: 'go' } }), 'dominik')).toEqual({ text: 'Waiting for your OK', you: true });
    expect(waitingText(task({ turn: 'needs_you', group: 'asked', waitingOn: { who: 'dominik', kind: 'do' } }), 'dominik')).toEqual({ text: 'Waiting · your move', you: true });
    expect(waitingText(task({ turn: 'review', waitingOn: { who: 'jonas', kind: 'review' } }), 'dominik')).toEqual({ text: 'Waiting on Jonas · review', you: false });
    expect(waitingText(task({ turn: 'waiting_on_others', waitingOn: { who: 'dominik', kind: 'outside', why: 'Reply from Fjell.' } }), 'dominik')).toEqual({ text: 'Waiting · Reply from Fjell', you: false });
    expect(waitingText(task({ turn: 'agent_working' }), 'dominik')).toBeNull();
  });
});

describe('the red "!" note', () => {
  it('marks nobody on it, delegated with nothing to start it, and a stopped agent; not the viewer\'s own unstarted task', () => {
    expect(redNote(task({ turn: 'needs_you', place: 'nobody', group: 'nobody', owner: undefined }))).toBe('Nobody on it');
    expect(redNote(task({ turn: 'needs_you', place: 'nobody', group: 'nobody', coverage: { ok: false, group: 'idle', reason: 'no_checkpoint' } }))).toBe('Delegated, but nothing will start it');
    expect(redNote(task({ turn: 'needs_you', group: 'failed', waitingOn: { who: 'dominik', kind: 'stopped' } }))).toBe('Agent stopped');
    expect(redNote(task({ turn: 'needs_you', place: 'not_started', group: 'own', coverage: { ok: false, group: 'mine' } }))).toBeNull();
    expect(redNote(task({ turn: 'needs_you', place: 'nobody', group: 'own', coverage: { ok: false, group: 'mine' } }))).toBeNull();
  });
});

describe('who works on it', () => {
  it('names another person before an agent, never the viewer, and the agent when the viewer works with one', () => {
    expect(workerOf(task({ owner: 'jonas', delegate: 'nova' }), 'dominik', agents)).toEqual({ handle: 'jonas', name: 'Jonas', kind: 'person' });
    expect(workerOf(task({ owner: 'dominik', delegate: 'nova' }), 'dominik', agents)).toEqual({ handle: 'nova', name: 'Nova', kind: 'agent' });
    expect(workerOf(task({ owner: 'dominik', delegate: undefined }), 'dominik', agents)).toBeNull();
    expect(workerOf(task({ owner: 'dominik', delegate: undefined, runs: [{ id: 's', member: 'dominik', agent: 'kit', state: 'running', lastActivityAt: null, here: true }] }), 'dominik', agents)).toEqual({ handle: 'kit', name: 'Kit', kind: 'agent' });
  });
});

describe('Mine, Team and the people filter', () => {
  it('keeps the viewer\'s tasks and those nobody owns in Mine', () => {
    expect(isMine(task({ owner: 'dominik' }), 'dominik')).toBe(true);
    expect(isMine(task({ owner: undefined }), 'dominik')).toBe(true);
    expect(isMine(task({ owner: 'lasse' }), 'dominik')).toBe(false);
  });

  it('keeps a task whose owner, delegate or session is picked', () => {
    expect(inPeople(task({ owner: 'lasse', delegate: 'atlas' }), null)).toBe(true);
    expect(inPeople(task({ owner: 'lasse', delegate: 'atlas' }), new Set(['atlas']))).toBe(true);
    expect(inPeople(task({ owner: 'lasse', delegate: 'atlas' }), new Set(['nova']))).toBe(false);
  });

  it('offers the people first, then the agents', () => {
    const people = peopleOf(board([task({ owner: 'lasse', delegate: 'atlas' }), task({ owner: undefined, delegate: 'otto' })]));
    expect(people.map((p) => `${p.kind}:${p.name}`)).toEqual(['person:Lasse', 'person:You', 'agent:Atlas', 'agent:Kit', 'agent:Nova', 'agent:Otto']);
  });

  it('builds the columns for Mine or Team, one space or all, with Done only when shown', () => {
    const b = board([task({ id: 'a' }), task({ id: 'b', owner: 'lasse', delegate: 'atlas', spaceId: 'team' })], { closed: [closed({ id: 'old', closedAt: ago(30) })] });
    const mine = boardColumns(b, NOW, { tab: 'mine', spaceId: null, people: null, showDone: false });
    expect(mine.map((c) => c.key)).toEqual(['waiting', 'running', 'scheduled', 'open', 'parked']);
    expect(mine[1].tasks.map((t) => t.id)).toEqual(['a']);
    const team = boardColumns(b, NOW, { tab: 'team', spaceId: 'team', people: null, showDone: true });
    expect(team[1].tasks.map((t) => t.id)).toEqual(['b']);
    expect(team[5]).toMatchObject({ key: 'done', tasks: [] });
    expect(boardColumns(b, NOW, { tab: 'mine', spaceId: null, people: null, showDone: true })[5].tasks.map((t) => t.id)).toEqual(['old']);
  });
});

describe('the Done column', () => {
  it('holds done tasks and those closed as done in the last 7 days, newest first, each once', () => {
    const b = board([task({ id: 'today', turn: 'done', status: 'resolved', updatedAt: ago(2) })], {
      closed: [closed({ id: 'today', closedAt: ago(2) }), closed({ id: 'week', closedAt: ago(24 * 6) }), closed({ id: 'old', closedAt: ago(24 * 8) }), closed({ id: 'dropped', status: 'invalidated', closedAt: ago(5) })],
    });
    expect(doneLast7Days(b, NOW).map((t) => t.id)).toEqual(['today', 'week']);
    expect(v2Column(doneLast7Days(b, NOW)[1])).toBe('done');
  });
});

describe('steps and routines', () => {
  it('counts the open steps the board knows', () => {
    expect(stepsText(task({ steps: { open: [{ id: 's', name: 'S', how: 'working' }, { id: 'u', name: 'U', how: null }], covered: false } }))).toBe('2 steps open');
    expect(stepsText(task())).toBeNull();
  });

  it('lists routines by their next run, a running one first, with its last run and a red "!" when it failed', () => {
    const rows = routineRows([
      task({ id: 'later', title: 'kpi-report', turn: 'agent_scheduled', hasSchedule: true, schedule: { crons: ['0 8 * * 1'] }, nextRunAt: ago(-48) }),
      task({ id: 'soon', title: 'reply-reviews', turn: 'agent_scheduled', hasSchedule: true, schedule: { crons: ['0 17 * * *'] }, nextRunAt: ago(-2), earlierRuns: [{ id: 'r', member: 'dominik', agent: 'kit', startedAt: ago(20), endedAt: ago(19), endReason: 'failed', result: null, here: true }] }),
      task({ id: 'now', title: 'sort-inbox', turn: 'agent_working', hasSchedule: true, schedule: { crons: ['0 9,13,17 * * *'] }, nextRunAt: null }),
      task({ id: 'once', title: 'one-off', hasSchedule: false }),
    ], NOW);
    expect(rows.map((r) => r.task.id)).toEqual(['now', 'soon', 'later']);
    expect(rows[0]).toMatchObject({ running: true, next: 'Running' });
    expect(rows[1].failed).toBe(true);
    expect(rows[1].last).toMatch(/^Kit · .* · failed$/);
    expect(rows[2].rhythm).not.toBe('');
  });
});
