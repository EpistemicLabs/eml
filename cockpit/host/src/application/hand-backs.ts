import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import {
  batchMessage, blocksStep, handBackId, headline, inOrder, isUnread, journalLine, LATER_MAX_MS, MAX_ATTEMPTS, planOf, REDELIVER_MS, ridingAlong, urgencyOf,
  type HandBack, type HandBackTrigger, type HandBackUrgency, type ParentFacts,
} from '../domain/hand-back.js'
import type { DeliveryOutcome } from '../domain/session-delivery.js'
import { childrenOf, parentOf, type TaskRelations } from '../domain/task-relations.js'
import { waitsOf } from '../domain/task-waits.js'
import type { EndTurn } from '../domain/turn-end.js'
import type { HandBackStore } from '../hand-back-store.js'
import { closedAtOf, type TakesOver } from './steps-done.js'

/**
 * Hand-backs (domain/hand-back.ts): what a step's turn or its close gives its main task.
 *
 *   recorded   from the step's end_turn (the router calls turnEnded; a failure leaves the turn unrouted, so it is tried
 *              again), and from its close, whoever closed it and wherever: found in the brain on the runner's tick
 *   journaled  one line on the main task, written with the row and tried again until it is there
 *   delivered  to the main task's newest open session, a helper's too, by its urgency and whether the owner is in the chat
 *
 * In a shared space a row is delivered only where the main task's owner works. A close is recorded there too; a step's
 * for_parent for another member's main task stays the journal line.
 *
 * A main task that has neither an open session here nor a delegate gets no session started: its rows stay unread, its
 * journal and its Steps show them, and the owner is asked as before (application/steps-done.ts). Which agent would start
 * there is not decided yet (decision steps-start-a-session-on-the-main-task).
 */

type Brain = Pick<EmlApi, 'get' | 'post'>

interface Task extends TaskRelations {
  status: string
  title?: string | null
  scope?: string
  updated_at?: string
  entries?: Array<{ kind?: string; at?: string; text?: string | null }>
  properties?: { display_title?: string; outcome?: string; assignee_ids?: string[]; delegate?: string; waits?: unknown; waiting_on?: unknown }
}

/** One card in the chat. */
export interface HandBackCard {
  id: string
  stepId: string
  stepName: string
  trigger: HandBackTrigger
  urgency: HandBackUrgency
  text: string
  more: number
  createdAt: string
  /** The step waits on the answer: no Dismiss. */
  blocks: boolean
}

export type HandBackAction = 'bring_in' | 'later' | 'dismiss'
export const HAND_BACK_ACTIONS: readonly HandBackAction[] = ['bring_in', 'later', 'dismiss']

export interface HandBacksDeps {
  store: HandBackStore
  /** This cockpit's member. */
  me: string
  space(spaceId: string): BrainSpace | undefined
  brain(space: BrainSpace): Brain | null
  /** The newest open session on a task, a helper's too (domain/own-session.ts newestSessionOf). */
  sessionOn(taskId: string): string | null
  /** The task a session works on, and its space's id. */
  taskOf(sessionId: string): { taskId: string; spaceId: string } | null
  /** It can be handed a message where it runs (application/deliver-message.ts). */
  reachable(sessionId: string): boolean
  /** It is in a turn, or waits on a card in one. */
  running(sessionId: string): boolean
  /** A request is starting on the task, or a hand-over of it can still be undone: nothing starts beside it. */
  starting(taskId: string): boolean
  /** How a step's session is addressed; null when it cannot be messaged. */
  addressOf(sessionId: string): string | null
  deliver(sessionId: string, text: string): Promise<DeliveryOutcome>
  /** Start a session on the main task with this prompt: its id, or why not. */
  start(space: BrainSpace, task: { id: string; title: string; scope: string }, prompt: string): { sessionId: string } | { problem: string }
  /** The chat of this session shows these cards now. Says whether a client has it open. */
  show(sessionId: string, cards: HandBackCard[]): boolean
  log(line: string): void
  now(): number
}

const OPEN = new Set(['planned', 'active'])
const nameOf = (t: Task) => t.properties?.display_title ?? t.title ?? t.id
const CLOSED_PAGE = 200

export interface HandBacks {
  /** A step's turn ended: its for_parent, or what failed, is recorded. Throws when the brain does not answer. */
  turnEnded(space: BrainSpace, brain: Brain, sessionId: string, call: EndTurn, saidAt: string | null): Promise<void>
  /** Finds the steps of this member's main tasks that closed, and tries again what is not journaled. */
  check(space: BrainSpace, brain: Brain): Promise<void>
  /** A question of a step of this main task has someone to answer it: an open session here, or a delegate that is started. */
  answers(space: BrainSpace, parentId: string): Promise<boolean>
  /** The main task's agent checks the goal after its last step closed, so the owner is not asked (application/steps-done.ts). */
  takesOver(parentId: string, closedAt: string, delegate: string | undefined): TakesOver
  /** Delivers what is due. Never throws. */
  tick(): Promise<void>
  /** A session's turn ended: what it was given is done with, and what Later put off is due again. */
  sessionTurnEnded(sessionId: string): void
  /** The owner wrote in this session. */
  userWrote(sessionId: string): void
  /** What a client of the chat says: a draft in its box, and when it last had input. Null: the client is gone. */
  presence(sessionId: string, client: object, seen: { draft: boolean; input: boolean } | null): void
  /** Goes with the prompt the session is given now, unseen in the chat; null for nothing. */
  rideAlong(sessionId: string): string | null
  /** What a session reads at its start; the rows it lists count as delivered to it. */
  forContext(sessionId: string, taskId: string): HandBack[]
  cards(sessionId: string): HandBackCard[]
  act(sessionId: string, action: HandBackAction, ids: readonly string[]): Promise<void>
}

export function createHandBacks(deps: HandBacksDeps): HandBacks {
  const { store } = deps
  const iso = () => new Date(deps.now()).toISOString()
  const clients = new Map<string, Map<object, { draft: boolean; inputAt: number | null }>>()
  const messageAt = new Map<string, number>()
  /** The cards a session's chat was last sent, so only a change is sent. */
  const sent = new Map<string, string>()
  /** Main tasks whose steps could not be read, since when: they are not asked about until it is known. */
  const unread = new Map<string, number>()
  /** What was said of a batch that could not go out, so a lasting reason is logged once. */
  const said = new Map<string, string>()
  const once = (key: string, line: string) => { if (said.get(key) !== line) { said.set(key, line); deps.log(line) } }
  let ticking = false

  const get = (brain: Brain, id: string) => brain.get(`/engram/${encodeURIComponent(id)}`, { with_relations: 'true' }) as Promise<Task>
  const mine = (space: BrainSpace, task: Task) => space.shared === false || space.main || task.properties?.assignee_ids?.[0] === deps.me
  const unreadOf = (parentId: string) => store.rows().filter((r) => r.parentId === parentId && isUnread(r))
  const putOff = (r: HandBack) => r.laterSince !== null && deps.now() - Date.parse(r.laterSince) < LATER_MAX_MS
  const replyTo = (row: HandBack) => (row.stepSessionId ? deps.addressOf(row.stepSessionId) : null)
  const ids = (rows: readonly HandBack[]) => rows.map((r) => r.id)

  const push = (parentId: string) => {
    const sessionId = deps.sessionOn(parentId)
    if (!sessionId) return
    const cards = cardsOf(sessionId, parentId)
    const key = JSON.stringify(cards)
    if ((sent.get(sessionId) ?? '[]') === key) return
    if (!deps.show(sessionId, cards)) return
    sent.set(sessionId, key)
    store.update(cards.map((c) => c.id), (r) => (r.state === 'pending' ? { state: 'shown' } : {}))
  }

  function cardsOf(sessionId: string, taskId: string): HandBackCard[] {
    if (deps.sessionOn(taskId) !== sessionId) return []
    return inOrder(unreadOf(taskId).filter((r) => !putOff(r))).map((r) => ({
      id: r.id, stepId: r.stepId, stepName: r.stepName, trigger: r.trigger, urgency: r.urgency, text: headline(r),
      more: Math.max(0, r.items.length - 1), createdAt: r.createdAt, blocks: blocksStep(r),
    }))
  }

  /** The line in the main task's journal. A write that landed before is recognised by the row's id. */
  const journal = async (brain: Brain, row: HandBack, parent: Task) => {
    const there = (parent.entries ?? []).some((e) => (e.text ?? '').includes(`[hand-back ${row.id}]`))
    if (!there) await brain.post(`/task/${row.parentId}/track`, { text: journalLine(row) })
    store.update([row.id], { journaledAt: iso() })
  }

  const record = async (space: BrainSpace, brain: Brain, step: Task, parent: Task, what: {
    key: string; trigger: HandBackTrigger; result: string; items?: HandBack['items']; sessionId: string | null; lastStep?: boolean; dropped?: boolean
  }) => {
    const items = what.items ?? []
    const row: HandBack = {
      id: handBackId(step.id, what.key), spaceId: space.id, parentId: parent.id, stepId: step.id, stepName: nameOf(step), stepSessionId: what.sessionId,
      trigger: what.trigger, urgency: urgencyOf({ trigger: what.trigger, items, lastStep: what.lastStep, dropped: what.dropped }), result: what.result, items,
      lastStep: what.lastStep ?? false, createdAt: iso(), journaledAt: null,
      state: OPEN.has(parent.status) && mine(space, parent) ? 'pending' : 'orphaned',
      heldSince: null, laterSince: null, deliveredAt: null, deliveredTo: null, attempts: 0,
    }
    const fresh = store.add(row, deps.now())
    const kept = store.get(row.id)!
    if (fresh) deps.log(`[hand-back] ${row.id} from step ${step.id.slice(0, 8)} to ${parent.id.slice(0, 8)}: ${row.trigger}, ${row.urgency}${row.state === 'orphaned' ? ', journal only' : ''}`)
    if (!kept.journaledAt) {
      // The row is kept: a line that cannot be written now is written on a later tick.
      await journal(brain, kept, parent).catch((err: Error) => deps.log(`[hand-back] ${row.id} not journaled, tried again: ${err.message}`))
    }
    push(parent.id)
  }

  const turnEnded: HandBacks['turnEnded'] = async (space, brain, sessionId, call, saidAt) => {
    if (!call.for_parent?.length && !call.failed) return
    const on = deps.taskOf(sessionId)
    if (!on) return
    const step = await get(brain, on.taskId)
    const parentId = parentOf(step)
    if (!parentId) return
    const parent = await get(brain, parentId)
    await record(space, brain, step, parent, {
      key: `${sessionId}:${saidAt ?? iso()}:${JSON.stringify([call.for_parent ?? [], call.failed ?? null])}`,
      trigger: call.failed ? 'failed' : 'update', result: call.failed ?? call.result, items: call.for_parent, sessionId,
    })
  }

  /** The closes of one main task's steps since this cockpit records them. */
  const closesOf = async (space: BrainSpace, brain: Brain, parentId: string) => {
    const parent = await get(brain, parentId)
    if (!OPEN.has(parent.status) || !mine(space, parent)) return
    const steps: Task[] = []
    for (const id of childrenOf(parent)) {
      const step = await get(brain, id).catch((err: unknown) => {
        if ((err as { status?: number })?.status === 404) return null
        throw err
      })
      if (step) steps.push(step)
    }
    const allClosed = steps.every((s) => !OPEN.has(s.status)) && steps.some((s) => s.status === 'resolved')
    const closed = steps.filter((s) => s.status === 'resolved' || s.status === 'invalidated').map((step) => ({ step, at: closedAtOf(step) }))
    const newest = closed.reduce((max, c) => (c.at > max ? c.at : max), '')
    for (const { step, at } of closed) {
      if (at < store.since) continue
      const key = `closed:${at}`
      const known = store.get(handBackId(step.id, key))
      if (known?.journaledAt) continue
      const dropped = step.status === 'invalidated'
      const outcome = step.properties?.outcome ?? nameOf(step)
      await record(space, brain, step, parent, {
        key, trigger: 'closed', result: dropped ? `Dropped: ${outcome}` : outcome, sessionId: null, lastStep: allClosed && at === newest, dropped,
      })
    }
  }

  const check: HandBacks['check'] = async (space, brain) => {
    // Every space: a main task that closed since, and a line that could not be written.
    for (const row of store.rows().filter((r) => r.spaceId === space.id && (isUnread(r) || !r.journaledAt))) {
      try {
        const parent = await get(brain, row.parentId)
        if (!row.journaledAt) await journal(brain, row, parent)
        if (isUnread(row) && !OPEN.has(parent.status)) {
          store.update([row.id], { state: 'orphaned' })
          push(row.parentId)
        }
      } catch (err) { once(`row ${row.id}`, `[hand-back] ${row.id} not checked: ${(err as Error).message}`) }
    }
    const parents = new Set<string>()
    for (const status of ['resolved', 'invalidated']) {
      for (let offset = 0; ; offset += CLOSED_PAGE) {
        const query = { type: 'task', status, with_parent: 'true', order_by: 'updated_at', limit: String(CLOSED_PAGE), offset: String(offset) }
        const page = (await brain.get('/list', query) as { engrams?: Array<{ id: string; parent_id?: string | null; updated_at?: string }> }).engrams ?? []
        for (const t of page) if (t.parent_id && (t.updated_at ?? '') >= store.since && !seenClose(t)) parents.add(t.parent_id)
        if (page.length < CLOSED_PAGE || (page.at(-1)?.updated_at ?? '') < store.since) break
      }
    }
    for (const parentId of parents) {
      try {
        await closesOf(space, brain, parentId)
        unread.delete(parentId)
      } catch (err) {
        if (!unread.has(parentId)) unread.set(parentId, deps.now())
        once(`parent ${parentId}`, `[hand-back] steps of ${parentId.slice(0, 8)} not read, tried again: ${(err as Error).message}`)
      }
    }
    for (const [id, at] of looked) if (!unread.has(at.parentId)) settled.set(id, at.updatedAt)
    looked.clear()
  }

  /** Closed steps already looked at, by their last change: a tick does not read their main task again. */
  const settled = new Map<string, string>()
  const looked = new Map<string, { parentId: string; updatedAt: string }>()
  function seenClose(t: { id: string; parent_id?: string | null; updated_at?: string }): boolean {
    if (settled.get(t.id) === (t.updated_at ?? '')) return true
    looked.set(t.id, { parentId: t.parent_id!, updatedAt: t.updated_at ?? '' })
    return false
  }

  const factsOf = (sessionId: string | null): ParentFacts => {
    if (!sessionId) return { session: null }
    const open = [...(clients.get(sessionId)?.values() ?? [])]
    const inputAt = open.reduce<number | null>((max, c) => (c.inputAt !== null && (max === null || c.inputAt > max) ? c.inputAt : max), null)
    return { session: { running: deps.running(sessionId), draft: open.some((c) => c.draft), inputAt, messageAt: messageAt.get(sessionId) ?? null } }
  }

  const given = (rows: readonly HandBack[], sessionId: string) => {
    store.update(ids(rows), (r) => ({ state: 'delivered', deliveredAt: iso(), deliveredTo: sessionId, attempts: r.attempts + 1, heldSince: null, laterSince: null }))
  }
  /** As they were: nothing was delivered. */
  const backOut = (rows: readonly HandBack[]) => {
    for (const row of rows) store.update([row.id], row)
  }

  /** Hands a session the rows. They count as delivered before the send, so the prompt it starts does not carry them along too. */
  const send = async (sessionId: string, rows: readonly HandBack[], how: string): Promise<boolean> => {
    const space = deps.space(rows[0].spaceId)
    const brain = space ? deps.brain(space) : null
    if (!brain) return false
    const parent = await get(brain, rows[0].parentId)
    if (!OPEN.has(parent.status)) {
      store.update(ids(rows), { state: 'orphaned' })
      return false
    }
    // Read above, which takes a moment: what went along with a message meanwhile is not sent again.
    const now = rows.map((r) => store.get(r.id)!).filter((r) => r && isUnread(r))
    if (now.length === 0) return false
    const openAsk = waitsOf(parent.properties).find((w) => (w.session_id ?? w.id) === sessionId && w.kind !== 'outside')?.why ?? null
    given(now, sessionId)
    const outcome = await deps.deliver(sessionId, batchMessage({ rows: now, replyTo, openAsk })).catch((err: Error) => {
      once(`send ${rows[0].parentId}`, `[hand-back] to ${sessionId.slice(0, 8)} failed: ${err.message}`)
      return 'refused' as const
    })
    const arrived = outcome === 'delivered' || outcome === 'resumed'
    if (arrived) {
      for (const r of now) deps.log(`[hand-back] ${r.id} ${how} in ${sessionId.slice(0, 8)} after ${Math.round((deps.now() - Date.parse(r.createdAt)) / 1000)} s (${r.urgency})`)
    } else {
      backOut(now)
      once(`send ${rows[0].parentId}`, `[hand-back] session ${sessionId.slice(0, 8)} does not take it now (${outcome})`)
    }
    return arrived
  }

  /** Nobody has the main task open: its delegate's session is started with the batch. Without a delegate nothing starts. */
  const start = async (rows: readonly HandBack[]) => {
    const { parentId, spaceId } = rows[0]
    const space = deps.space(spaceId)
    const brain = space ? deps.brain(space) : null
    if (!space || !brain || deps.starting(parentId)) return
    const parent = await get(brain, parentId)
    if (!OPEN.has(parent.status)) {
      store.update(ids(rows), { state: 'orphaned' })
      return
    }
    if (parent.status !== 'active' || !parent.properties?.delegate || deps.sessionOn(parentId) || deps.starting(parentId)) return
    const started = deps.start(space, { id: parentId, title: nameOf(parent), scope: parent.scope ?? '' }, batchMessage({ rows, replyTo }))
    if ('problem' in started) {
      once(`start ${parentId}`, `[hand-back] no session started on ${parentId.slice(0, 8)}: ${started.problem}`)
      return
    }
    given(rows, started.sessionId)
    deps.log(`[hand-back] started ${started.sessionId.slice(0, 8)} on ${parentId.slice(0, 8)} with ${rows.length} hand-back(s)`)
  }

  /** What was delivered to a session that ended no turn since goes to the next one, MAX_ATTEMPTS times. */
  const redeliver = () => {
    for (const row of store.rows()) {
      if (row.state !== 'delivered' || !row.deliveredAt || deps.now() - Date.parse(row.deliveredAt) < REDELIVER_MS) continue
      if (row.deliveredTo && deps.running(row.deliveredTo)) continue
      const again = row.attempts < MAX_ATTEMPTS
      store.update([row.id], again ? { state: 'pending', deliveredTo: null } : { state: 'orphaned' })
      deps.log(`[hand-back] ${row.id} ${again ? 'delivered, but no turn ended: again' : 'given up, its line stays in the journal'}`)
    }
  }

  const drain = async () => {
    redeliver()
    for (const parentId of new Set(store.rows().filter(isUnread).map((r) => r.parentId))) {
      try {
        push(parentId)
        const rows = unreadOf(parentId)
        const sessionId = deps.sessionOn(parentId)
        // One in the terminal fallback cannot be handed a message, and nothing starts beside it.
        if (sessionId && !deps.reachable(sessionId)) continue
        const plan = planOf(rows, factsOf(sessionId), store.settings(), deps.now())
        if (plan.kind === 'card' && plan.hold) store.update(ids(rows.filter((r) => !putOff(r) && !r.heldSince)), { heldSince: iso() })
        if (plan.kind === 'send') await send(sessionId!, rows.filter((r) => !putOff(r)), plan.limit ? 'delivered at the limit' : 'delivered')
        if (plan.kind === 'start') await start(rows)
        push(parentId)
      } catch (err) { once(`drain ${parentId}`, `[hand-back] for ${parentId.slice(0, 8)} failed: ${(err as Error).message}`) }
    }
  }

  return {
    turnEnded,
    check,

    async answers(space, parentId) {
      const brain = deps.brain(space)
      if (!brain) return false
      const parent = await get(brain, parentId)
      if (!OPEN.has(parent.status) || !mine(space, parent)) return false
      const sessionId = deps.sessionOn(parentId)
      if (sessionId) return deps.reachable(sessionId)
      return parent.status === 'active' && Boolean(parent.properties?.delegate)
    },

    takesOver(parentId, closedAt, delegate) {
      const failedAt = unread.get(parentId)
      if (failedAt !== undefined && deps.now() - failedAt < REDELIVER_MS) return 'for_now'
      const row = store.rows().find((r) => r.parentId === parentId && r.lastStep && r.id === handBackId(r.stepId, `closed:${closedAt}`))
      if (!row) return 'no'
      if (row.state === 'acked') return 'yes'
      if (row.state === 'delivered') return 'for_now'
      if (!isUnread(row)) return 'no'
      const sessionId = deps.sessionOn(parentId)
      // Not delivered for half an hour with nobody in the chat: the owner is asked after all.
      const coming = (sessionId ? deps.reachable(sessionId) : Boolean(delegate)) && (row.heldSince !== null || deps.now() - Date.parse(row.createdAt) < REDELIVER_MS)
      return coming ? 'for_now' : 'no'
    },

    async tick() {
      if (ticking) return
      ticking = true
      try { await drain() } catch (err) { once('tick', `[hand-back] tick failed: ${(err as Error).message}`) } finally { ticking = false }
    },

    sessionTurnEnded(sessionId) {
      const rows = store.rows().filter((r) => r.state === 'delivered' && r.deliveredTo === sessionId)
      store.update(ids(rows), { state: 'acked' })
      const on = deps.taskOf(sessionId)
      if (!on) return
      store.update(ids(unreadOf(on.taskId).filter((r) => r.laterSince)), { laterSince: null, heldSince: null })
      push(on.taskId)
    },

    userWrote(sessionId) { messageAt.set(sessionId, deps.now()) },

    presence(sessionId, client, seen) {
      const known = clients.get(sessionId) ?? new Map<object, { draft: boolean; inputAt: number | null }>()
      if (seen === null) known.delete(client)
      else known.set(client, { draft: seen.draft, inputAt: seen.input ? deps.now() : known.get(client)?.inputAt ?? null })
      if (known.size > 0) clients.set(sessionId, known)
      else clients.delete(sessionId)
    },

    rideAlong(sessionId) {
      const on = deps.taskOf(sessionId)
      if (!on || deps.sessionOn(on.taskId) !== sessionId) return null
      const rows = unreadOf(on.taskId).filter((r) => !putOff(r))
      if (rows.length === 0) return null
      const text = ridingAlong({ rows, replyTo })
      given(rows, sessionId)
      for (const r of rows) deps.log(`[hand-back] ${r.id} went with a message in ${sessionId.slice(0, 8)} (${r.urgency})`)
      push(on.taskId)
      return text
    },

    forContext(sessionId, taskId) {
      if (deps.sessionOn(taskId) !== sessionId) return []
      const rows = inOrder(unreadOf(taskId))
      given(rows, sessionId)
      push(taskId)
      return rows
    },

    cards(sessionId) {
      const on = deps.taskOf(sessionId)
      if (!on) return []
      const cards = cardsOf(sessionId, on.taskId)
      sent.set(sessionId, JSON.stringify(cards))
      store.update(cards.map((c) => c.id), (r) => (r.state === 'pending' ? { state: 'shown' } : {}))
      return cards
    },

    async act(sessionId, action, wanted) {
      const on = deps.taskOf(sessionId)
      if (!on || deps.sessionOn(on.taskId) !== sessionId) return
      const rows = unreadOf(on.taskId).filter((r) => wanted.includes(r.id))
      if (rows.length === 0) return
      if (action === 'bring_in') await send(sessionId, rows, 'brought in')
      else {
        const meant = action === 'dismiss' ? rows.filter((r) => !blocksStep(r)) : rows
        store.update(ids(meant), action === 'dismiss' ? { state: 'acked' } : { laterSince: iso(), heldSince: null })
        for (const r of meant) deps.log(`[hand-back] ${r.id} ${action === 'dismiss' ? 'dismissed' : 'put off'} in ${sessionId.slice(0, 8)} (${r.urgency})`)
      }
      push(on.taskId)
    },
  }
}
