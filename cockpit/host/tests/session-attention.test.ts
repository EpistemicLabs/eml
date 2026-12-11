import { describe, expect, it } from 'vitest'
import { askedAt, attentionAfterTurn, attentionShown, missingReply, shouldAskForStatus, stillRunning, wasSpawned, worksAlone } from '../src/domain/session-attention.js'

describe('shouldAskForStatus', () => {
  // A session on a task, nobody watching, that said nothing and was not asked yet.
  const quiet = { bound: true, alone: false, clients: 0, declared: false, asked: false, tool: true }

  it.each([
    ['a desk session on a task, unwatched', true, {}],
    ['a desk session on a task, watched', true, { clients: 1 }],
    ['a session on an autonomous task, unwatched', true, { alone: true }],
    ['a session on an autonomous task, watched', true, { alone: true, clients: 2 }],
    ['a worker without a task, unwatched', true, { bound: false, alone: true }],
    ['a worker without a task, watched', false, { bound: false, alone: true, clients: 1 }],
    ['a project lead, or a session without a task that is the user\'s conversation', false, { bound: false }],
    ['a session that said how it stands', false, { declared: true }],
    ['a turn that had its reminder, or is the cockpit\'s own about a stop', false, { asked: true }],
    ['a session without the end_turn tool', false, { tool: false }],
    ['a worker without a task and without the tool', false, { bound: false, alone: true, tool: false }],
  ])('%s → %s', (_who, asked, patch) => {
    expect(shouldAskForStatus({ ...quiet, ...patch })).toBe(asked)
  })
})

describe('attentionAfterTurn', () => {
  const quiet = { alone: true, clients: 0, declared: false, reason: 'success' as const }

  it('unclear means someone should look', () => {
    expect(attentionAfterTurn(quiet)).toBe('review')
  })

  it('a failed turn is failed', () => {
    expect(attentionAfterTurn({ ...quiet, reason: 'error' })).toBe('failed')
  })

  it.each([
    ['it said', { declared: true }],
    ['someone has it open', { clients: 1 }],
    ['it is the user\'s conversation', { alone: false }],
    ['it was interrupted', { reason: 'interrupted' as const }],
  ])('leaves nothing when %s', (_why, patch) => {
    expect(attentionAfterTurn({ ...quiet, ...patch })).toBeNull()
  })
})

describe('missingReply', () => {
  it('names the reply when the turn ends with only the call', () => {
    expect(missingReply({ clients: 0, called: true, questions: false, reply: '' })).toEqual(['reply'])
    expect(missingReply({ clients: 0, called: true, questions: false, reply: '  \n' })).toEqual(['reply'])
  })

  it('names the questions when the call has some and the reply does not ask', () => {
    expect(missingReply({ clients: 0, called: true, questions: true, reply: 'I need those three answers before I change anything.' })).toEqual(['questions'])
  })

  it('names both when a call with questions has no reply at all', () => {
    expect(missingReply({ clients: 0, called: true, questions: true, reply: '' })).toEqual(['reply', 'questions'])
  })

  it('lets a reply through that asks or lists its questions', () => {
    expect(missingReply({ clients: 0, called: true, questions: true, reply: 'Which start date?' })).toEqual([])
    expect(missingReply({ clients: 0, called: true, questions: true, reply: 'Open:\n1. Start date\n2. Terms' })).toEqual([])
    expect(missingReply({ clients: 0, called: true, questions: false, reply: 'Did X, changed Y.' })).toEqual([])
  })

  it('names unasked questions only while nobody has the session open, a missing reply always', () => {
    expect(missingReply({ clients: 1, called: true, questions: true, reply: 'I need those three answers before I change anything.' })).toEqual([])
    expect(missingReply({ clients: 1, called: true, questions: true, reply: '' })).toEqual(['reply'])
    expect(missingReply({ clients: 2, called: true, questions: false, reply: '' })).toEqual(['reply'])
  })

  it('names nothing without a call', () => {
    expect(missingReply({ clients: 0, called: false, questions: false, reply: '' })).toEqual([])
  })
})

describe('stillRunning', () => {
  it('a turn that ends while its subagents run, asking nobody, is no stop', () => {
    expect(stillRunning({ agents: 2, status: null })).toBe(true)
    expect(stillRunning({ agents: 1, status: 'done' })).toBe(true)
  })

  it('without subagents, or when it asks someone, it is a stop', () => {
    expect(stillRunning({ agents: 0, status: null })).toBe(false)
    expect(stillRunning({ agents: 1, status: 'question' })).toBe(false)
    expect(stillRunning({ agents: 1, status: 'review' })).toBe(false)
    expect(stillRunning({ agents: 1, status: 'failed' })).toBe(false)
  })
})

describe('worksAlone', () => {
  it('goes by the task: handed to an agent, the session works on its own, whoever started it', () => {
    expect(worksAlone({ autonomous: true, worker: false, spawned: false })).toBe(true)
    expect(worksAlone({ autonomous: true, worker: true, spawned: false })).toBe(true)
  })

  it('takes the user\'s own session on a task that is not handed over as their conversation', () => {
    expect(worksAlone({ autonomous: false, worker: false, spawned: false })).toBe(false)
    expect(worksAlone({ autonomous: null, worker: false, spawned: false })).toBe(false)
  })

  it('takes a runner\'s worker whose task is with its owner now as the user\'s conversation', () => {
    expect(worksAlone({ autonomous: false, worker: true, spawned: false })).toBe(false)
  })

  it('keeps a worker a session or a job started on its own, also on a task that is not handed over', () => {
    expect(worksAlone({ autonomous: false, worker: true, spawned: true })).toBe(true)
  })

  it('goes by how the session was started when it has no task, or the task cannot be read', () => {
    expect(worksAlone({ autonomous: null, worker: true, spawned: false })).toBe(true)
    expect(worksAlone({ autonomous: null, worker: true, spawned: true })).toBe(true)
  })

  it('counts a parent session or a job as having started it', () => {
    expect(wasSpawned({ parentSessionId: 's1', jobId: null })).toBe(true)
    expect(wasSpawned({ parentSessionId: null, jobId: 'j1' })).toBe(true)
    expect(wasSpawned({ parentSessionId: null, jobId: null })).toBe(false)
  })
})

describe('attentionShown', () => {
  const asked = { kind: 'question' as const, reason: 'Which one?', at: '2026-11-25T10:00:00.000Z' }
  const seen = (patch: Partial<{ open: boolean; sessions: string[]; at: string }> = {}) => ({
    open: patch.open ?? true, sessions: new Set(patch.sessions ?? ['s1']), at: patch.at ?? '2026-11-25T11:00:00.000Z',
  })
  const shown = (attention: Parameters<typeof attentionShown>[0], task: ReturnType<typeof seen> | null, unrouted = false) =>
    attentionShown(attention, { unrouted, task, sessionId: 's1' })

  it('shows a question while its open task still has the wait it put there', () => {
    expect(shown(asked, seen())).toBe(asked)
  })

  it('shows nothing once the task is closed, whatever the session last said', () => {
    expect(shown(asked, seen({ open: false }))).toBeNull()
    expect(shown({ ...asked, kind: 'review' }, seen({ open: false }))).toBeNull()
    expect(shown({ ...asked, kind: 'failed' }, seen({ open: false }))).toBeNull()
  })

  it('shows nothing once the open task no longer has the wait: answered, or cleared by a reopen', () => {
    expect(shown(asked, seen({ sessions: [] }))).toBeNull()
    expect(shown({ ...asked, kind: 'failed' }, seen({ sessions: ['s2'] }))).toBeNull()
  })

  it('leaves a review or done on an open task as the session said it: the router may not make those a wait', () => {
    expect(shown({ ...asked, kind: 'review' }, seen({ sessions: [] }))?.kind).toBe('review')
    expect(shown({ ...asked, kind: 'done' }, seen({ sessions: [] }))?.kind).toBe('done')
  })

  it('goes by the session\'s own mark where the task cannot say yet', () => {
    // no task, or one the board has not read
    expect(shown(asked, null)).toBe(asked)
    // the router has not carried it over (the brain was down)
    expect(shown(asked, seen({ open: false }), true)).toBe(asked)
    // set after the board last read the task: its wait may not be there yet
    expect(shown(asked, seen({ open: false, at: '2026-11-25T09:00:00.000Z' }))).toBe(asked)
    expect(shown(null, seen())).toBeNull()
  })
})

it('says when a session asked: a question or a step of the user\'s, nothing else', () => {
  const kinds = ['question', 'review', 'done', 'failed', 'waiting']
  expect(kinds.map((kind) => askedAt({ kind, reason: 'Which one?', at: 'then' }))).toEqual(['then', 'then', null, null, null])
  expect(askedAt(null)).toBeNull()
  // The chat's own flag on a turn that said nothing is no ask.
  expect(askedAt({ kind: 'review', reason: null, at: 'then' })).toBeNull()
})
