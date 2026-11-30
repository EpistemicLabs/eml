/**
 * The one line of everything the cockpit starts on its own: new workers and task runs, scheduled runs and wake-ups,
 * channel messages, and messages from one session to a stopped one. Whoever became ready first starts first; there
 * are no priorities, every place is the same size. The user's own messages and their own sessions do not wait in it;
 * what they hand to an agent does, like a task they delegate, a task run or a run by hand.
 */

/** Why nothing starts right now; null: there is room. */
export type RoomReason = 'cap' | 'memory' | null

export interface InLine {
  /** Names the one waiting: a request's, a run's or a message's id. */
  key: string
  /** Since when it could have started (epoch ms). */
  since: number
}

/** Negative when `a` waits longer. Everyone who asks for places in turn goes by this one order. */
export const before = (a: InLine, b: InLine): number => a.since - b.since || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/** Longest waiting first; the same moment is settled by the key, so the order never changes by itself. */
export function inOrder(line: readonly InLine[]): InLine[] {
  return [...line].sort(before)
}

/** Whether nobody in the line waits longer than this one. */
export function isFirst(line: readonly InLine[], one: InLine): boolean {
  const others = line.filter((other) => other.key !== one.key)
  // A newcomer does not pass one already in the line that came in the same moment.
  const listed = others.length < line.length
  return others.every((other) => (listed ? before(one, other) < 0 : one.since < other.since))
}

/** A queued start's place in the line: from when it was asked for. */
export const inLine = (request: { id: string; createdAt: string }): InLine => ({ key: request.id, since: Date.parse(request.createdAt) })
