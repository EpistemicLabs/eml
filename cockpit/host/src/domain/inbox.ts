import { waitKind } from './task-turn.js'
import { isParked, type Wait } from './task-waits.js'
import type { Stall } from './step-cover.js'
import type { TreeStep } from './step-tree.js'

/**
 * The Inbox holds what waits for the viewer to answer or look at: a question or a go an agent
 * asked for, a result to review, a step that is theirs to take (do, "Your move": an agent asked
 * for it, or a reminder they set fired), and a worker that stopped (it failed, went silent or
 * ended without a next step), and a run that went silent: one that says running but showed no sign of life for an
 * hour (domain/runs.ts STALE_MS) is an item of kind stopped for the task's owner, until it moves or ends. A wait of
 * kind outside is someone else's move and never an item.
 * Items are derived, never stored; an item clears itself when its wait clears. A parked wait
 * (snoozed_until on the wait, brain schema 23) is listed as snoozed until its date, on every device.
 * A snooze from before parking lives in this cockpit's store, keyed by the task and the moment its
 * wait began, and is still read; stalled steps are snoozed there too.
 *
 * Every wait of a task on the viewer is an item of its own (brain schema 23): two sessions that
 * asked on one task are two items, each opening its session.
 *
 * An item carries the task's wake-up (who checks back, and when): the owner's move and the agent's
 * check-back stand side by side. `repeating` says the
 * task has repeating times: then the review's Approve approves one run; without them, closing it as done
 * ends the wake-up with it.
 *
 * A contact (contactItems): messages on a chat channel (WhatsApp) from a number no open task holds, one item per chat
 * and space where its account is on. It has no task: the person creates one from it, adds it to one or ignores it. It
 * shows the number and how many messages there are, never the name the sender gave or their text.
 *
 * Waiting on its steps: a review asked of a task with open
 * steps is held back, no item, until the last step closes. A step that stalled (domain/step-cover.ts stallOf) is an
 * item of its own on the owner of its main task, derived like the others: it clears itself when the step moves.
 */

export type InboxKind = 'question' | 'review' | 'stopped' | 'do' | 'stalled' | 'contact'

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
  /** A run on it went silent (domain/runs.ts isStale): when it last showed a sign of life, and the task's owner, who gets the item. */
  silent?: { since: string; owner?: string }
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
  /** The task has repeating times: the review's Approve approves one run instead of closing it. */
  repeating?: true
  /** A step below the task has news since it asked: shown, never judged and never in the way. */
  news?: { taskId: string; name: string; text: string; at: string }
  /** A stalled step: the main task it is a step of (taskId is the step). */
  parentId?: string
  /** A contact: the chat it is (`<accountId>:<chatId>`), how many messages wait, and the task that held it before. */
  contact?: { ref: string; count: number; earlierTaskId?: string }
}

/** A chat no open task holds, as the channel bridge lists it (GET /v1/chats/unlinked). */
export interface ContactEntry {
  accountId: string
  chatId: string
  /** The number (E.164); null when the channel did not show it. */
  address: string | null
  count: number
  lastAt: string
  spaces: string[]
  earlierTaskId: string | null
}

/** How the page and the host name a chat: its account and its id. */
export const contactRef = (entry: Pick<ContactEntry, 'accountId' | 'chatId'>): string => `${entry.accountId}:${entry.chatId}`

/** The account and chat a ref names; null for one that names none. */
export function parseContactRef(ref: string): { accountId: string; chatId: string } | null {
  const at = ref.indexOf(':')
  return at > 0 && at < ref.length - 1 ? { accountId: ref.slice(0, at), chatId: ref.slice(at + 1) } : null
}

/** One item per chat and space of the board where its account is on; a new message gives it a new key. */
export function contactItems(entries: readonly ContactEntry[], spaces: readonly string[]): InboxItem[] {
  return entries.flatMap((entry) => entry.spaces.filter((space) => spaces.includes(space)).map((space) => ({
    key: `contact:${contactRef(entry)}@${entry.lastAt}`,
    kind: 'contact' as const,
    space,
    title: entry.address ?? 'A number WhatsApp does not show',
    text: `${entry.count} new ${entry.count === 1 ? 'message' : 'messages'} on WhatsApp`,
    since: entry.lastAt,
    contact: { ref: contactRef(entry), count: entry.count, ...(entry.earlierTaskId ? { earlierTaskId: entry.earlierTaskId } : {}) },
  })))
}

export function itemKey(item: { taskId: string; since?: string }): string {
  return `task:${item.taskId}@${item.since ?? ''}`
}

/**
 * An item with no wait behind it, put off in this cockpit's store: a stalled step (its key names the step and since
 * when nothing happened on it) and a silent run (the task and its last sign of life).
 */
export const isStallKey = (key: string): boolean => key.startsWith('stall:') || key.startsWith('silent:')

/** The text of a silent run's item. */
export const silentText = (since: string, now: number): string => (since ? `No sign of life for ${ago(since, now)}` : 'No sign of life for over 1 h')

/** How long ago a moment was, in hours or days, for a stall's text. */
function ago(since: string, now: number): string {
  const hours = Math.max(1, Math.floor((now - Date.parse(since)) / 3_600_000))
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`
}

/** The text of a stall item. */
export function stallText(stall: Stall, now: number): string {
  if (stall.why === 'due') return `Sub-task ${stall.name} stalled: it was due ${stall.due!.slice(0, 10)} and is still open.`
  return `Sub-task ${stall.name} stalled: nothing happened on it for ${ago(stall.since, now)}, and nothing will start it.`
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
  for (const t of tasks) {
    if (!t.silent || t.silent.owner !== viewer) continue
    const key = `silent:${t.id}@${t.silent.since}`
    const until = snoozedUntil.get(key)
    items.push({ key, kind: 'stopped', space: t.space, title: t.title, text: silentText(t.silent.since, now), since: t.silent.since, taskId: t.id, ...(until ? { until } : {}) })
  }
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
