import { describe, expect, it } from 'vitest';

import { actionLabel, createBody, type Draft, existingMode, fieldsFor, kindOf, missing, modesFor, scheduleOf, summaryLine } from './new-task';

const draft = (patch: Partial<Draft> = {}): Draft => ({
  text: ' Write the release notes ', goal: '', spaceId: 'main', projectId: 'bp-eml', mode: 'only', agent: '', provider: '', model: '',
  deskId: '', when: 'now', checkpoint: 'after', sameSession: false, priority: 'normal', due: '', partOf: null, derivedFrom: null, dependsOn: [],
  ...patch,
});
const times = { tomorrow: { date: '2026-12-08', time: '09:00' }, monday: { date: '2026-12-14', time: '09:00' } };

describe('the New task window: fields per mode (mockups NT31*)', () => {
  it('With you: agent, agent CLI with model, desk; no when, no checkpoint', () => {
    expect(fieldsFor('with_me', 'now')).toEqual({ agent: true, runsOn: 'model', desk: true, when: false, checkpoint: false, eachRun: false, goalRequired: false });
  });

  it('Autonomous: agent CLI only, When and Autonomy level; Each run only once When repeats; Done when required', () => {
    expect(fieldsFor('alone', 'now')).toMatchObject({ runsOn: 'provider', desk: false, when: true, checkpoint: true, eachRun: false, goalRequired: true });
    expect(fieldsFor('alone', 'tomorrow').eachRun).toBe(false);
    expect(fieldsFor('alone', 'pick').eachRun).toBe(false);
    expect(fieldsFor('alone', 'weekdays').eachRun).toBe(true);
    expect(fieldsFor('alone', 'mondays').eachRun).toBe(true);
  });

  it('Only create: no agent and no model', () => {
    expect(fieldsFor('only', 'now')).toEqual({ agent: false, runsOn: null, desk: false, when: false, checkpoint: false, eachRun: false, goalRequired: false });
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
    expect(actionLabel('new', 'alone', 'now', 'Motti')).toBe('Start autonomous');
    expect(actionLabel('existing', 'alone', 'now', 'Motti')).toBe('Switch to autonomous');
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

  it('Autonomous needs Done when, unless the task has a goal already', () => {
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

  it('Autonomous: the mode, the agent CLI, and Each run only for a repeating time', () => {
    const now = createBody(draft({ mode: 'alone', goal: 'Done', agent: 'motti', provider: 'codex', priority: 'high', due: '2026-12-24' }), 'op');
    // Priority and due go with every mode (Optional in the window).
    expect(now).toMatchObject({ mode: 'alone', goal: 'Done', provider: 'codex', priority: 'high', dueDate: '2026-12-24', agentMode: { mode: 'autonomous', agent: 'motti', checkpoint: 'after' } });
    expect(now).not.toHaveProperty('sameSession');
    const cron = { cron: '0 7 * * 1-5', timeZone: 'Asia/Bangkok' };
    const repeat = createBody(draft({ mode: 'alone', goal: 'Done', when: 'weekdays', schedule: cron, sameSession: true }), 'op');
    expect(repeat).toMatchObject({ agentMode: { mode: 'autonomous', schedule: cron }, sameSession: true });
    // An empty agent is the space's own agent: the host fills it in.
    expect((repeat.agentMode as Record<string, unknown>).agent).toBeUndefined();
  });

  it('With you: the desk, the agent picked with you, and agent CLI with model', () => {
    expect(createBody(draft({ mode: 'with_me', deskId: 'd1', agent: 'motti', provider: 'claude', model: 'opus' }), 'op'))
      .toMatchObject({ mode: 'with_me', deskId: 'd1', agentMode: { mode: 'with_you', agent: 'motti' }, provider: 'claude', model: 'opus' });
  });
});

describe('the line above the buttons', () => {
  const base = { agent: 'Motti', when: 'now' as const, whenText: 'Now', checkpoint: 'after' as const, desk: 'Main', mission: 'EML Code' };
  it('says what the primary button does in each mode', () => {
    expect(summaryLine({ ...base, mode: 'only' })).toBe('Creates the task in EML Code. Nothing starts.');
    expect(summaryLine({ ...base, mode: 'only', mission: null })).toBe('Creates the task. Nothing starts.');
    expect(summaryLine({ ...base, mode: 'with_me' })).toBe('A chat with Motti opens now on desk Main.');
    expect(summaryLine({ ...base, mode: 'with_me', desk: null })).toBe('A chat with Motti opens now on a new desk.');
    expect(summaryLine({ ...base, mode: 'alone' })).toBe('Motti starts now and asks you for a review when it is done.');
    expect(summaryLine({ ...base, mode: 'alone', checkpoint: 'before' })).toBe('Motti starts now and plans first, then asks you before it acts.');
    expect(summaryLine({ ...base, mode: 'alone', when: 'weekdays', whenText: 'Every weekday 09:00', checkpoint: 'none' })).toBe('Runs every weekday 09:00: each time Motti runs on its own.');
    expect(summaryLine({ ...base, mode: 'alone', when: 'tomorrow', whenText: 'Tomorrow · 9 Dec 09:00' })).toBe('First run Tomorrow · 9 Dec 09:00. Motti then asks you for a review when it is done.');
  });
});

describe('the schedule of a switch to autonomous', () => {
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

describe('an existing task\'s mode switch', () => {
  it('With you works on it on the desk named; Autonomous sends a goal only when the task has none', () => {
    expect(existingMode({}, draft({ mode: 'with_me', agent: 'atlas' }), { fresh: false, deskName: 'Main' }))
      .toEqual({ mode: 'with_you', agent: 'atlas', desk: 'Main' });
    expect(existingMode({ goal: 'Shipped' }, draft({ mode: 'alone', agent: 'atlas', goal: 'ignored' }), { fresh: true, deskName: '' }))
      .toEqual({ mode: 'autonomous', agent: 'atlas', checkpoint: 'after', fresh: true });
    expect(existingMode({ provider: 'claude' }, draft({ mode: 'alone', agent: 'atlas', goal: 'Listed', provider: '' }), { fresh: false, deskName: '' }))
      .toEqual({ mode: 'autonomous', agent: 'atlas', checkpoint: 'after', goal: 'Listed', provider: null });
    const at = { at: '2026-12-08T09:00', timeZone: 'UTC' };
    expect(existingMode({}, draft({ mode: 'alone', agent: 'atlas', goal: 'Later', when: 'tomorrow', schedule: at }), { fresh: true, deskName: '' }))
      .toEqual({ mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: at, goal: 'Later' });
  });
});
