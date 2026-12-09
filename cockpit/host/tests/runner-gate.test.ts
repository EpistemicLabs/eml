import { describe, it, expect } from 'vitest'
import { MAX_RUNNING, MAX_STANDALONE, START_GRACE_MS, holdsSlot, isStandaloneRunnerTask, newestStart, runnerBlock, type GateInput, type GateTask } from '../src/domain/runner-gate.js'

const t = (id: string, status: string, props: GateTask['properties'] = {}, extra: Partial<GateTask> = {}): GateTask =>
  ({ id, status, scope: 'project.eml', title: id, properties: props, ...extra })
const REQUESTED = '2026-11-24T10:00:00.000Z'
/** A planned autonomous step with its checkpoint and a start request (as core settles them). */
const ready = (props: GateTask['properties'] = {}) =>
  t('step', 'planned', { agent: 'atlas', mode: 'autonomous', checkpoint: 'after', requested_at: REQUESTED, assignee_ids: ['lara'], ...props })
const gate = (patch: Partial<GateInput> = {}) => runnerBlock({ task: ready(), deps: [], running: 0, shared: false, me: 'lara', ...patch })

describe('the runner gate', () => {
  it('lets a ready step start', () => {
    expect(gate()).toBeNull()
    expect(gate({ parentId: 'plan', deps: [{ id: 'a', task: t('a', 'resolved') }] })).toBeNull()
  })

  it('is not runner work when closed, with its owner or without a checkpoint, or without an open request; an active one with a request is (v0.23)', () => {
    expect(gate({ task: { ...ready(), status: 'active' } })).toBeNull()
    expect(gate({ task: { ...ready(), status: 'resolved' } })).toEqual({ kind: 'not_runner_work' })
    expect(gate({ lastRunStartedAt: '2026-11-24T10:00:01.000Z' })).toEqual({ kind: 'not_runner_work' })
    expect(gate({ lastRunStartedAt: '2026-11-24T09:00:00.000Z' })).toBeNull()
    expect(gate({ task: t('step', 'planned', { agent: 'atlas', mode: 'autonomous', checkpoint: 'after' }) })).toEqual({ kind: 'not_runner_work' })
    expect(gate({ task: ready({ mode: 'with_you' }) })).toEqual({ kind: 'not_runner_work' })
    expect(gate({ task: ready({ checkpoint: undefined }) })).toEqual({ kind: 'not_runner_work' })
  })

  it('names a wait on someone, a job, a hold and an open session', () => {
    expect(gate({ task: ready({ waiting_on: { who: 'kim@acme' } }) })).toEqual({ kind: 'waiting', who: 'kim@acme' })
    expect(gate({ scheduled: true })).toEqual({ kind: 'scheduled' })
    expect(gate({ held: true })).toEqual({ kind: 'held' })
    expect(gate({ busy: true })).toEqual({ kind: 'busy' })
  })

  it('does not hold an open request back for a wait on someone outside; any other wait still does', () => {
    const outside = { id: 'waiting_on', who: 'lara', kind: 'outside', why: 'Waits on the accountant' }
    expect(gate({ task: { ...ready({ waits: [outside] }), status: 'active' } })).toBeNull()
    expect(gate({ task: ready({ waiting_on: { who: 'kim@acme', kind: 'outside' } }) })).toBeNull()
    expect(gate({ task: ready({ waits: [outside, { id: 's1', who: 'lara', kind: 'question', why: 'Which year?' }] }) })).toEqual({ kind: 'waiting', who: 'lara' })
    // The request is still the trigger: an outside wait alone starts nothing.
    expect(gate({ task: ready({ waits: [outside] }), lastRunStartedAt: '2026-11-24T10:00:01.000Z' })).toEqual({ kind: 'not_runner_work' })
  })

  it('starts nothing on a parked task, also when it waits only on someone outside; it starts once it comes back', () => {
    const outside = { id: 'waiting_on', who: 'lara', kind: 'outside', why: 'Waits on the accountant' }
    expect(gate({ task: ready({ waits: [{ ...outside, snoozed_until: 'open' }] }) })).toEqual({ kind: 'parked' })
    expect(gate({ task: ready({ waits: [{ id: 'parked', who: 'lara', kind: 'do', why: 'Pick this up again', snoozed_until: '2026-12-31' }] }), now: Date.parse('2026-12-01') })).toEqual({ kind: 'parked' })
    // Past its date it is back: the outside wait holds nothing back again.
    expect(gate({ task: ready({ waits: [{ ...outside, snoozed_until: '2026-12-31' }] }), now: Date.parse('2027-01-02') })).toBeNull()
  })

  it('starts a step whatever its parent\'s status: the parent is only its cap group', () => {
    // Decision runner-starts-steps-regardless-of-parent: the gate does not read the parent at all.
    expect(gate({ parentId: 'plan' })).toBeNull()
  })

  it('names the first step it depends on that is not resolved, with its state, and how many more wait', () => {
    const deps = [
      { id: 'done', task: t('done', 'resolved') },
      { id: 'pr', task: t('pr', 'active', { display_title: 'Open the PR against alpha' }) },
      { id: 'gone', task: null },
    ]
    expect(gate({ deps })).toEqual({ kind: 'depends', stepId: 'pr', title: 'Open the PR against alpha', status: 'active', more: 1 })
    expect(gate({ deps: [{ id: 'gone', task: null }] })).toEqual({ kind: 'depends', stepId: 'gone', title: null, status: null, more: 0 })
  })

  it('names the cap, per parent or for standalone tasks', () => {
    expect(gate({ running: MAX_STANDALONE })).toEqual({ kind: 'cap', running: MAX_STANDALONE, max: MAX_STANDALONE, standalone: true })
    expect(gate({ running: MAX_RUNNING })).toBeNull()
    expect(gate({ running: MAX_RUNNING, parentId: 'plan' })).toEqual({ kind: 'cap', running: MAX_RUNNING, max: MAX_RUNNING, standalone: false })
    expect(gate({ running: MAX_STANDALONE - 1 })).toBeNull()
    expect(gate({ running: MAX_RUNNING - 1, parentId: 'plan' })).toBeNull()
  })

  it('names a task outside a project and the space; a task of the space (global) starts', () => {
    expect(gate({ task: { ...ready(), scope: 'entity.acme' } })).toEqual({ kind: 'no_project', scope: 'entity.acme' })
    expect(gate({ task: { ...ready(), scope: 'global' } })).toBeNull()
  })

  it('in a shared or unconfirmed space leaves another member\'s task to their cockpit, after every other reason', () => {
    const theirs = ready({ assignee_ids: ['dominik'] })
    expect(gate({ task: theirs, shared: true })).toEqual({ kind: 'other_member', owner: 'dominik' })
    expect(gate({ task: theirs, shared: null })).toEqual({ kind: 'other_member', owner: 'dominik' })
    expect(gate({ task: theirs, shared: false })).toBeNull()
    expect(gate({ task: { ...ready({ assignee_ids: undefined }), ingested_by: 'dominik' }, shared: true })).toEqual({ kind: 'other_member', owner: 'dominik' })
    // A real wait on a step is named before whose cockpit starts it.
    expect(gate({ task: theirs, shared: true, deps: [{ id: 'pr', task: t('pr', 'active') }] })).toMatchObject({ kind: 'depends' })
  })

  it('names the reason a person needs first: a wait before the steps it depends on, those before the cap', () => {
    expect(gate({ task: ready({ waiting_on: { who: 'kim' } }), held: true, running: 9 })).toMatchObject({ kind: 'waiting' })
    expect(gate({ deps: [{ id: 'a', task: t('a', 'planned') }], running: 9 })).toMatchObject({ kind: 'depends' })
  })

  it('names another member\'s task before the cap: this cockpit\'s slots say nothing about it', () => {
    const theirs = ready({ assignee_ids: ['dominik'] })
    expect(gate({ task: theirs, shared: true, running: MAX_RUNNING })).toEqual({ kind: 'other_member', owner: 'dominik' })
  })
})

describe('holdsSlot', () => {
  const now = Date.parse('2026-11-24T12:00:00.000Z')
  const here = { shared: true, me: 'lara', now }
  const own = { status: 'active', properties: { assignee_ids: ['lara'] } }
  const idle = { working: false, startedAt: null }

  it('is held by an own active task with a working session', () => {
    expect(holdsSlot(own, { working: true, startedAt: null }, here)).toBe(true)
  })

  it('is not held by an own task without a working session: waiting on an answer, a review, or a job', () => {
    expect(holdsSlot(own, idle, here)).toBe(false)
    expect(holdsSlot(own, { working: false, startedAt: now - START_GRACE_MS }, here)).toBe(false)
  })

  it('is held for START_GRACE_MS after its run started, before its session works', () => {
    expect(holdsSlot(own, { working: false, startedAt: now - START_GRACE_MS + 1 }, here)).toBe(true)
  })

  it('is not held by another member\'s task in a shared or unconfirmed space, even while it works', () => {
    const theirs = { status: 'active', properties: { assignee_ids: ['dominik'] } }
    expect(holdsSlot(theirs, { working: true, startedAt: now }, here)).toBe(false)
    expect(holdsSlot(theirs, { working: true, startedAt: now }, { ...here, shared: null })).toBe(false)
    expect(holdsSlot(theirs, { working: true, startedAt: null }, { ...here, shared: false })).toBe(true)
  })

  it('is not held by a task that is not active', () => {
    expect(holdsSlot({ ...own, status: 'planned' }, { working: true, startedAt: now }, here)).toBe(false)
  })

  it('reads the newest start and the standalone group', () => {
    expect(newestStart(null, undefined)).toBeNull()
    expect(newestStart(now - 5, new Date(now).toISOString(), 'not a date')).toBe(now)
    expect(isStandaloneRunnerTask({ properties: { mode: 'autonomous' } })).toBe(true)
    expect(isStandaloneRunnerTask({ parent_id: 'plan', properties: { mode: 'autonomous' } })).toBe(false)
    expect(isStandaloneRunnerTask({ properties: { mode: 'with_you' } })).toBe(false)
  })
})
