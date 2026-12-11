import type { StoredEvent } from './session-runtime.js'

/** A slice of a session's log sent as history; the view folds all of them at once when the `last` one is in. */
export type HistoryFrame = {
  type: 'history'
  epoch: number
  events: StoredEvent[]
  last: boolean
}

/**
 * The events as frames of at most `budget` bytes of events each, in order; an event over the budget goes alone.
 * Always at least one frame, with `last`, so an empty history is told too.
 */
export function historyFrames(epoch: number, stored: StoredEvent[], budget: number): HistoryFrame[] {
  const chunks: StoredEvent[][] = []
  let chunk: StoredEvent[] = []
  let size = 0
  for (const one of stored) {
    const bytes = Buffer.byteLength(JSON.stringify(one))
    if (chunk.length > 0 && size + bytes > budget) {
      chunks.push(chunk)
      chunk = []
      size = 0
    }
    chunk.push(one)
    size += bytes
  }
  chunks.push(chunk)
  return chunks.map((events, index) => ({ type: 'history', epoch, events, last: index === chunks.length - 1 }))
}
