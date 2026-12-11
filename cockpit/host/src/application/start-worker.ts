import type { AgentProvider } from '../domain/agent-provider.js'
import type { SpawnRequest } from '../domain/spawn-request.js'
import type { RoomReason } from '../domain/waiting-line.js'

/** One way of running workers. Starts one under the request's id; returns why it could not, or null. */
export interface WorkerRunner {
  startWorker(request: SpawnRequest): string | null
}

// A session takes about 420 MB (the agent CLI and its MCP servers). Below this, new workers wait rather than push the machine out of memory.
export const MIN_FREE_MEMORY = 1024 * 1024 * 1024
export const SESSION_MEMORY = 420 * 1024 * 1024
/** A session just started has not taken its memory yet: it is counted for this long. */
export const SETTLE_MEMORY_MS = 60_000

/**
 * Whether the provider runs this worker through its chat runtime: every worker runs there, one with tool limits only
 * where its chat holds them (capability toolLimits). A worker with limits that does not run in chat does not start at
 * all (StartWorker): a terminal would lose them.
 */
export function workerInChat(provider: Pick<AgentProvider, 'capabilities'>, request: Pick<SpawnRequest, 'toolProfile'>): boolean {
  return !request.toolProfile || provider.capabilities.toolLimits.supported
}

export interface StartWorkerDeps {
  chat: WorkerRunner
  /** Whether the request's provider can run this worker through the chat runtime (workerInChat). */
  runsInChat: (request: SpawnRequest) => boolean
  /** Free memory in bytes; null where the system's number means nothing. */
  freeMemory: () => number | null
  /** As many sessions run as the cap allows (session-limits.ts), `held` more counted. */
  atCap?: (held: number) => boolean
  /** A quiet session at rest could be stopped; changes nothing. */
  canMakeRoom?: () => boolean
  /** Stop the quietest session at rest; false when every one is busy (sessionToStopForRoom). */
  makeRoom?: () => boolean
  now?: () => number
  log: (line: string) => void
}

/** Why a worker with tool limits whose provider's chat cannot hold them does not start. */
export const TOOL_PROFILE_NEEDS_CHAT = 'a tool profile needs the chat runtime'

/**
 * Starts the workers and sessions the cockpit queues: a session's worker, a job's or task's run, a split, the host's
 * own (getting started, brain hygiene). Each runs in the chat on the host from its first moment, and a pane only
 * attaches, so its prompt never depends on a browser. There is no terminal fallback: a chat start that fails is
 * refused with its reason, which reaches the tab that claimed it (spawn-api.ts claim) or the host log.
 */
export class StartWorker {
  constructor(private deps: StartWorkerDeps) {}

  /** When the places of the last minute were given: their sessions still grow. */
  private given: number[] = []

  /** Why the machine has no room for another session beside `held` places just given; null: it has. Changes nothing. */
  reason(held = 0): RoomReason {
    const now = this.now()
    this.given = this.given.filter((at) => now - at < SETTLE_MEMORY_MS)
    const free = this.deps.freeMemory()
    if (free !== null && free - this.given.length * SESSION_MEMORY < MIN_FREE_MEMORY) return 'memory'
    return !this.deps.atCap?.(held) || this.deps.canMakeRoom?.() === true ? null : 'cap'
  }

  /** Take the room for one more session; at the cap a quiet one is stopped for it. False: there is none. */
  take(held = 0): boolean {
    if (this.reason(held) !== null) return false
    if (this.deps.atCap?.(held) && this.deps.makeRoom?.() !== true) return false
    this.given.push(this.now())
    return true
  }

  /** What the last place was taken for did not start: its memory is free. */
  giveBack(): void {
    this.given.pop()
  }

  /** Too little free memory as it stands, whatever was just started. */
  lowMemory(): boolean {
    const free = this.deps.freeMemory()
    return free !== null && free < MIN_FREE_MEMORY
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  /** Starts it in the chat, with a tab that took it or without one. Returns why it could not start, or null. */
  start(request: SpawnRequest): string | null {
    const problem = this.deps.runsInChat(request) ? this.deps.chat.startWorker(request) : TOOL_PROFILE_NEEDS_CHAT
    if (problem) this.deps.log(`[worker] ${request.id} could not start: ${problem}`)
    return problem
  }
}
