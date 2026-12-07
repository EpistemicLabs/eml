import {
  answeredSince, NO_FILE_RESTORE, refusalMessage, restoredOf, restoreNote, retryable, rewindTargets, rewoundNotice,
  type FileRestore, type PendingRewind, type RestoredMessage, type RewindPoint, type RewindRefusal, type SentMessage,
} from '../domain/rewind.js'
import type { RuntimeEvent } from '../domain/session-runtime.js'

/**
 * Rewinds a chat session (domain/rewind.ts): lists the messages it can go back to before, goes back in the files,
 * the conversation or both, and takes back a message the agent has not read yet. The chat bridge runs it for a client
 * that asked (chat-bridge.ts); no agent tool reaches it.
 *
 * A rewind first stops a running turn, then restores the files (a failure there changes nothing), then goes back in
 * the conversation: the session's process starts again at the rewind point, which the ledger keeps until the next
 * message lands, and every view reads the conversation in again.
 */

/** How many points a page of the list holds. */
export const POINTS_PAGE = 30

export interface RewindDeps {
  /** The session's runtime can rewind (its factory's rewindPoint). */
  supported: boolean
  /** The session's log, as its views have it. */
  events(): RuntimeEvent[]
  /** When the message was sent (epoch ms); null when that is not known. */
  sentAt(messageId: string): number | null
  /** A moment as the chat names it ("08:21"). */
  timeLabel(at: number): string
  /** A rewind of the session starts; false when one runs already. */
  begin(): boolean
  end(): void
  /** A turn runs. */
  running(): boolean
  /** A process runs the session now: a preview of the files does not start one. */
  live(): boolean
  /** Stops the running turn and waits for its end; false when it has not ended in time. */
  interrupt(): Promise<boolean>
  previewFiles(messageId: string): Promise<FileRestore>
  restoreFiles(messageId: string): Promise<FileRestore>
  /** Where the stored conversation goes on from without the message; null when it does not hold it. */
  rewindPoint(messageId: string): Promise<RewindPoint | null>
  /** Keeps the rewind for every start until the next message lands (the ledger); null clears it. */
  setPending(pending: PendingRewind | null): void
  /** Closes the session's process; resolves once it has exited. */
  close(): Promise<void>
  /** Starts the session's process at the rewind point, or plainly (null). `refused`: the agent CLI refused the point; `failed`: it did not start. */
  start(rewind: RewindPoint | null): Promise<'started' | 'refused' | 'failed'>
  /** Every view of the session starts over from the stored conversation. Before a start, so what the new process says comes after it. */
  replay(): Promise<void>
  /** A line in the chat, for everyone on it. */
  notice(text: string): void
  /** Goes to the agent with its next prompt. */
  tellAgent(note: string): void
  /** Takes back a message the agent has not read; false when it has. */
  withdraw(messageId: string): Promise<boolean>
  /** The message was taken back: it leaves the views and the messages that wait. */
  withdrawn(messageId: string): void
  /** A line in the host's log: what happened, never what a message says. */
  log(line: string): void
  /** The messages sent that the agent has not taken up yet, oldest first. */
  waiting(): string[]
  /** The agent has taken the message up (its turn started for it). */
  taken(messageId: string): boolean
  /** The messages the agent CLI joined with this one into one, oldest first; the message alone when none. */
  mergedWith(messageId: string): string[]
}

export interface RewindRequest {
  messageId: string
  conversation: boolean
  code: boolean
  /** Take back the message of a running turn only while nothing came of it (Esc, Stop): else it is just stopped. */
  onlyUnanswered?: boolean
}

/**
 * A rewind point as the menu lists it: `time` ISO, null when not known; `code`: what restoring the files changes, null
 * when nobody looked (no process runs the session; previewRewindPoint looks for the one picked).
 */
export interface RewindPointRow {
  id: string
  text: string
  time: string | null
  code: FileRestore | null
}

export type RewindAnswer =
  /** `restored`: what goes back into the message box; `code`: what the files' restore changed. */
  | { ok: true; restored: RestoredMessage; code?: FileRestore }
  /** `codeRestored`: the files went back, though the rest did not; `restored`: messages taken back all the same, for the box. */
  | { ok: false; reason: RewindRefusal; retryable: boolean; message: string; codeRestored?: FileRestore; restored?: RestoredMessage }

const NOTHING: RestoredMessage = { text: '', files: [], images: 0 }

function refuse(reason: RewindRefusal, codeRestored?: FileRestore): RewindAnswer {
  return { ok: false, reason, retryable: retryable(reason), message: refusalMessage(reason, !!codeRestored), ...(codeRestored ? { codeRestored } : {}) }
}

/**
 * The messages the agent CLI stored as one with this one, oldest first: messages that waited together become one,
 * under the last one's id. Each is the user's own; the message alone when it was not joined.
 */
function joinedWith(deps: RewindDeps, targets: SentMessage[], messageId: string): SentMessage[] {
  const group = deps.mergedWith(messageId).flatMap((id) => targets.filter((target) => target.id === id))
  return group.length > 0 ? group : targets.filter((target) => target.id === messageId)
}

/** The messages that are points, newest first: joined messages are one, under the id the agent CLI stored them by. */
function pointTargets(deps: RewindDeps, all: SentMessage[]): SentMessage[] {
  return all.filter((message) => joinedWith(deps, all, message.id).at(-1)?.id === message.id)
}

function rowOf(deps: RewindDeps, all: SentMessage[], message: SentMessage, code: FileRestore | null): RewindPointRow {
  const at = deps.sentAt(message.id)
  return { id: message.id, text: restoredOf(...joinedWith(deps, all, message.id)).text, time: at === null ? null : new Date(at).toISOString(), code }
}

/** The messages to rewind to, newest first, a page after the message `before` (null: from the newest). */
export async function listRewindPoints(deps: RewindDeps, before: string | null): Promise<{ points: RewindPointRow[]; more: boolean }> {
  if (!deps.supported) return { points: [], more: false }
  const all = rewindTargets(deps.events())
  const targets = pointTargets(deps, all)
  const from = before === null ? 0 : targets.findIndex((message) => message.id === before) + 1
  // The message the page goes on after is gone (a rewind dropped it): nothing comes after it.
  if (before !== null && from === 0) return { points: [], more: false }
  const points: RewindPointRow[] = []
  // A list is no reason to wake a session: without a process, the files are looked at for the point picked.
  const live = deps.live()
  for (const message of targets.slice(from, from + POINTS_PAGE)) {
    points.push(rowOf(deps, all, message, live ? await deps.previewFiles(message.id).catch(() => NO_FILE_RESTORE) : null))
  }
  return { points, more: targets.length > from + POINTS_PAGE }
}

/**
 * The point the user picked, with what restoring its files would change. The user asked, so a session without a
 * process starts for it as any other start does; not while a rewind runs. `code` null: it could not be looked at.
 * Null when the message is no point.
 */
export async function previewRewindPoint(deps: RewindDeps, messageId: string): Promise<RewindPointRow | null> {
  if (!deps.supported) return null
  const all = rewindTargets(deps.events())
  const message = pointTargets(deps, all).find((target) => target.id === messageId)
  if (!message) return null
  if (!deps.begin()) return rowOf(deps, all, message, null)
  try {
    return rowOf(deps, all, message, await deps.previewFiles(messageId).catch(() => null))
  } finally {
    deps.end()
  }
}

/**
 * Goes back to before a message of the user's: in the files, the conversation or both. Messages that still wait
 * behind it are taken back first and come back into the box after it, whatever happens to the rewind.
 */
export async function rewindSession(deps: RewindDeps, request: RewindRequest): Promise<RewindAnswer> {
  if (!deps.supported) return refuse('unsupported')
  const targets = rewindTargets(deps.events())
  const group = joinedWith(deps, targets, request.messageId)
  const stored = group.at(-1)
  if (!stored) return refuse('unknown_message')
  // The id the agent CLI keeps the message under: its rewind point, its checkpoint, the turn it drops.
  const messageId = stored.id
  if (!deps.begin()) return refuse('busy')
  // Messages that waited behind it and were taken back: they come back into the box, whatever happens.
  const waited: SentMessage[] = []
  const given = (): RestoredMessage => restoredOf(...group, ...waited)
  const withWaited = (answer: RewindAnswer): RewindAnswer => (answer.ok || waited.length === 0 ? answer : { ...answer, restored: restoredOf(...waited) })
  try {
    // A take-back of a turn that has answered already is only a stop: what waits behind it stays.
    if (request.onlyUnanswered && answeredSince(deps.events(), messageId)) {
      if (deps.running() && !(await deps.interrupt())) return refuse('still_running')
      return refuse('answered')
    }
    if (request.conversation) {
      // Newest first: what comes before the message's oldest part in the list was sent after it.
      const later = new Set(targets.slice(0, targets.indexOf(group[0])).map((target) => target.id))
      for (const id of deps.waiting()) {
        const message = targets.find((target) => target.id === id)
        if (!message || !later.has(id) || group.includes(message)) continue
        if (await deps.withdraw(id).catch(() => false)) {
          deps.withdrawn(id)
          waited.push(message)
        }
      }
    }
    // A take-back of a message the agent CLI still holds: it never ran, nothing else changes.
    if (request.onlyUnanswered && deps.waiting().includes(messageId) && await deps.withdraw(messageId).catch(() => false)) {
      deps.withdrawn(messageId)
      return { ok: true, restored: given() }
    }
    // Nothing is restored while the turn may still change files or the conversation.
    if (deps.running() && !(await deps.interrupt())) return withWaited(refuse('still_running'))
    // Taking back the message of a turn: once anything came of it, the stop is all that happens.
    if (request.onlyUnanswered && answeredSince(deps.events(), messageId)) return withWaited(refuse('answered'))
    // Read before anything changes: a message the stored conversation does not hold leaves everything as it was.
    const found = request.conversation ? await deps.rewindPoint(messageId) : null
    if (request.conversation && !found) {
      if (!request.onlyUnanswered) return withWaited(refuse('unknown_message'))
      // Stopped before the agent CLI wrote it down: it is in no conversation, so it just comes back.
      if (!deps.taken(messageId)) {
        deps.withdrawn(messageId)
        return { ok: true, restored: given() }
      }
      return withWaited(refuse('stopped'))
    }
    let code: FileRestore | undefined
    if (request.code) {
      const preview = await deps.previewFiles(messageId).catch(() => null)
      if (!preview) return withWaited(refuse('code_failed'))
      if (preview.state === 'unavailable') return withWaited(refuse('no_checkpoint'))
      if (preview.state === 'changes') {
        const restored = await deps.restoreFiles(messageId).catch(() => null)
        if (!restored) return withWaited(refuse('code_failed'))
        if (restored.state === 'unavailable') return withWaited(refuse('no_checkpoint'))
      }
      code = preview
    }
    const at = deps.sentAt(messageId)
    const time = at === null ? null : deps.timeLabel(at)
    const files = code?.files.length ?? 0
    if (!found) {
      if (files > 0) deps.tellAgent(restoreNote(files))
      deps.notice(rewoundNotice(time, false, files))
      return { ok: true, restored: NOTHING, ...(code ? { code } : {}) }
    }
    // Only the take-back names the turn it drops: the agent CLI then checks that nothing else goes with it.
    const point: RewindPoint = found.at !== null && request.onlyUnanswered ? { at: found.at, dropsTurn: messageId } : found
    deps.setPending({ messageId, point })
    let started: 'started' | 'refused' | 'failed'
    try {
      await deps.close()
      await deps.replay()
      started = await deps.start(point)
    } catch {
      started = 'failed'
    }
    if (started !== 'started') {
      // The whole conversation stays: a refusal is final for this point, and a failed start is tried again by the user.
      deps.setPending(null)
      await backToWhole(deps)
      return withWaited(refuse(started === 'refused' ? 'refused' : 'start_failed', code))
    }
    deps.notice(rewoundNotice(time, true, files))
    return { ok: true, restored: given(), ...(code ? { code } : {}) }
  } finally {
    deps.end()
  }
}

/** After a rewind that did not happen: the views show the whole conversation again, and the session starts plainly. */
async function backToWhole(deps: RewindDeps): Promise<void> {
  try {
    await deps.close()
    await deps.replay()
    await deps.start(null)
  } catch (error) {
    deps.log(`going back to the whole conversation after a rewind failed: ${error instanceof Error ? error.message : 'unknown error'}`)
  }
}

/** Takes back a message the agent has not read yet: it goes back into the box. */
export async function withdrawMessage(deps: RewindDeps, messageId: string): Promise<RewindAnswer> {
  if (!deps.supported) return refuse('unsupported')
  const message = rewindTargets(deps.events()).find((target) => target.id === messageId)
  if (!message) return refuse('unknown_message')
  if (!deps.begin()) return refuse('busy')
  try {
    let taken: boolean
    try {
      taken = !(await deps.withdraw(messageId))
    } catch (error) {
      deps.log(`withdrawal failed: ${error instanceof Error ? error.message : 'unknown error'}`)
      return refuse('withdraw_failed')
    }
    if (taken) return refuse('already_taken')
    deps.withdrawn(messageId)
    return { ok: true, restored: restoredOf(message) }
  } finally {
    deps.end()
  }
}
