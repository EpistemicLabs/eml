import type { BridgeApiDeps } from '../../channel-bridge-api.js'
import type { LinkedThread, SentMessage, ThreadAnswer } from '../../domain/sent-thread.js'

const TIMEOUT_MS = 10_000

/** The cockpit's calls to the bridge's thread routes, with the token only the host holds. */
export class ThreadClient {
  constructor(private readonly bridge: BridgeApiDeps) {}

  /** What came of it, for the log: ids and outcomes, never a message. */
  async link(request: SentMessage & { taskId: string; space: string; sessionId: string }): Promise<string> {
    const answer = await this.call('POST', '/v1/threads/link', { ...request })
    return String(answer.kind === 'linked' ? 'linked' : answer.reason)
  }

  async read(taskId: string, ack: string[]): Promise<ThreadAnswer[]> {
    const answer = await this.call('POST', `/v1/tasks/${encodeURIComponent(taskId)}/answers/read`, { ack })
    if (!Array.isArray(answer.answers)) throw new Error('the channel bridge gave no answers')
    return answer.answers as ThreadAnswer[]
  }

  async list(taskId: string): Promise<LinkedThread[]> {
    const answer = await this.call('GET', `/v1/tasks/${encodeURIComponent(taskId)}/threads`)
    return Array.isArray(answer.threads) ? (answer.threads as LinkedThread[]) : []
  }

  async unlink(taskId: string, thread: Pick<LinkedThread, 'accountId' | 'channelId' | 'threadTs'>): Promise<boolean> {
    const { accountId, channelId, threadTs } = thread
    return (await this.call('POST', `/v1/tasks/${encodeURIComponent(taskId)}/threads/unlink`, { accountId, channelId, threadTs })).kind === 'unlinked'
  }

  private async call(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = this.bridge.url()
    const token = this.bridge.cockpitToken()
    if (!url || !token) throw new Error('the channel bridge does not run')
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const answer: unknown = await response.json().catch(() => null)
    if (!answer || typeof answer !== 'object') throw new Error(`the channel bridge answered ${response.status}`)
    return answer as Record<string, unknown>
  }
}
