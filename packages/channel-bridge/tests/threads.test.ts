import { describe, it, expect, beforeEach, afterEach } from 'vitest'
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

let db: ReturnType<typeof openBridgeDatabase>
let threads: SqliteThreadStore
let clock: FixedClock
let wakes: TaskWakeRequest[]
let outcome: TaskWakeOutcome
let closed: string[] | null = []
const slack = { accountId: 'slack', spaces: ['atlas'] }
const COLLECT = { collectMs: 120_000 }
const deps = () => ({ threads, clock, threadAccounts: [], tasks: { closedTasks: async (_space: string, ids: string[]) => closed && ids.filter((id) => closed?.includes(id)), wakeTask: async (r: TaskWakeRequest) => { wakes.push(r); return outcome } } })

beforeEach(() => {
  db = openBridgeDatabase(':memory:')
  threads = new SqliteThreadStore(db)
  clock = new FixedClock('2026-11-30T10:00:00.000Z')
  wakes = []
  outcome = 'delivered'
  closed = []
})
afterEach(() => {
  db.close()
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
    expect(await receiveAnswer(deps(), slack, answer('1764480001.000100'))).toBe('not_linked')
    expect(await threads.unread('task-1')).toEqual([])
    expect(await threads.linksOfTask('task-1')).toEqual([])
  })

  it('wakes the sending session once, after the collect window, for several messages', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    await receiveAnswer(deps(), slack, answer('1764480002.000100'))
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
    expect(await receiveAnswer(deps(), slack, answer('1764480001.000100'))).toBe('wake')
    expect(await receiveAnswer(deps(), slack, answer('1764480001.000100'))).toBe('duplicate')
    at('2026-11-30T10:02:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes).toHaveLength(1)
    expect(await threads.unread('task-1')).toHaveLength(1)
  })

  it.each(['self', 'bot', 'guest', 'external', 'unknown'] as const)('of a %s wakes nobody', async (kind) => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100', kind))
    at('2026-11-30T11:00:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes).toEqual([])
  })

  it('names the same wake for as long as the task cannot take it, and wakes it then', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    outcome = 'retry'
    for (let hour = 11; hour < 23; hour++) { at(`2026-11-30T${hour}:00:00.000Z`); await dispatchAnswers(deps(), COLLECT) }
    expect(wakes).toHaveLength(12)
    expect(new Set(wakes.map((w) => w.idempotencyKey)).size).toBe(1)
    outcome = 'delivered'
    at('2026-12-01T00:00:00.000Z')
    expect(await dispatchAnswers(deps(), COLLECT)).toMatchObject({ delivered: 1 })
  })

  it('that joins ones that wait is tried in its own time', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    outcome = 'retry'
    for (let minute = 10; minute < 60; minute += 10) { at(`2026-11-30T10:${minute}:00.000Z`); await dispatchAnswers(deps(), COLLECT) }
    await receiveAnswer(deps(), slack, answer('1764480002.000100'))
    const before = wakes.length
    at('2026-11-30T10:52:01.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes).toHaveLength(before + 1)
  })

  it.each(['refused', 'closed'] as const)('whose wake is %s stays readable', async (how) => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    outcome = how
    at('2026-11-30T10:02:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(await threads.pending()).toEqual([])
    expect(await threads.unread('task-1')).toHaveLength(1)
  })

  it('of a closed task ends the link; a later one waits for a person', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    outcome = 'closed'
    at('2026-11-30T10:02:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(await threads.linksOfAccount('slack')).toEqual([])
    expect(await receiveAnswer(deps(), slack, answer('1764480009.000100'))).toBe('inbox')
  })

  it.each(['guest', 'external', 'unknown'] as const)('of a %s is counted for a person, and its text is kept nowhere', async (kind) => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100', kind))
    const [stored] = await threads.linksOfTask('task-1')
    expect(stored && await threads.waiting(stored)).toBe(1)
    expect(await threads.unread('task-1')).toEqual([])
    expect(JSON.stringify(db.prepare('SELECT * FROM thread_messages').all())).not.toContain('Friday')
  })

  it('is dropped when the account is off in the link\'s space', async () => {
    await threads.link(link)
    expect(await receiveAnswer(deps(), { accountId: 'slack', spaces: ['other'] }, answer('1764480001.000100'))).toBe('not_linked')
  })

  it('is dropped when its thread was unlinked while it was on its way', async () => {
    const read = await (async () => { await threads.link(link); return threads.linkOf('slack', thread) })()
    await threads.unlink('task-1', 'slack', thread)
    expect(read && await threads.saveAnswer(read, answer('1764480001.000100'), 'wake', '2026-11-30T10:00:00.000Z')).toBe(false)
    expect(await threads.pending()).toEqual([])
  })

  it('of two threads of a task wakes it once, and first the session that wrote last', async () => {
    await threads.link({ ...link, channelId: 'C2', sessionId: 'session-2', linkedAt: '2026-11-30T10:01:00.000Z' })
    await threads.link(link)
    await receiveAnswer(deps(), slack, { ...answer('1764480001.000100'), thread: { channelId: 'C2', threadTs: thread.threadTs } })
    await receiveAnswer(deps(), slack, answer('1764480002.000100'))
    at('2026-11-30T10:03:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes.map((w) => w.sessionId)).toEqual(['session-2'])
  })
})

describe('reading', () => {
  it('shows an answer until it is confirmed, marked when it was shown before', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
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
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    const asked: string[] = []
    const summary = await catchUpThreads(deps(), account(async (_t, after) => { asked.push(after); return { kind: 'read', messages: [answer('1764480001.000100'), answer('1764480003.000100')] } }))
    expect(asked).toEqual(['1764480001.000100'])
    expect(summary).toEqual({ threads: 1, found: 1, failed: 0, skipped: 0, ended: 0 })
  })

  it('goes on with the other threads when one cannot be read, and keeps that one to be asked again', async () => {
    await threads.link(link)
    await threads.link({ ...link, channelId: 'C2', linkedAt: '2026-11-30T10:01:00.000Z' })
    const summary = await catchUpThreads(deps(), account(async (t) => t.channelId === 'C1' ? { kind: 'unavailable', reason: 'rate_limited', retryable: true } : { kind: 'read', messages: [{ ...answer('1764480003.000100'), thread: t }] }))
    expect(summary).toEqual({ threads: 2, found: 1, failed: 1, skipped: 0, ended: 0 })
    expect((await threads.linkOf('slack', thread))?.lastSeenTs).toBe('1764480000.000100')
  })
})

describe('a thread that cannot be read any more', () => {
  it('ends its link and does not count as failed', async () => {
    await threads.link(link)
    const gone: ThreadAccount = { ...slack, listen: () => ({ stop() {} }), readThread: async () => ({ kind: 'gone' }) }
    expect(await catchUpThreads(deps(), gone)).toEqual({ threads: 1, found: 0, failed: 0, skipped: 0, ended: 1 })
    expect(await catchUpThreads(deps(), gone)).toEqual({ threads: 0, found: 0, failed: 0, skipped: 0, ended: 0 })
  })
})

describe('what is kept', () => {
  const bodies = () => (db.prepare('SELECT body FROM thread_messages ORDER BY rowid').all() as { body: string }[]).map((r) => r.body)

  it('nothing stays after another task took the thread and the time is over', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100', 'member', 'first'))
    await threads.link({ ...link, taskId: 'task-2', linkedAt: '2026-11-30T10:01:00.000Z' })
    await receiveAnswer(deps(), slack, answer('1764480002.000100', 'member', 'second'))
    expect(await threads.deleteBefore('2026-11-30T09:00:00.000Z')).toBe(0)
    expect(await threads.deleteBefore('2026-12-30T10:00:00.000Z')).toBe(1)
    expect(bodies()).toEqual(['second'])
  })

  it('an unlink takes what an earlier task had of the thread too', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    await threads.link({ ...link, taskId: 'task-2' })
    await threads.unlink('task-2', 'slack', thread)
    expect(bodies()).toEqual([])
  })

  it('an answer its task has read goes after the time though the task stays open; an unread one stays', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100', 'member', 'read'))
    await threads.confirm('task-1', (await threads.unread('task-1')).map((m) => m.id))
    await receiveAnswer(deps(), slack, answer('1764480002.000100', 'member', 'unread'))
    await threads.deleteBefore('2026-12-30T10:00:00.000Z')
    expect(bodies()).toEqual(['unread'])
  })

  it.each([['the sign-in is gone', []], ['the plugin is off in the space', [{ accountId: 'slack', spaces: ['other'] }]]])('nothing 30 days after %s', async (_why, accounts) => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    await threads.markPresent(accounts, '2026-12-01T00:00:00.000Z')
    await threads.markPresent(accounts, '2026-12-20T00:00:00.000Z')
    await threads.deleteBefore('2026-11-30T09:00:00.000Z')
    expect(bodies()).toHaveLength(1)
    await threads.deleteBefore('2026-12-01T00:00:01.000Z')
    expect(bodies()).toEqual([])
    expect(await threads.openLinks()).toEqual([])
  })

  it('everything of a space that was away for a while', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    await threads.markPresent([], '2026-12-01T00:00:00.000Z')
    await threads.markPresent([slack], '2026-12-01T00:01:00.000Z')
    await threads.deleteBefore('2027-12-01T00:00:00.000Z')
    expect(bodies()).toHaveLength(1)
  })

  it('no own or bot message once the link has ended, and no name of someone an agent may not read', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100', 'guest'))
    expect(JSON.stringify(db.prepare('SELECT * FROM thread_messages').all())).not.toContain('Kim')
    await threads.endTask('task-1', '2026-12-01T00:00:00.000Z')
    for (const kind of ['self', 'bot'] as const) expect(await receiveAnswer(deps(), slack, answer(`176448000${kind.length}.000100`, kind))).toBe('not_linked')
    expect(bodies()).toEqual([''])
  })

  it('a read shows the answer however much context came before it', async () => {
    await threads.link(link)
    for (let n = 0; n < 300; n++) await receiveAnswer(deps(), slack, answer(`1764481${String(n).padStart(3, '0')}.000100`, 'bot', `bot ${n}`))
    await receiveAnswer(deps(), slack, answer('1764482000.000100', 'member', 'the answer'))
    const read = await threads.unread('task-1')
    expect(read).toHaveLength(21)
    expect(read[0]?.text).toBe('bot 280')
    expect(read.at(-1)?.text).toBe('the answer')
  })

  it('a read brings a limited number, and the rest with the next', async () => {
    await threads.link(link)
    for (let n = 0; n < 201; n++) await receiveAnswer(deps(), slack, answer(`1764481${String(n).padStart(3, '0')}.000100`))
    const first = await threads.unread('task-1')
    expect(first).toHaveLength(200)
    await threads.confirm('task-1', first.map((m) => m.id))
    expect((await threads.unread('task-1')).map((m) => m.shown)).toEqual([false])
  })
})

describe('a thread that could not be read for a passing reason', () => {
  it.each(['unreachable', 'rate_limited', 'bad_answer'] as const)('counts as failed whatever it is called: %s', async (reason) => {
    await threads.link(link)
    const account: ThreadAccount = { ...slack, listen: () => ({ stop() {} }), readThread: async () => ({ kind: 'unavailable', reason, retryable: true }) }
    expect(await catchUpThreads(deps(), account)).toMatchObject({ failed: 1, skipped: 0 })
  })
})

describe('a thread of a kind the account may not read', () => {
  it('stops no other, and no new connection is needed for it', async () => {
    await threads.link(link)
    const account: ThreadAccount = { ...slack, listen: () => ({ stop() {} }), readThread: async () => ({ kind: 'unavailable', reason: 'access_revoked', retryable: false }) }
    expect(await catchUpThreads(deps(), account)).toEqual({ threads: 1, found: 0, failed: 0, skipped: 1, ended: 0 })
  })
  it('is not asked for where the account is off in its space', async () => {
    await threads.link(link)
    const account: ThreadAccount = { accountId: 'slack', spaces: ['other'], listen: () => ({ stop() {} }), readThread: async () => { throw new Error('asked') } }
    expect(await catchUpThreads(deps(), account)).toMatchObject({ threads: 0 })
  })
})

describe('closed tasks', () => {
  it('are asked for in parts the cockpit answers', async () => {
    for (let n = 0; n < 501; n++) await threads.link({ ...link, channelId: `C${n}`, taskId: `task-${n}` })
    const sizes: number[] = []
    await endClosedTasks({ ...deps(), tasks: { ...deps().tasks, closedTasks: async (_space, ids) => { sizes.push(ids.length); return [] } } })
    expect(sizes).toEqual([500, 1])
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
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    await threads.link({ ...link, taskId: 'task-2', lastSeenTs: '1764480009.000100', linkedAt: '2026-11-30T10:05:00.000Z' })
    await receiveAnswer(deps(), slack, answer('1764480010.000100'))
    at('2026-11-30T11:00:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes.map((w) => w.taskId)).toContain('task-2')
    expect(await threads.linksOfTask('task-1')).toEqual([])
  })

  it('an answer that came before another task took the thread still wakes its own task', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    await threads.link({ ...link, taskId: 'task-2', linkedAt: '2026-11-30T10:01:00.000Z' })
    at('2026-11-30T11:00:00.000Z')
    await dispatchAnswers(deps(), COLLECT)
    expect(wakes.map((w) => w.taskId)).toEqual(['task-1'])
  })

  it('unlinking takes the thread and its messages, and only from its own task', async () => {
    await threads.link(link)
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    expect(await threads.unlink('task-2', 'slack', thread)).toBe(false)
    expect(await threads.unlink('task-1', 'slack', thread)).toBe(true)
    expect(await threads.unread('task-1')).toEqual([])
    expect(await receiveAnswer(deps(), slack, answer('1764480005.000100'))).toBe('not_linked')
  })

  it('text goes when the link ended long enough ago, and nothing else does', async () => {
    await threads.link(link)
    await threads.link({ ...link, channelId: 'C2', taskId: 'task-2' })
    await receiveAnswer(deps(), slack, answer('1764480001.000100'))
    await threads.endTask('task-1', '2026-11-01T00:00:00.000Z')
    expect(await threads.deleteBefore('2026-10-31T00:00:00.000Z')).toBe(0)
    expect(await threads.deleteBefore('2026-11-02T00:00:00.000Z')).toBe(1)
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
