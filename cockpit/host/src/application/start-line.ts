import { inOrder, isFirst, type InLine, type RoomReason } from '../domain/waiting-line.js'

/** A place someone got: held until what it was for runs (or did not start). */
export interface Place {
  /** `ran`: what it was for runs; false gives back what it was counted with. Only the first call counts. */
  done(ran?: boolean): void
}

/** The machine's room (application/start-worker.ts). Asking changes nothing; taking may stop a session at rest. */
export interface Room {
  /** Why there is no room for one more beside `held` places given and not yet seen running; null: there is. */
  reason(held: number): RoomReason
  /** Make the room certain; false when it is gone by now. */
  take(held: number): boolean
  /** What a place was taken for did not start: it takes no memory. */
  giveBack?(): void
}

export interface StartLineDeps {
  room: Room
  log: (line: string) => void
  now?: () => number
}

const CHECK_MS = 30_000
const POKE_MS = 500
/** Who asks again by itself keeps its turn this long without asking; after that it does not hold the line up. */
export const HOLD_MS = 90_000

/**
 * Gives out the places, one line for all. It keeps no list of its own: what waits is asked of those who hold it
 * (`add`), so one that is revoked, ended or started is not in the line any more. A place goes only to the one that
 * waits longest, and a session at rest is stopped for it only then.
 *
 * When a place may be free (a turn or a session ended, something new waits, one was given out) and every CHECK_MS
 * (memory came back, a session has been quiet for long enough) those who wait are called to ask.
 */
export class StartLine {
  private readonly sources: Array<() => readonly InLine[]> = []
  private readonly callers: Array<() => void> = []
  /** Askers that keep no list: they ask again by themselves. */
  private readonly asked = new Map<string, { since: number; at: number; waits: () => boolean; taskId: string | null }>()
  private held = 0
  private timer: NodeJS.Timeout | null = null
  private soon: NodeJS.Timeout | null = null
  private said = ''
  private readonly now: () => number

  constructor(private deps: StartLineDeps) {
    this.now = deps.now ?? Date.now
  }

  /** `waiting`: what waits there now. `call`: ask for places now. */
  add(waiting: () => readonly InLine[], call: () => void): void {
    this.sources.push(waiting)
    this.callers.push(call)
  }

  start(): void {
    this.timer = setInterval(() => this.callAll(), CHECK_MS)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.soon) clearTimeout(this.soon)
    this.timer = this.soon = null
  }

  /** A place may be free: those who wait are called in a moment, once for several. */
  poke(): void {
    if (this.soon || this.list().length === 0) return
    this.soon = setTimeout(() => { this.soon = null; if (this.reason() === null) this.callAll() }, POKE_MS)
    this.soon.unref()
  }

  /** What waits, longest first. */
  list(): InLine[] {
    const listed = this.sources.flatMap((source) => source())
    for (const [key, { at, waits }] of this.asked) if (this.now() - at > HOLD_MS || !waits()) this.asked.delete(key)
    return inOrder([...listed, ...[...this.asked].map(([key, { since, taskId }]) => ({ key, since, kind: 'resume' as const, ...(taskId ? { taskId } : {}) }))])
  }

  /** Why nothing starts right now; null: there is room. */
  reason(): RoomReason {
    return this.deps.room.reason(this.held)
  }

  /** Places given whose session does not run yet. */
  given(): number {
    return this.held
  }

  /** A place for this one, or null: someone waits longer, or there is no room. */
  take(one: InLine): Place | null {
    const line = this.list()
    if (!isFirst(line, one) || this.reason() !== null || !this.deps.room.take(this.held)) {
      this.say(one, line)
      return null
    }
    return this.give()
  }

  /** As `take`, for one that keeps no list and asks again by itself: its turn counts from when it first asked. `waits`: it still needs a place. */
  takeOrHold(key: string, waits: () => boolean, taskId: string | null = null): Place | null {
    const at = this.now()
    const since = this.asked.get(key)?.since ?? at
    const place = this.take({ key, since, kind: 'resume' })
    if (place) this.asked.delete(key)
    else this.asked.set(key, { since, at, waits, taskId })
    return place
  }

  /** A place ahead of the line: a session that had one before a restart. */
  takeAhead(): Place | null {
    return this.reason() === null && this.deps.room.take(this.held) ? this.give() : null
  }

  private give(): Place {
    this.held += 1
    let open = true
    return {
      done: (ran = true) => {
        if (!open) return
        open = false
        this.held -= 1
        if (!ran) this.deps.room.giveBack?.()
        this.poke()
      },
    }
  }

  private callAll(): void {
    for (const call of this.callers) {
      try {
        call()
      } catch (err) {
        this.deps.log(`[line] ${(err as Error).message}`)
      }
    }
  }

  /** Said when it changes, not at every look. */
  private say(one: InLine, line: readonly InLine[]): void {
    const order = inOrder([...line.filter((other) => other.key !== one.key), one])
    const why = this.reason()
    const text = `${order.map((o) => o.key.slice(0, 16)).join(' ')} ${why}`
    if (text === this.said) return
    this.said = text
    this.deps.log(`[line] ${order.length} wait(s), first ${order[0].key}: ${why === 'cap' ? 'the running cap is reached and every session is busy' : why === 'memory' ? 'too little free memory' : 'a place is free for the first'}`)
  }
}
