import { describe, expect, it } from 'vitest'
import { listRewindPoints, previewRewindPoint, rewindSession, withdrawMessage, POINTS_PAGE, type RewindDeps } from '../src/application/rewind-session.js'
import type { FileRestore, PendingRewind, RewindPoint } from '../src/domain/rewind.js'
import type { RuntimeEvent } from '../src/domain/session-runtime.js'

// Rewinding a chat session (application/rewind-session.ts) against fakes of its runtime, its ledger and its
// transcript: what is changed in which order, and what is left as it was when a step fails.

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const U3 = '33333333-3333-4333-8333-333333333333'
const mine = (id: string, text: string, extra: object = {}): RuntimeEvent => ({ kind: 'user_message', id, text, queued: false, ...extra })
const reply = (blockId: string): RuntimeEvent => ({ kind: 'text', blockId, text: 'Done.' })
const CHANGES: FileRestore = { state: 'changes', files: ['/work/a.ts', '/work/b.ts'], insertions: 12, deletions: 3 }
const NONE: FileRestore = { state: 'none', files: [], insertions: 0, deletions: 0 }
const UNAVAILABLE: FileRestore = { state: 'unavailable', files: [], insertions: 0, deletions: 0 }

interface Fake {
  deps: RewindDeps
  steps: string[]
  pending: PendingRewind | null
  restarts: Array<RewindPoint | null>
  notices: string[]
  notes: string[]
  /** The pending rewind each replay read the conversation with. */
  replays: Array<PendingRewind | null>
  logged: string[]
  /** Whether the rewind guard was held during each preview. */
  previewLocked: boolean[]
}

function setup(over: {
  events?: RuntimeEvent[]
  running?: boolean
  preview?: (id: string) => Promise<FileRestore>
  restore?: (id: string) => Promise<FileRestore>
  point?: RewindPoint | null
  /** What each restart comes to, in order; the rest start. */
  starts?: Array<'started' | 'refused' | 'failed'>
  /** Output arrives while the turn is stopped. */
  answersWhileStopping?: boolean
  /** The turn does not end when it is stopped. */
  keepsRunning?: boolean
  withdraw?: () => Promise<boolean>
  supported?: boolean
  busy?: boolean
  /** Messages sent that the agent has not taken up yet, oldest first. */
  waiting?: string[]
  /** Messages the agent has taken up. */
  taken?: string[]
  /** Messages the agent CLI joined into one, stored under the last one's id. */
  merged?: string[]
  /** No process runs the session. */
  asleep?: boolean
  /** Reading the conversation in again fails this many times. */
  replayFails?: number
  /** What withdraw answers per message; absent: over.withdraw. */
  withdrawable?: Record<string, boolean | 'throws'>
  /** Keeping the pending rewind fails. */
  pendingThrows?: boolean
} = {}): Fake {
  const events: RuntimeEvent[] = over.events ?? [mine(U1, 'first'), reply('a1'), mine(U2, 'second', { files: [{ name: 'Q1.xlsx', size: 5, path: `/chat-files/s1/${U3}/Q1.xlsx` }], images: [{ url: null }] }), reply('a2')]
  const starts = [...(over.starts ?? [])]
  let running = over.running ?? false
  let locked = over.busy ?? false
  const fake: Fake = {
    steps: [], pending: null, restarts: [], notices: [], notes: [], replays: [], logged: [], previewLocked: [],
    deps: {
      supported: over.supported ?? true,
      events: () => events,
      sentAt: (id) => (id === U2 ? Date.parse('2026-12-07T08:21:00Z') : null),
      timeLabel: () => '08:21',
      begin: () => { if (locked) return false; locked = true; return true },
      end: () => { locked = false },
      running: () => running,
      live: () => !over.asleep,
      interrupt: async () => {
        fake.steps.push('interrupt')
        if (over.answersWhileStopping) events.push({ kind: 'text_delta', blockId: 'late', delta: 'On it' })
        if (over.keepsRunning) return false
        running = false
        return true
      },
      previewFiles: async (id) => { fake.steps.push(`preview ${id}`); fake.previewLocked.push(locked); return over.preview ? over.preview(id) : CHANGES },
      restoreFiles: async (id) => { fake.steps.push(`restore ${id}`); return over.restore ? over.restore(id) : NONE },
      rewindPoint: async (id) => { fake.steps.push(`point ${id}`); return over.point !== undefined ? over.point : { at: 'a1' } },
      setPending: (pending) => {
        if (pending && over.pendingThrows) throw new Error('the ledger could not be written')
        fake.steps.push(pending ? 'pending' : 'pending cleared')
        fake.pending = pending
      },
      busy: () => locked,
      close: async () => { fake.steps.push('close') },
      start: async (rewind) => { fake.steps.push(rewind ? 'start at point' : 'start'); fake.restarts.push(rewind); return starts.shift() ?? 'started' },
      replay: async () => {
        fake.steps.push('replay')
        fake.replays.push(fake.pending)
        if ((over.replayFails ?? 0) >= fake.replays.length) throw new Error('the transcript could not be read')
      },
      notice: (text) => { fake.notices.push(text) },
      tellAgent: (note) => { fake.notes.push(note) },
      withdraw: async (id) => {
        fake.steps.push(`withdraw ${id}`)
        if (over.withdrawable && id in over.withdrawable) {
          const answer = over.withdrawable[id]
          if (answer === 'throws') throw new Error('This Claude Code cannot take back a queued message yet.')
          return answer
        }
        return over.withdraw ? over.withdraw() : true
      },
      waiting: () => over.waiting ?? [],
      taken: (id) => (over.taken ?? [U1, U2, U3, 'sent-1', 'c1']).includes(id),
      mergedWith: (id) => (over.merged?.includes(id) ? over.merged : [id]),
      withdrawn: (id) => { fake.steps.push(`withdrawn ${id}`) },
      log: (line) => { fake.logged.push(line) },
    },
  }
  return fake
}

const both = { messageId: U2, conversation: true, code: true }

describe('rewinding a chat', () => {
  it('stops a running turn first, restores the files before the conversation, and gives the message back', async () => {
    const fake = setup({ running: true })
    const answer = await rewindSession(fake.deps, both)
    expect(fake.steps).toEqual(['interrupt', `point ${U2}`, `preview ${U2}`, `restore ${U2}`, 'pending', 'close', 'replay', 'start at point'])
    expect(fake.pending).toEqual({ messageId: U2, point: { at: 'a1' } })
    expect(fake.restarts).toEqual([{ at: 'a1' }])
    expect(fake.notices).toEqual(['Rewound to before 08:21 · 2 files restored'])
    expect(answer).toEqual({ ok: true, restored: { text: 'second', files: [{ id: U3, name: 'Q1.xlsx', size: 5 }], images: 1 }, code: CHANGES })
  })

  it('changes nothing while a turn that was stopped has not ended, and says to try again', async () => {
    const fake = setup({ running: true, keepsRunning: true })
    const answer = await rewindSession(fake.deps, both)
    expect(fake.steps).toEqual(['interrupt'])
    expect(answer).toMatchObject({ ok: false, reason: 'still_running', retryable: true, message: 'The agent\'s turn didn\'t stop in time. Nothing changed. Try again in a moment.' })
  })

  it('restores the conversation alone, without touching the files', async () => {
    const fake = setup()
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false })
    expect(fake.steps).toEqual([`point ${U2}`, 'pending', 'close', 'replay', 'start at point'])
    expect(fake.notices).toEqual(['Rewound to before 08:21'])
    expect(answer).toMatchObject({ ok: true, restored: { text: 'second' } })
    expect(answer).not.toHaveProperty('code')
  })

  it('restores the files alone: the conversation stays, the agent is told with its next prompt, nothing goes back into the box', async () => {
    const fake = setup()
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: false, code: true })
    expect(fake.steps).toEqual([`preview ${U2}`, `restore ${U2}`])
    expect(fake.notes).toEqual(['The user restored 2 files to how they were before an earlier message. Re-read files before relying on them.'])
    expect(fake.notices).toEqual(['Restored 2 files to before 08:21'])
    expect(answer).toEqual({ ok: true, restored: { text: '', files: [], images: 0 }, code: CHANGES })
  })

  it('a restore of the files that fails leaves the runtime and the ledger as they were', async () => {
    const fake = setup({ restore: async () => { throw new Error('Every file failed to restore.') } })
    const answer = await rewindSession(fake.deps, both)
    expect(fake.steps).toEqual([`point ${U2}`, `preview ${U2}`, `restore ${U2}`])
    expect(fake.pending).toBeNull()
    expect(fake.restarts).toEqual([])
    expect(answer).toEqual({ ok: false, reason: 'code_failed', retryable: false, message: expect.stringContaining('Couldn\'t restore the files. Nothing changed.') })
  })

  it('without a checkpoint, the row says so and a restore of the files is refused with nothing changed', async () => {
    const fake = setup({ preview: async () => UNAVAILABLE })
    expect((await listRewindPoints(fake.deps, null)).points.map((point) => point.code?.state)).toEqual(['unavailable', 'unavailable'])
    const answer = await rewindSession(fake.deps, both)
    expect(answer).toMatchObject({ ok: false, reason: 'no_checkpoint', retryable: false })
    expect(fake.steps).not.toContain(`restore ${U2}`)
    expect(fake.restarts).toEqual([])
  })

  it('a refusal of the rewind point clears the pending rewind, starts plainly and shows the whole conversation again', async () => {
    const fake = setup({ starts: ['refused'] })
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false })
    expect(fake.steps).toEqual([`point ${U2}`, 'pending', 'close', 'replay', 'start at point', 'pending cleared', 'close', 'replay', 'start'])
    expect(fake.restarts).toEqual([{ at: 'a1' }, null])
    expect(fake.replays).toEqual([{ messageId: U2, point: { at: 'a1' } }, null])
    expect(answer).toMatchObject({ ok: false, reason: 'refused', retryable: false })
    expect(fake.notices).toEqual([])
  })

  it('a refusal after the files went back says that they did', async () => {
    const answer = await rewindSession(setup({ starts: ['refused'], restore: async () => NONE }).deps, both)
    expect(answer).toMatchObject({ ok: false, reason: 'refused', codeRestored: CHANGES, message: expect.stringContaining('The files were restored.') })
  })

  it('a session that does not start again is a failure to try again, with the whole conversation', async () => {
    const fake = setup({ starts: ['failed'] })
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false })
    expect(answer).toMatchObject({ ok: false, reason: 'start_failed', retryable: true })
    expect(fake.pending).toBeNull()
    expect(fake.replays.at(-1)).toBeNull()
    expect(fake.restarts).toEqual([{ at: 'a1' }, null])
  })

  it('a step that fails once the rewind began goes back to the whole conversation, and says the files went back', async () => {
    const fake = setup({ replayFails: 1 })
    const answer = await rewindSession(fake.deps, both)
    expect(fake.steps).toEqual([`point ${U2}`, `preview ${U2}`, `restore ${U2}`, 'pending', 'close', 'replay', 'pending cleared', 'close', 'replay', 'start'])
    expect(fake.pending).toBeNull()
    expect(answer).toMatchObject({ ok: false, reason: 'start_failed', retryable: true, codeRestored: CHANGES })
  })

  it('to before the first message is a new conversation, without a resume', async () => {
    const fake = setup({ point: { at: null } })
    await rewindSession(fake.deps, { messageId: U1, conversation: true, code: false })
    expect(fake.restarts).toEqual([{ at: null }])
    expect(fake.pending).toEqual({ messageId: U1, point: { at: null } })
  })

  it('a message the stored conversation does not hold changes nothing', async () => {
    const fake = setup({ point: null })
    expect(await rewindSession(fake.deps, both)).toMatchObject({ ok: false, reason: 'unknown_message' })
    expect(fake.steps).toEqual([`point ${U2}`])
  })

  it.each([
    ['a message it does not know', 'gone'],
    ['a message the cockpit wrote', 'c1'],
  ])('refuses %s', async (_what, messageId) => {
    const fake = setup({ events: [mine(U1, 'first'), mine('c1', 'The notes are ready.', { origin: { kind: 'session', at: 1 } })] })
    expect(await rewindSession(fake.deps, { messageId, conversation: true, code: true })).toMatchObject({ ok: false, reason: 'unknown_message', retryable: false })
    expect(fake.steps).toEqual([])
  })

  it('refuses while another rewind runs, as one to try again', async () => {
    const fake = setup({ busy: true })
    expect(await rewindSession(fake.deps, both)).toMatchObject({ ok: false, reason: 'busy', retryable: true })
    expect(fake.steps).toEqual([])
  })

  it('refuses a runtime that cannot rewind', async () => {
    expect(await rewindSession(setup({ supported: false }).deps, both)).toMatchObject({ ok: false, reason: 'unsupported' })
  })
})

describe('taking back the message of a turn that has produced nothing yet', () => {
  const unanswered = [mine(U1, 'first'), reply('a1'), mine(U2, 'check December too'), { kind: 'steps_read', id: U2, at: 1, count: 1, same: false, lines: ['x'] } as RuntimeEvent]

  it('stops the turn and drops it, naming the turn it drops', async () => {
    const fake = setup({ events: unanswered, running: true })
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false, onlyUnanswered: true })
    expect(fake.steps).toEqual(['interrupt', `point ${U2}`, 'pending', 'close', 'replay', 'start at point'])
    expect(fake.restarts).toEqual([{ at: 'a1', dropsTurn: U2 }])
    expect(answer).toMatchObject({ ok: true, restored: { text: 'check December too' } })
  })

  it('names the turn it drops whatever the id looks like: the runtime knows which ids its agent CLI takes', async () => {
    const fake = setup({ events: [mine('sent-1', 'older')], running: true })
    await rewindSession(fake.deps, { messageId: 'sent-1', conversation: true, code: false, onlyUnanswered: true })
    expect(fake.restarts).toEqual([{ at: 'a1', dropsTurn: 'sent-1' }])
  })

  it('is a plain stop when the agent answered meanwhile', async () => {
    const fake = setup({ events: [...unanswered], running: true, answersWhileStopping: true })
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false, onlyUnanswered: true })
    expect(fake.steps).toEqual(['interrupt'])
    expect(fake.restarts).toEqual([])
    expect(answer).toMatchObject({ ok: false, reason: 'answered' })
  })
})

describe('messages waiting behind the one rewound to', () => {
  const Q1 = 'aaaaaaaa-1111-4111-8111-111111111111'
  const Q2 = 'bbbbbbbb-2222-4222-8222-222222222222'
  const queued = (id: string, text: string): RuntimeEvent => ({ kind: 'user_message', id, text, queued: true })
  const events = [mine(U1, 'first'), reply('a1'), mine(U2, 'second'), queued(Q1, 'and the number'), queued(Q2, 'and the date')]

  it('are taken back once the turn stopped, and come back into the box after the message, in order', async () => {
    const fake = setup({ events, running: true, waiting: [Q1, Q2] })
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false })
    expect(fake.steps.slice(0, 5)).toEqual(['interrupt', `withdraw ${Q1}`, `withdrawn ${Q1}`, `withdraw ${Q2}`, `withdrawn ${Q2}`])
    expect(answer).toMatchObject({ ok: true, restored: { text: 'second\n\nand the number\n\nand the date' } })
  })

  it('come back into the box after a rewind also when the agent CLI would not let them go: the rewind drops them with its process', async () => {
    const answer = await rewindSession(setup({ events, running: true, waiting: [Q1, Q2], withdrawable: { [Q1]: false, [Q2]: 'throws' } }).deps, { messageId: U2, conversation: true, code: false })
    expect(answer).toMatchObject({ ok: true, restored: { text: 'second\n\nand the number\n\nand the date' } })
  })

  it('after a refused rewind, come back only where they are not in the conversation it keeps', async () => {
    // Q1 the agent CLI took: it is in the whole conversation. Q2 could not be asked: it went with the closed process.
    const answer = await rewindSession(setup({ events, running: true, waiting: [Q1, Q2], withdrawable: { [Q1]: false, [Q2]: 'throws' }, starts: ['refused'] }).deps, { messageId: U2, conversation: true, code: false })
    expect(answer).toMatchObject({ ok: false, reason: 'refused', restored: { text: 'and the date' } })
  })

  it('stay where they are when a take-back turns out a plain stop', async () => {
    const fake = setup({ events, running: true, waiting: [Q1], answersWhileStopping: true })
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false, onlyUnanswered: true })
    expect(fake.steps).toEqual(['interrupt'])
    expect(answer).toMatchObject({ ok: false, reason: 'answered' })
    expect(answer).not.toHaveProperty('restored')
  })

  it('come back into the box when the rewind fails in a way nobody planned for', async () => {
    const fake = setup({ events, running: true, waiting: [Q1], pendingThrows: true })
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false })
    expect(answer).toMatchObject({ ok: false, reason: 'failed', retryable: false, restored: { text: 'and the number' } })
    expect(fake.logged).toEqual(['rewind failed: the ledger could not be written'])
  })

  it('still come back into the box when the rewind does not happen', async () => {
    const answer = await rewindSession(setup({ events, running: true, waiting: [Q1], starts: ['refused'] }).deps, { messageId: U2, conversation: true, code: false })
    expect(answer).toMatchObject({ ok: false, reason: 'refused', restored: { text: 'and the number', files: [], images: 0 } })
  })


  it('stay queued when only the files go back', async () => {
    const fake = setup({ events, waiting: [Q1] })
    await rewindSession(fake.deps, { messageId: U2, conversation: false, code: true })
    expect(fake.steps).not.toContain(`withdraw ${Q1}`)
  })
})

describe('messages the agent CLI joined into one', () => {
  const A = 'aaaaaaaa-1111-4111-8111-111111111111'
  const events = [mine(U1, 'first'), reply('a1'), mine(A, 'check December'), mine(U2, 'and November'), reply('a2')]

  it('go back together, whichever of them is picked, as the one the agent CLI stored', async () => {
    for (const messageId of [A, U2]) {
      const fake = setup({ events, merged: [A, U2] })
      const answer = await rewindSession(fake.deps, { messageId, conversation: true, code: true })
      expect(fake.steps).toEqual([`point ${U2}`, `preview ${U2}`, `restore ${U2}`, 'pending', 'close', 'replay', 'start at point'])
      expect(fake.pending).toEqual({ messageId: U2, point: { at: 'a1' } })
      expect(answer).toMatchObject({ ok: true, restored: { text: 'check December\n\nand November' } })
    }
  })

  it('are one point in the list', async () => {
    const fake = setup({ events, merged: [A, U2], preview: async () => NONE })
    expect((await listRewindPoints(fake.deps, null)).points.map((point) => [point.id, point.text])).toEqual([[U2, 'check December\n\nand November'], [U1, 'first']])
  })
})

describe('taking back a message the agent has not started on', () => {
  const sent = [mine(U1, 'first'), reply('a1'), mine(U2, 'check December too')]

  it('withdraws it while the agent CLI still holds it: no stop, no restart', async () => {
    const fake = setup({ events: sent, running: true, waiting: [U2], taken: [U1] })
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false, onlyUnanswered: true })
    expect(fake.steps).toEqual([`withdraw ${U2}`, `withdrawn ${U2}`])
    expect(answer).toMatchObject({ ok: true, restored: { text: 'check December too' } })
  })

  it('gives it back without a restart when the stop came before the agent CLI wrote it down', async () => {
    const fake = setup({ events: sent, running: true, taken: [U1], point: null })
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false, onlyUnanswered: true })
    expect(fake.steps).toEqual(['interrupt', `point ${U2}`, `withdrawn ${U2}`])
    expect(answer).toMatchObject({ ok: true, restored: { text: 'check December too' } })
  })

  it('is only stopped, and says so, when the agent took it but its conversation can\'t be found', async () => {
    const fake = setup({ events: sent, running: true, point: null })
    const answer = await rewindSession(fake.deps, { messageId: U2, conversation: true, code: false, onlyUnanswered: true })
    expect(fake.steps).toEqual(['interrupt', `point ${U2}`])
    expect(answer).toMatchObject({ ok: false, reason: 'stopped', retryable: false, message: 'The agent was stopped, but this message can\'t be taken back: it stays in the chat.' })
  })
})

describe('the points to rewind to', () => {
  it('are the user\'s messages newest first, with when they were sent and what the files\' restore would change', async () => {
    const fake = setup({ preview: async (id) => (id === U2 ? CHANGES : NONE) })
    expect(await listRewindPoints(fake.deps, null)).toEqual({
      points: [
        { id: U2, text: 'second', time: '2026-12-07T08:21:00.000Z', code: CHANGES },
        { id: U1, text: 'first', time: null, code: NONE },
      ],
      more: false,
    })
  })

  it('come in pages, the next after the last one shown', async () => {
    const many = Array.from({ length: POINTS_PAGE + 5 }, (_, n) => mine(`m${n}`, `message ${n}`))
    const fake = setup({ events: many, preview: async () => NONE })
    const first = await listRewindPoints(fake.deps, null)
    expect(first.points).toHaveLength(POINTS_PAGE)
    expect(first.more).toBe(true)
    const next = await listRewindPoints(fake.deps, first.points.at(-1)!.id)
    expect(next.points.map((point) => point.id)).toEqual(['m4', 'm3', 'm2', 'm1', 'm0'])
    expect(next.more).toBe(false)
  })

  it('show a file restore that cannot be read as unavailable', async () => {
    const fake = setup({ preview: async () => { throw new Error('not running') } })
    expect((await listRewindPoints(fake.deps, null)).points[0].code).toEqual(UNAVAILABLE)
  })

  it('look at the files only while a process runs the session: listing them wakes nothing', async () => {
    const fake = setup({ asleep: true })
    const listed = await listRewindPoints(fake.deps, null)
    expect(listed.points.map((point) => point.code)).toEqual([null, null])
    expect(fake.steps).toEqual([])
  })

  it('look at the files of the one picked, as the user asked, but not while a rewind runs', async () => {
    const fake = setup({ asleep: true })
    expect(await previewRewindPoint(fake.deps, U2)).toEqual({ id: U2, text: 'second', time: '2026-12-07T08:21:00.000Z', code: CHANGES })
    // Looking holds nothing up: a message or a rewind meanwhile is not refused for it.
    expect(fake.steps).toEqual([`preview ${U2}`])
    expect(fake.previewLocked).toEqual([false])
    expect((await previewRewindPoint(setup({ busy: true }).deps, U2))?.code).toBeNull()
    expect((await previewRewindPoint(setup({ preview: async () => { throw new Error('the terminal holds it') } }).deps, U2))?.code).toBeNull()
    expect(await previewRewindPoint(setup({ supported: false }).deps, U2)).toBeNull()
    expect(await previewRewindPoint(setup().deps, 'gone')).toBeNull()
  })

  it('are none for a runtime that cannot rewind', async () => {
    expect(await listRewindPoints(setup({ supported: false }).deps, null)).toEqual({ points: [], more: false })
  })
})

describe('taking back a queued message', () => {
  it('gives it back into the box when the agent had not taken it', async () => {
    const fake = setup()
    expect(await withdrawMessage(fake.deps, U2)).toMatchObject({ ok: true, restored: { text: 'second', images: 1 } })
    expect(fake.steps).toEqual([`withdraw ${U2}`, `withdrawn ${U2}`])
  })

  it('says so when the agent has taken it already', async () => {
    const fake = setup({ withdraw: async () => false })
    expect(await withdrawMessage(fake.deps, U2)).toMatchObject({ ok: false, reason: 'already_taken', retryable: false })
    expect(fake.steps).toEqual([`withdraw ${U2}`])
  })

  it('says it failed and what to do when the runtime fails at it, and logs why', async () => {
    const fake = setup({ withdraw: async () => { throw new Error('This Claude Code cannot take back a queued message yet.') } })
    expect(await withdrawMessage(fake.deps, U2)).toEqual({
      ok: false, reason: 'withdraw_failed', retryable: true,
      message: 'Couldn\'t take the message back. Try again; if it keeps failing, update Claude Code (Settings › About › Claude Code).',
    })
    expect(fake.logged).toEqual(['withdrawal failed: This Claude Code cannot take back a queued message yet.'])
  })

  it('refuses a message it does not know', async () => {
    expect(await withdrawMessage(setup().deps, 'gone')).toMatchObject({ ok: false, reason: 'unknown_message' })
  })
})
