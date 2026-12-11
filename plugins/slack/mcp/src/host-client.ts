import { z } from 'zod'
import { CALLER_HEADER } from '@engramprotocol/mcp-server'

/** How the tools reach the cockpit: its address and this plugin's key, both from the cockpit at start. */
export interface HostSettings {
  url: string
  pluginKey: string
}

/** A file the cockpit stored, or the status it refused with (null: it could not be reached, or the body broke off). */
export type StoreResult = { ok: true; path: string; name: string; size: number } | { ok: false; status: number | null }

/** Where a downloaded file goes: the calling session's files folder, which only the cockpit knows and writes. */
export interface SessionFiles {
  save(name: string, body: ReadableStream<Uint8Array>, assertion: string): Promise<StoreResult>
}

const TIMEOUT_MS = 120_000
const storedSchema = z.object({ path: z.string().min(1), name: z.string().min(1), size: z.number().int().nonnegative() })

/**
 * The cockpit's route that stores a file for a session (POST /api/v1/session-files), called with this plugin's key
 * and the caller assertion of the request being served: the cockpit stores the file for that caller and no other. The
 * bytes are streamed on as they come, so the assertion is checked when the upload starts, not after the download.
 */
export class HostClient implements SessionFiles {
  constructor(private readonly settings: HostSettings) {}

  async save(name: string, body: ReadableStream<Uint8Array>, assertion: string): Promise<StoreResult> {
    let response: Response
    try {
      response = await fetch(`${this.settings.url}/api/v1/session-files?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-eml-plugin-key': this.settings.pluginKey, [CALLER_HEADER]: assertion },
        body,
        duplex: 'half',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      await body.cancel().catch(() => undefined)
      return { ok: false, status: null }
    }
    const answer: unknown = await response.json().catch(() => null)
    const stored = storedSchema.safeParse(answer)
    if (response.ok && stored.success) return { ok: true, ...stored.data }
    return { ok: false, status: response.status }
  }
}
