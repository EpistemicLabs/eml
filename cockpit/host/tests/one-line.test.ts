import { beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, statSync, writeFileSync, readdirSync, utimesSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JobRunner } from '../src/application/job-runner.js'
import { StartLine } from '../src/application/start-line.js'
import { WaitingMessages } from '../src/application/waiting-messages.js'
import { newRecord } from '../src/domain/job.js'
import type { DeliveryOutcome } from '../src/domain/session-delivery.js'
import { inLine } from '../src/domain/waiting-line.js'
import { JobStore } from '../src/job-store.js'
import { SpawnQueue } from '../src/spawn-queue.js'
import { WaitingMessageStore } from '../src/waiting-message-store.js'
import { WorkerStarter } from '../src/worker-start.js'

// Scheduled runs, queued starts and kept messages through one line, as index.ts wires them. The machine is fake:
// `cap` sessions may run, `running` do.

class Host {
  dir = mkdtempSync(join(tmpdir(), 'one-line-'))
  now = Date.now()
  cap = 0
  running = new Set<string>()
  started: string[] = []
  outcome: DeliveryOutcome = 'resumed'
  logged: string[] = []
  states = new Map<string, 'busy' | 'gone'>()
  returned: string[] = []
  taken = 0
  left = 0
  store!: JobStore
  spawns!: SpawnQueue
  line!: StartLine
  workers!: WorkerStarter
  jobs!: JobRunner
  messages!: WaitingMessages
  kept!: WaitingMessageStore

  constructor() { this.boot() }

  /** Start the host, or start it again on the same files. */
  boot(): void {
    this.line?.stop()
    const log = (l: string) => { this.logged.push(l) }
    const now = () => this.now
    this.store = new JobStore(join(this.dir, 'jobs.json'))
    this.spawns = new SpawnQueue(join(this.dir, 'starts.json'), log)
    this.kept = new WaitingMessageStore(join(this.dir, 'messages.json'))
    this.line = new StartLine({
      log, now,
      room: { reason: (held) => (this.running.size + held >= this.cap ? 'cap' : null), take: (held) => this.running.size + held < this.cap },
    })
    const begin = (id: string) => { this.running.add(id); this.started.push(id) }
    this.messages = new WaitingMessages({
      store: this.kept, log, now, take: (one) => { this.taken += 1; return this.line.take(one) }, state: (id) => this.states.get(id) ?? (this.running.has(id) ? 'running' : 'stopped'),
      returned: (address) => { this.returned.push(address) },
      left: () => { this.left += 1 }, taskOf: (id) => (id === 'session-1' ? 'task-1' : null),
      deliver: async (request) => {
        if (this.outcome === 'resumed' && !this.running.has(request.target)) begin(request.target)
        return this.outcome
      },
    })
    this.workers = new WorkerStarter({
      spawns: this.spawns, log, now, turnOf: () => ({ state: 'idle', since: null }),
      bridge: { startWorker: (r) => { begin(r.id); return null }, place: (r) => this.line.take(inLine(r)), sweepIdleWorkers: () => 0 },
    })
    this.jobs = new JobRunner({
      store: this.store, now, me: 'member', spaces: () => [{ key: null, name: 'Main', shared: false }],
      openTasks: async () => [], sessionsOf: () => [], editSchedule: async () => {},
      task: async (_space, id) => ({ id, title: id, content: 'x', status: 'active', scope: 'mission.eml', properties: {} }) as never,
      place: (run) => this.line.take(run), sessionState: (id) => (this.running.has(id) ? 'working' : 'queued'), sessionRuns: (id) => this.running.has(id),
      statusSince: () => null, deliver: async () => 'resumed', startWorker: (record, _task, id) => { this.running.add(id); this.started.push(record.id); return null },
      notify: () => {}, flag: () => {}, log, timeZone: () => 'UTC',
    })
    this.line.add(() => this.messages.waiting(), () => {})
    this.line.add(() => this.workers.waiting(), () => {})
    this.line.add(() => this.jobs.waiting(), () => {})
  }

  run(id: string): void {
    const at = new Date(this.now).toISOString()
    this.store.put(newRecord({ id, spaceId: null }, at))
    this.store.addRun({ id: `run-${id}`, jobId: id, trigger: 'manual', number: 1, dueAt: at, createdAt: at, status: 'waiting', attempts: 0, nextAttemptAt: null, sessionId: null, startedAt: null, finishedAt: null, outcome: null, note: null })
  }

  request(id: string): void {
    this.spawns.add({ id, projectId: 'p', prompt: 'do it', title: null, fromSessionId: 'asker' })
    // The queue stamps the real time; the line is read on this one.
    const request = this.spawns.list().find((r) => r.id === id)!
    request.createdAt = new Date(this.now).toISOString()
  }

  message(sessionId: string): void {
    this.messages.keep(sessionId, { target: sessionId, text: 'hello', origin: 'session', from: null, caller: 'session', line: 'keep' })
  }

  /** Everyone asks, in an order that is not the line's. */
  async all(): Promise<void> {
    this.now += 1000
    this.workers.tick()
    await this.jobs.tick()
    await this.messages.tick()
  }
}

describe('one line for runs, starts and messages', () => {
  let host: Host
  beforeEach(() => { host = new Host() })

  /** Frees one place at a time and lists what started. */
  const order = async (times: number) => {
    for (let i = 0; i < times; i += 1) {
      host.cap += 1
      await host.all()
      await host.all()
    }
    return host.started
  }

  it('whoever waited longest starts first, whichever kind it is', async () => {
    host.run('run-1'); await host.all()
    host.request('start-2'); await host.all()
    host.message('session-3'); await host.all()
    host.run('run-4'); await host.all()
    host.request('start-5'); await host.all()
    expect(host.started).toEqual([])
    expect(await order(5)).toEqual(['run-1', 'start-2', 'session-3', 'run-4', 'start-5'])
  })

  it('requests arriving all the time do not starve a scheduled run', async () => {
    host.run('old'); await host.all()
    for (let i = 0; i < 20; i += 1) { host.request(`new-${i}`); await host.all() }
    host.cap = 1
    await host.all()
    expect(host.started).toEqual(['old'])
  })

  it('a run is started only when its session is, and until then it waits: no second line', async () => {
    host.run('run-1'); await host.all()
    expect(host.store.runs('run-1')[0]).toMatchObject({ status: 'waiting', startedAt: null })
    expect(host.spawns.list()).toEqual([])
    host.cap = 1
    await host.all()
    const run = host.store.runs('run-1')[0]
    expect(run.status).toBe('started')
    expect(host.running.has(run.sessionId!)).toBe(true)
  })

  it('a restart keeps what waits and its order', async () => {
    host.request('start-1'); await host.all()
    host.run('run-2'); await host.all()
    host.message('session-3'); await host.all()
    const before = host.line.list().map((o) => o.key)
    // The queue's file is written as requests come and go: once more, with the times of this clock.
    host.spawns.add({ id: 'claimed', projectId: 'p', prompt: 'x', title: null, fromSessionId: 'asker' })
    host.spawns.claim('claimed')
    host.boot()
    expect(host.line.list().map((o) => o.key)).toEqual(before)
    expect(await order(3)).toEqual(['start-1', 'run-2', 'session-3'])
  })

  it('a message for a session that runs by now goes out without a place, before its turn', async () => {
    host.run('run-1'); await host.all()
    host.message('session-2'); await host.all()
    host.running.add('session-2')
    await host.all()
    expect(host.kept.list()).toEqual([])
    expect(host.started).toEqual([])
  })

  it('a message its session cannot take now holds nobody up, and is tried again', async () => {
    host.message('session-1'); await host.all()
    host.run('run-2'); await host.all()
    host.outcome = 'busy'
    host.cap = 1
    await host.all()
    await host.all()
    expect(host.started).toEqual(['run-2'])
    host.outcome = 'resumed'
    host.cap = 2
    host.now += 31_000
    await host.all()
    expect(host.started).toEqual(['run-2', 'session-1'])
  })

  it('a message whose session is gone is dropped and said', async () => {
    host.message('session-1')
    host.outcome = 'unknown'
    host.cap = 1
    await host.all()
    expect(host.kept.list()).toEqual([])
    expect(host.logged.some((l) => l.includes('cannot arrive any more (unknown)'))).toBe(true)
  })

  it('a later message for the same session does not overtake the one that waits', async () => {
    expect(host.messages.place('session-1')).toBeNull()
    host.message('session-1')
    host.cap = 5
    host.now += 1
    expect(host.messages.place('session-1')).toBeNull()
    expect(host.messages.place('session-2')).toBeNull()
    await host.all()
    const place = host.messages.place('session-2')
    expect(place).not.toBeNull()
    place!.done()
  })

  it('two requests of the same moment both start, whatever order they came in', async () => {
    host.request('b'); host.request('a')
    const at = new Date(host.now).toISOString()
    for (const r of host.spawns.list()) r.createdAt = at
    await host.all()
    host.cap = 1
    await host.all()
    host.cap = 2
    await host.all()
    expect(host.started.sort()).toEqual(['a', 'b'])
  })

  it('a session that cannot take its message costs no place, and is asked more and more rarely', async () => {
    host.message('session-1')
    host.states.set('session-1', 'busy')
    host.cap = 5
    host.taken = 0
    for (let i = 0; i < 10; i += 1) { host.now += 31_000; await host.all() }
    expect(host.taken).toBe(0)
    expect(host.kept.list()).toHaveLength(1)
    host.states.delete('session-1')
    host.now += 31 * 60_000
    await host.all()
    expect(host.started).toEqual(['session-1'])
  })

  it('a message set aside for a moment is still not overtaken by a later one for its session', async () => {
    host.message('session-1')
    host.states.set('session-1', 'busy')
    host.cap = 5
    await host.all()
    expect(host.line.list()).toEqual([])
    expect(host.messages.place('session-1')).toBeNull()
  })

  it('a message whose session was put away wakes nothing and goes back to its sender', async () => {
    host.messages.keep('session-1', { target: 'session-1', text: 'hello', origin: 'session', from: 'eml-sender', caller: 'session' })
    host.states.set('session-1', 'gone')
    host.cap = 5
    await host.all()
    expect(host.started).toEqual([])
    expect(host.kept.list()).toEqual([])
    expect(host.returned).toEqual(['eml-sender'])
    expect(host.left).toBe(1)
  })

  it('two passes at once hand a message over once, and one that throws holds nobody up', async () => {
    host.message('bad')
    host.now += 1
    host.message('good')
    host.cap = 5
    const handed: string[] = []
    const messages = new WaitingMessages({
      store: host.kept, log: () => {}, now: () => host.now, take: () => ({ done: () => {} }), state: () => 'stopped', returned: () => {}, left: () => {}, taskOf: () => null,
      deliver: async ({ target }) => { handed.push(target); await Promise.resolve(); if (target === 'bad') throw new Error('broken'); return 'resumed' },
    })
    await Promise.all([messages.tick(), messages.tick()])
    expect(handed).toEqual(['bad', 'good'])
    expect(host.kept.list().map((m) => m.sessionId)).toEqual(['bad'])
  })

  it('a message kept by a cockpit that did not note who wrote it is never the user\'s', async () => {
    const rows = [{ caller: 'session', from: 'eml-1' }, { caller: 'outside', from: 'mail' }, { caller: 'session', from: null }]
    for (const [i, row] of rows.entries()) host.kept.add({ id: `m${i}`, sessionId: `s${i}`, since: i, request: { target: `s${i}`, text: 'x', ...row } as never })
    const origins: string[] = []
    const messages = new WaitingMessages({
      store: host.kept, log: () => {}, now: () => host.now, take: () => ({ done: () => {} }), state: () => 'stopped', returned: () => {}, left: () => {}, taskOf: () => null,
      deliver: async ({ origin }) => { origins.push(origin); return 'resumed' },
    })
    await messages.tick()
    expect(origins).toEqual(['session', 'outside', 'notice'])
  })

  it('each kind says what it is and which task it is for', async () => {
    host.run('task-9'); await host.all()
    host.message('session-1')
    expect(host.line.list().map(({ kind, taskId }) => [kind, taskId])).toEqual([['run', 'task-9'], ['message', 'task-1']])
    expect(inLine({ id: 'r', createdAt: new Date(5).toISOString(), taskId: 't' })).toEqual({ key: 'r', since: 5, kind: 'start', taskId: 't' })
  })

  it('a start revoked or a run ended while it waits is not in the line any more', async () => {
    host.request('start-1'); await host.all()
    host.run('run-2'); await host.all()
    host.spawns.revoke('start-1', 'taken over')
    host.store.updateRun({ ...host.store.runs('run-2')[0], status: 'skipped' })
    expect(host.line.list()).toEqual([])
  })
})

describe('what is kept over a restart', () => {
  const file = () => join(mkdtempSync(join(tmpdir(), 'kept-')), 'kept.json')
  const ask = { projectId: 'p', prompt: 'secret work', title: null }

  it('a request that starts without a tab is kept, owner-only; one that waits for a tab is not', () => {
    const f = file()
    const queue = new SpawnQueue(f)
    const worker = queue.add({ ...ask, fromSessionId: 'asker' })
    queue.add({ ...ask, fromSessionId: null })
    expect(new SpawnQueue(f).list()).toEqual([worker])
    if (process.platform !== 'win32') expect(statSync(f).mode & 0o777).toBe(0o600)
  })

  it('one that was claimed or revoked does not come back', () => {
    const f = file()
    const queue = new SpawnQueue(f)
    queue.claim(queue.add({ ...ask, fromSessionId: 'asker' }).id)
    queue.revoke(queue.add({ ...ask, fromSessionId: 'asker' }).id, 'x')
    expect(new SpawnQueue(f).list()).toEqual([])
  })

  it('waiting for room ends no request, however long; one that waits for a tab ends after a day', () => {
    const queue = new SpawnQueue()
    const worker = queue.add({ ...ask, fromSessionId: 'asker' })
    const own = queue.add({ ...ask, fromSessionId: null })
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
    worker.createdAt = old
    own.createdAt = old
    expect(queue.list()).toEqual([worker])
  })

  it('a file that cannot be read is set aside, and the queue and the messages start empty', () => {
    const f = file()
    writeFileSync(f, '{ broken')
    const said: string[] = []
    expect(new SpawnQueue(f, (l) => said.push(l)).list()).toEqual([])
    expect(said[0]).toContain('set aside')
    const g = file()
    writeFileSync(g, '{ broken')
    expect(new WaitingMessageStore(g).list()).toEqual([])
    expect(readdirSync(join(g, '..'))[0]).toMatch(/unreadable/)
  })

  it('a file that is there but cannot be opened is left alone: the queue goes on in memory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kept-'))
    const said: string[] = []
    const queue = new SpawnQueue(dir, (l) => said.push(l))
    queue.add({ ...ask, fromSessionId: 'asker' })
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('in memory only')
    expect(() => new WaitingMessageStore(dir)).toThrow()
    expect(queue.list()).toHaveLength(1)
  })

  const message = { id: 'message:1', sessionId: 's1', request: { target: 's1', text: 'Secret text', origin: 'session' as const, from: null, caller: 'session' as const }, since: 1 }

  it('a broken file is said without what it holds', () => {
    const f = file()
    writeFileSync(f, '[{"prompt": Secret customer text}]')
    const said: string[] = []
    new SpawnQueue(f, (l) => said.push(l))
    expect(said).toHaveLength(1)
    expect(said[0]).not.toContain('Secret')
  })

  it('what waited while the cockpit was down for more than a day is set aside; while it runs nothing grows old', () => {
    for (const touched of [false, true]) {
      const f = file()
      const queue = new SpawnQueue(f)
      queue.add({ ...ask, fromSessionId: 'asker' })
      const g = file()
      const store = new WaitingMessageStore(g)
      store.add(message)
      const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
      utimesSync(f, old, old)
      utimesSync(g, old, old)
      if (touched) { queue.touch(); store.touch() }
      const said: string[] = []
      expect(new SpawnQueue(f, (l) => said.push(l)).list()).toHaveLength(touched ? 1 : 0)
      expect(new WaitingMessageStore(g, (l) => said.push(l)).list()).toHaveLength(touched ? 1 : 0)
      expect(said).toHaveLength(touched ? 0 : 2)
      expect(readdirSync(join(f, '..')).some((name) => name.includes('.old-'))).toBe(!touched)
    }
  })

  it('kept messages are owner-only, survive, and rows that are none are dropped', () => {
    const f = file()
    new WaitingMessageStore(f).add(message)
    if (process.platform !== 'win32') expect(statSync(f).mode & 0o777).toBe(0o600)
    writeFileSync(f, JSON.stringify([message, { id: 1 }, null]))
    expect(new WaitingMessageStore(f).list()).toEqual([message])
  })

  it('a message that cannot be written is not kept, and the sender hears it; a request goes on in memory', () => {
    const f = file()
    const store = new WaitingMessageStore(f)
    const queue = new SpawnQueue(f)
    rmSync(join(f, '..'), { recursive: true })
    writeFileSync(join(f, '..'), 'a file where the folder was')
    expect(() => store.add(message)).toThrow()
    expect(store.list()).toEqual([])
    queue.add({ ...ask, fromSessionId: 'asker' })
    expect(queue.list()).toHaveLength(1)
  })

  it('a kept message says no line and no condition any more: its turn came', () => {
    const f = file()
    const messages = new WaitingMessages({ store: new WaitingMessageStore(f), take: () => null, state: () => 'stopped', returned: () => {}, left: () => {}, taskOf: () => null, deliver: async () => 'resumed', log: () => {} })
    messages.keep('s1', { target: 'eml-1', text: 'hi', origin: 'session', from: 'eml-2', caller: 'session', line: 'keep', onlyIfStoppedFor: 's2' })
    expect(JSON.parse(readFileSync(f, 'utf8'))[0].request).toEqual({ target: 's1', text: 'hi', origin: 'session', from: 'eml-2', caller: 'session' })
  })
})
