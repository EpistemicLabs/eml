import { randomUUID } from 'node:crypto'
import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import {
  batchMessage, blocksStep, CLOSE_WINDOW_MS, handBackId, headline, inOrder, isPutOff, isUnread, journalEntry, MAX_ATTEMPTS, planOf, REDELIVER_MS, ridingAlong, urgencyOf,
  type HandBack, type HandBackTrigger, type HandBackUrgency, type ParentFacts,
} from '../domain/hand-back.js'
import type { DeliveryOutcome } from '../domain/session-delivery.js'
import { childrenOf, parentOf, type TaskRelations } from '../domain/task-relations.js'
import { waitsBody, waitsOf } from '../domain/task-waits.js'
import { MAIN_TASK, type EndTurn } from '../domain/turn-end.js'
import type { HandBackStore } from '../hand-back-store.js'
import { answeredSince, closedAtOf, type TakesOver } from './steps-done.js'
import { trackWaits } from './task-waits.js'

/**
 * Hand-backs (domain/hand-back.ts): what a step's turn or its close gives its main task.
 *
 *   recorded   from the step's end_turn (the router calls turnEnded; a failure leaves the turn unrouted, so it is tried
 *              again), and from its close, whoever closed it and wherever: found in the brain on the runner's tick
 *   journaled  one entry on the main task, written with the row and tried again until it is there
 *   delivered  to the main task's newest open session, a helper's too, by its urgency and whether the owner is in the chat
 *
 * In a shared space a row is delivered only where the main task's owner works. A close is recorded there too; a step's
 * for_parent for another member's main task stays the journal entry.
 *
 * A main task that has neither an open session here nor a delegate gets a session of the space's agent started once its
 * last step closed. It only checks the goal, adds one step or asks the owner, and does not become the delegate (goalOnly).
 * What its steps handed back before waits for it; its journal and its Steps show it meanwhile.
 *
 * A step's question that nobody can answer any more becomes its owner's (settleQuestions): a step never waits on a main
 * task without anyone there.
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
  /** The task a session works on. */
  taskOf(sessionId: string): string | null
  /** Whether a session is there (open), only asked for yet (pending), or neither. */
  sessionState(sessionId: string): 'open' | 'pending' | 'gone'
  /** The session was there once, put away or not. */
  existed(sessionId: string): boolean
  /** It can be handed a message where it runs (application/deliver-message.ts). */
  reachable(sessionId: string): boolean
  /** It is in a turn, waits on a card in one, or its last turn is not over for the host yet (cut off, not routed). */
  running(sessionId: string): boolean
  /** A request is starting on the task, or a hand-over of it can still be undone: nothing starts beside it. */
  starting(taskId: string): boolean
  /** How a step's session is addressed; null when it cannot be messaged. */
  addressOf(sessionId: string): string | null
  /** Hand the session a message that answers nothing it asked: its open question stays. `byUser`: they pressed for it, so it waits for no place. */
  deliver(sessionId: string, text: string, byUser: boolean): Promise<DeliveryOutcome>
  /** A run of the task's own schedule is coming: it looks at the goal. */
  runComing(task: { id: string; properties?: object }): boolean
  /** Take back a start that has not come about yet. */
  cancel(sessionId: string): void
  /** Start this session on the main task with the prompt; why not, or null. */
  start(space: BrainSpace, task: { id: string; title: string; scope: string }, sessionId: string, prompt: string): string | null
  /** The chat of this session shows these cards now. Says whether a client has it open. */
  show(sessionId: string, cards: HandBackCard[]): boolean
  log(line: string): void
  now(): number
}

const OPEN = new Set(['planned', 'active'])
const isGone = (err: unknown) => (err as { status?: number })?.status === 404
const nameOf = (t: Task) => t.properties?.display_title ?? t.title ?? t.id
const CLOSED_PAGE = 200
/** What could not go out is tried again after this, sooner when something changed: a tick never hammers the brain. */
const RETRY_MS = 60_000
/** A blocking question nobody took for this long is its owner's after all. */
const QUESTION_MS = 30 * 60_000

/** A session that has a hand-back and ends no turn counts as having it this long. */
const HANDS_MS = 2 * 60 * 60_000

/** What came of handing a session rows: whether trying again can help is the caller's to tell the owner. */
type Sent = 'sent' | 'not_now' | 'closed' | 'unreachable'

/** Pressing Bring it in did not work: the words the chat shows. */
const NOT_SENT: Record<Exclude<Sent, 'sent'>, string> = {
  not_now: 'The session cannot take the update now. Try again in a moment.',
  closed: 'This task is closed or someone else\'s now. The update stays in its journal.',
  unreachable: 'This session cannot be handed an update. It stays in the task\'s journal and goes with your next message.',
}

export interface HandBacks {
  /** A step's turn ended: its for_parent, or what failed, is recorded. Throws when the brain does not answer. */
  turnEnded(space: BrainSpace, brain: Brain, sessionId: string, call: EndTurn, saidAt: string | null): Promise<void>
  /** Finds the steps of this member's main tasks that closed, and tries again what is not journaled. */
  check(space: BrainSpace, brain: Brain): Promise<void>
  /** A question of a step of this main task has someone to answer it: an open session here, or a delegate that is started. */
  answers(space: BrainSpace, parentId: string): Promise<boolean>
  /** The main task's agent checks the goal after its last step closed, so the owner is not asked (application/steps-done.ts). */
  takesOver(spaceId: string, parentId: string, closedAt: string, delegate: string | undefined): TakesOver
  /** Delivers what is due. Never throws. */
  tick(): Promise<void>
  /**
   * A session's turn ended. A success: what it was given is done with. The owner stopped it: so it is, and nobody
   * works on it. An error: it is delivered again. What Later put off is due again after each.
   */
  sessionTurnEnded(sessionId: string, how: 'success' | 'interrupted' | 'error'): void
  /** The owner wrote in this session. */
  userWrote(sessionId: string): void
  /** What a client of the chat says: a draft in its box, and when it last had input. Null: the client is gone. */
  presence(sessionId: string, client: object, seen: { draft: boolean; input: boolean } | null): void
  /** Goes with the prompt the session is given now, unseen in the chat; null for nothing. */
  rideAlong(sessionId: string): string | null
  /** What a session's start context lists. Reading it is no turn, so nothing counts as delivered: the prompt brings the rows. */
  forContext(sessionId: string, taskId: string): HandBack[]
  cards(sessionId: string): HandBackCard[]
  /** Rejects with what the chat shows when an update could not be brought in. */
  act(sessionId: string, action: HandBackAction, ids: readonly string[]): Promise<void>
}

export function createHandBacks(deps: HandBacksDeps): HandBacks {
  const { store } = deps
  const iso = () => new Date(deps.now()).toISOString()
  const startedAt = deps.now()
  /** Per session, its clients. One that went keeps what it said for a while: a reload is not the owner leaving. */
  const clients = new Map<string, Map<object, { draft: boolean; inputAt: number | null; goneAt: number | null }>>()
  const messageAt = new Map<string, number>()
  /** The cards a session's chat was last sent, so only a change is sent. */
  const sent = new Map<string, { parentId: string; cards: string }>()
  /** Rows whose journal line is being written. */
  const writing = new Set<string>()
  /** When each space's closes were last read whole. */
  const checkedAt = new Map<string, number>()
  /** A batch that could not go out, and what it was: tried again later, or at once when it is another one. */
  const resting = new Map<string, { key: string; until: number }>()
  /** Main tasks whose steps could not be read, since when: they are not asked about until it is known. */
  const unread = new Map<string, number>()
  /** What was said of a batch that could not go out, so a lasting reason is logged once. */
  const said = new Map<string, string>()
  const once = (key: string, line: string) => { if (said.get(key) !== line) { said.set(key, line); deps.log(line) } }
  let ticking = false

  const get = (brain: Brain, id: string) => brain.get(`/engram/${encodeURIComponent(id)}`, { with_relations: 'true' }) as Promise<Task>
  const mine = (space: BrainSpace, task: Task) => space.shared === false || space.main || task.properties?.assignee_ids?.[0] === deps.me
  const deliverable = (space: BrainSpace, parent: Task) => OPEN.has(parent.status) && mine(space, parent)
  const unreadOf = (parentId: string) => store.rows().filter((r) => r.parentId === parentId && isUnread(r))
  const putOff = (r: HandBack) => isPutOff(r, deps.now())
  const replyTo = (row: HandBack) => (row.stepSessionId ? deps.addressOf(row.stepSessionId) : null)
  const ids = (rows: readonly HandBack[]) => rows.map((r) => r.id)

  const markShown = (cards: readonly HandBackCard[]) => store.update(cards.filter((c) => store.get(c.id)?.state === 'pending').map((c) => c.id), { state: 'shown' })

  const push = (parentId: string) => {
    const sessionId = deps.sessionOn(parentId)
    // A chat that is no longer the main task's newest shows no cards any more.
    for (const [other, was] of sent) {
      if (was.parentId !== parentId || other === sessionId || was.cards === '[]') continue
      deps.show(other, [])
      sent.delete(other)
    }
    if (!sessionId) return
    const cards = cardsOf(sessionId, parentId)
    const key = JSON.stringify(cards)
    if ((sent.get(sessionId)?.cards ?? '[]') === key) return
    if (!deps.show(sessionId, cards)) return
    sent.set(sessionId, { parentId, cards: key })
    markShown(cards)
  }

  function cardsOf(sessionId: string, taskId: string): HandBackCard[] {
    if (deps.sessionOn(taskId) !== sessionId) return []
    return inOrder(unreadOf(taskId).filter((r) => !putOff(r))).map((r) => ({
      id: r.id, stepId: r.stepId, stepName: r.stepName, trigger: r.trigger, urgency: r.urgency, text: headline(r),
      more: Math.max(0, r.items.length - 1), createdAt: r.createdAt, blocks: blocksStep(r),
    }))
  }

  /** The entry in the main task's journal. A write that landed before is recognised by the row's id. */
  const journal = async (brain: Brain, row: HandBack) => {
    if (writing.has(row.id)) return
    writing.add(row.id)
    try {
      const parent = await get(brain, row.parentId)
      if (!(parent.entries ?? []).some((e) => (e.text ?? '').includes(`[hand-back ${row.id}]`))) await brain.post(`/task/${row.parentId}/track`, { text: journalEntry(row) })
      store.update([row.id], { journaledAt: iso() })
    } finally { writing.delete(row.id) }
  }

  const record = async (space: BrainSpace, brain: Brain, step: Task, parent: Task, what: {
    key: string; trigger: HandBackTrigger; result: string; items?: HandBack['items']; sessionId: string | null; lastStep?: boolean; dropped?: boolean; answered?: boolean
  }) => {
    const items = what.items ?? []
    const row: HandBack = {
      id: handBackId(step.id, what.key), spaceId: space.id, parentId: parent.id, stepId: step.id, stepName: nameOf(step), stepSessionId: what.sessionId,
      trigger: what.trigger, urgency: urgencyOf({ trigger: what.trigger, items, lastStep: what.lastStep, dropped: what.dropped }), result: what.result, items,
      lastStep: what.lastStep ?? false, createdAt: iso(), journaledAt: null,
      state: !deliverable(space, parent) ? 'orphaned' : what.answered ? 'acked' : 'pending',
      heldSince: null, laterSince: null, deliveredAt: null, deliveredTo: null, attempts: 0,
    }
    const fresh = store.add(row, deps.now())
    const kept = store.get(row.id)!
    if (fresh) deps.log(`[hand-back] ${row.id} from step ${step.id.slice(0, 8)} to ${parent.id.slice(0, 8)}: ${row.trigger}, ${row.urgency}${row.state === 'orphaned' ? ', journal only' : ''}`)
    if (!kept.journaledAt) {
      // The row is kept: an entry that cannot be written now is written on a later tick.
      await journal(brain, kept).catch((err: Error) => deps.log(`[hand-back] ${row.id} not journaled, tried again: ${err.message}`))
    }
    push(parent.id)
  }

  const turnEnded: HandBacks['turnEnded'] = async (space, brain, sessionId, call, saidAt) => {
    if (!call.for_parent?.length && !call.failed) return
    const taskId = deps.taskOf(sessionId)
    if (!taskId) return
    const step = await get(brain, taskId)
    const parentId = parentOf(step)
    if (!parentId) return
    const parent = await get(brain, parentId).catch((err: unknown) => {
      // A main task that is not there gets nothing, however often it is tried.
      if (isGone(err)) return null
      throw err
    })
    if (!parent) return
    await record(space, brain, step, parent, {
      key: `${sessionId}:${saidAt ?? iso()}:${JSON.stringify([call.for_parent ?? [], call.failed ?? null])}`,
      trigger: call.failed ? 'failed' : 'update', result: call.failed ?? call.result, items: call.for_parent, sessionId,
    })
  }

  const windowStart = () => { const from = new Date(deps.now() - CLOSE_WINDOW_MS).toISOString(); return from > store.since ? from : store.since }
  /** Closed steps already looked at, by their last change: a tick does not read their main task again. */
  const settled = new Map<string, string>()

  /** The closes of one main task's steps since this cockpit records them. */
  const closesOf = async (space: BrainSpace, brain: Brain, parentId: string) => {
    const parent = await get(brain, parentId)
    if (!deliverable(space, parent)) return
    const steps: Task[] = []
    for (const id of childrenOf(parent)) {
      const step = await get(brain, id).catch((err: unknown) => {
        if (isGone(err)) return null
        throw err
      })
      if (step) steps.push(step)
    }
    const allClosed = steps.every((s) => !OPEN.has(s.status)) && steps.some((s) => s.status === 'resolved')
    const closed = steps.filter((s) => s.status === 'resolved' || s.status === 'invalidated').map((step) => ({ step, at: closedAtOf(step) }))
    const newest = closed.reduce((max, c) => (c.at > max ? c.at : max), '')
    for (const { step, at } of closed) {
      if (at < windowStart()) continue
      const key = `closed:${at}`
      const known = store.get(handBackId(step.id, key))
      if (known?.journaledAt) continue
      const dropped = step.status === 'invalidated'
      // Its agent, or someone else, asked the owner since: there is nothing to wake anyone for.
      const owner = parent.properties?.assignee_ids?.[0]
      const answered = owner !== undefined && answeredSince(parent, owner, at)
      const outcome = step.properties?.outcome ?? nameOf(step)
      await record(space, brain, step, parent, {
        key, trigger: 'closed', result: dropped ? `Dropped: ${outcome}` : outcome, sessionId: null, lastStep: allClosed && at === newest, dropped, answered,
      })
    }
  }

  /** A session took it and has not ended a turn since: believed for a while, whatever its state says. */
  const inHands = (row: HandBack) => row.state === 'delivered' && row.deliveredTo !== null && row.deliveredAt !== null
    && deps.sessionState(row.deliveredTo) === 'open' && deps.now() - Date.parse(row.deliveredAt) < HANDS_MS

  /** A step's question that nobody answers becomes its owner's, once. */
  const settleQuestion = async (space: BrainSpace, brain: Brain, row: HandBack) => {
    const late = deps.now() - Date.parse(row.createdAt) >= QUESTION_MS
    const given = row.state === 'orphaned' || row.dismissed
    if (!given && (inHands(row) || (!late && await answers(space, row.parentId)))) return
    // A newer question of the same session is the one its wait stands for.
    const newer = store.rows().some((r) => r.stepSessionId === row.stepSessionId && blocksStep(r) && r.id !== row.id && r.createdAt > row.createdAt)
    if (!newer) {
      await trackWaits(brain, row.stepId, (task) => {
        const waits = waitsOf(task.properties)
        const owner = (task.properties?.assignee_ids as string[] | undefined)?.[0] ?? deps.me
        const ours = (w: (typeof waits)[number]) => w.who === MAIN_TASK && (w.session_id ?? w.id) === row.stepSessionId
        return waits.some(ours) ? waitsBody(waits.map((w) => (ours(w) ? { ...w, who: owner, kind: 'question' as const } : w))) : null
      }).then(({ patch }) => { if (patch) deps.log(`[hand-back] ${row.id} nobody on the main task answers: the step's question goes to its owner`) }, (err: unknown) => {
        if (!isGone(err)) throw err
      })
    }
    store.update([row.id], { askedOwner: true })
  }

  const settleQuestions = async (space: BrainSpace, brain: Brain) => {
    for (const row of store.rows()) {
      if (row.spaceId !== space.id || row.askedOwner || (row.state === 'acked' && !row.dismissed) || !blocksStep(row) || !row.stepSessionId) continue
      await settleQuestion(space, brain, row).catch((err: Error) => once(`question ${row.id}`, `[hand-back] question ${row.id} not checked: ${err.message}`))
    }
  }

  const check: HandBacks['check'] = async (space, brain) => {
    const began = deps.now()
    // A main task that closed or changed hands since, and a line that could not be written.
    for (const row of store.rows().filter((r) => r.spaceId === space.id && (isUnread(r) || !r.journaledAt))) {
      try {
        if (!row.journaledAt) await journal(brain, row)
        if (isUnread(row) && !deliverable(space, await get(brain, row.parentId))) {
          store.update([row.id], { state: 'orphaned' })
          push(row.parentId)
        }
      } catch (err) { once(`row ${row.id}`, `[hand-back] ${row.id} not checked: ${(err as Error).message}`) }
    }
    await settleQuestions(space, brain)
    // Closed steps not looked at yet, by their last change.
    const looked = new Map<string, { parentId: string; updatedAt: string }>()
    const from = windowStart()
    for (const status of ['resolved', 'invalidated']) {
      for (let offset = 0; ; offset += CLOSED_PAGE) {
        const query = { type: 'task', status, with_parent: 'true', order_by: 'updated_at', limit: String(CLOSED_PAGE), offset: String(offset) }
        const page = (await brain.get('/list', query) as { engrams?: Array<{ id: string; parent_id?: string | null; updated_at?: string }> }).engrams ?? []
        for (const t of page) if (t.parent_id && (t.updated_at ?? '') >= from && settled.get(t.id) !== (t.updated_at ?? '')) looked.set(t.id, { parentId: t.parent_id, updatedAt: t.updated_at ?? '' })
        if (page.length < CLOSED_PAGE || (page.at(-1)?.updated_at ?? '') < from) break
      }
    }
    for (const parentId of new Set([...looked.values()].map((l) => l.parentId))) {
      try {
        await closesOf(space, brain, parentId)
        unread.delete(parentId)
      } catch (err) {
        if (!unread.has(parentId)) unread.set(parentId, deps.now())
        once(`parent ${parentId}`, `[hand-back] steps of ${parentId.slice(0, 8)} not read, tried again: ${(err as Error).message}`)
      }
    }
    for (const [id, at] of looked) if (!unread.has(at.parentId)) settled.set(id, at.updatedAt)
    checkedAt.set(space.id, began)
  }

  const answers: HandBacks['answers'] = async (space, parentId) => {
    const brain = deps.brain(space)
    if (!brain) return false
    const parent = await get(brain, parentId).catch((err: unknown) => { if (isGone(err)) return null; throw err })
    if (!parent || !deliverable(space, parent)) return false
    const sessionId = deps.sessionOn(parentId)
    if (sessionId) return deps.reachable(sessionId)
    return parent.status === 'active' && Boolean(parent.properties?.delegate) && (parent.scope ?? '').startsWith('project.')
  }

  const factsOf = (sessionId: string | null): ParentFacts => {
    if (!sessionId) return { session: null }
    const graceMs = store.settings().inputSeconds * 1000
    const known = clients.get(sessionId)
    for (const [client, c] of known ?? []) if (c.goneAt !== null && deps.now() - c.goneAt >= graceMs) known!.delete(client)
    const open = [...(known?.values() ?? [])]
    const inputAt = open.reduce<number | null>((max, c) => (c.inputAt !== null && (max === null || c.inputAt > max) ? c.inputAt : max), null)
    return { session: { running: deps.running(sessionId), draft: open.some((c) => c.draft), inputAt, messageAt: messageAt.get(sessionId) ?? null } }
  }

  const given = (rows: readonly HandBack[], sessionId: string) => {
    store.update(ids(rows), (r) => ({ state: 'delivered', deliveredAt: iso(), deliveredTo: sessionId, attempts: r.attempts + 1, heldSince: null, laterSince: null, wanted: false }))
  }
  /** As they were: nothing was delivered. */
  const backOut = (rows: readonly HandBack[]) => {
    for (const row of rows) store.update([row.id], row)
  }

  /** Hands a session the rows; true once it has them. `go`: asked after the reads, whether it still should; null: the owner asked for it. */
  const send = async (sessionId: string, rows: readonly HandBack[], how: string, go: (() => boolean) | null): Promise<Sent> => {
    const { parentId, spaceId } = rows[0]
    const space = deps.space(spaceId)
    const brain = space ? deps.brain(space) : null
    if (!space || !brain) return 'not_now'
    const parent = await get(brain, parentId)
    if (!deliverable(space, parent)) {
      store.update(ids(rows), { state: 'orphaned' })
      return 'closed'
    }
    // Read above, which takes a moment: the owner may be in the chat by now, a turn may run, another session may be
    // newer, and what went along with a message meanwhile is not sent again.
    const now = rows.map((r) => store.get(r.id)).filter((r): r is HandBack => r !== undefined && isUnread(r) && !(go && putOff(r)))
    if (now.length === 0) return 'sent'
    if (deps.sessionOn(parentId) !== sessionId || !deps.reachable(sessionId) || deps.running(sessionId) || (go && !go())) return 'not_now'
    const openAsk = waitsOf(parent.properties).find((w) => (w.session_id ?? w.id) === sessionId && w.kind !== 'outside')?.why ?? null
    // Before the send: the prompt it starts must not carry the rows along too.
    const goalOnly = !parent.properties?.delegate && store.isGoalSession(sessionId)
    given(now, sessionId)
    const outcome = await deps.deliver(sessionId, batchMessage({ rows: now, replyTo, openAsk, goalOnly }), go === null).catch((err: Error) => {
      once(`send ${parentId}`, `[hand-back] to ${sessionId.slice(0, 8)} failed: ${err.message}`)
      return 'refused' as const
    })
    const arrived = outcome === 'delivered' || outcome === 'resumed'
    if (arrived) {
      for (const r of now) deps.log(`[hand-back] ${r.id} ${how} in ${sessionId.slice(0, 8)} after ${Math.round((deps.now() - Date.parse(r.createdAt)) / 1000)} s (${r.urgency})`)
    } else {
      backOut(now)
      once(`send ${parentId}`, `[hand-back] session ${sessionId.slice(0, 8)} does not take it now (${outcome})`)
    }
    return arrived ? 'sent' : outcome === 'refused' || outcome === 'unknown' ? 'unreachable' : 'not_now'
  }

  /** These rows start no goal check any more (application/steps-done.ts asks the owner, or did); they stay unread for whoever opens the task. */
  const notTheGoal = (rows: readonly HandBack[]) => store.update(ids(rows.filter((r) => r.lastStep && isUnread(store.get(r.id)!))), { lastStep: false, urgency: 'fyi' })

  /**
   * The goal is to be checked as the main task stands now: no step is open, the newest close is one of these rows', its
   * owner was not asked since, and no run of its own is coming that looks at it.
   */
  const goalStands = async (brain: Brain, parent: Task, rows: readonly HandBack[]): Promise<boolean> => {
    if (!rows.some((r) => r.lastStep) || deps.runComing(parent)) return false
    let newest = { id: '', at: '' }
    for (const stepId of childrenOf(parent)) {
      const step = await get(brain, stepId).catch((err: unknown) => { if (isGone(err)) return null; throw err })
      if (!step) continue
      if (OPEN.has(step.status)) return false
      const at = closedAtOf(step)
      if (at > newest.at) newest = { id: handBackId(stepId, `closed:${at}`), at }
    }
    const owner = parent.properties?.assignee_ids?.[0]
    return rows.some((r) => r.lastStep && r.id === newest.id) && owner !== undefined && !answeredSince(parent, owner, newest.at)
  }

  /** Nobody has the main task open: a session is started with the batch. Without a delegate only for the goal check. */
  const start = async (rows: readonly HandBack[]): Promise<boolean> => {
    const { parentId, spaceId } = rows[0]
    const space = deps.space(spaceId)
    const brain = space ? deps.brain(space) : null
    if (!space || !brain || deps.starting(parentId)) return false
    const parent = await get(brain, parentId)
    if (!deliverable(space, parent)) {
      store.update(ids(rows), { state: 'orphaned' })
      return false
    }
    if (parent.status !== 'active' || deps.sessionOn(parentId) || deps.starting(parentId)) return false
    const now = rows.map((r) => store.get(r.id)).filter((r): r is HandBack => r !== undefined && isUnread(r))
    if (now.length === 0) return true
    const goalOnly = !parent.properties?.delegate
    if (goalOnly && !await goalStands(brain, parent, now)) {
      notTheGoal(now)
      return false
    }
    // Read above: a session may be on it or starting by now.
    if (deps.sessionOn(parentId) || deps.starting(parentId)) return false
    const sessionId = randomUUID()
    if (goalOnly) store.markGoalSession(sessionId, true)
    given(now, sessionId)
    const problem = deps.start(space, { id: parentId, title: nameOf(parent), scope: parent.scope ?? '' }, sessionId, batchMessage({ rows: now, replyTo, goalOnly }))
    if (problem) {
      backOut(now)
      if (goalOnly) store.markGoalSession(sessionId, false)
      once(`start ${parentId}`, `[hand-back] no session started on ${parentId.slice(0, 8)}: ${problem}`)
      return false
    }
    deps.log(`[hand-back] started ${sessionId.slice(0, 8)} on ${parentId.slice(0, 8)} with ${now.length} hand-back(s)`)
    return true
  }

  /** What was delivered to a session that ended no turn since goes to the next one, MAX_ATTEMPTS times. */
  const redeliver = () => {
    // A goal check that waited for room too long: the owner is asked by now, so it must not start after that.
    const late = store.rows().filter((r) => r.state === 'delivered' && store.isGoalSession(r.deliveredTo) && deps.sessionState(r.deliveredTo!) === 'pending'
      && deps.now() - Date.parse(r.deliveredAt ?? r.createdAt) >= REDELIVER_MS)
    for (const sessionId of new Set(late.map((r) => r.deliveredTo!))) {
      deps.cancel(sessionId)
      const rows = store.rows().filter((r) => r.state === 'delivered' && r.deliveredTo === sessionId)
      store.update(ids(rows), (r) => ({ state: 'pending', deliveredTo: null, attempts: r.attempts - 1 }))
      notTheGoal(rows)
      store.markGoalSession(sessionId, false)
    }
    for (const row of store.rows()) {
      if (row.state !== 'delivered' || !row.deliveredAt || !row.deliveredTo) continue
      const state = deps.sessionState(row.deliveredTo)
      // The owner put the session away: that is a no to the goal check.
      if (state === 'gone' && store.isGoalSession(row.deliveredTo) && deps.existed(row.deliveredTo)) {
        store.update([row.id], { state: 'acked', dismissed: true })
        continue
      }
      // A start that still waits for room has its rows with it. One that never came about gives them back soon.
      if (state === 'pending' || (state === 'open' && deps.running(row.deliveredTo) && inHands(row))) continue
      if (deps.now() - Date.parse(row.deliveredAt) < (state === 'gone' ? RETRY_MS : REDELIVER_MS)) continue
      // A session that never came about had nothing: that was no try.
      const never = state === 'gone' && !deps.existed(row.deliveredTo)
      const again = never || row.attempts < MAX_ATTEMPTS
      if (never) store.markGoalSession(row.deliveredTo, false)
      const attempts = never ? row.attempts - 1 : row.attempts
      store.update([row.id], again ? { state: 'pending', deliveredTo: null, attempts } : { state: 'orphaned' })
      deps.log(`[hand-back] ${row.id} ${again ? 'delivered, but no turn ended: again' : 'given up, its entry stays in the journal'}`)
    }
  }

  const drain = async () => {
    redeliver()
    for (const parentId of new Set(store.rows().filter(isUnread).map((r) => r.parentId))) {
      try {
        push(parentId)
        const rows = unreadOf(parentId)
        const sessionId = deps.sessionOn(parentId)
        const key = `${sessionId ?? ''}:${ids(rows).join(',')}`
        const rest = resting.get(parentId)
        if (rest && rest.key === key && deps.now() < rest.until) continue
        // One in the terminal fallback cannot be handed a message, and nothing starts beside it.
        if (sessionId && !deps.reachable(sessionId)) continue
        // A host that just started does not know yet who has which chat open.
        if (sessionId && deps.now() - startedAt < store.settings().inputSeconds * 1000) continue
        const planNow = () => planOf(rows, factsOf(sessionId), store.settings(), deps.now())
        const plan = planNow()
        if (plan.kind === 'card' && plan.hold) store.update(ids(rows.filter((r) => !putOff(r) && !r.heldSince)), { heldSince: iso() })
        if (plan.kind === 'send' || plan.kind === 'start') {
          const out = plan.kind === 'start' ? await start(rows)
            : await send(sessionId!, rows.filter((r) => !putOff(r)), plan.limit ? 'delivered at the limit' : 'delivered', () => planNow().kind === 'send') === 'sent'
          if (out) resting.delete(parentId)
          else if (plan.kind === 'start' || planNow().kind === 'send') resting.set(parentId, { key, until: deps.now() + RETRY_MS })
        }
        push(parentId)
      } catch (err) {
        once(`drain ${parentId}`, `[hand-back] for ${parentId.slice(0, 8)} failed: ${(err as Error).message}`)
        resting.set(parentId, { key: `${deps.sessionOn(parentId) ?? ''}:${ids(unreadOf(parentId)).join(',')}`, until: deps.now() + RETRY_MS })
      }
    }
  }

  return {
    turnEnded,
    check,

    answers,

    takesOver(spaceId, parentId, closedAt, delegate) {
      const failedAt = unread.get(parentId)
      if (failedAt !== undefined && deps.now() - failedAt < REDELIVER_MS) return 'for_now'
      const row = store.rows().find((r) => r.parentId === parentId && r.lastStep && r.id === handBackId(r.stepId, `closed:${closedAt}`))
      // Closed after the closes were last read: its row comes with the next look.
      if (!row) return Date.parse(closedAt) >= (checkedAt.get(spaceId) ?? Infinity) ? 'for_now' : 'no'
      const at = row.deliveredTo ?? deps.sessionOn(parentId)
      const goal = !delegate && store.isGoalSession(at) ? at : null
      // Nobody looks after a session that only checks the goal: what it asked is known once its turn is routed.
      if (goal && row.state !== 'delivered' && deps.running(goal)) return 'for_now'
      const ended: TakesOver = goal ? { unlessAskedBy: goal } : 'no'
      if (row.state === 'acked') return row.dismissed || goal ? ended : 'yes'
      if (row.state === 'delivered') {
        const waits = goal && deps.sessionState(goal) === 'pending' ? REDELIVER_MS : HANDS_MS
        if (deps.now() - Date.parse(row.deliveredAt ?? row.createdAt) < waits) return 'for_now'
        return goal && deps.running(goal) && deps.now() - Date.parse(row.deliveredAt ?? row.createdAt) < 2 * HANDS_MS ? 'for_now' : ended
      }
      if (!isUnread(row)) return ended
      const sessionId = deps.sessionOn(parentId)
      // Not delivered for half an hour, for whatever reason: the owner is asked after all.
      return (sessionId ? deps.reachable(sessionId) : true) && deps.now() - Date.parse(row.createdAt) < REDELIVER_MS ? 'for_now' : ended
    },

    async tick() {
      if (ticking) return
      ticking = true
      try { await drain() } catch (err) { once('tick', `[hand-back] tick failed: ${(err as Error).message}`) } finally { ticking = false }
    },

    sessionTurnEnded(sessionId, how) {
      try {
        const rows = store.rows().filter((r) => r.state === 'delivered' && r.deliveredTo === sessionId)
        if (how !== 'error') store.update(ids(rows), { state: 'acked', ...(how === 'interrupted' ? { dismissed: true } : {}) })
        const taskId = deps.taskOf(sessionId)
        if (!taskId) return
        store.update(ids(unreadOf(taskId).filter((r) => r.laterSince)), { laterSince: null, heldSince: null })
        push(taskId)
      } catch (err) { once('turn', `[hand-back] turn end of ${sessionId.slice(0, 8)} not recorded: ${(err as Error).message}`) }
    },

    userWrote(sessionId) { messageAt.set(sessionId, deps.now()) },

    presence(sessionId, client, seen) {
      const known = clients.get(sessionId) ?? new Map<object, { draft: boolean; inputAt: number | null; goneAt: number | null }>()
      const before = known.get(client)
      if (seen) known.set(client, { draft: seen.draft, inputAt: seen.input ? deps.now() : before?.inputAt ?? null, goneAt: null })
      else if (before) known.set(client, { ...before, goneAt: deps.now() })
      if (known.size > 0) clients.set(sessionId, known)
    },

    rideAlong(sessionId) {
      try {
        const taskId = deps.taskOf(sessionId)
        if (!taskId || deps.sessionOn(taskId) !== sessionId) return null
        const rows = unreadOf(taskId).filter((r) => !putOff(r))
        if (rows.length === 0) return null
        const text = ridingAlong({ rows, replyTo })
        given(rows, sessionId)
        for (const r of rows) deps.log(`[hand-back] ${r.id} went with a message in ${sessionId.slice(0, 8)} (${r.urgency})`)
        push(taskId)
        return text
      } catch (err) {
        once('ride', `[hand-back] nothing went with the message: ${(err as Error).message}`)
        return null
      }
    },

    forContext: (sessionId, taskId) => (deps.sessionOn(taskId) === sessionId ? inOrder(unreadOf(taskId)) : []),

    cards(sessionId) {
      const taskId = deps.taskOf(sessionId)
      if (!taskId) return []
      const cards = cardsOf(sessionId, taskId)
      sent.set(sessionId, { parentId: taskId, cards: JSON.stringify(cards) })
      markShown(cards)
      return cards
    },

    async act(sessionId, action, wanted) {
      const taskId = deps.taskOf(sessionId)
      if (!taskId || deps.sessionOn(taskId) !== sessionId) return
      const rows = unreadOf(taskId).filter((r) => wanted.includes(r.id))
      if (rows.length === 0) return
      if (action === 'bring_in') {
        // A running turn is not cut into: it goes out as that turn ends.
        if (deps.running(sessionId)) store.update(ids(rows), { wanted: true, laterSince: null })
        else {
          const came = await send(sessionId, rows, 'brought in', null)
          if (came !== 'sent') {
            push(taskId)
            throw new Error(NOT_SENT[came])
          }
        }
      } else {
        const meant = action === 'dismiss' ? rows.filter((r) => !blocksStep(r)) : rows
        store.update(ids(meant), action === 'dismiss' ? { state: 'acked', dismissed: true } : { laterSince: iso(), heldSince: null, wanted: false })
        for (const r of meant) deps.log(`[hand-back] ${r.id} ${action === 'dismiss' ? 'dismissed' : 'put off'} in ${sessionId.slice(0, 8)} (${r.urgency})`)
      }
      push(taskId)
    },
  }
}
