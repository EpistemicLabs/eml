import type { SpawnQueue, SpawnRequest } from './spawn-queue.js'
import { before, inLine, type InLine } from './domain/waiting-line.js'
import type { Place } from './application/start-line.js'
import { unattended } from './domain/spawn-request.js'
import type { WorkerTurnOf } from './pty-bridge.js'
import { IDLE_MS } from './domain/session-lifecycle.js'

/**
 * Workers start without a cockpit tab. A worker a session asked for starts right
 * away without a pane and shows in the sidebar under its parent; a pane opened
 * later joins it. One asked for with `open` goes to the open tabs first
 * (spawn-queue.ts); when no tab follows the requests, or none claims it within
 * GRACE_MS, the host starts that one without a pane too.
 *
 * A terminal worker that is not working and has been quiet for the idle time
 * (Settings › Preferences › Sessions) is ended, and a chat session whose time is up
 * (chatSessionShouldStop) too; a working one never. New workers wait in the
 * one waiting line (application/start-line.ts) while the machine has no room,
 * or someone waits longer.
 * An ended worker stays in the sidebar, resumable with a click.
 * The host's own requests (no requesting session) always wait for a tab.
 * Right before a request becomes a process it is checked once more (`stale`): a task runner request whose task
 * someone took over meanwhile is revoked instead of started (domain/task-lease.ts staleRunnerRequest).
 */

export const GRACE_MS = 15_000
const SWEEP_MS = 60_000

export interface WorkerBridge {
  startWorker(request: SpawnRequest): string | null
  sweepIdleWorkers(idleMs: number, turnOf: WorkerTurnOf): number
  /** A place for the request, or null: it waits, for its turn or for room (application/start-line.ts). */
  place(request: SpawnRequest): Place | null
}

export interface WorkerStartDeps {
  spawns: SpawnQueue
  bridge: WorkerBridge
  /** The turn state of a session (turn-state.ts) and since when it holds. */
  turnOf: WorkerTurnOf
  log: (line: string) => void
  /** Why a queued request must not start any more (fencing, domain/task-lease.ts), or null when it may. */
  stale?: (request: SpawnRequest) => string | null
  /** True while the cockpit is locked without an EML account login (account-gate.ts): requests wait. */
  locked?: () => boolean
  /** True while the request's space switches its subscriptions (application/space-use.ts): it waits in line until that is done. */
  switching?: (request: SpawnRequest) => boolean
  graceMs?: number
  /** How long a quiet worker keeps its process; read at every sweep. */
  idleMs?: () => number
  sweepMs?: number
  now?: () => number
}

export class WorkerStarter {
  private timer: NodeJS.Timeout | null = null
  private readonly graceMs: number
  private readonly now: () => number

  constructor(private deps: WorkerStartDeps) {
    this.graceMs = deps.graceMs ?? GRACE_MS
    this.now = deps.now ?? Date.now
  }

  /** Follow new requests and check the queue and idle workers every SWEEP_MS. */
  start(): void {
    this.deps.spawns.on('spawn', (request: SpawnRequest) => {
      if (!unattended(request)) return
      if (!request.open || this.deps.spawns.watchers() === 0) this.tick()
      else setTimeout(() => this.tick(), this.graceMs).unref()
    })
    this.timer = setInterval(() => this.tick(), this.deps.sweepMs ?? SWEEP_MS)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** End idle workers, then start the requests that are due, oldest first, while there is room. */
  tick(): void {
    const ended = this.deps.bridge.sweepIdleWorkers(this.deps.idleMs?.() ?? IDLE_MS, this.deps.turnOf)
    if (ended > 0) this.deps.log(`[worker] stopped ${ended} idle session(s)`)
    if (this.deps.locked?.()) return
    for (const request of this.due()) {
      if (this.deps.switching?.(request)) continue
      const stale = this.deps.stale?.(request) ?? null
      if (stale) {
        // The queue's 'revoked' event carries why; the host logs it there.
        this.deps.spawns.revoke(request.id, stale)
        continue
      }
      const place = this.deps.bridge.place(request)
      if (!place) continue
      let started = false
      try {
        if (!this.deps.spawns.claim(request.id)) continue
        const problem = this.deps.bridge.startWorker(request)
        started = problem === null
        if (problem) this.deps.log(`[worker] could not start ${request.id}: ${problem}`)
        else this.deps.log(`[worker] started ${request.id} without a pane (no tab took it)`)
      } finally {
        place.done(started)
      }
    }
  }

  /** The requests that wait for a place. */
  waiting(): InLine[] {
    return this.due().map(inLine)
  }

  /** What the host may start now, oldest first: no tab is left the time to take it. */
  private due(): SpawnRequest[] {
    const noTabs = this.deps.spawns.watchers() === 0
    return this.deps.spawns.list()
      .filter((request) => unattended(request))
      .filter((request) => !request.open || noTabs || this.now() - Date.parse(request.createdAt) >= this.graceMs)
      .sort((a, b) => before(inLine(a), inLine(b)))
  }
}
