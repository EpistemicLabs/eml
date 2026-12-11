import * as fs from 'node:fs'
import * as path from 'node:path'
import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace, BrainSpaces } from '../brain-space.js'
import { parseHandoff, type Handoff } from '../domain/handoff.js'
import { needsAnswer } from '../domain/session-attention.js'
import { waitKind, type WaitKind } from '../domain/task-turn.js'
import { deriveTurn, fromHandoff, handoffBlock, handoffEntry, handoffEntryOf, waitsOnSteps, WHY_MAX, type EndTurn, type TurnContext } from '../domain/turn-end.js'
import { mostUrgent, sameWaits, waitsBody, waitsOf, withoutSession, withSessionWait, type Wait } from '../domain/task-waits.js'
import type { SessionLedger } from '../session-ledger.js'
import { COCKPIT_HOME } from '../paths.js'
import { trackWaits, type WaitTask } from './task-waits.js'
import type { FollowReplacement } from './follow-replacement.js'
import { turnContextOf } from './turn-context.js'

/**
 * The router (decision one-router-for-steps-and-jobs): when a session's turn
 * ends, it decides whose turn it is and
 * writes that into the session's task.
 *
 *   - It works from the turn's end_turn call (domain/turn-end.ts); without one,
 *     from the "### Handoff" block of the reply (domain/handoff.ts), read as the
 *     call it stands for; without either, from the session's attention.
 *   - The call goes into the task's history as the block it stands for; a block
 *     the session wrote goes in as written.
 *   - What the call derives to (deriveTurn) is the session's wait
 *     { id, who, kind, why, since, session_id } in the task's waits: a question
 *     or a failure puts the task on the user, a next step names the user for a
 *     review, another member, or someone outside. The Inbox lists the user's and
 *     opens the session. The session itself is not marked as waiting: it
 *     finished its turn, and the question is the task's (decision
 *     handoff-questions-inbox-only).
 *   - A worker that ended its turn without saying how it stands is flagged for
 *     a look by the chat (domain/session-attention.ts attentionAfterTurn). That
 *     flag is no hand-over and puts no review on the task: the next-step check
 *     (application/next-step.ts) finds the task without a next step and puts
 *     it on the user as stopped.
 *   - A block that names nobody goes by the session's status and the task's
 *     checkpoint: a step with checkpoint "after" that handed over a result, or
 *     any session that said review, waits for the user's review; one that said
 *     question or failed, for the user.
 *   - A session has at most one wait per task (its id is the session's): its
 *     next wait replaces it, anything else removes it, and so does an answer or
 *     putting the session away. Other sessions' waits stay; a wait of a session
 *     put away on this machine is dropped with the next write.
 *   - Core keeps waiting_on as the most urgent wait (brain schema 23), so when
 *     one is answered the next one comes up by itself — also when it was
 *     answered on another member's machine.
 *   - A session that closed its task and asks nothing is finished: its
 *     handoff and outcome are in the task, so it leaves the lists (finished).
 *   - A session whose task another task replaced (superseded) goes on there
 *     (application/follow-replacement.ts): it moves onto the replacement and
 *     its turn is routed there; when another session holds the replacement,
 *     the hand-over goes to the replacing task and to that session, and this
 *     one is finished. Its hand-over never lands on the replaced task.
 *
 * The session never sets its waits itself (they are not among its tools); a
 * job's session is routed like any other, so a job needs no notify setting of
 * its own. A turn without a call, a handoff or a status changes nothing, and
 * the same call or handoff twice is written once.
 */

export interface TaskRouterDeps {
  ledger: Pick<SessionLedger, 'get'>
  spaces: Pick<BrainSpaces, 'resolve'>
  /**
   * The space's brain; with `sessionId`, as that session writes: what the router writes for it (its handoff, its wait,
   * the answer to its go) carries its id, so its own words are no news to it (domain/journal-news.ts).
   */
  brain(space: BrainSpace, sessionId?: string): Pick<EmlApi, 'get' | 'post'> | null
  /** The handle of the person whose turn it becomes (config handle). */
  owner: string
  /** The handles of the space's users and agents (application/turn-context.ts); absent: any other handle reads as outside. */
  handles?(space: BrainSpace): Promise<readonly string[]>
  /** The session closed its task and nobody waits: its work is in the task's history (auto-archive). */
  finished?(sessionId: string): void
  /** What the session said up to `at` is in its task now (session-ledger.ts clearUnrouted). */
  routed?(sessionId: string, at: string): void
  /** Where a session on a replaced task goes on (application/follow-replacement.ts); without it a replaced task is routed as closed. */
  follow?: Pick<FollowReplacement, 'follow' | 'handOver'>
  /** What brings the task back up as it is now: a run coming from its schedule, its open steps (TaskBoard.stepsRead). */
  bringsBack?(task: WaitTask): BringsBack
  log(line: string): void
  now?: () => Date
}

/**
 * What lets an ask for someone else count without a check (domain/turn-end.ts deriveTurn), as the task has it now.
 * `steps`: undefined when the board has not read the task, null when it has no open ones.
 */
export interface BringsBack {
  nextRun?: boolean
  steps?: TurnContext['steps'] | null
}

/**
 * The context a turn's wait is derived from: what its answer was derived from (`who`), with the task's checkpoint as it
 * is at the write. The next run and the covered steps the answer named count only while the task still has them:
 * between the call and the write they may be gone, most of all for a turn routed after a restart, and then nothing would
 * bring the wait back up. Steps the board has not read again yet count as the answer saw them.
 * Without an answer derived on this task (a block, or a call the session made before it moved here from a task this one
 * replaced), what brings the task back is read now.
 */
export function waitContext(who: TurnContext, task: { id: string; checkpoint?: string; now: BringsBack }): TurnContext {
  const { checkpoint: _said, nextRun, steps, ...rest } = who
  const answered = who.taskId === task.id
  const reread = waitsOnSteps(who) && task.now.steps !== undefined
  const back: BringsBack = answered
    ? { nextRun: nextRun && task.now.nextRun, steps: reread ? task.now.steps : steps }
    : task.now
  return {
    ...rest,
    ...(task.checkpoint ? { checkpoint: task.checkpoint } : {}),
    ...(back.nextRun ? { nextRun: true } : {}),
    ...(back.steps ? { steps: back.steps } : {}),
  }
}

/** When the task was last reopened (board or chat), from its journal (the brain's /engram answer: a change of field reopened, v0.29); null when never. */
export function reopenedAt(task: { entries?: Array<{ kind?: string; at?: string; text?: string; field?: string | null }> }): string | null {
  const last = (task.entries ?? []).filter((e) => e.kind === 'change' && e.field === 'reopened' && e.at).at(-1)
  return last?.at ?? null
}

type JournaledTask = { entries?: Array<{ kind?: string; at?: string; text?: string | null; field?: string | null }> }

/** The task's journal has this note from `since` on: what a session said there was written already. */
export function journaledSince(task: JournaledTask, text: string, since: string): boolean {
  return (task.entries ?? []).some((e) => e.kind === 'note' && e.text === text && (e.at ?? '') >= since)
}

/** The change entries a waits write leaves (core task-track): the bookkeeping of a route or an answer, nothing new on the task. */
const WAITS_FIELDS = new Set(['waits', 'waiting_on'])

/**
 * The task's journal ends with this note: nothing came after it but the bookkeeping of its waits. Another note, a reopen
 * or any other change after it, and it is no longer the last word.
 */
export function journalEndsWith(task: JournaledTask, text: string): boolean {
  const last = (task.entries ?? []).filter((e) => !(e.kind === 'change' && WAITS_FIELDS.has(e.field ?? ''))).at(-1)
  return last?.kind === 'note' && last.text === text
}

/** The longest part of an answer to a go the journal keeps. */
const GO_ANSWER_MAX = 500

/**
 * The journal line for an answer to a go (decision task-checkpoint-named-approval): the request and the answer as the
 * owner wrote it. Whether it is a yes the agent reads from the answer; a later session of the task finds it here and
 * does not ask again (domain/turn-end.ts CHECKPOINT_STOP).
 */
export function goAnswerNote(go: Pick<Wait, 'who' | 'why'>, answer: string): string {
  const flat = answer.replace(/\s+/g, ' ').trim()
  const said = flat.length > GO_ANSWER_MAX ? `${flat.slice(0, GO_ANSWER_MAX - 1)}…` : flat
  return `Go answered by ${go.who}${go.why ? ` (asked: ${go.why})` : ''}: "${said}"`
}

export interface WaitingOn {
  who: string
  /** question · go · review · stopped (domain/task-turn.ts WaitKind). */
  kind: WaitKind
  why: string
  since: string
  session_id: string
}

/**
 * Whose turn it is after this turn; null when nobody waits. Pure, for the tests.
 * `call` is the turn's end_turn call; without one the handoff is read as a call,
 * and a handoff that names nobody falls back to the status and the checkpoint.
 */
export function decideWaiting(facts: {
  call?: EndTurn | null
  handoff: Handoff | null
  attention: { kind: string; reason: string | null } | null
  /** Whom the turn is read against (application/turn-context.ts turnContextOf): the owner, who a next step can name, the task's checkpoint. */
  ctx: TurnContext
  sessionId: string
  now: Date
}): WaitingOn | null {
  const { handoff, attention, ctx } = facts
  const stamped = (w: { who: string; kind: WaitKind; why: string }): WaitingOn => ({ ...w, since: facts.now.toISOString(), session_id: facts.sessionId })
  // The call says it all: without a wait in it, nobody waits.
  if (facts.call) {
    const { wait } = deriveTurn(facts.call, ctx)
    return wait && stamped(wait)
  }
  const written = handoff && fromHandoff(handoff, ctx)
  const derived = written ? deriveTurn(written, ctx).wait : null
  // The block's own questions come first, then a status that needs an answer, then the block's next step:
  // a session that says it has a question or failed waits for the user, whoever its Next names.
  if (derived && (derived.kind === 'question' || derived.kind === 'go')) return stamped(derived)
  const wait = (kind: WaitKind, why: string) => stamped({ who: ctx.owner, kind, why: why.slice(0, WHY_MAX) })
  if (attention && needsAnswer(attention.kind as never)) {
    return attention.kind === 'failed' ? wait('stopped', attention.reason ?? 'The session failed') : wait('question', attention.reason ?? 'The session has a question')
  }
  if (derived) return stamped(derived)
  // A session that says review hands a result over (its goal is reached), whatever the checkpoint.
  if (attention?.kind === 'review' || (ctx.checkpoint === 'after' && handoff?.result)) return wait('review', `Review: ${handoff?.result ?? attention?.reason ?? 'the result'}`)
  return null
}

export interface TaskRouter {
  /**
   * A session's turn ended; `message` is its last reply, `call` the end_turn call it made. `unsaid`: the session
   * did not say how it stands in this turn, so a review flag on it is the chat's own. `keepAsk`: the turn answered nothing
   * the session had asked, so without a call or a handoff nothing changes. `ctx`: whom the call was read
   * against for its answer; the wait is derived from the same. Never throws.
   */
  turnEnded(sessionId: string, message: string, call?: EndTurn | null, turn?: { unsaid?: boolean; ctx?: TurnContext | null; keepAsk?: boolean }): Promise<void>
  /** Whether a turn end of the session is being routed right now (application/unrouted-turns.ts leaves it alone). */
  routing(sessionId: string): boolean
  /**
   * The user answered the session, or it was put away: a wait it set on its task is over. Never throws. `answer`: what
   * the user wrote; an answer to a go is kept in the task's journal (goAnswerNote), so a later session of the task reads it.
   */
  answered(sessionId: string, answer?: string): Promise<void>
  /**
   * Moves the waits a cockpit before brain schema 23 held back in held-waits.json
   * into their tasks' waits, then removes the file. Never throws.
   */
  adoptHeldWaits(file?: string): Promise<void>
}

export function createTaskRouter(deps: TaskRouterDeps): TaskRouter {
  const now = () => deps.now?.() ?? new Date()
  // What was last routed per session, so a turn that changed nothing writes nothing.
  const lastRouted = new Map<string, string>()
  // The block this router last wrote per session, with its task: an answer does not clear it, so the same call after one
  // writes its block only when something else came into the journal since. A restart forgets it: then it is written again.
  const lastBlock = new Map<string, string>()
  // The status a routed call left on its session (its time): a later turn without a call must not route it again as a plain status.
  const fromCall = new Map<string, string>()
  // Turn ends being routed, per session.
  const inFlight = new Map<string, number>()
  // One write per task at a time on this host: the next one reads what the last one wrote.
  const queues = new Map<string, Promise<unknown>>()
  const serial = <T>(taskId: string, work: () => Promise<T>): Promise<T> => {
    const run = (queues.get(taskId) ?? Promise.resolve()).catch(() => {}).then(work)
    const tail = run.catch(() => {})
    queues.set(taskId, tail)
    void tail.then(() => { if (queues.get(taskId) === tail) queues.delete(taskId) })
    return run
  }

  /** The session of a wait still counts: not put away here, or not known here (another machine's). */
  const stillThere = (w: Wait) => {
    const sessionId = w.session_id ?? w.id
    const entry = deps.ledger.get(sessionId)
    return !entry || !entry.archivedAt
  }

  /** A schedule that cannot be read brings nothing back, and stops no question or failure from reaching the task. */
  const bringsBack = (task: WaitTask): BringsBack => {
    try {
      return deps.bringsBack?.(task) ?? {}
    } catch (err) {
      deps.log(`[router] task ${task.id.slice(0, 8)}: what brings it back could not be read: ${(err as Error).message}`)
      return {}
    }
  }

  const route = async (sessionId: string, message: string, call: EndTurn | null, unsaid: boolean, callCtx: TurnContext | null, saidAt: string | null, followed = false): Promise<void> => {
    const entry = deps.ledger.get(sessionId)
    if (!entry?.taskId) return
    const space = deps.spaces.resolve(entry.spaceId)
    const brain = deps.brain(space, sessionId)
    if (!brain) return

    // The call stands for the turn; a block in the same reply says the same in other words.
    const handoff = call ? null : parseHandoff(message)
    let attention = entry.attention
    if (!call && !handoff && !attention) return
    // The chat's own flag on a worker that said nothing: nobody handed anything over.
    if (!call && !handoff && unsaid && attention!.kind === 'review') return
    // What a call left on the session is the call's, routed already: only a status of its own is routed on its own.
    if (!call && !handoff && attention!.at === fromCall.get(sessionId)) return
    // The call, the handoff, or without either the status: not the question the router itself put on the session.
    // The same call answered differently (its task has a next run now, or no longer) is another one.
    const key = call ? `call:${JSON.stringify(call)}:${Boolean(callCtx?.nextRun)}:${Boolean(callCtx && waitsOnSteps(callCtx))}` : handoff ? handoff.text : `${attention!.kind}:${attention!.reason ?? ''}`
    if (call && attention) fromCall.set(sessionId, attention.at)
    if (lastRouted.get(sessionId) === key && !followed) return

    // The block is in the journal already: written by an earlier try of this route, or this session's block is still the
    // journal's last word.
    const journaled = (task: WaitTask, text: string) => Boolean(saidAt && journaledSince(task, text, saidAt))
      || (lastBlock.get(sessionId) === `${task.id}\n${text}` && journalEndsWith(task, text))
    // A call is read against what its answer was read against; a block, against the space as it is now.
    const who = (call && callCtx) || turnContextOf({ owner: deps.owner, agent: space.agent, members: (await deps.handles?.(space).catch(() => [])) ?? [] })
    const written = handoff && fromHandoff(handoff, who)
    let waiting: WaitingOn | null = null
    let closed = false
    let replaced = false
    let after: Wait[] = []
    const { task, patch } = await serial(entry.taskId, () => trackWaits(brain, entry.taskId!, (task) => {
      const waits = waitsOf(task.properties)
      closed = task.status !== 'planned' && task.status !== 'active'
      // A replaced task's sessions go on at its replacement: nothing is written to it here.
      if (task.status === 'superseded' && deps.follow && !followed) {
        replaced = true
        return null
      }
      // A closed task waits on nobody.
      if (closed) {
        // Its result and what it leaves for the main task are read from its journal, also when it closed itself first.
        // A cut that came after the close (giveUpTurn) says nothing about the step.
        const cut = call !== null && callCtx === null && call.failed !== undefined && call.failed === call.result
        const entry = call && !cut ? handoffEntry(call, who) : null
        const text = entry && !journaled(task, entry.text) ? { ...entry } : {}
        return waits.length > 0 || 'text' in text ? { ...(waits.length > 0 ? waitsBody([]) : {}), ...text } : null
      }
      // A status the session gave before the task was reopened belongs to the closed task: it must not
      // put a wait on the reopened one.
      const reopened = reopenedAt(task as { entries?: Array<{ kind?: string; at?: string; text?: string }> })
      if (!call && attention && reopened && attention.at < reopened) {
        attention = null
        if (!handoff) return null
      }
      const ctx = waitContext(who, { id: task.id, checkpoint: task.properties?.checkpoint, now: bringsBack(task) })
      waiting = decideWaiting({ call, handoff, attention, ctx, sessionId, now: now() })
      const kept = waits.filter((w) => (w.session_id ?? w.id) === sessionId || stillThere(w))
      after = waiting ? withSessionWait(kept, waiting) : withoutSession(kept, sessionId)
      const body: Record<string, unknown> = {}
      // The journal keeps the block: the one the call stands for, or the one the session wrote.
      // v0.29: as the handoff entry — its kind, its parts and their lines (domain/turn-end.ts handoffEntry)
      const entry = call ? handoffEntry(call, who) : handoff ? handoffEntryOf(handoff) : null
      // A route tried again (application/unrouted-turns.ts) whose write landed before, or the same call after an answer:
      // its block is in the journal once. Its wait is compared on its own (sameWaits).
      if (entry && !journaled(task, entry.text)) Object.assign(body, entry)
      if (!sameWaits(after, waits)) Object.assign(body, waitsBody(after))
      return Object.keys(body).length > 0 ? body : null
    }))

    if (typeof patch?.text === 'string') lastBlock.set(sessionId, `${task.id}\n${patch.text}`)

    if (replaced) {
      const outcome = await deps.follow!.follow(sessionId)
      // A brain that did not answer: the turn stays unrouted and is tried again (application/unrouted-turns.ts).
      if (outcome.kind === 'failed') throw new Error(`task ${task.id.slice(0, 8)} was replaced and where it went could not be read`)
      if (outcome.kind === 'moved') return route(sessionId, message, call, unsaid, callCtx, saidAt, true)
      if (outcome.kind === 'held') {
        const block = call ? handoffBlock(call, who) : handoff?.text
        // A turn that handed nothing over (a status only) leaves nothing to write: the holder goes on with the task.
        const handed = block ? await deps.follow!.handOver(sessionId, outcome, block) : 'nothing to hand over'
        if (handed === 'moved') return route(sessionId, message, call, unsaid, callCtx, saidAt, true)
        lastRouted.set(sessionId, key)
        deps.finished?.(sessionId)
        deps.log(`[router] ${sessionId.slice(0, 8)} task=${task.id.slice(0, 8)} replaced by ${outcome.to.slice(0, 8)}, held by ${outcome.holder.slice(0, 8)}: hand-over ${handed}, finished`)
        return
      }
      // No one place to go on: the replaced task is routed as any closed one.
      return route(sessionId, message, call, unsaid, callCtx, saidAt, true)
    }
    lastRouted.set(sessionId, key)

    if (closed) {
      const said = call ?? written
      const asks = (said?.questions?.length ?? 0) > 0 || Boolean(call?.failed) || (!call && attention !== null && needsAnswer(attention.kind))
      if (!asks) {
        deps.finished?.(sessionId)
        deps.log(`[router] ${sessionId.slice(0, 8)} task=${task.id.slice(0, 8)} closed, finished`)
      }
      return
    }
    if (!patch) return
    const w = waiting as WaitingOn | null
    const top = mostUrgent(after)
    const what = !('waits' in patch) ? 'handoff'
      : w ? (top?.id === sessionId ? `waiting on ${w.who}` : `waits behind ${(top?.session_id ?? top?.id ?? '?').slice(0, 8)}`)
      : top ? `cleared, ${(top.session_id ?? top.id).slice(0, 8)}'s wait up next` : 'cleared'
    deps.log(`[router] ${sessionId.slice(0, 8)} task=${task.id.slice(0, 8)} ${what}`)
  }

  return {
    async answered(sessionId, answer) {
      try {
        const entry = deps.ledger.get(sessionId)
        if (!entry?.taskId) return
        const space = deps.spaces.resolve(entry.spaceId)
        const brain = deps.brain(space, sessionId)
        if (!brain) return
        let next: Wait | undefined
        const { task, patch } = await serial(entry.taskId, () => trackWaits(brain, entry.taskId!, (task) => {
          const waits = waitsOf(task.properties)
          const left = withoutSession(waits, sessionId)
          if (left.length === waits.length) return null
          next = mostUrgent(left)
          const go = answer?.trim() ? waits.find((w) => !left.includes(w) && waitKind(w) === 'go') : undefined
          return { ...waitsBody(left), ...(go ? { text: goAnswerNote(go, answer!), kind: 'go_answered', data: { who: go.who, asked: go.why ?? null, said: answer!.replace(/\s+/g, ' ').trim().slice(0, GO_ANSWER_MAX) } } : {}) }
        }))
        lastRouted.delete(sessionId)
        fromCall.delete(sessionId)
        if (!patch) return
        const up = next as Wait | undefined
        deps.log(`[router] ${sessionId.slice(0, 8)} answered: wait on task ${task.id.slice(0, 8)} cleared${up ? `, ${(up.session_id ?? up.id).slice(0, 8)}'s wait up next` : ''}`)
      } catch (err) {
        deps.log(`[router] ${sessionId.slice(0, 8)} answered failed: ${(err as Error).message}`)
      }
    },

    async turnEnded(sessionId, message, call, turn) {
      // What it said up to now: once routed, it is no longer left over (a failed route keeps it for the next try).
      const said = deps.ledger.get(sessionId)?.unrouted?.at ?? null
      inFlight.set(sessionId, (inFlight.get(sessionId) ?? 0) + 1)
      try {
        // The cockpit's own message answered nothing: what the session said before stands.
        if (!(turn?.keepAsk && turn.unsaid && !call && !parseHandoff(message))) await route(sessionId, message, call ?? null, turn?.unsaid === true, turn?.ctx ?? null, said)
        if (said) deps.routed?.(sessionId, said)
      } catch (err) {
        deps.log(`[router] ${sessionId.slice(0, 8)} failed: ${(err as Error).message}`)
      } finally {
        const left = (inFlight.get(sessionId) ?? 1) - 1
        if (left > 0) inFlight.set(sessionId, left)
        else inFlight.delete(sessionId)
      }
    },

    routing: (sessionId) => inFlight.has(sessionId),

    async adoptHeldWaits(file = path.join(COCKPIT_HOME, 'held-waits.json')) {
      let held: Record<string, unknown>
      try {
        held = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          deps.log(`[router] held-waits.json unreadable, removed: ${(err as Error).message}`)
          fs.rmSync(file, { force: true })
        }
        return
      }
      let failed = false
      for (const [taskId, list] of Object.entries(held && typeof held === 'object' ? held : {})) {
        const sessions = Array.isArray(list) ? list.filter((w): w is WaitingOn => !!w && typeof w === 'object' && typeof (w as WaitingOn).session_id === 'string' && typeof (w as WaitingOn).who === 'string') : []
        const first = sessions.map((w) => deps.ledger.get(w.session_id)).find((e) => e?.taskId === taskId)
        const brain = first ? deps.brain(deps.spaces.resolve(first.spaceId)) : null
        if (!brain) continue
        try {
          await serial(taskId, () => trackWaits(brain, taskId, (task) => {
            if (task.status !== 'planned' && task.status !== 'active') return null
            const waits = waitsOf(task.properties)
            let after = waits
            for (const w of sessions) {
              if (stillThere({ ...w, id: w.session_id }) && !after.some((x) => (x.session_id ?? x.id) === w.session_id)) after = withSessionWait(after, w)
            }
            return sameWaits(after, waits) ? null : waitsBody(after)
          }))
        } catch (err) {
          failed = true
          deps.log(`[router] held waits of task ${taskId.slice(0, 8)} not adopted: ${(err as Error).message}`)
        }
      }
      if (!failed) {
        fs.rmSync(file, { force: true })
        deps.log('[router] held-waits.json adopted into the tasks\' waits and removed')
      }
    },
  }
}
