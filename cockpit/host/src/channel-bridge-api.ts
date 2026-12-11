import type * as http from 'node:http'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { CHANNEL_BRIDGE_HOME } from './paths.js'
import { requestBridge } from './infrastructure/channel-bridge/bridge-request.js'

/**
 * The page's way to a job's drafts and a task's threads in the channel bridge: a few routes, passed through with the
 * cockpit's token, which never leaves the host. Like every /api write, a change needs the page's
 * own origin (http.ts); a job's session never has this token, so it cannot approve its own drafts.
 */

export interface BridgeApiDeps {
  /** Where the bridge listens now, or null when it does not run. */
  url(): string | null
  cockpitToken(): string | null
}

const ID = '[A-Za-z0-9_-]+'
const ROUTES: { method: string; pattern: RegExp; to: (id: string, action?: string) => string }[] = [
  { method: 'GET', pattern: new RegExp(`^/api/bridge/jobs/(${ID})/drafts$`), to: (id) => `/v1/jobs/${id}/drafts` },
  { method: 'GET', pattern: new RegExp(`^/api/bridge/tasks/(${ID})/threads$`), to: (id) => `/v1/tasks/${id}/threads` },
  { method: 'POST', pattern: new RegExp(`^/api/bridge/tasks/(${ID})/threads/unlink$`), to: (id) => `/v1/tasks/${id}/threads/unlink` },
  { method: 'POST', pattern: new RegExp(`^/api/bridge/outbox/(${ID})/(approve|skip|edit)$`), to: (id, action) => `/v1/outbox/${id}/${action}` },
]
const MAX_BODY = 200_000

// A pass-through of the page's request and the bridge's answer as they are (status and body), so it keeps its own fetch
// rather than requestBridge, which reads the answer as JSON.
export async function handleBridgeApi(req: http.IncomingMessage, res: http.ServerResponse, deps: BridgeApiDeps): Promise<void> {
  const pathname = (req.url ?? '').split('?')[0] ?? ''
  const route = ROUTES.find((entry) => entry.method === req.method && entry.pattern.test(pathname))
  const match = route ? pathname.match(route.pattern) : null
  if (!route || !match?.[1]) return send(res, 404, { kind: 'refused', reason: 'unknown_route', retryable: false })
  const url = deps.url()
  const token = deps.cockpitToken()
  if (!url || !token) return send(res, 503, { kind: 'unavailable', reason: 'bridge_off', retryable: true })

  let body: string | undefined
  if (req.method === 'POST') {
    const read = await readBody(req)
    if (read === null) return send(res, 413, { kind: 'refused', reason: 'too_large', retryable: false })
    body = read
  }
  try {
    const upstream = await fetch(`${url}${route.to(match[1], match[2])}`, {
      method: route.method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body } : {}),
      signal: AbortSignal.timeout(30_000),
    })
    res.writeHead(upstream.status, { 'content-type': 'application/json' })
    res.end(await upstream.text())
  } catch {
    send(res, 503, { kind: 'unavailable', reason: 'bridge_unreachable', retryable: true })
  }
}

/**
 * A job got a new id in the cockpit (it became its task's record): the bridge is told, so its messages, wakes and
 * drafts follow (the bridge's POST /v1/jobs/<id>/rename). `off`: the bridge does not run or cannot be reached, which
 * is no error for the caller: it asks again later. `failed`: it answered and did not rename.
 */
export async function renameBridgeJob(deps: BridgeApiDeps, from: string, to: string): Promise<'renamed' | 'off' | 'failed'> {
  const answer = await requestBridge(deps, 'POST', `/v1/jobs/${encodeURIComponent(from)}/rename`, { to })
  if (!answer) return 'off'
  return answer.status >= 200 && answer.status < 300 ? 'renamed' : 'failed'
}

/** The bridge's address and the cockpit's token, as the bridge wrote them into its folder. */
export function bridgeFiles(home = CHANNEL_BRIDGE_HOME): BridgeApiDeps {
  const read = (name: string) => {
    try {
      return fs.readFileSync(path.join(home, name), 'utf8').trim() || null
    } catch {
      return null
    }
  }
  return { url: () => read('url'), cockpitToken: () => read('cockpit-token') }
}

async function readBody(req: http.IncomingMessage): Promise<string | null> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) return null
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function send(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}
