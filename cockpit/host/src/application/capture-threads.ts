import type { RuntimeEvent } from '../domain/session-runtime.js'
import { isThreadSend, sentMessage, type SentMessage } from '../domain/sent-thread.js'

export interface CaptureThreadsDeps {
  /** The session's task and its space; null when it works on none, or the space is not known to be local. */
  taskOf(sessionId: string): { taskId: string; space: string } | null
  link(request: SentMessage & { taskId: string; space: string; sessionId: string }): Promise<string>
  log(line: string): void
  /** Waits before a link is tried again. */
  sleep(ms: number): Promise<void>
}

/** The bridge may be restarting: without the link no answer ever reaches the task. */
const RETRY_MS = [2_000, 10_000, 60_000, 300_000]

/**
 * Links the thread an agent wrote in to the task its session works on. It reads the call and its answer from the
 * session's events, which every provider's chat sends in one shape, so no agent has to remember to link anything.
 */
export class CaptureThreads {
  private readonly calls = new Map<string, Set<string>>()

  constructor(private readonly deps: CaptureThreadsDeps) {}

  onEvent(sessionId: string, event: RuntimeEvent): void {
    if (event.kind === 'tool_call' && isThreadSend(event.name)) {
      this.calls.set(sessionId, (this.calls.get(sessionId) ?? new Set()).add(event.toolId))
    } else if (event.kind === 'tool_result' && this.calls.get(sessionId)?.delete(event.toolId)) {
      if (event.status === 'completed') this.sent(sessionId, event.output)
    } else if (event.kind === 'turn_end') this.calls.delete(sessionId)
  }

  private sent(sessionId: string, output: string): void {
    const message = sentMessage(output)
    if (!message) return this.deps.log(`[threads] ${sessionId.slice(0, 8)}: the answer of its send tool was not understood; nothing linked`)
    const task = this.deps.taskOf(sessionId)
    if (!task) return
    void this.link({ ...message, ...task, sessionId })
  }

  private async link(request: Parameters<CaptureThreadsDeps['link']>[0]): Promise<void> {
    for (let tries = 0; ; tries++) {
      try {
        return this.deps.log(`[threads] ${request.taskId.slice(0, 8)}: ${await this.deps.link(request)}`)
      } catch (err) {
        const wait = RETRY_MS[tries]
        if (wait === undefined) return this.deps.log(`[threads] ${request.taskId.slice(0, 8)}: not linked: ${err instanceof Error ? err.message : 'unknown error'}`)
        await this.deps.sleep(wait)
      }
    }
  }
}
