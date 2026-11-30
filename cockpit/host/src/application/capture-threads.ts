import type { RuntimeEvent } from '../domain/session-runtime.js'
import { isThreadSend, sentMessage, type SentMessage } from '../domain/sent-thread.js'

export interface CaptureThreadsDeps {
  /** The session's task and its space; null when it works on none, or the space is not known to be local. */
  taskOf(sessionId: string): { taskId: string; space: string } | null
  link(request: SentMessage & { taskId: string; space: string; sessionId: string }): Promise<string>
  log(line: string): void
}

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
    void this.deps.link({ ...message, ...task, sessionId }).then(
      (outcome) => this.deps.log(`[threads] ${task.taskId.slice(0, 8)}: ${outcome}`),
      (err: unknown) => this.deps.log(`[threads] ${task.taskId.slice(0, 8)}: not linked: ${err instanceof Error ? err.message : 'unknown error'}`),
    )
  }
}
