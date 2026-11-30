/**
 * The one line of everything the cockpit starts on its own: new workers and task runs, scheduled runs and wake-ups,
 * channel messages, and messages from one session to a stopped one. Whoever became ready first starts first; there
 * are no priorities, every place is the same size. What the user writes or starts themselves does not wait in it.
 */

/** Why nothing starts right now; null: there is room. */
export type RoomReason = 'cap' | 'memory' | null

export interface InLine {
  /** Names the one waiting: a request's, a run's or a message's id. */
  key: string
  /** Since when it could have started (epoch ms). */
  since: number
}

/** Longest waiting first; the same moment is settled by the key, so the order never changes by itself. */
export function inOrder(line: readonly InLine[]): InLine[] {
  return [...line].sort((a, b) => a.since - b.since || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** Whether nobody in the line waits longer than this one. */
export function isFirst(line: readonly InLine[], one: InLine): boolean {
  return inOrder([...line.filter((other) => other.key !== one.key), one])[0].key === one.key
}

/** A queued start's place in the line: from when it was asked for. */
export const inLine = (request: { id: string; createdAt: string }): InLine => ({ key: request.id, since: Date.parse(request.createdAt) })
