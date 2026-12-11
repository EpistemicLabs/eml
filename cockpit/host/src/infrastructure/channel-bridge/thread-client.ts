import { z } from 'zod'
import type { BridgeApiDeps } from '../../channel-bridge-api.js'
import type { SentMessage, ThreadAnswer } from '../../domain/sent-thread.js'
import { requestBridge } from './bridge-request.js'

const confirmedSchema = z.object({ kind: z.literal('confirmed') })
const linkSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('linked') }),
  z.object({ kind: z.literal('refused'), reason: z.string() }),
  z.object({ kind: z.literal('failed') }),
])
const answersSchema = z.object({
  answers: z.array(z.object({ id: z.string(), sender: z.object({ kind: z.string(), name: z.string() }), text: z.string(), receivedAt: z.string(), shown: z.boolean() })),
})

const TIMEOUT_MS = 10_000

/** The cockpit's calls to the bridge's thread routes, with the token only the host holds. */
export class ThreadClient {
  constructor(private readonly bridge: BridgeApiDeps) {}

  /** What came of it, for the log: ids and outcomes, never a message. */
  async link(request: SentMessage & { taskId: string; space: string; sessionId: string }): Promise<string> {
    const read = linkSchema.safeParse(await this.post('/v1/threads/link', { ...request }))
    if (!read.success || read.data.kind === 'failed') throw new Error('the channel bridge could not link it now')
    return read.data.kind === 'linked' ? 'linked' : read.data.reason
  }

  async confirm(taskId: string, ids: string[]): Promise<void> {
    const read = confirmedSchema.safeParse(await this.post(`/v1/tasks/${encodeURIComponent(taskId)}/answers/confirm`, { ids }))
    if (!read.success) throw new Error('the channel bridge did not confirm')
  }

  async read(taskId: string): Promise<ThreadAnswer[]> {
    const answer = await this.post(`/v1/tasks/${encodeURIComponent(taskId)}/answers/read`, {})
    const read = answersSchema.safeParse(answer)
    if (!read.success) throw new Error('the channel bridge gave no answers')
    return read.data.answers
  }

  private async post(path: string, body: Record<string, unknown>): Promise<unknown> {
    // Its callers report what went wrong as an error: a bridge that is off is one.
    const answer = await requestBridge(this.bridge, 'POST', path, body, TIMEOUT_MS)
    if (!answer) throw new Error('the channel bridge does not run or does not answer')
    return answer.body
  }
}
