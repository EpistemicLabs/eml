import { z } from 'zod'
import { CALLER_HEADER } from '@engramprotocol/mcp-server'

/** How the tools reach the cockpit: its address and this plugin's key, both from the cockpit at start. */
export interface HostSettings {
  url: string
  pluginKey: string
}

export interface ToolText {
  text: string
  isError: boolean
}

const TIMEOUT_MS = 60_000
const answerSchema = z.object({ text: z.string(), isError: z.boolean() })
const errorSchema = z.object({ error: z.object({ message: z.string() }) })

/**
 * The cockpit's WhatsApp tool routes (POST /api/v1/chats/<tool>), called with this plugin's key and the caller
 * assertion of the request being served: the cockpit acts for that caller and no other.
 */
export class HostClient {
  constructor(private readonly settings: HostSettings) {}

  async call(tool: 'send' | 'read' | 'contacts' | 'link', input: Record<string, unknown>, assertion: string): Promise<ToolText> {
    let response: Response
    try {
      response = await fetch(`${this.settings.url}/api/v1/chats/${tool}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-eml-plugin-key': this.settings.pluginKey, [CALLER_HEADER]: assertion },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      return { isError: true, text: 'The cockpit cannot be reached from this session now; try again in a minute.' }
    }
    const body: unknown = await response.json().catch(() => null)
    const answer = answerSchema.safeParse(body)
    if (response.ok && answer.success) return answer.data
    const error = errorSchema.safeParse(body)
    return { isError: true, text: error.success ? error.data.error.message : `The cockpit answered ${response.status}.` }
  }
}
