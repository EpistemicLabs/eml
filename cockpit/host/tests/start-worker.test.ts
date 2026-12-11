import { describe, expect, it } from 'vitest'
import { MIN_FREE_MEMORY, SESSION_MEMORY, SETTLE_MEMORY_MS, StartWorker, TOOL_PROFILE_NEEDS_CHAT } from '../src/application/start-worker.js'
import type { SpawnRequest } from '../src/domain/spawn-request.js'

const request: SpawnRequest = { id: 'w1', projectId: 'p', prompt: 'do it', title: null, fromSessionId: 'requester', createdAt: '' }

function setup(opts: { inChat?: boolean; chatProblem?: string; free?: number | null } = {}) {
  const started: string[] = []
  const logged: string[] = []
  const worker = new StartWorker({
    chat: { startWorker: () => { started.push('chat'); return opts.chatProblem ?? null } },
    runsInChat: () => opts.inChat !== false,
    freeMemory: () => (opts.free === undefined ? MIN_FREE_MEMORY : opts.free),
    log: (line) => logged.push(line),
  })
  return { worker, started, logged }
}

describe('StartWorker', () => {
  it('starts a worker in chat on the host, with a tab or without', () => {
    const { worker, started } = setup()
    expect(worker.start(request)).toBeNull()
    expect(started).toEqual(['chat'])
  })

  it('starts every kind of request in chat: a session\'s worker, a job, a task run, a split, the host\'s own', () => {
    const { worker, started } = setup()
    const kinds: SpawnRequest[] = [
      request,
      { ...request, fromSessionId: null, origin: 'job' },
      { ...request, fromSessionId: null, origin: 'runner' },
      { ...request, fromSessionId: null, origin: 'task', taskId: 't1' },
      { ...request, origin: 'split' },
      // Getting started, brain hygiene: no origin, no requester.
      { ...request, fromSessionId: null },
    ]
    for (const kind of kinds) expect(worker.start(kind)).toBeNull()
    expect(started).toEqual(kinds.map(() => 'chat'))
  })

  it('a chat start that fails is refused with its reason and logged, never left to a terminal', () => {
    const { worker, started, logged } = setup({ chatProblem: 'Claude Code is not signed in' })
    expect(worker.start({ ...request, fromSessionId: null })).toBe('Claude Code is not signed in')
    expect(started).toEqual(['chat'])
    expect(logged).toEqual(['[worker] w1 could not start: Claude Code is not signed in'])
  })

  it('a worker with a tool profile its provider\'s chat cannot hold does not start', () => {
    const limited = { ...request, toolProfile: { deniedTools: ['Bash'], mcpServers: null } }
    const noChat = setup({ inChat: false })
    expect(noChat.worker.start(limited)).toBe(TOOL_PROFILE_NEEDS_CHAT)
    expect(noChat.started).toEqual([])
  })

  it('has room above the memory floor, and where memory cannot be told', () => {
    expect(setup({ free: MIN_FREE_MEMORY }).worker.reason()).toBeNull()
    expect(setup({ free: MIN_FREE_MEMORY - 1 }).worker.reason()).toBe('memory')
    expect(setup({ free: null }).worker.reason()).toBeNull()
  })

  const capped = (patch: Partial<ConstructorParameters<typeof StartWorker>[0]> = {}) => {
    const state = { quiet: 0, stopped: 0, running: 5, free: null as number | null, now: 0 }
    const worker = new StartWorker({
      chat: { startWorker: () => null }, runsInChat: () => true, log: () => {}, now: () => state.now,
      freeMemory: () => state.free,
      atCap: (held) => state.running + held >= 5,
      canMakeRoom: () => state.quiet > 0,
      makeRoom: () => { if (state.quiet === 0) return false; state.quiet -= 1; state.running -= 1; state.stopped += 1; return true },
      ...patch,
    })
    return { state, worker }
  }

  it('asking stops no session, however often; taking stops one', () => {
    const { state, worker } = capped()
    expect(worker.reason()).toBe('cap')
    state.quiet = 1
    for (let i = 0; i < 5; i += 1) expect(worker.reason()).toBeNull()
    expect(state.stopped).toBe(0)
    expect(worker.take()).toBe(true)
    expect(state.stopped).toBe(1)
  })

  it('over the cap one start costs one stop', () => {
    const { state, worker } = capped()
    state.running = 7
    state.quiet = 3
    expect(worker.take()).toBe(true)
    expect(state).toMatchObject({ stopped: 1, running: 6 })
  })

  it('a place given and not running yet counts against the cap', () => {
    const { state, worker } = capped()
    state.running = 4
    expect([worker.reason(0), worker.reason(1)]).toEqual([null, 'cap'])
    expect(worker.take(0)).toBe(true)
    expect(worker.take(1)).toBe(false)
  })

  it('several starts on little memory go one by one: one just started counts with what it will take', () => {
    const { state, worker } = capped({ atCap: () => false })
    state.free = MIN_FREE_MEMORY + SESSION_MEMORY - 1
    expect(worker.take()).toBe(true)
    expect(worker.reason()).toBe('memory')
    expect(worker.take()).toBe(false)
    state.now += SETTLE_MEMORY_MS
    expect(worker.take()).toBe(true)
  })

  it('a start that failed takes no memory; what the user starts is judged by the memory there is', () => {
    const { state, worker } = capped({ atCap: () => false })
    state.free = MIN_FREE_MEMORY + SESSION_MEMORY - 1
    worker.take()
    expect(worker.reason()).toBe('memory')
    expect(worker.lowMemory()).toBe(false)
    worker.giveBack()
    expect(worker.reason()).toBeNull()
    state.free = MIN_FREE_MEMORY - 1
    expect(worker.lowMemory()).toBe(true)
  })

  it('makes no room while free memory is low: stopping a session would not be enough reason to start one', () => {
    const { state, worker } = capped()
    state.free = MIN_FREE_MEMORY - 1
    state.quiet = 1
    expect(worker.take()).toBe(false)
    expect(worker.reason()).toBe('memory')
    expect(state.stopped).toBe(0)
  })
})
