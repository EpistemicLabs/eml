/**
 * The one line of everything the cockpit starts on its own: new workers and task runs, scheduled runs and wake-ups,
 * channel messages, and messages from one session to a stopped one. Whoever became ready first starts first; there
 * are no priorities, every place is the same size. The user's own messages and their own sessions do not wait in it;
 * what they hand to an agent does, like a task they set autonomous, a task run or a run by hand.
 */

/** Why nothing starts right now; null: there is room. */
export type RoomReason = 'cap' | 'memory' | null

export interface InLine {
  /** Names the one waiting: a request's, a run's or a message's id. */
  key: string
  /** Since when it could have started (epoch ms). */
  since: number
  /** What it is, for a person reading the line. */
  kind: LineKind
  /** The task it is for, when it is for one. */
  taskId?: string
}

export type LineKind = 'start' | 'run' | 'schedule' | 'channel' | 'message' | 'answer' | 'resume'

/** Why nothing starts, and how full it is; `running` counts a place given whose session is only starting. */
export interface LineRoom { reason: RoomReason; running: number; /** 0: no cap. */ cap: number }

/** Where one thing stands in the line, as the board says it: 1 is next. */
export interface LinePlace extends LineRoom { position: number }

export interface LineRow { key: string; name: string | null; kind: LineKind }

/** The place of each task, by the first of it that waits (it may hold several: a run and a message). */
export function placesByTask(line: readonly InLine[], room: LineRoom): Map<string, LinePlace> {
  const places = new Map<string, LinePlace>()
  line.forEach(({ taskId }, index) => {
    if (taskId && !places.has(taskId)) places.set(taskId, { position: index + 1, ...room })
  })
  return places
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
export const inLine = (request: { id: string; createdAt: string; taskId?: string }): InLine =>
  ({ key: request.id, since: Date.parse(request.createdAt), kind: 'start', ...(request.taskId ? { taskId: request.taskId } : {}) })
