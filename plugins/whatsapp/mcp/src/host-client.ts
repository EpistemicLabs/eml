import { z } from 'zod'

/** How a session's tools reach the cockpit: its address, the per-boot token and the session itself. */
export interface HostSettings {
  url: string
  token: string
  sessionId: string
}

export interface ToolText {
  text: string
  isError: boolean
}

const NAMES = { url: 'COCKPIT_URL', token: 'COCKPIT_SPAWN_TOKEN', sessionId: 'COCKPIT_SESSION_ID' } as const
const TIMEOUT_MS = 60_000
const answerSchema = z.object({ text: z.string(), isError: z.boolean() })
const errorSchema = z.object({ error: z.object({ message: z.string() }) })

/** The settings from the session's environment; without one of them the server does not start. */
export function hostSettingsFrom(env: NodeJS.ProcessEnv): HostSettings {
  const read = (name: string): string => {
    const value = env[name]
    if (!value) throw new Error(`${name} must be set: the whatsapp tools run inside a cockpit session`)
    return value
  }
  return { url: read(NAMES.url), token: read(NAMES.token), sessionId: read(NAMES.sessionId) }
}

/** The cockpit's WhatsApp tool routes (POST /api/v1/chats/<tool>), called as the session. */
export class HostClient {
  constructor(private readonly settings: HostSettings) {}

  async call(tool: 'send' | 'read' | 'contacts' | 'link', input: Record<string, unknown>): Promise<ToolText> {
    let response: Response
    try {
      response = await fetch(`${this.settings.url}/api/v1/chats/${tool}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-cockpit-token': this.settings.token },
        body: JSON.stringify({ ...input, fromSession: this.settings.sessionId }),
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
