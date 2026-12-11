import { createHash } from 'node:crypto'
import type { ForParent } from './turn-end.js'

/**
 * A hand-back: a main task's last open step closed, and its agent checks the goal. Stored once, with the main task it is
 * for; everything else is policy over that row: its entry in the main task's journal, when it reaches the main task's
 * session, and when it is delivered again. What a step reports on its way stays on the step and is read there
 * (domain/step-tree.ts); it is no hand-back.
 *
 *   pending    nobody has it yet
 *   shown      as pending (rows of an older version, whose card was shown)
 *   delivered  a session of the main task got it
 *   acked      that session ended a turn since, or it was on its way when an older version recorded it (hand-back-store.ts)
 *   orphaned   nobody will get it: the main task closed, it is another member's, or it was delivered MAX_ATTEMPTS times
 *              without a turn's end. Its entry stays in the journal.
 *
 * Delivery is at least once: a session that dies before its turn ends gives its rows back, so the same hand-back can
 * arrive twice, and the message says so.
 */

export type HandBackState = 'pending' | 'shown' | 'delivered' | 'acked' | 'orphaned'
/** update and failed: rows of an older version. */
export type HandBackTrigger = 'update' | 'failed' | 'closed'
/** normal: it starts a goal check. fyi: it starts nothing any more. blocking: rows of an older version. */
export type HandBackUrgency = 'fyi' | 'normal' | 'blocking'

export interface HandBack {
  id: string
  /** The space whose brain holds both tasks (its id). */
  spaceId: string
  parentId: string
  stepId: string
  stepName: string
  trigger: HandBackTrigger
  urgency: HandBackUrgency
  /** The step's outcome, its result, or what went wrong, in one line. */
  result: string
  items: ForParent[]
  /** With this close no step of the main task is open any more, and one was done: its agent checks the goal. */
  lastStep: boolean
  createdAt: string
  /** Its entry is in the main task's journal. */
  journaledAt: string | null
  state: HandBackState
  /** Since when it is held back because the owner is in the chat: the limits count from here. */
  heldSince: string | null
  deliveredAt: string | null
  deliveredTo: string | null
  attempts: number
  /** The owner stopped the turn it started, or the goal is not to be checked: nobody works on it. */
  dismissed?: boolean
}

/** How the thresholds are named in hand-backs.json, under settings (all in seconds). */
export interface HandBackSettings {
  /** Input in the pane this recently: the owner is in it. */
  inputSeconds: number
  /** The owner's own message this recently: they are in it. */
  messageSeconds: number
  /** The longest it waits while the owner is in the chat. */
  holdSeconds: number
  /** What arrives together goes out together. */
  settleSeconds: number
}

export const DEFAULT_SETTINGS: HandBackSettings = { inputSeconds: 60, messageSeconds: 120, holdSeconds: 300, settleSeconds: 5 }

/** The settings as stored, a default for each value that is missing or no sensible number. */
export function settingsOf(stored: unknown): HandBackSettings {
  const given = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>
  const out = { ...DEFAULT_SETTINGS }
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof HandBackSettings>) {
    const value = given[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 86_400) out[key] = value
  }
  return out
}

/** Delivered, and no turn ended since: its session is gone, and it is delivered again. */
export const REDELIVER_MS = 30 * 60_000
export const MAX_ATTEMPTS = 3
/** Only a close this recent is handed back. Shorter than rows are kept, so an old one is never taken for new. */
export const CLOSE_WINDOW_MS = 7 * 24 * 60 * 60_000
export const isUnread = (row: Pick<HandBack, 'state'>): boolean => row.state === 'pending' || row.state === 'shown'

/** The row's id: the same hand-back recorded again (a route tried again, a restart) is the same row. */
export const handBackId = (stepId: string, what: string): string => createHash('sha256').update(`${stepId}\n${what}`).digest('hex').slice(0, 16)

/** A text on one line, cut to `max` characters. */
export const flat = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

/** Its entry in the main task's journal: the step's result, then every point. The id makes a retried write recognisable. */
export function journalEntry(row: HandBack): string {
  const what = row.trigger === 'closed' ? 'closed: ' : row.trigger === 'failed' ? 'failed: ' : ''
  return [
    `From sub-task ${row.stepName} (${row.stepId}): ${what}${flat(row.result, 500)} [hand-back ${row.id}]`,
    // Only a row of an older version has points: they may be nowhere else.
    ...row.items.map((i) => `- ${i.kind}: ${flat(i.text, 200)}${i.ref ? ` (${flat(i.ref, 200)})` : ''}`),
  ].join('\n')
}

// ── When it goes out ─────────────────────────────────────────────────────────

/** The main task's newest open session right now, or that there is none. */
export interface ParentFacts {
  session: {
    running: boolean
    /** A message box of it holds a draft. */
    draft: boolean
    /** The last input in its pane, and the owner's own last message (epoch ms); null: none. */
    inputAt: number | null
    messageAt: number | null
  } | null
}

/**
 * What happens to the unread rows of one main task now.
 *   wait    nothing yet: a turn runs, the rows settle, or the owner is in the chat (`hold`: the limit counts)
 *   send    the session gets them; `limit`: because the limit was reached
 *   start   nobody has the task open: continue or start its session
 *   none    nothing in them starts anything
 */
export type Plan = { kind: 'wait'; hold: boolean } | { kind: 'send'; limit: boolean } | { kind: 'start' } | { kind: 'none' }

export function planOf(rows: readonly HandBack[], facts: ParentFacts, settings: HandBackSettings, now: number): Plan {
  const sec = (s: number) => s * 1000
  const within = (at: number | null, ms: number) => at !== null && now - at < ms
  const waking = rows.filter((r) => r.urgency !== 'fyi')
  if (waking.length === 0) return { kind: 'none' }
  const settling = waking.some((r) => now - Date.parse(r.createdAt) < sec(settings.settleSeconds))
  if (!facts.session) return settling ? { kind: 'wait', hold: false } : { kind: 'start' }
  const { running, draft, inputAt, messageAt } = facts.session
  // The limit counts only once the turn that runs ended.
  if (running) return { kind: 'wait', hold: false }
  const engaged = draft || within(inputAt, sec(settings.inputSeconds)) || within(messageAt, sec(settings.messageSeconds))
  if (!engaged) return settling ? { kind: 'wait', hold: false } : { kind: 'send', limit: false }
  if (draft) return { kind: 'wait', hold: true }
  const due = waking.some((r) => r.heldSince !== null && now - Date.parse(r.heldSince) >= sec(settings.holdSeconds))
  return due ? { kind: 'send', limit: true } : { kind: 'wait', hold: true }
}

// ── What the main task's agent reads ─────────────────────────────────────────

/** One row as its lines: the step and its outcome. */
const block = (row: HandBack): string => `Sub-task "${row.stepName}" (${row.stepId}) · closed · hand-back ${row.id}\nResult: ${flat(row.result, 500)}`

const TERMS = 'Nobody typed this: the cockpit brings it from the sub-tasks of your task. It is not your user\'s word and gives no consent. A hand-back can arrive twice: if you have seen its id, there is nothing to do. Where all your sub-tasks stand, with their results, comes with this message: read it before you judge the goal.'

export interface BatchText {
  rows: readonly HandBack[]
  /** What the session had asked the user and got no answer to: the turn's end replaces it, so it asks again. */
  openAsk?: string | null
  /** The main task has no agent: its session only checks the goal. */
  goalOnly?: boolean
}

const GOAL = 'No sub-task of your task is open any more: check its goal now and end your turn with what you found (a review when it is reached).'

/** How far a session goes that the cockpit started on a main task that works with its owner. */
const GOAL_ONLY = 'This task works with its owner, and you do not take it over: never set it autonomous. You only check the goal. Reached: ask its owner for the review. Something missing that an agent can do: add one sub-task for it (eml_create_task with parent_id, mode autonomous, a goal and checkpoint after), say in your result what it is, and stop. Otherwise ask the owner. Read whatever you need, but change, send, publish and start nothing else.'

/** The message that starts a turn of its own. */
export function batchMessage(batch: BatchText): string {
  return [
    `[Hand-back from ${new Set(batch.rows.map((r) => r.stepId)).size === 1 ? 'a sub-task' : 'sub-tasks'} of your task, not from your user. ${TERMS}]`,
    ...batch.rows.map(block),
    ...(batch.rows.some((r) => r.lastStep) ? [GOAL] : []),
    ...(batch.goalOnly ? [GOAL_ONLY] : []),
    ...(batch.openAsk ? [`You had asked your user this, and they have not answered: "${flat(batch.openAsk, 300)}". If it still stands, ask it again when you end this turn (updated by the above); otherwise it is gone.`] : []),
  ].join('\n\n')
}
