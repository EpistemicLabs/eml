import { z } from 'zod'
import { CALLER_HEADER } from '@engramprotocol/mcp-server'

/** How the tools reach the cockpit: its address and this plugin's key, both from the cockpit at start. */
export interface HostSettings {
  url: string
  pluginKey: string
}

/**
 * A file the cockpit stored; or the status and error code it answered with instead (a 2xx without a readable answer
 * among them); or why it gave no answer: `timeout` it made no progress for the idle time, `unreachable` it could not
 * be reached or the body broke off.
 */
export type StoreResult =
  | { ok: true; path: string; name: string; size: number }
  | { ok: false; status: number; code: string | null }
  | { ok: false; status: null; reason: 'timeout' | 'unreachable' }

/** Where a downloaded file goes: the calling session's files folder, which only the cockpit chooses and writes. */
export interface SessionFiles {
  save(name: string, body: ReadableStream<Uint8Array>, assertion: string): Promise<StoreResult>
}

const IDLE_MS = 30_000
const storedSchema = z.object({ path: z.string().min(1), name: z.string().min(1), size: z.number().int().nonnegative() })
const errorSchema = z.object({ error: z.object({ code: z.string() }) })

/**
 * The cockpit's route that stores a file for a session (POST /api/v1/session-files), called with this plugin's key
 * and the caller assertion of the request being served: the cockpit stores the file for that caller and no other. The
 * bytes are streamed on as they come, so the assertion is checked when the upload starts, not after the download.
 * The upload ends when the cockpit takes nothing for the idle time; once it has answered, or failed, the body is
 * cancelled, so nothing goes on reading it.
 */
export class HostClient implements SessionFiles {
  constructor(private readonly settings: HostSettings, private readonly idleMs = IDLE_MS) {}

  async save(name: string, body: ReadableStream<Uint8Array>, assertion: string): Promise<StoreResult> {
    const controller = new AbortController()
    let timer: NodeJS.Timeout | undefined
    const idle = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), this.idleMs) }
    const rest = () => clearTimeout(timer)
    const source = body.getReader()
    // The idle time runs while the cockpit is waited for: after a piece went out, until it asks for the next one.
    let cancelled = false
    const upload = new ReadableStream<Uint8Array>({
      async pull(stream) {
        rest()
        let chunk: Awaited<ReturnType<typeof source.read>>
        try {
          chunk = await source.read()
        } catch (err) {
          if (!cancelled) stream.error(err)
          return
        }
        if (cancelled) return
        if (chunk.done) stream.close()
        else stream.enqueue(chunk.value)
        idle()
      },
      cancel: (reason) => {
        cancelled = true
        return source.cancel(reason).catch(() => undefined)
      },
    })
    const stop = async () => {
      cancelled = true
      rest()
      controller.abort()
      await source.cancel().catch(() => undefined)
    }
    idle()
    let response: Response
    try {
      response = await fetch(`${this.settings.url}/api/v1/session-files?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-eml-plugin-key': this.settings.pluginKey, [CALLER_HEADER]: assertion },
        body: upload,
        duplex: 'half',
        signal: controller.signal,
      })
    } catch {
      const timedOut = controller.signal.aborted
      await stop()
      return { ok: false, status: null, reason: timedOut ? 'timeout' : 'unreachable' }
    }
    // The answer came: what is left is reading it, guarded on its own, so a slow answer is no refusal.
    rest()
    const guard = setTimeout(() => controller.abort(), this.idleMs)
    const answer: unknown = await response.json().catch(() => null)
    clearTimeout(guard)
    await stop()
    const stored = storedSchema.safeParse(answer)
    if (response.ok && stored.success) return { ok: true, ...stored.data }
    const error = errorSchema.safeParse(answer)
    return { ok: false, status: response.status, code: error.success ? error.data.error.code : null }
  }
}
