import { describe, expect, it } from 'vitest';

import { actionLabel, createBody, type Draft, existingHandOver, fieldsFor, kindOf, missing, modesFor, scheduleOf } from './new-task';

const draft = (patch: Partial<Draft> = {}): Draft => ({
  text: ' Write the release notes ', goal: '', spaceId: 'main', projectId: 'bp-eml', mode: 'only', delegate: '', provider: '', model: '',
  deskId: '', when: 'now', checkpoint: 'after', sameSession: false, priority: 'normal', due: '', partOf: null, derivedFrom: null, dependsOn: [],
  ...patch,
});
const times = { tomorrow: { date: '2026-12-08', time: '09:00' }, monday: { date: '2026-12-14', time: '09:00' } };

describe('the New task window: fields per mode (mockups NT31*)', () => {
  it('With me: agent, agent CLI with model, desk; no when, no checkpoint, no priority', () => {
    expect(fieldsFor('with_me', 'now')).toEqual({ agent: true, runsOn: 'model', desk: true, when: false, checkpoint: false, eachRun: false, priority: false, due: false, goalRequired: false });
  });

  it('Agent alone: agent CLI only, When and Check with me; Each run only once When repeats; Done when required', () => {
    expect(fieldsFor('alone', 'now')).toMatchObject({ runsOn: 'provider', desk: false, when: true, checkpoint: true, eachRun: false, goalRequired: true });
    expect(fieldsFor('alone', 'tomorrow').eachRun).toBe(false);
    expect(fieldsFor('alone', 'pick').eachRun).toBe(false);
    expect(fieldsFor('alone', 'weekdays').eachRun).toBe(true);
    expect(fieldsFor('alone', 'mondays').eachRun).toBe(true);
  });

  it('Only create: no agent and no model, Priority and Due', () => {
    expect(fieldsFor('only', 'now')).toEqual({ agent: false, runsOn: null, desk: false, when: false, checkpoint: false, eachRun: false, priority: true, due: true, goalRequired: false });
  });

  it('an existing task is started, not made again: no Only create', () => {
    expect(modesFor('existing').map(([m]) => m)).toEqual(['with_me', 'alone']);
    expect(modesFor('new').map(([m]) => m)).toEqual(['with_me', 'alone', 'only']);
    expect(kindOf({})).toBe('new');
    expect(kindOf({ existing: { taskId: 't', spaceId: 's' } })).toBe('existing');
    expect(kindOf({ split: { sessionId: 's', projectId: 'p', onDone: () => {} } })).toBe('split');
  });

  it('names the button by what happens', () => {
    expect(actionLabel('new', 'with_me', 'now', 'Motti')).toBe('Start');
    expect(actionLabel('new', 'alone', 'now', 'Motti')).toBe('Hand to Motti');
    expect(actionLabel('new', 'alone', 'weekdays', 'Motti')).toBe('Schedule for Motti');
    expect(actionLabel('new', 'only', 'now', 'Motti')).toBe('Create');
  });
});

describe('what is missing before it can send', () => {
  it('a new task needs its text and a mission', () => {
    expect(missing('new', { text: ' ', goal: '', projectId: 'p', mode: 'only' })).toMatch(/what should happen/i);
    expect(missing('new', { text: 'x', goal: '', projectId: '', mode: 'only' })).toMatch(/mission/i);
    expect(missing('new', { text: 'x', goal: '', projectId: 'p', mode: 'with_me' })).toBeNull();
  });

  it('Agent alone needs Done when, unless the task has a goal already', () => {
    expect(missing('new', { text: 'x', goal: '', projectId: 'p', mode: 'alone' })).toMatch(/Done when/);
    expect(missing('new', { text: 'x', goal: 'Shipped', projectId: 'p', mode: 'alone' })).toBeNull();
    expect(missing('existing', { text: '', goal: '', projectId: '', mode: 'alone' }, 'Shipped')).toBeNull();
    expect(missing('existing', { text: '', goal: '', projectId: '', mode: 'alone' })).toMatch(/Done when/);
  });
});

describe('the request it sends (POST /api/v1/tasks)', () => {
  it('Only create: a planned task, with priority and due when set', () => {
    expect(createBody(draft(), 'op')).toEqual({ opId: 'op', spaceId: 'main', text: 'Write the release notes', projectId: 'bp-eml', mode: 'only' });
    expect(createBody(draft({ priority: 'high', due: '2026-12-24', goal: ' Out ', partOf: { taskId: 'p1', relation: 'sub' }, derivedFrom: 'e1', dependsOn: ['a'] }), 'op'))
      .toEqual({ opId: 'op', spaceId: 'main', text: 'Write the release notes', projectId: 'bp-eml', mode: 'only', goal: 'Out', priority: 'high', dueDate: '2026-12-24', partOf: { taskId: 'p1', relation: 'sub' }, derivedFrom: 'e1', dependsOn: ['a'] });
  });

  it('Agent alone: the hand-over, the agent CLI, and Each run only for a repeating time', () => {
    const now = createBody(draft({ mode: 'alone', goal: 'Done', delegate: 'motti', provider: 'codex', priority: 'high', due: '2026-12-24' }), 'op');
    expect(now).toMatchObject({ mode: 'alone', goal: 'Done', provider: 'codex', handOver: { mode: 'now', delegate: 'motti', checkpoint: 'after' } });
    // Priority and due belong to Only create.
    expect(now).not.toHaveProperty('priority');
    expect(now).not.toHaveProperty('sameSession');
    const cron = { cron: '0 7 * * 1-5', timeZone: 'Asia/Bangkok' };
    const repeat = createBody(draft({ mode: 'alone', goal: 'Done', when: 'weekdays', schedule: cron, sameSession: true }), 'op');
    expect(repeat).toMatchObject({ handOver: { mode: 'schedule', schedule: cron }, sameSession: true });
    // An empty delegate is the space's own agent: the host fills it in.
    expect((repeat.handOver as Record<string, unknown>).delegate).toBeUndefined();
  });

  it('With me: the desk, a together hand-over to the agent picked, and agent CLI with model', () => {
    expect(createBody(draft({ mode: 'with_me', deskId: 'd1', delegate: 'motti', provider: 'claude', model: 'opus' }), 'op'))
      .toMatchObject({ mode: 'with_me', deskId: 'd1', handOver: { mode: 'together', delegate: 'motti' }, provider: 'claude', model: 'opus' });
  });
});

describe('the schedule of a hand-over', () => {
  it('Now has none; a time is a wake-up; Every weekday or Monday is a repeating time at the picked time', () => {
    const picked = { date: '2026-12-20', time: '07:30' };
    expect(scheduleOf('now', times, picked, 'UTC')).toBeUndefined();
    expect(scheduleOf('tomorrow', times, picked, 'UTC')).toEqual({ at: '2026-12-08T09:00', timeZone: 'UTC' });
    expect(scheduleOf('monday', times, picked, 'UTC')).toEqual({ at: '2026-12-14T09:00', timeZone: 'UTC' });
    expect(scheduleOf('pick', times, picked, 'UTC')).toEqual({ at: '2026-12-20T07:30', timeZone: 'UTC' });
    expect(scheduleOf('weekdays', times, picked, 'Asia/Bangkok')).toEqual({ cron: '30 7 * * 1-5', timeZone: 'Asia/Bangkok' });
    expect(scheduleOf('mondays', times, picked, 'Asia/Bangkok')).toEqual({ cron: '30 7 * * 1', timeZone: 'Asia/Bangkok' });
  });
});

describe('an existing task\'s hand-over', () => {
  it('With me works on it together on the desk named; Agent alone sends a goal only when the task has none', () => {
    expect(existingHandOver({}, draft({ mode: 'with_me', delegate: 'atlas' }), { fresh: false, deskName: 'Main' }))
      .toEqual({ mode: 'together', delegate: 'atlas', checkpoint: 'after', desk: 'Main' });
    expect(existingHandOver({ goal: 'Shipped' }, draft({ mode: 'alone', delegate: 'atlas', goal: 'ignored' }), { fresh: true, deskName: '' }))
      .toEqual({ mode: 'now', delegate: 'atlas', checkpoint: 'after', fresh: true });
    expect(existingHandOver({ provider: 'claude' }, draft({ mode: 'alone', delegate: 'atlas', goal: 'Listed', provider: '' }), { fresh: false, deskName: '' }))
      .toEqual({ mode: 'now', delegate: 'atlas', checkpoint: 'after', goal: 'Listed', provider: null });
  });
});
