import { describe, it, expect } from 'vitest'
import { coverageOf, isHeldReview, isImportant, placeOf, turnOf, urgencyOf, waitKind, type LiveFacts, type TaskFacts } from '../src/domain/task-turn.js'

const NOW = Date.parse('2026-11-19T10:00:00Z')
const task = (patch: Partial<TaskFacts> = {}): TaskFacts => ({ status: 'active', owner: 'lara', parentActive: null, ...patch })
const live = (patch: Partial<LiveFacts> = {}): LiveFacts => ({ working: false, sessions: 0, nextRunAt: null, ...patch })
const turn = (t: Partial<TaskFacts> = {}, l: Partial<LiveFacts> = {}) => turnOf(task(t), live(l), 'lara', NOW)

describe('whose turn a task is', () => {
  it.each([
    ['an agent asked the owner', { waitingOn: { who: 'lara', kind: 'question', why: 'Count the 07.11. booking?' } }, {}, { turn: 'needs_you', group: 'asked' }],
    ['a step waits for the owner\'s go', { agent: 'atlas', autonomous: true, checkpoint: 'before', waitingOn: { who: 'lara', kind: 'go' } }, {}, { turn: 'needs_you', group: 'asked' }],
    ['a run failed', { agent: 'atlas', autonomous: true, waitingOn: { who: 'lara', kind: 'stopped' } }, {}, { turn: 'needs_you', group: 'failed', reason: 'stopped' }],
    ['a routine repeats', { agent: 'atlas', autonomous: true, checkpoint: 'after' }, { nextRunAt: '2026-11-20T09:00:00Z', schedule: { crons: ['0 9 * * 1'] } }, { turn: 'agent_scheduled', group: 'routine' }],
    ['a mission checks back until its goal', { agent: 'atlas', autonomous: true, checkpoint: 'after' }, { nextRunAt: '2026-11-20T09:00:00Z', schedule: { at: '2026-11-20T09:00:00Z', by_session: 's1' } }, { turn: 'waiting_on_others', group: 'mission' }],
    ['a check-back a session set on the viewer\'s own task waits for it', {}, { nextRunAt: '2026-11-20T09:00:00Z', schedule: { at: '2026-11-20T09:00:00Z', by_session: 's1' } }, { turn: 'waiting_on_others', group: 'mission' }],
    ['a start time the user set on their own task is no wait', {}, { nextRunAt: '2026-11-20T09:00:00Z', schedule: { at: '2026-11-20T09:00:00Z' } }, { turn: 'needs_you', group: 'own' }],
    ['it starts later', { agent: 'atlas', autonomous: true, checkpoint: 'after' }, { nextRunAt: '2026-11-20T09:00:00Z', schedule: { at: '2026-11-20T09:00:00Z' } }, { turn: 'agent_scheduled', group: 'at_time' }],
    ['an agent finished with checkpoint after', { agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: { who: 'lara', kind: 'review' } }, {}, { turn: 'review' }],
    ['a session works on it', { agent: 'atlas', autonomous: true, checkpoint: 'after' }, { working: true, sessions: 1 }, { turn: 'agent_working' }],
    ['a delegated task in progress with its session open but idle: the owner\'s move', { agent: 'atlas', autonomous: true, checkpoint: 'after' }, { sessions: 1 }, { turn: 'needs_you', group: 'nobody', reason: 'idle' }],
    ['someone else\'s delegated task in progress with an idle session here', { agent: 'atlas', autonomous: true, checkpoint: 'after', owner: 'dominik' }, { sessions: 1 }, { turn: 'waiting_on_others' }],
    ['a delegated task in progress whose session waits for its own subagents', { agent: 'atlas', autonomous: true, checkpoint: 'after' }, { working: true, sessions: 1 }, { turn: 'agent_working' }],
    ['a delegated task in progress that nothing runs', { agent: 'atlas', autonomous: true, checkpoint: 'after' }, {}, { turn: 'needs_you', group: 'nobody', reason: 'stopped' }],
    ['someone else\'s delegated task in progress with no session here (B1)', { agent: 'atlas', autonomous: true, checkpoint: 'after', owner: 'dominik' }, {}, { turn: 'waiting_on_others' }],
    ['an unowned delegated task in progress that nothing runs', { agent: 'atlas', autonomous: true, checkpoint: 'after', owner: undefined }, {}, { turn: 'needs_you', group: 'nobody', reason: 'stopped' }],
    ['a customer has to answer', { agent: 'atlas', autonomous: true, waitingOn: { who: 'kim@acme', kind: 'outside' } }, {}, { turn: 'waiting_on_others' }],
    ['someone outside has to answer, the owner keeps an eye on it', { waitingOn: { who: 'lara', kind: 'outside', why: 'Waiting for the supplier' } }, {}, { turn: 'waiting_on_others' }],
    ['someone outside has to answer and a job checks back', { agent: 'atlas', autonomous: true, checkpoint: 'before', waitingOn: { who: 'lara', kind: 'outside', why: 'Waiting for the supplier' } }, { nextRunAt: '2026-11-26T02:00:00Z', schedule: { crons: ['0 2 * * *'] } }, { turn: 'agent_scheduled', group: 'routine' }],
    ['a customer has to answer and a mission checks back', { agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: { who: 'kim@acme', kind: 'outside' } }, { nextRunAt: '2026-11-26T02:00:00Z', schedule: { at: '2026-11-26T02:00:00Z', by_session: 's1' } }, { turn: 'waiting_on_others' }],
    ['someone outside has to answer and a start time is set', { agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: { who: 'kim@acme', kind: 'outside' } }, { nextRunAt: '2026-11-26T02:00:00Z', schedule: { at: '2026-11-26T02:00:00Z' } }, { turn: 'waiting_on_others' }],
    ['someone outside has to answer, delegated, nothing checks back', { agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: { who: 'lara', kind: 'outside' } }, {}, { turn: 'waiting_on_others' }],
    ['someone outside has to answer, handed over to start: the runner starts it', { agent: 'atlas', autonomous: true, checkpoint: 'after', requested: true, waitingOn: { who: 'lara', kind: 'outside' } }, {}, { turn: 'agent_scheduled', group: 'runner' }],
    ['someone outside has to answer, handed over, its parent parked', { agent: 'atlas', autonomous: true, checkpoint: 'after', requested: true, parentActive: false, waitingOn: { who: 'lara', kind: 'outside' } }, {}, { turn: 'waiting_on_others' }],
    ['a member has to answer and a job checks back', { agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: { who: 'dominik', kind: 'question' } }, { nextRunAt: '2026-11-26T02:00:00Z' }, { turn: 'waiting_on_others' }],
    ['a job starts the delegate at a time', { agent: 'atlas', autonomous: true, checkpoint: 'after' }, { nextRunAt: '2026-11-20T09:00:00Z' }, { turn: 'agent_scheduled', group: 'at_time' }],
    ['the runner will start it', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true }, {}, { turn: 'agent_scheduled', group: 'runner' }],
    ['it waits for a step it depends on', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, runner: { kind: 'depends', stepId: 'pr', title: 'Open the PR', status: 'active', more: 0 } }, {}, { turn: 'waiting_on_others', group: 'depends' }],
    ['the step it depends on was dropped', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, runner: { kind: 'depends', stepId: 'pr', title: null, status: 'invalidated', more: 0 } }, {}, { turn: 'needs_you', group: 'nobody', reason: 'step_dropped' }],
    ['the runner is at its cap', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, runner: { kind: 'cap', running: 5, max: 5, standalone: true } }, {}, { turn: 'agent_scheduled', group: 'blocked' }],
    ['its hand-over can still be undone', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, runner: { kind: 'held' } }, {}, { turn: 'agent_scheduled', group: 'blocked' }],
    ['a session is open on it', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, runner: { kind: 'busy' } }, {}, { turn: 'agent_scheduled', group: 'blocked' }],
    ['the runner finds its parent not active', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, runner: { kind: 'parent', parentId: 'p', status: 'planned' } }, {}, { turn: 'needs_you', group: 'parent' }],
    ['it is in no project', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, runner: { kind: 'no_project', scope: 'global' } }, {}, { turn: 'needs_you', group: 'nobody', reason: 'no_project' }],
    ['another member\'s cockpit starts it', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, owner: 'dominik', runner: { kind: 'other_member', owner: 'dominik' } }, {}, { turn: 'agent_scheduled', group: 'runner' }],
    ['autonomous without a request (one that never ran): the owner\'s to start again', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned' }, {}, { turn: 'needs_you', group: 'own' }],
    ['a run on it went silent for over an hour', { agent: 'atlas', autonomous: true, checkpoint: 'after' }, { sessions: 1, stale: true }, { turn: 'agent_working', group: 'stale' }],
    ['a delegated step whose parent is not active', { agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', parentActive: false }, {}, { turn: 'needs_you', group: 'parent' }],
    ['the owner\'s own task', {}, {}, { turn: 'needs_you', group: 'own' }],
    ['a step of the owner\'s whose parent is not active', { parentActive: false }, {}, { turn: 'needs_you', group: 'parent' }],
    ['nobody owns it', { owner: undefined }, {}, { turn: 'needs_you', group: 'nobody', reason: 'no_owner' }],
    ['someone else owns it', { owner: 'dominik' }, {}, { turn: 'waiting_on_others' }],
  ] as const)('%s', (_label, t, l, expected) => {
    expect(turn(t as Partial<TaskFacts>, l as Partial<LiveFacts>)).toEqual(expected)
  })

  describe('waiting on its steps', () => {
    const covered = { open: 2, covered: true }
    it('waits on its steps when every open step is covered and nothing waits on the owner', () => {
      expect(turn({ agent: 'atlas', autonomous: true, checkpoint: 'after', steps: covered })).toEqual({ turn: 'waiting_on_others', group: 'steps' })
      expect(turn({ steps: covered })).toEqual({ turn: 'waiting_on_others', group: 'steps' })
      expect(coverageOf(task({ steps: covered }), live(), 'lara', NOW)).toEqual({ ok: true, how: 'steps' })
    })
    it('holds back a review asked while steps are open, covered or not', () => {
      const review = { who: 'lara', kind: 'review', why: 'Review: done' }
      expect(turn({ agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: review, steps: covered })).toEqual({ turn: 'waiting_on_others', group: 'steps' })
      expect(turn({ agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: review, steps: { open: 1, covered: false } })).toEqual({ turn: 'needs_you', group: 'nobody', reason: 'stopped' })
      expect(turn({ waitingOn: review, steps: { open: 0, covered: true } })).toEqual({ turn: 'review' })
    })
    it('holds back only a review on the viewer, also one from before kinds existed', () => {
      const steps = { open: 1, covered: false }
      expect(isHeldReview({ waitingOn: { who: 'lara', why: 'Review: done' }, steps }, 'lara')).toBe(true)
      expect(isHeldReview({ waitingOn: { who: 'sam', kind: 'review' }, steps }, 'lara')).toBe(false)
      expect(isHeldReview({ waitingOn: { who: 'lara', kind: 'question' }, steps }, 'lara')).toBe(false)
      expect(isHeldReview({ waitingOn: { who: 'lara', kind: 'review' } }, 'lara')).toBe(false)
    })
    it('a question on the owner still comes first, and a working session still shows', () => {
      expect(turn({ waitingOn: { who: 'lara', kind: 'question' }, steps: covered })).toEqual({ turn: 'needs_you', group: 'asked' })
      expect(turn({ steps: covered }, { working: true })).toEqual({ turn: 'agent_working' })
    })
    it('stays as it is when one open step is not covered', () => {
      expect(turn({ agent: 'atlas', autonomous: true, checkpoint: 'after', steps: { open: 2, covered: false } }, { sessions: 1 })).toEqual({ turn: 'needs_you', group: 'nobody', reason: 'idle' })
    })
  })

  it('a review stays a review while a session is open on it', () => {
    expect(turn({ waitingOn: { who: 'lara', kind: 'review' } }, { working: true })).toEqual({ turn: 'review' })
  })

  it('done for a day after it was resolved, then off the board; a dropped task is never on it', () => {
    expect(turn({ status: 'resolved', closedAt: '2026-11-19T01:00:00Z' })).toEqual({ turn: 'done' })
    expect(turn({ status: 'resolved', closedAt: '2026-11-18T09:00:00Z' })).toBeNull()
    expect(turn({ status: 'resolved' })).toBeNull()
    expect(turn({ status: 'invalidated', closedAt: '2026-11-19T09:00:00Z' })).toBeNull()
  })

  it('a parked wait parks the task for every viewer until its date; past it, the wait counts again (v0.23)', () => {
    const asked = { who: 'lara', kind: 'question', why: 'Which list?' }
    expect(turn({ waitingOn: { ...asked, snoozed_until: '2026-11-20T00:00:00.000Z' } })).toEqual({ turn: 'parked' })
    expect(turnOf(task({ waitingOn: { ...asked, snoozed_until: 'open' } }), live(), 'dominik', NOW)).toEqual({ turn: 'parked' })
    expect(turn({ waitingOn: { ...asked, snoozed_until: '2026-11-19T09:00:00.000Z' } })).toEqual({ turn: 'needs_you', group: 'asked' })
    expect(coverageOf(task({ waitingOn: { ...asked, snoozed_until: '2026-11-20T00:00:00.000Z' } }), live(), 'lara', NOW)).toEqual({ ok: true, how: 'parked', at: '2026-11-20T00:00:00.000Z' })
  })

  it('a run gone silent shows as stale while only someone outside has the next move', () => {
    expect(turn({ agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: { who: 'lara', kind: 'outside' } }, { sessions: 1, stale: true })).toEqual({ turn: 'agent_working', group: 'stale' })
  })

  it('reads a waiting_on written before kinds existed', () => {
    expect(waitKind({ who: 'lara', why: 'review: result ready' })).toBe('review')
    expect(waitKind({ who: 'lara', why: 'Which price list?' })).toBe('question')
    expect(waitKind({ who: 'lara', kind: 'nonsense', why: 'x' })).toBe('question')
    expect(turn({ waitingOn: { who: 'lara', why: 'review' } })).toEqual({ turn: 'review' })
  })
})

describe('coverage: does anything move an important task without the owner', () => {
  const cover = (t: Partial<TaskFacts> = {}, l: Partial<LiveFacts> = {}, steps = 0) => coverageOf(task(t), live(l), 'lara', NOW, steps)

  it('is covered by a working session, a job\'s next run or the runner', () => {
    expect(cover({ agent: 'atlas', autonomous: true }, { working: true })).toEqual({ ok: true, how: 'working' })
    expect(cover({ agent: 'atlas', autonomous: true }, { nextRunAt: '2026-11-20T09:00:00Z' })).toEqual({ ok: true, how: 'at_time', at: '2026-11-20T09:00:00Z' })
    expect(cover({ agent: 'atlas', autonomous: true, waitingOn: { who: 'kim', kind: 'outside' } }, { nextRunAt: '2026-11-26T10:00:00Z' }))
      .toEqual({ ok: true, how: 'checks_back', at: '2026-11-26T10:00:00Z' })
    expect(cover({ agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true })).toEqual({ ok: true, how: 'runner' })
    // A check-back a session set: it checks back, it does not start at a time.
    expect(cover({ agent: 'atlas', autonomous: true }, { nextRunAt: '2026-11-20T09:00:00Z', schedule: { at: '2026-11-20T09:00:00Z', by_session: 's1' } }))
      .toEqual({ ok: true, how: 'checks_back', at: '2026-11-20T09:00:00Z' })
    expect(cover({ agent: 'atlas', autonomous: true, waitingOn: { who: 'lara', kind: 'outside' } }, { nextRunAt: '2026-11-26T10:00:00Z' }))
      .toEqual({ ok: true, how: 'checks_back', at: '2026-11-26T10:00:00Z' })
  })

  it('never asks the owner to answer when someone outside has the next move', () => {
    expect(cover({ waitingOn: { who: 'lara', kind: 'outside' } })).toEqual({ ok: false, group: 'nofollow' })
    expect(cover({ agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: { who: 'lara', kind: 'outside' } })).toEqual({ ok: false, group: 'nofollow' })
    // Handed over to start: the runner moves it.
    expect(cover({ agent: 'atlas', autonomous: true, checkpoint: 'after', requested: true, waitingOn: { who: 'lara', kind: 'outside' } })).toEqual({ ok: true, how: 'runner' })
  })

  it('names what has to happen when nothing will', () => {
    expect(cover({ waitingOn: { who: 'lara', kind: 'question' } })).toEqual({ ok: false, group: 'ask' })
    expect(cover({ agent: 'atlas', autonomous: true, waitingOn: { who: 'lara', kind: 'review' } })).toEqual({ ok: false, group: 'review' })
    expect(cover({ waitingOn: { who: 'lara', kind: 'stopped' } })).toEqual({ ok: false, group: 'stopped', reason: 'stopped' })
    expect(cover({ parentActive: false })).toEqual({ ok: false, group: 'blocked', reason: 'parent' })
    expect(cover({ status: 'planned' }, {}, 3)).toEqual({ ok: false, group: 'blocked', reason: 'steps_wait', steps: 3 })
    expect(cover({ waitingOn: { who: 'kim', kind: 'outside' } })).toEqual({ ok: false, group: 'nofollow' })
    expect(cover({ agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned' })).toEqual({ ok: false, group: 'mine' })
    expect(cover({ agent: 'atlas', autonomous: true, checkpoint: 'after' })).toEqual({ ok: false, group: 'stopped', reason: 'stopped' })
    expect(cover({ agent: 'atlas', autonomous: true, checkpoint: 'after' }, { sessions: 1 })).toEqual({ ok: false, group: 'stopped', reason: 'idle' })
    expect(cover({ owner: undefined })).toEqual({ ok: false, group: 'owner', reason: 'no_owner' })
    expect(cover({ due: '2026-11-24' })).toEqual({ ok: false, group: 'due' })
    expect(cover({ priority: 'high' })).toEqual({ ok: false, group: 'high' })
    expect(cover({})).toEqual({ ok: false, group: 'mine' })
  })
})

describe('Plan: importance and urgency', () => {
  const important = (t: Partial<TaskFacts>, l: Partial<LiveFacts> = {}) => isImportant(task(t), live(l), 'lara', NOW)
  const urgency = (t: Partial<TaskFacts>, l: Partial<LiveFacts> = {}) => urgencyOf(task(t), live(l), 'lara', NOW)

  it('counts a question, a stop, own work, a near due date or high priority as important', () => {
    expect(important({ waitingOn: { who: 'lara', kind: 'question' } })).toBe(true)
    expect(important({ agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, due: '2026-11-25' })).toBe(true)
    expect(important({ agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, priority: 'high' })).toBe(true)
    expect(important({ agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, due: '2027-02-15' })).toBe(false)
    expect(important({ agent: 'atlas', autonomous: true, checkpoint: 'after' }, { sessions: 1 })).toBe(true)
    expect(important({ owner: 'dominik' })).toBe(false)
    expect(important({ waitingOn: { who: 'lara', kind: 'outside' } })).toBe(false)
  })

  it('puts a question above a due date above priority', () => {
    const asked = urgency({ waitingOn: { who: 'lara', kind: 'question' } })
    const dueSoon = urgency({ agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, due: '2026-11-20' })
    const high = urgency({ agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true, priority: 'high' })
    const plain = urgency({ agent: 'atlas', autonomous: true, checkpoint: 'after', status: 'planned', requested: true })
    expect(asked).toBeGreaterThan(dueSoon)
    expect(dueSoon).toBeGreaterThan(high)
    expect(high).toBeGreaterThan(plain)
  })
})

describe('a shared space (B1)', () => {
  it('a delegated task in progress on the owner\'s machine is the owner\'s for everyone else, and stopped only for the owner', () => {
    const t = task({ agent: 'atlas', autonomous: true, checkpoint: 'after', owner: 'lara' })
    expect(turnOf(t, live(), 'dominik', NOW)).toEqual({ turn: 'waiting_on_others' })
    expect(isImportant(t, live(), 'dominik', NOW)).toBe(false)
    expect(turnOf(t, live(), 'lara', NOW)).toEqual({ turn: 'needs_you', group: 'nobody', reason: 'stopped' })
  })
})

describe('a step the person takes themselves (do, "Your move")', () => {
  // the viewer of these cases, who owns the task
  const turn = (t: Partial<TaskFacts> = {}, l: Partial<LiveFacts> = {}) => turnOf(task({ owner: 'dev-user', ...t }), live(l), 'dev-user', NOW)
  const doWait = { who: 'dev-user', kind: 'do', why: 'Sign the contract', due: '2026-11-20' }
  it('is the viewer\'s move, in Needs you as asked, even while the agent\'s check-back is coming up', () => {
    expect(waitKind(doWait)).toBe('do')
    expect(turn({ agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: doWait })).toEqual({ turn: 'needs_you', group: 'asked' })
    expect(turn({ agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: doWait }, { nextRunAt: '2026-11-21T09:00:00Z', schedule: { at: '2026-11-21T09:00:00Z', by_session: 's1' } }))
      .toEqual({ turn: 'needs_you', group: 'asked' })
    // a person's own reminder on a task nobody is delegated
    expect(turn({ waitingOn: { who: 'dev-user', kind: 'do', why: 'Call the bank' } })).toEqual({ turn: 'needs_you', group: 'asked' })
  })

  it('is someone else\'s move for anyone it does not name, and parks like any wait', () => {
    expect(turn({ agent: 'atlas', autonomous: true, checkpoint: 'after', waitingOn: { ...doWait, who: 'dominik' } })).toEqual({ turn: 'waiting_on_others' })
    expect(turn({ waitingOn: { ...doWait, snoozed_until: 'open' } })).toEqual({ turn: 'parked' })
  })
})

describe('where Now shows what asks nobody (placeOf)', () => {
  it('a planned task was never started, also one whose parent is in the way; an active one has nobody on it', () => {
    const place = (status: string, group: 'own' | 'nobody' | 'parent' | 'asked' | 'failed') => placeOf({ status }, { turn: 'needs_you', group })
    expect(['own', 'nobody', 'parent'].map((g) => place('planned', g as 'own'))).toEqual(['not_started', 'not_started', 'not_started'])
    expect(['own', 'nobody', 'parent'].map((g) => place('active', g as 'own'))).toEqual(['nobody', 'nobody', undefined])
    expect(['asked', 'failed'].map((g) => place('planned', g as 'asked'))).toEqual([undefined, undefined])
    expect(placeOf({ status: 'planned' }, { turn: 'agent_scheduled', group: 'runner' })).toBeUndefined()
  })
})
