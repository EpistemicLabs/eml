import { waitKind } from './task-turn.js'
import { isParked, type Wait } from './task-waits.js'
import type { Stall } from './step-cover.js'
import type { TreeStep } from './step-tree.js'

/**
 * The Inbox holds what waits for the viewer to answer or look at: a question or a go an agent
 * asked for, a result to review, a step that is theirs to take (do, "Your move": an agent asked
 * for it, or a reminder they set fired), and a worker that stopped (it failed, went silent or
 * ended without a next step). A wait of kind outside is someone else's move and never an item.
 * Items are derived, never stored; an item clears itself when its wait clears. A parked wait
 * (snoozed_until on the wait, brain schema 23) is listed as snoozed until its date, on every device.
 * A snooze from before parking lived in this cockpit's store, keyed by the task and the moment its
 * wait began; it is still read until the migration has moved it onto the wait.
 *
 * Every wait of a task on the viewer is an item of its own (brain schema 23): two sessions that
 * asked on one task are two items, each opening its session.
 *
 * An item carries the task's wake-up (who checks back, and when): the owner's move and the agent's
 * check-back stand side by side. `repeating` says the
 * task has repeating times: then Looks good approves one run, without them it closes the task and
 * ends the wake-up.
 *
 * Waiting on its steps: a review asked of a task with open
 * steps is held back, no item, until the last step closes. A step that stalled (domain/step-cover.ts stallOf) is an
 * item of its own on the owner of its main task, derived like the others: it clears itself when the step moves.
 */

export type InboxKind = 'question' | 'review' | 'stopped' | 'do' | 'stalled'

/** The task's wake-up as an item shows it: when, and who it is for. */
export interface CheckBack {
  at: string
  by: string | null
}

export interface InboxTask {
  id: string
  space: string
  title: string
  /** The task's waits (domain/task-waits.ts waitsOf). */
  waits: Wait[]
  /** The task's wake-up, if it has one. */
  wake?: CheckBack | null
  /** The task has repeating times. */
  repeating?: boolean
  /** The task has open steps: a review asked of it is held back until the last one closes. */
  holdReviews?: boolean
  /** The newest news of a step below it since a moment; absent: it has no steps. */
  newsSince?(since: string): TreeStep | null
  /** When a session asked what it asks now, where this cockpit knows it. */
  askedAt?(sessionId: string): string | null
}

/** A main task's stalled steps, for its owner. */
export interface StallTask {
  /** The main task. */
  id: string
  space: string
  owner?: string
  stalls: Stall[]
}

export interface Snooze {
  key: string
  until: string
}

export interface InboxItem {
  key: string
  kind: InboxKind
  space: string
  title: string
  text: string
  since: string
  taskId?: string
  sessionId?: string
  /** The wait's id: what Done names. */
  waitId?: string
  /** Set on a snoozed item: when it shows again. */
  until?: string
  /** When the step is due (a date or an instant), when the wait says. */
  due?: string
  /** The task's wake-up: who checks back, and when. */
  checkBack?: CheckBack
  /** The task has repeating times: Looks good approves one run instead of closing it. */
  repeating?: true
  /** A step below the task has news since it asked: shown, never judged and never in the way. */
  news?: { taskId: string; name: string; text: string; at: string }
  /** A stalled step: the main task it is a step of (taskId is the step). */
  parentId?: string
}

export function itemKey(item: { taskId: string; since?: string }): string {
  return `task:${item.taskId}@${item.since ?? ''}`
}

/** A stalled step's item has no wait behind it: its key names the step and since when nothing happened on it. */
export const isStallKey = (key: string): boolean => key.startsWith('stall:')

/** How long ago a moment was, in hours or days, for a stall's text. */
function ago(since: string, now: number): string {
  const hours = Math.max(1, Math.floor((now - Date.parse(since)) / 3_600_000))
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`
}

/** The text of a stall item. */
export function stallText(stall: Stall, now: number): string {
  if (stall.why === 'due') return `Step ${stall.name} stalled: it was due ${stall.due!.slice(0, 10)} and is still open.`
  return `Step ${stall.name} stalled: nothing happened on it for ${ago(stall.since, now)}, and nothing will start it.`
}

/** One item per stalled step, for the owner of its main task. */
export function stallItems(tasks: readonly StallTask[], viewer: string, now: number): InboxItem[] {
  return tasks.filter((t) => t.owner === viewer).flatMap((t) => t.stalls.map((stall) => ({
    key: `stall:${stall.stepId}@${stall.since}`,
    kind: 'stalled' as const,
    space: t.space,
    title: stall.name,
    text: stallText(stall, now),
    since: stall.since,
    taskId: stall.stepId,
    parentId: t.id,
  })))
}

/** A question, a go or a step of theirs: what they answer may be overtaken by what a step found since. */
function newsOf(t: InboxTask, w: Wait, kind: string): Pick<InboxItem, 'news'> {
  if (!t.newsSince || kind === 'review' || kind === 'stopped' || !w.since) return {}
  const again = t.askedAt?.(w.session_id ?? w.id)
  const step = t.newsSince(again && again > w.since ? again : w.since)
  return step?.result ? { news: { taskId: step.id, name: step.name, text: step.result.text, at: step.result.at } } : {}
}

export function inboxItems(tasks: InboxTask[], viewer: string, snoozes: Snooze[], now: number, stalls: readonly StallTask[] = []): { live: InboxItem[]; snoozed: InboxItem[] } {
  const snoozedUntil = new Map(snoozes.filter((s) => Date.parse(s.until) > now).map((s) => [s.key, s.until] as const))
  // A stalled step is put off by its key on this cockpit; once it moved, its key is another one.
  const items: InboxItem[] = stallItems(stalls, viewer, now).map((i) => {
    const until = snoozedUntil.get(i.key)
    return until ? { ...i, until } : i
  })
  for (const t of tasks) for (const w of t.waits) {
    if (w.who !== viewer) continue
    const kind = waitKind(w)
    if (kind === 'outside') continue
    if (kind === 'review' && t.holdReviews) continue
    const since = w.since ?? ''
    const key = itemKey({ taskId: t.id, since })
    // Each wait by itself: two waits of one task without a since share the key.
    const until = isParked(w, now) ? w.snoozed_until : snoozedUntil.get(key)
    items.push({
      key,
      kind: kind === 'review' || kind === 'stopped' || kind === 'do' ? kind : 'question',
      space: t.space,
      title: t.title,
      text: w.why ?? '',
      since,
      taskId: t.id,
      ...(w.session_id ? { sessionId: w.session_id } : {}),
      waitId: w.id,
      ...(until ? { until } : {}),
      ...(w.due ? { due: w.due } : {}),
      ...(t.wake ? { checkBack: t.wake } : {}),
      ...(t.repeating ? { repeating: true as const } : {}),
      ...newsOf(t, w, kind),
    })
  }
  items.sort((a, b) => b.since.localeCompare(a.since))
  return { live: items.filter((i) => !i.until), snoozed: items.filter((i) => i.until) }
}
