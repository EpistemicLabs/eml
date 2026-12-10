import { describe, expect, it } from 'vitest'
import { historyFrames } from '../src/domain/history-frames.js'
import type { StoredEvent } from '../src/domain/session-runtime.js'

const stored = (seq: number, text = 'x'): StoredEvent => ({ seq, event: { kind: 'notice', text } })
const bytes = (one: StoredEvent) => Buffer.byteLength(JSON.stringify(one))

describe('historyFrames', () => {
  it('an empty history is still one frame, so the view knows it has all of it', () => {
    expect(historyFrames(3, [], 100)).toEqual([{ type: 'history', epoch: 3, events: [], last: true }])
  })

  it('splits at the byte budget, keeps order and numbers, and marks only the final frame', () => {
    const log = [1, 2, 3, 4, 5].map((seq) => stored(seq))
    const frames = historyFrames(7, log, bytes(log[0]) * 2)
    expect(frames.map((frame) => frame.events.map((one) => one.seq))).toEqual([[1, 2], [3, 4], [5]])
    expect(frames.map((frame) => frame.last)).toEqual([false, false, true])
    expect(frames.every((frame) => frame.type === 'history' && frame.epoch === 7)).toBe(true)
    expect(frames.flatMap((frame) => frame.events)).toEqual(log)
  })

  it('counts bytes, not characters', () => {
    const log = [stored(1, 'ü'.repeat(40)), stored(2, 'ü'.repeat(40))]
    expect(historyFrames(1, log, JSON.stringify(log).length)).toHaveLength(2)
  })

  it('an event over the budget on its own goes alone', () => {
    const log = [stored(1), stored(2, 'y'.repeat(500)), stored(3)]
    expect(historyFrames(1, log, 100).map((frame) => frame.events.map((one) => one.seq))).toEqual([[1], [2], [3]])
  })
})
