import { describe, expect, it } from 'vitest'
import { LineView } from '../src/application/line-view.js'
import type { InLine, LineRoom } from '../src/domain/waiting-line.js'

// What the board and Settings show of the waiting line, and when the board is read again for it.

const setup = () => {
  const state = { list: [] as InLine[], room: { reason: 'cap', running: 5, cap: 5 } as LineRoom, asked: 0, refreshed: 0, answers: true }
  const view = new LineView({
    list: () => state.list, room: () => { state.asked += 1; return state.room },
    taskName: (id) => (id === 't' ? 'Daily brief' : null), title: (key) => (key === 'b' ? 'A worker' : null),
    refresh: async () => { state.refreshed += 1; return state.answers },
  })
  return { state, view }
}

describe('the waiting line as it is shown', () => {
  it('asks for the room once per board, and not at all while nothing waits', () => {
    const { state, view } = setup()
    expect(view.places().size).toBe(0)
    expect(state.asked).toBe(0)
    state.list = [{ key: 'a', since: 1, kind: 'run', taskId: 't' }, { key: 'b', since: 2, kind: 'start', taskId: 'u' }]
    expect(view.places().get('u')).toEqual({ position: 2, reason: 'cap', running: 5, cap: 5 })
    expect(state.asked).toBe(1)
  })

  it('names a row by its task, else by its own title', () => {
    const { state, view } = setup()
    state.list = [{ key: 'a', since: 1, kind: 'run', taskId: 't' }, { key: 'b', since: 2, kind: 'start', taskId: 'unknown' }, { key: 'c', since: 3, kind: 'message' }]
    expect(view.rows()).toEqual({ ...state.room, waiting: [
      { key: 'a', kind: 'run', name: 'Daily brief' }, { key: 'b', kind: 'start', name: 'A worker' }, { key: 'c', kind: 'message', name: null },
    ] })
  })

  it('has the board read again when the line or the room changed, and once when it emptied', async () => {
    const { state, view } = setup()
    const check = async (times = 3) => { for (let i = 0; i < times; i += 1) await view.check(); return state.refreshed }
    expect(await check()).toBe(0)
    state.list = [{ key: 'a', since: 1, kind: 'run' }]
    expect(await check()).toBe(1)
    state.room = { ...state.room, reason: 'memory' }
    expect(await check()).toBe(2)
    state.list = []
    expect(await check()).toBe(3)
  })

  it('tries again when the board could not be read or nobody looked', async () => {
    const { state, view } = setup()
    state.list = [{ key: 'a', since: 1, kind: 'run' }]
    state.answers = false
    await view.check()
    state.answers = true
    await view.check()
    await view.check()
    expect(state.refreshed).toBe(2)
  })
})
