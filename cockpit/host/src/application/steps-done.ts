import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import type { ScheduleFields } from '../domain/task-mode.js'
import { JOB_LIMITS } from '../domain/job.js'
import { runComingAt, type ScheduleFacts } from '../domain/task-schedule.js'
import { waitKind } from '../domain/task-turn.js'
import { childrenOf, type TaskRelations } from '../domain/task-relations.js'
import { RUN_REVIEWED } from './task-commands.js'
import { trackWaits, type WaitTask } from './task-waits.js'
import { waitsBody, waitsOf, withoutReviewsOn, type Wait } from '../domain/task-waits.js'

/**
 * All steps done: when the last open step of a main task closes, the main task comes back once, as a review for its
 * owner: "All steps done: review the result.". The owner still closes it. A review held back while steps were open
 * (domain/task-turn.ts turnOf) is folded into this one, so the owner gets one row. A parked one comes back with it: a
 * step that closed is news. It keeps the due date.
 *
 * When the main task has a schedule of its own with a run coming as its last step closes, nobody is asked: its journal
 * says so once, for whoever checks back, and that close has its answer. A review held back until then shows by itself,
 * a parked one when its date comes.
 * While the main task's agent gets the last step's hand-back (application/hand-backs.ts), it checks the goal itself and
 * nobody is asked. The owner is, when the hand-back does not arrive, or when the session that only checks the goal of a
 * main task without an agent ended its turn and asked nothing.
 * A close that leaves only dropped steps brings nothing back.
 *
 * Derived from the brain alone, so a restart neither loses nor repeats it: a main task qualifies when it is open
 * (planned too: its steps run whatever its status, decision runner-starts-steps-regardless-of-parent), has steps, none of them open and not all of them dropped, and the last one closed within WINDOW_MS. It is skipped
 * when, since then, its journal holds the answer (answeredSince). While a session works on it, it waits for a later
 * tick. In a shared space only the owner's cockpit writes it.
 *
 * The journal does not say who took a review off: one its session withdrew counts as an answer too, so the main task
 * does not come back for that close.
 */

/** The start of the ask's text. */
export const ALL_DONE = 'All sub-tasks done'
/** The start of the journal line, which says the task came back. */
const CAME_BACK = `${ALL_DONE}: its last sub-task closed, so the task comes back to `
/** The journal line of a close that the task's own check-back looks at. */
const LEFT_TO_CHECK = `${ALL_DONE}: its last sub-task closed, and the task has a check-back of its own, so nobody is asked.`
/** The same lines and ask as written before sub-tasks were called steps (until 0.28): journals and waits still hold them. */
const CAME_BACK_BEFORE = 'All steps done: its last step closed, so the task comes back to '
const LEFT_TO_CHECK_BEFORE = 'All steps done: its last step closed, and the task has a check-back of its own, so nobody is asked.'
/** Only steps closed this recently bring their main task back: an old main task is not dug up. */
export const WINDOW_MS = 7 * 24 * 60 * 60 * 1000
/** The wait this writes: one per main task. */
export const STEPS_DONE_WAIT = 'steps-done'

interface Listed {
  id: string
  parent_id?: string | null
  updated_at?: string
  properties?: { assignee_ids?: string[]; waits?: unknown; waiting_on?: unknown }
}

type Task = WaitTask & { properties?: { assignee_ids?: string[]; mode?: string; schedule?: ScheduleFields | null } }
type Step = Pick<WaitTask, 'status' | 'entries'> & { updated_at?: string }
type Entry = NonNullable<WaitTask['entries']>[number]

const PAGE = 200
const OPEN = new Set(['planned', 'active'])
/** v0.29: the changes core writes as a task closes, is replaced or reopened (field, not words). */
const isClose = (e: Entry) => e.field === 'closed'
const isReplace = (e: Entry) => e.field === 'superseded_by'
const isReopen = (e: Entry) => e.field === 'reopened'
/** The waits a waits change left the task with: [{who, kind}] (core task-track; a migrated one the same). */
const waitsTo = (e: Entry): Array<{ who?: string; kind?: string | null }> => (e.field === 'waits' && Array.isArray(e.to) ? e.to as Array<{ who?: string; kind?: string | null }> : [])

const changes = (task: { entries?: Entry[] }): Entry[] => (task.entries ?? []).filter((e) => e.kind === 'change')

/** When the step closed, by the line core writes as it closes: a later edit moves updated_at, not this. */
export function closedAtOf(step: Step): string {
  const texts = changes(step)
  const reopened = texts.map(isReopen).lastIndexOf(true)
  const line = step.status === 'superseded' ? isReplace : isClose
  const close = texts.slice(reopened + 1).find(line)
  return close?.at ?? step.updated_at ?? ''
}

/**
 * The task's newest step close has its answer in the journal: it came back, its own check-back looks at it, a review was
 * asked of its owner, or the task itself was closed. A waits line lists every wait, so a new review is one more than the line before it held.
 */
export function answeredSince(task: Pick<WaitTask, 'entries'>, owner: string, closedAt: string): boolean {
  let reviews = 0
  for (const e of task.entries ?? []) {
    const text = e.text ?? ''
    const since = (e.at ?? '') >= closedAt
    if (e.kind === 'note' && since && (text.startsWith(CAME_BACK) || text.startsWith(CAME_BACK_BEFORE) || text === LEFT_TO_CHECK || text === LEFT_TO_CHECK_BEFORE || text.startsWith(RUN_REVIEWED))) return true
    if (e.kind !== 'change') continue
    if (since && isClose(e)) return true
    if (e.field !== 'waits') continue
    const now = waitsTo(e).filter((w) => w.who === owner && w.kind === 'review').length
    if (since && now > reviews) return true
    reviews = now
  }
  return false
}

/**
 * Whether the main task's agent has the close: it got the hand-back (yes), it is on its way (for_now),
 * it got it and nobody looks after it, so the owner is asked unless that session did (unlessAskedBy), or nobody gets it (no).
 */
export type TakesOver = 'yes' | 'for_now' | 'no' | { unlessAskedBy: string }

/** The owner has an ask on the task, or got one since the close, whatever its kind: one that is new is one more than the journal's line before it held. */
function askedSince(task: Task, owner: string, closedAt: string, sessionId: string): boolean {
  // The session's own wait counts whatever its time: asked again in the same words, it keeps its first.
  const open = (w: Wait) => w.who === owner && waitKind(w) !== 'outside' && w.snoozed_until === undefined && ((w.session_id ?? w.id) === sessionId || (w.since ?? '') >= closedAt)
  if (waitsOf(task.properties).some(open)) return true
  let before = 0
  for (const e of changes(task)) {
    if (e.field !== 'waits') continue
    const now = waitsTo(e).filter((w) => w.who === owner && w.kind !== 'outside').length
    if ((e.at ?? '') >= closedAt && now > before) return true
    before = now
  }
  return false
}

export interface StepsDoneDeps {
  /** This cockpit's member. */
  me: string
  /** A session works on this task right now. */
  working(taskId: string): boolean
  /** What this cockpit's record says of the task's schedule (domain/task-schedule.ts). */
  scheduleFacts(taskId: string): ScheduleFacts
  /** The main task's agent gets the last step's hand-back and checks the goal (application/hand-backs.ts): nobody is asked. */
  takesOver?(spaceId: string, parentId: string, closedAt: string, autonomous: boolean): TakesOver
  now(): number
  log(line: string): void
}

export interface StepsDone {
  /** Bring back the main tasks of one space whose last step closed. */
  check(space: Pick<BrainSpace, 'id' | 'shared'>, brain: Pick<EmlApi, 'get' | 'post'>): Promise<void>
}

/** The tasks of a status, newest change first, back to `after`; all of them without it. */
export async function listed(brain: Pick<EmlApi, 'get'>, status: string, after = ''): Promise<Listed[]> {
  const found: Listed[] = []
  for (let offset = 0; ; offset += PAGE) {
    const query = { type: 'task', status, with_parent: 'true', order_by: 'updated_at', limit: String(PAGE), offset: String(offset) }
    const page = (await brain.get('/list', query) as { engrams?: Listed[] }).engrams ?? []
    found.push(...page.filter((t) => (t.updated_at ?? '') >= after))
    if (page.length < PAGE || (page.at(-1)?.updated_at ?? '') < after) return found
  }
}

/** What a held review asks; an earlier ask of this module gives back what it carried. */
function askedOf(w: Wait): string {
  const why = (w.why ?? '').trim()
  // Its question, in the words of now or of before (Looks good?), is not what it carried.
  if (w.id === STEPS_DONE_WAIT) return why.replace(/^All (?:sub-tasks|steps) done: /, '').replace(/ ?(?:[Ll]ooks good\?|[Rr]eview the result\.)$/, '').trim()
  return why.replace(/^Review:\s*/i, '')
}

const asSentence = (text: string) => (/[.?!]$/.test(text) ? text : `${text}.`)

/** The ask that brings the main task back, with the reviews that were held back, if any. */
export function stepsDoneWait(owner: string, held: readonly Wait[], at: string): Wait {
  const asked = held.map(askedOf).filter(Boolean).join(' · ')
  const due = held.map((w) => w.due).filter((d): d is string => !!d).sort()[0]
  return { id: STEPS_DONE_WAIT, who: owner, kind: 'review', why: `${ALL_DONE}: ${asked ? `${asSentence(asked)} Review the result.` : 'review the result.'}`, since: at, ...(due ? { due } : {}) }
}

export function createStepsDone(deps: StepsDoneDeps): StepsDone {
  /** Main tasks whose newest step close has its answer (came back, or asked since), so a tick does not read them again. */
  const settled = new Map<string, string>()
  /** What was said of a main task that could not be checked, so a lasting failure is logged once. */
  const failed = new Map<string, string>()

  /** The step; null when the brain says there is none. Any other failure throws: a step that cannot be read may be open. */
  const stepOf = (brain: Pick<EmlApi, 'get'>, id: string): Promise<Step | null> =>
    (brain.get(`/engram/${encodeURIComponent(id)}`) as Promise<Step>).catch((err: unknown) => {
      if ((err as { status?: number })?.status === 404) return null
      throw err
    })

  /**
   * When the main task's last step closed, read from its own steps: null while one is open, or without steps. A read
   * that fails throws: a step that cannot be read may be open. `done`: one of them was not dropped.
   */
  const lastClosed = async (brain: Pick<EmlApi, 'get'>, parentId: string): Promise<{ at: string; done: boolean } | null> => {
    const parent = await brain.get(`/engram/${encodeURIComponent(parentId)}`, { with_relations: 'true' }) as Task & TaskRelations
    let last = ''
    let done = false
    for (const id of childrenOf(parent)) {
      const step = await stepOf(brain, id)
      if (!step) continue
      if (OPEN.has(step.status)) return null
      const at = closedAtOf(step)
      if (at > last) last = at
      if (step.status !== 'invalidated') done = true
    }
    return last ? { at: last, done } : null
  }

  /** Whether its newest step close has its answer, or needs none. */
  const bringBack = async (space: Pick<BrainSpace, 'id' | 'shared'>, brain: Pick<EmlApi, 'get' | 'post'>, parentId: string): Promise<boolean> => {
    let answered = false
    let leftToCheck = false
    // Decided anew on every attempt, with its steps: the revision guards the main task, so a wait set meanwhile stays. A
    // step that opens between this read and the write is not guarded; the board holds the review back then.
    const { patch } = await trackWaits(brain, parentId, async (task: Task) => {
      const owner = task.properties?.assignee_ids?.[0]
      if (!OPEN.has(task.status) || !owner || (space.shared && owner !== deps.me)) return null
      const closed = await lastClosed(brain, parentId)
      const now = deps.now()
      if (!closed || closed.at < new Date(now - WINDOW_MS).toISOString() || deps.working(parentId)) return null
      answered = !closed.done || answeredSince(task, owner, closed.at)
      if (answered) return null
      // Not answered: should the hand-back not reach the agent after all, a later tick asks.
      const taken = deps.takesOver?.(space.id, parentId, closed.at, task.properties?.mode === 'autonomous') ?? 'no'
      // What it asked the owner is asking them, also once they saw it.
      answered = taken === 'yes' || (typeof taken === 'object' && askedSince(task, owner, closed.at, taken.unlessAskedBy))
      if (answered || taken === 'for_now') return null
      leftToCheck = runComingAt(task.properties?.schedule, deps.scheduleFacts(parentId), now, JOB_LIMITS.lateLimitMs) !== null
      if (leftToCheck) return { text: LEFT_TO_CHECK }
      const waits = waitsOf(task.properties)
      const held = waits.filter((w) => w.who === owner && waitKind(w) === 'review')
      const kept = withoutReviewsOn(waits, owner).filter((w) => w.id !== STEPS_DONE_WAIT)
      return { ...waitsBody([...kept, stepsDoneWait(owner, held, new Date(now).toISOString())]), text: `${CAME_BACK}${owner} for review.` }
    })
    if (patch) deps.log(`[steps-done] task ${parentId.slice(0, 8)}: all steps done, ${leftToCheck ? 'left to its own check-back' : 'back to its owner for review'}`)
    return answered || patch !== null
  }

  const check: StepsDone['check'] = async (space, brain) => {
    const after = new Date(deps.now() - WINDOW_MS).toISOString()
    const [planned, active, ...closed] = await Promise.all([
      listed(brain, 'planned'), listed(brain, 'active'),
      ...['resolved', 'invalidated', 'superseded'].map((status) => listed(brain, status, after)),
    ])
    // The lists only rule out: a main task with an open step, closed, or another member's. What is left is read.
    const waiting = new Set([...planned, ...active].map((t) => t.parent_id))
    const mine = new Set([...planned, ...active].filter((t) => !space.shared || t.properties?.assignee_ids?.[0] === deps.me).map((t) => t.id))
    const newest = new Map<string, string>()
    for (const { parent_id: parentId, updated_at: at } of closed.flat()) {
      if (parentId && at && mine.has(parentId) && !waiting.has(parentId) && (newest.get(parentId) ?? '') < at) newest.set(parentId, at)
    }
    for (const [parentId, at] of newest) {
      if (settled.get(parentId) === at || deps.working(parentId)) continue
      try {
        if (await bringBack(space, brain, parentId)) settled.set(parentId, at)
        failed.delete(parentId)
      } catch (err) {
        const status = (err as { status?: number })?.status ?? (err as Error).name
        if (failed.get(parentId) !== `${at} ${status}`) deps.log(`[steps-done] task ${parentId.slice(0, 8)}: not checked (${status}), tried again every tick`)
        failed.set(parentId, `${at} ${status}`)
      }
    }
  }

  return { check }
}
