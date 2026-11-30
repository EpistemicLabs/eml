import { z } from 'zod'
import type { BridgeApiDeps } from '../../channel-bridge-api.js'
import type { SentMessage, ThreadAnswer } from '../../domain/sent-thread.js'

const answersSchema = z.object({
  answers: z.array(z.object({ id: z.string(), sender: z.object({ kind: z.string(), name: z.string() }), text: z.string(), receivedAt: z.string(), shown: z.boolean() })),
})

const TIMEOUT_MS = 10_000

/** The cockpit's calls to the bridge's thread routes, with the token only the host holds. */
export class ThreadClient {
  constructor(private readonly bridge: BridgeApiDeps) {}

  /** What came of it, for the log: ids and outcomes, never a message. */
  async link(request: SentMessage & { taskId: string; space: string; sessionId: string }): Promise<string> {
    const answer = await this.post('/v1/threads/link', { ...request })
    if (answer.kind === 'linked') return 'linked'
    if (answer.retryable === true) throw new Error('the channel bridge could not link it now')
    return String(answer.reason)
  }

  async read(taskId: string, ack: string[]): Promise<ThreadAnswer[]> {
    const answer = await this.post(`/v1/tasks/${encodeURIComponent(taskId)}/answers/read`, { ack })
    const read = answersSchema.safeParse(answer)
    if (!read.success) throw new Error('the channel bridge gave no answers')
    return read.data.answers
  }

  private async post(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = this.bridge.url()
    const token = this.bridge.cockpitToken()
    if (!url || !token) throw new Error('the channel bridge does not run')
    const response = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const answer: unknown = await response.json().catch(() => null)
    if (!answer || typeof answer !== 'object') throw new Error(`the channel bridge answered ${response.status}`)
    return answer as Record<string, unknown>
  }
}
