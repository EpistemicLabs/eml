import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOLD_MS, StartLine } from '../src/application/start-line.js'
import { placesByTask, type InLine, type RoomReason } from '../src/domain/waiting-line.js'

// One line for all who wait: the longest waiting one gets the place, and only then is room made for it.

describe('the waiting line', () => {
  let places: number
  let why: Exclude<RoomReason, null>
  let taken: number
  let now: number
  let requests: InLine[]
  let runs: InLine[]
  let calls: number
  let logged: string[]
  let line: StartLine
  let waits: boolean

  beforeEach(() => {
    places = 0; why = 'cap'; taken = 0; now = 1_000_000; requests = []; runs = []; calls = 0; logged = []; waits = true
    line = new StartLine({
      now: () => now, log: (l) => logged.push(l),
      room: { reason: (held) => (places - taken - held > 0 ? null : why), take: (held) => places - taken - held > 0 },
    })
    line.add(() => requests, () => { calls += 1 })
    line.add(() => runs, () => { calls += 1 })
  })

  afterEach(() => line.stop())

  const started = (one: InLine) => {
    const place = line.take(one)
    if (!place) return false
    taken += 1
    place.done()
    requests = requests.filter((r) => r.key !== one.key)
    runs = runs.filter((r) => r.key !== one.key)
    return true
  }

  it('the longest waiting one gets the place, whichever kind it is', () => {
    requests = [{ key: 'request', since: 20, kind: 'start' }]
    runs = [{ key: 'run', since: 10, kind: 'run' }]
    places = 1
    expect(started(requests[0])).toBe(false)
    expect(started(runs[0])).toBe(true)
    places = 2
    expect(started(requests[0])).toBe(true)
  })

  it('new requests arriving all the time do not starve one that waits', () => {
    runs = [{ key: 'old', since: 1, kind: 'run' }]
    for (let i = 0; i < 50; i += 1) {
      requests = [...requests, { key: `new-${i}`, since: 100 + i, kind: 'start' }]
      expect(started(requests[i])).toBe(false)
    }
    places = 1
    expect(started(requests[49])).toBe(false)
    expect(started(runs[0])).toBe(true)
  })

  it('a place given out counts until what it is for runs: the next one does not get the same place', () => {
    requests = [{ key: 'a', since: 1, kind: 'start' }, { key: 'b', since: 2, kind: 'start' }]
    places = 1
    const place = line.take(requests[0])
    expect(place).not.toBeNull()
    requests = requests.slice(1)
    expect(line.take(requests[0])).toBeNull()
    place!.done()
    place!.done()
    expect(line.take(requests[0])).not.toBeNull()
    expect(line.take(requests[0])).toBeNull()
  })

  it('who asks again by itself keeps its turn between two tries, and gives it up when it stops asking', () => {
    expect(line.takeOrHold('resume', () => waits)).toBeNull()
    now += 1000
    requests = [{ key: 'later', since: now, kind: 'start' }]
    places = 1
    expect(line.take(requests[0])).toBeNull()
    now += HOLD_MS + 1
    expect(line.take(requests[0])).not.toBeNull()
  })

  it('its turn counts from the first time it asked', () => {
    expect(line.takeOrHold('resume', () => waits)).toBeNull()
    now += 1000
    requests = [{ key: 'later', since: now, kind: 'start' }]
    now += 1000
    places = 1
    const place = line.takeOrHold('resume', () => waits)
    expect(place).not.toBeNull()
    place!.done()
    expect(line.list().map((o) => o.key)).toEqual(['later'])
  })

  it('a session that had a place before a restart goes ahead of the line, but not without room', () => {
    requests = [{ key: 'waits', since: 1, kind: 'start' }]
    expect(line.takeAhead()).toBeNull()
    places = 1
    expect(line.takeAhead()).not.toBeNull()
  })

  it('asking makes no room unless the one who asks gets the place', () => {
    let made = 0
    const asking = new StartLine({ log: () => {}, room: { reason: () => null, take: () => { made += 1; return true } } })
    asking.add(() => [{ key: 'first', since: 1, kind: 'start' }], () => {})
    expect(asking.take({ key: 'second', since: 2, kind: 'start' })).toBeNull()
    expect(made).toBe(0)
    expect(asking.take({ key: 'first', since: 1, kind: 'start' })).not.toBeNull()
    expect(made).toBe(1)
  })

  it('says why, cap or memory, once and not at every look', () => {
    requests = [{ key: 'a', since: 1, kind: 'start' }]
    for (let i = 0; i < 5; i += 1) line.take(requests[0])
    expect(logged).toEqual(['[line] 1 wait(s), first a: the running cap is reached and every session is busy'])
    why = 'memory'
    line.take(requests[0])
    expect(logged[1]).toContain('too little free memory')
  })

  it('an asker that needs no place any more holds nobody up', () => {
    expect(line.takeOrHold('resume', () => waits)).toBeNull()
    requests = [{ key: 'later', since: now + 1, kind: 'start' }]
    places = 1
    expect(line.take(requests[0])).toBeNull()
    waits = false
    expect(line.take(requests[0])).not.toBeNull()
  })

  it('a newcomer of the same moment does not pass one that is listed', () => {
    requests = [{ key: 'z-listed', since: 5, kind: 'start' }]
    places = 1
    expect(line.take({ key: 'a-newcomer', since: 5, kind: 'start' })).toBeNull()
    expect(line.take(requests[0])).not.toBeNull()
  })

  it('two of the same moment are settled by the key, so one of them is always first', () => {
    requests = [{ key: 'b', since: 5, kind: 'start' }, { key: 'a', since: 5, kind: 'start' }]
    places = 1
    expect(line.take(requests[0])).toBeNull()
    expect(line.take(requests[1])).not.toBeNull()
  })

  it('calls on those who wait every 30 seconds, and when a place given is settled', () => {
    vi.useFakeTimers()
    try {
      line.start()
      vi.advanceTimersByTime(60_000)
      expect(calls).toBe(4)
      line.stop()
      vi.advanceTimersByTime(60_000)
      expect(calls).toBe(4)
      requests = [{ key: 'a', since: 1, kind: 'start' }, { key: 'b', since: 2, kind: 'start' }]
      places = 2
      line.take(requests[0])!.done()
      vi.advanceTimersByTime(600)
      expect(calls).toBe(6)
    } finally {
      vi.useRealTimers()
    }
  })

  it('one who asks and throws does not keep the others from asking', async () => {
    const heard: string[] = []
    const loud = new StartLine({ log: (l) => logged.push(l), room: { reason: () => null, take: () => true } })
    loud.add(() => [{ key: 'a', since: 1, kind: 'start' }], () => { throw new Error('broken') })
    loud.add(() => [], () => heard.push('second'))
    loud.poke()
    await new Promise((resolve) => setTimeout(resolve, 600))
    loud.stop()
    expect(heard).toEqual(['second'])
    expect(logged).toContain('[line] broken')
  })

  it('what did not start gives back what it was counted with, once', () => {
    let back = 0
    const one = new StartLine({ log: () => {}, room: { reason: () => null, take: () => true, giveBack: () => { back += 1 } } })
    const failed = one.take({ key: 'a', since: 1, kind: 'start' })!
    failed.done(false)
    expect(back).toBe(1)
    failed.done(false)
    one.take({ key: 'b', since: 1, kind: 'start' })!.done()
    expect(back).toBe(1)
  })

  it('says where each task stands, by the first of it that waits', () => {
    requests = [{ key: 'a', since: 1, kind: 'start' }, { key: 'b', since: 2, kind: 'start', taskId: 't' }]
    runs = [{ key: 'c', since: 3, kind: 'run', taskId: 't' }]
    line.takeOrHold('resume', () => true, 'u')
    const room = { reason: 'cap' as const, running: 5, cap: 5 }
    expect([...placesByTask(line.list(), room)]).toEqual([['t', { position: 2, ...room }], ['u', { position: 4, ...room }]])
  })

  it('counts a place given until its session runs', () => {
    places = 1
    const place = line.take({ key: 'a', since: 1, kind: 'start' })!
    expect(line.given()).toBe(1)
    place.done()
    expect(line.given()).toBe(0)
  })

  it('calls those who wait once for several pokes, and nobody when nothing waits or nothing is free', async () => {
    const until = () => new Promise((resolve) => setTimeout(resolve, 600))
    line.poke()
    await until()
    expect(calls).toBe(0)
    runs = [{ key: 'run', since: 1, kind: 'run' }]
    line.poke()
    await until()
    expect(calls).toBe(0)
    places = 1
    line.poke()
    line.poke()
    await until()
    expect(calls).toBe(2)
    line.stop()
  })
})
