import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SpawnRequest } from './domain/spawn-request.js'
import { unattended } from './domain/spawn-request.js'
import { decideAdd, pendingHolder } from './domain/task-lease.js'

export type { SpawnRequest }

/**
 * Worker-session requests from running sessions (`cockpit-spawn`, skill
 * spawn-session). A request waits here and goes to every open tab over
 * /api/events; the first tab that claims it opens the pane next to the
 * requesting session with the prompt as the session's first message. A
 * request from a session that no tab claims in time is started by the host
 * itself, without a pane (worker-start.ts). The host's own requests (sign-in,
 * getting started, brain hygiene) wait for a tab, for a day at most. A request
 * that starts without one waits as long as it takes, and is kept in `file`
 * (waiting-starts.json, owner-only), so a host restart loses neither it nor its
 * turn in the waiting line.
 */

const MAX_AGE_MS = 24 * 60 * 60 * 1000

export class SpawnQueue extends EventEmitter {
  private pending = new Map<string, SpawnRequest>()
  private tabs = 0

  constructor(private readonly file: string | null = null, private readonly log: (line: string) => void = () => {}) {
    super()
    if (file) this.load(file)
  }

  /** An open tab follows the requests (/api/events); call the returned function when it leaves. */
  watch(): () => void {
    this.tabs += 1
    let left = false
    return () => {
      if (left) return
      left = true
      this.tabs -= 1
    }
  }

  /** How many tabs follow the requests right now. */
  watchers(): number {
    return this.tabs
  }

  /**
   * `id`: chosen by the caller when it has to know the worker's session id first (a job's run). A request the task's
   * lease already gives to a pending one returns that one, unchanged and without a new 'spawn' event.
   */
  add(input: Omit<SpawnRequest, 'id' | 'createdAt'> & { id?: string }): SpawnRequest {
    this.prune()
    const decision = decideAdd(input, [...this.pending.values()])
    if (decision.kind === 'use_existing') return decision.existing
    for (const superseded of decision.revoke) this.revoke(superseded.id, `the user started a session on task ${superseded.taskId}`)
    const request: SpawnRequest = { ...input, id: input.id ?? randomUUID(), createdAt: new Date().toISOString() }
    this.pending.set(request.id, request)
    this.persist()
    this.emit('spawn', request)
    return request
  }

  list(): SpawnRequest[] {
    this.prune()
    return [...this.pending.values()]
  }

  /** First claim wins; later claims (another tab) get false. */
  claim(id: string): SpawnRequest | null {
    const request = this.pending.get(id)
    if (!request) return null
    this.pending.delete(id)
    this.persist()
    this.emit('claimed', id)
    return request
  }

  /** The pending request that holds the task's lease (domain/task-lease.ts), or null. */
  pendingFor(taskId: string): SpawnRequest | null {
    this.prune()
    return pendingHolder([...this.pending.values()], taskId)
  }

  /** Take a request out of the queue before anyone starts it; `why` goes with the 'revoked' event for the log. */
  revoke(id: string, why: string): SpawnRequest | null {
    const request = this.pending.get(id)
    if (!request) return null
    this.pending.delete(id)
    this.persist()
    this.emit('revoked', id, why)
    return request
  }

  /** Revoke the task's pending runner requests: someone took the task over. Returns the revoked ones. */
  revokeRunnerFor(taskId: string, why: string): SpawnRequest[] {
    const revoked = [...this.pending.values()].filter((r) => r.origin === 'runner' && r.taskId === taskId)
    for (const request of revoked) this.revoke(request.id, why)
    return revoked
  }

  private prune(): void {
    const cutoff = Date.now() - MAX_AGE_MS
    for (const [id, request] of this.pending) {
      if (!unattended(request) && Date.parse(request.createdAt) < cutoff) this.pending.delete(id)
    }
  }

  private load(file: string): void {
    let raw: string
    try {
      raw = fs.readFileSync(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`[worker] ${path.basename(file)} could not be read: ${(err as Error).message}`)
      return
    }
    try {
      for (const request of JSON.parse(raw) as SpawnRequest[]) {
        if (typeof request?.id === 'string' && typeof request.prompt === 'string' && typeof request.createdAt === 'string' && unattended(request)) this.pending.set(request.id, request)
      }
    } catch (err) {
      fs.renameSync(file, `${file}.unreadable-${Date.now()}`)
      this.log(`[worker] ${path.basename(file)} could not be read and was set aside: ${(err as Error).message}`)
    }
  }

  /** The queue goes on in memory when the file cannot be written. */
  private persist(): void {
    if (!this.file) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify([...this.pending.values()].filter((r) => unattended(r)), null, 2), { mode: 0o600 })
      fs.renameSync(`${this.file}.tmp`, this.file)
    } catch (err) {
      this.log(`[worker] ${path.basename(this.file)} could not be written: ${(err as Error).message}`)
    }
  }
}
