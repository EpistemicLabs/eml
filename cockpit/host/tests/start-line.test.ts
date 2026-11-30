import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HOLD_MS, StartLine } from '../src/application/start-line.js'
import type { InLine, RoomReason } from '../src/domain/waiting-line.js'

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

  beforeEach(() => {
    places = 0; why = 'cap'; taken = 0; now = 1_000_000; requests = []; runs = []; calls = 0; logged = []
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
    requests = [{ key: 'request', since: 20 }]
    runs = [{ key: 'run', since: 10 }]
    places = 1
    expect(started(requests[0])).toBe(false)
    expect(started(runs[0])).toBe(true)
    places = 2
    expect(started(requests[0])).toBe(true)
  })

  it('new requests arriving all the time do not starve one that waits', () => {
    runs = [{ key: 'old', since: 1 }]
    for (let i = 0; i < 50; i += 1) {
      requests = [...requests, { key: `new-${i}`, since: 100 + i }]
      expect(started(requests[i])).toBe(false)
    }
    places = 1
    expect(started(requests[49])).toBe(false)
    expect(started(runs[0])).toBe(true)
  })

  it('a place given out counts until what it is for runs: the next one does not get the same place', () => {
    requests = [{ key: 'a', since: 1 }, { key: 'b', since: 2 }]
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
    expect(line.takeOrHold('resume')).toBeNull()
    now += 1000
    requests = [{ key: 'later', since: now }]
    places = 1
    expect(line.take(requests[0])).toBeNull()
    now += HOLD_MS + 1
    expect(line.take(requests[0])).not.toBeNull()
  })

  it('its turn counts from the first time it asked', () => {
    expect(line.takeOrHold('resume')).toBeNull()
    now += 1000
    requests = [{ key: 'later', since: now }]
    now += 1000
    places = 1
    const place = line.takeOrHold('resume')
    expect(place).not.toBeNull()
    place!.done()
    expect(line.list().map((o) => o.key)).toEqual(['later'])
  })

  it('a session that had a place before a restart goes ahead of the line, but not without room', () => {
    requests = [{ key: 'waits', since: 1 }]
    expect(line.takeAhead()).toBeNull()
    places = 1
    expect(line.takeAhead()).not.toBeNull()
  })

  it('asking makes no room unless the one who asks gets the place', () => {
    let made = 0
    const asking = new StartLine({ log: () => {}, room: { reason: () => null, take: () => { made += 1; return true } } })
    asking.add(() => [{ key: 'first', since: 1 }], () => {})
    expect(asking.take({ key: 'second', since: 2 })).toBeNull()
    expect(made).toBe(0)
    expect(asking.take({ key: 'first', since: 1 })).not.toBeNull()
    expect(made).toBe(1)
  })

  it('says why, cap or memory, once and not at every look', () => {
    requests = [{ key: 'a', since: 1 }]
    for (let i = 0; i < 5; i += 1) line.take(requests[0])
    expect(logged).toEqual(['[line] 1 wait(s), first a: the running cap is reached and every session is busy'])
    why = 'memory'
    line.take(requests[0])
    expect(logged[1]).toContain('too little free memory')
  })

  it('calls those who wait once for several pokes, and nobody when nothing waits', async () => {
    const until = () => new Promise((resolve) => setTimeout(resolve, 600))
    line.poke()
    await until()
    expect(calls).toBe(0)
    runs = [{ key: 'run', since: 1 }]
    line.poke()
    line.poke()
    await until()
    expect(calls).toBe(2)
    line.stop()
  })
})
