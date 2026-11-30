import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import type { SenderKind, ThreadAccount, ThreadMessage } from '@engramprotocol/channel-bridge-sdk'
import { openBridgeDatabase } from '../src/adapters/sqlite/bridge-database'
import { SqliteThreadStore } from '../src/adapters/sqlite/sqlite-thread-store'
import { FixedClock } from '../src/adapters/memory/fixed-clock'
import { routeAnswer } from '../src/domain/thread'
import { receiveAnswer } from '../src/application/receive-answer'
import { catchUpThreads } from '../src/application/catch-up-threads'
import { endClosedTasks } from '../src/application/end-closed-tasks'
import { dispatchAnswers } from '../src/application/dispatch-answers'
import type { TaskWakeOutcome, TaskWakeRequest } from '../src/ports/task-waker'

const thread = { channelId: 'C1', threadTs: '1764480000.000100' }
const link = { accountId: 'slack', ...thread, taskId: 'task-1', space: 'atlas', sessionId: 'session-1', lastSeenTs: '1764480000.000100', url: null, linkedAt: '2026-11-30T10:00:00.000Z' }
const answer = (ts: string, kind: SenderKind = 'member', text = 'Friday works'): ThreadMessage => ({ thread, ts, sender: { kind, name: 'Kim' }, text })

let dir: string
let db: ReturnType<typeof openBridgeDatabase>
let threads: SqliteThreadStore
let clock: FixedClock
let wakes: TaskWakeRequest[]
let outcome: TaskWakeOutcome
let closed: string[] | null = []
const COLLECT = { collectMs: 120_000 }
const deps = () => ({ threads, clock, tasks: { closedTasks: async (_space: string, ids: string[]) => closed && ids.filter((id) => closed?.includes(id)), wakeTask: async (r: TaskWakeRequest) => { wakes.push(r); return outcome } } })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'threads-'))
  db = openBridgeDatabase(join(dir, 'bridge.db'))
  threads = new SqliteThreadStore(db)
  clock = new FixedClock('2026-11-30T10:00:00.000Z')
  wakes = []
  outcome = 'delivered'
  closed = []
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
const at = (iso: string) => { clock = new FixedClock(iso) }

describe('routeAnswer', () => {
  it.each([['member', 'wake'], ['self', 'context'], ['bot', 'context'], ['guest', 'inbox'], ['external', 'inbox'], ['unknown', 'inbox']] as const)('%s -> %s', (kind, routing) => {
    expect(routeAnswer(kind, { endedAt: null })).toBe(routing)
  })
  it('wakes nobody once the task has closed', () => {
    expect(routeAnswer('member', { endedAt: '2026-11-30T10:00:00.000Z' })).toBe('inbox')
  })
})

describe('an answer in a thread', () => {
  it('is dropped when no task is linked to the thread', async () => {
    expect(await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))).toBe('not_linked')
    expect(await threads.unread('task-1')).toEqual([])
    expect(await threads.inbox(['slack'], 10)).toEqual([])
  })

  it('wakes the sending session once, after the collect window, for several messages', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))
    await receiveAnswer(deps(), 'slack', answer('1764480002.000100'))
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes).toEqual([])
    at('2026-11-30T10:02:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes).toHaveLength(1)
    expect(wakes[0]).toMatchObject({ taskId: 'task-1', space: 'atlas', sessionId: 'session-1' })
    expect(wakes[0]?.text).toContain('2 new answers')
    expect(wakes[0]?.text).not.toContain('Friday')
    expect(wakes[0]?.text).not.toContain('Kim')
  })

  it('is stored and woken once, however often the channel brings it', async () => {
    await threads.link(link)
    expect(await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))).toBe('wake')
    expect(await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))).toBe('duplicate')
    at('2026-11-30T10:02:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes).toHaveLength(1)
    expect(await threads.unread('task-1')).toHaveLength(1)
  })

  it.each(['self', 'bot', 'guest', 'external', 'unknown'] as const)('of a %s wakes nobody', async (kind) => {
    await threads.link(link)
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100', kind))
    at('2026-11-30T11:00:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes).toEqual([])
  })

  it('names the same wake in a retry, and gives up for a person after the last attempt', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))
    outcome = 'retry'
    for (let hour = 11; hour < 23; hour++) { at(`2026-11-30T${hour}:00:00.000Z`); await dispatchAnswers(deps(), COLLECT) }
    expect(new Set(wakes.map((w) => w.idempotencyKey)).size).toBe(1)
    expect(wakes).toHaveLength(10)
    expect(await threads.inbox(['slack'], 10)).toHaveLength(1)
    expect(await threads.unread('task-1')).toEqual([])
  })

  it('of a task that has closed goes to the inbox and ends the link', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))
    outcome = 'closed'
    at('2026-11-30T10:02:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(await threads.inbox(['slack'], 10)).toHaveLength(1)
    expect(await threads.linksOfAccount('slack')).toEqual([])
    expect(await receiveAnswer(deps(), 'slack', answer('1764480009.000100'))).toBe('inbox')
  })
})

describe('reading', () => {
  it('shows an answer until it is confirmed, marked when it was shown before', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))
    const first = await threads.unread('task-1')
    expect(first.map((m) => m.shown)).toEqual([false])
    expect((await threads.unread('task-1')).map((m) => m.shown)).toEqual([true])
    await threads.confirm('task-2', first.map((m) => m.id))
    expect(await threads.unread('task-1')).toHaveLength(1)
    await threads.confirm('task-1', first.map((m) => m.id))
    expect(await threads.unread('task-1')).toEqual([])
  })
})

describe('catching up', () => {
  const account = (read: ThreadAccount['readThread']): ThreadAccount => ({ accountId: 'slack', spaces: ['atlas'], listen: () => ({ stop() {} }), readThread: read })

  it('asks from the last seen message and stores what is new once', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))
    const asked: string[] = []
    const summary = await catchUpThreads(deps(), account(async (_t, after) => { asked.push(after); return { kind: 'read', messages: [answer('1764480001.000100'), answer('1764480003.000100')] } }))
    expect(asked).toEqual(['1764480001.000100'])
    expect(summary).toEqual({ threads: 1, found: 1, failed: 0 })
  })

  it('goes on with the other threads when one cannot be read, and keeps that one to be asked again', async () => {
    await threads.link(link)
    await threads.link({ ...link, channelId: 'C2', linkedAt: '2026-11-30T10:01:00.000Z' })
    const summary = await catchUpThreads(deps(), account(async (t) => t.channelId === 'C1' ? { kind: 'unavailable', reason: 'rate_limited', retryable: true } : { kind: 'read', messages: [{ ...answer('1764480003.000100'), thread: t }] }))
    expect(summary).toEqual({ threads: 2, found: 1, failed: 1 })
    expect((await threads.linkOf('slack', thread))?.lastSeenTs).toBe('1764480000.000100')
  })
})

describe('links', () => {
  it('a later message of the same task does not move past answers that were not seen', async () => {
    await threads.link(link)
    await threads.link({ ...link, sessionId: 'session-2', lastSeenTs: '1764480009.000100', linkedAt: '2026-11-30T10:05:00.000Z' })
    expect(await threads.linkOf('slack', thread)).toMatchObject({ sessionId: 'session-2', lastSeenTs: '1764480000.000100' })
  })

  it('the task that wrote last has the thread', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))
    await threads.link({ ...link, taskId: 'task-2', lastSeenTs: '1764480009.000100', linkedAt: '2026-11-30T10:05:00.000Z' })
    await receiveAnswer(deps(), 'slack', answer('1764480010.000100'))
    at('2026-11-30T11:00:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes.map((w) => w.taskId)).toContain('task-2')
    expect(await threads.linksOfTask('task-1')).toEqual([])
  })

  it('an answer that came before another task took the thread still wakes its own task', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))
    await threads.link({ ...link, taskId: 'task-2', linkedAt: '2026-11-30T10:01:00.000Z' })
    at('2026-11-30T11:00:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes.map((w) => w.taskId)).toEqual(['task-1'])
  })

  it('unlinking takes the thread and its messages, and only from its own task', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))
    expect(await threads.unlink('task-2', 'slack', thread)).toBe(false)
    expect(await threads.unlink('task-1', 'slack', thread)).toBe(true)
    expect(await threads.unread('task-1')).toEqual([])
    expect(await receiveAnswer(deps(), 'slack', answer('1764480005.000100'))).toBe('not_linked')
  })

  it('text goes when the link ended long enough ago, and nothing else does', async () => {
    await threads.link(link)
    await threads.link({ ...link, channelId: 'C2', taskId: 'task-2' })
    await receiveAnswer(deps(), 'slack', answer('1764480001.000100'))
    await threads.endTask('task-1', '2026-11-01T00:00:00.000Z')
    expect(await threads.deleteEndedBefore('2026-10-31T00:00:00.000Z')).toBe(0)
    expect(await threads.deleteEndedBefore('2026-11-02T00:00:00.000Z')).toBe(1)
    expect(await threads.linksOfTask('task-1')).toEqual([])
    expect(await threads.linksOfTask('task-2')).toHaveLength(1)
  })
})

describe('a task that was closed without another answer', () => {
  it('ends its links, and no other task\'s; nothing ends while that cannot be said', async () => {
    await threads.link(link)
    await threads.link({ ...link, channelId: 'C2', taskId: 'task-2' })
    closed = null
    expect(await endClosedTasks(deps())).toBe(0)
    closed = ['task-1']
    expect(await endClosedTasks(deps())).toBe(1)
    expect((await threads.openLinks()).map((l) => l.taskId)).toEqual(['task-2'])
    expect(await endClosedTasks(deps())).toBe(0)
  })
})
