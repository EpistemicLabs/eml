import type { BridgeApiDeps } from '../../channel-bridge-api.js'

const TIMEOUT_MS = 30_000

/**
 * One request of the cockpit to the channel bridge, with the token only the host holds. Null means the bridge is off:
 * it does not run (no address or token yet) or did not answer. A body that is not JSON comes back as null.
 */
export async function requestBridge(bridge: BridgeApiDeps, method: 'GET' | 'POST', path: string, body?: Record<string, unknown>, timeoutMs = TIMEOUT_MS): Promise<{ status: number; body: unknown } | null> {
  const response = await send(bridge, method, path, body, timeoutMs)
  if (!response) return null
  return { status: response.status, body: await response.json().catch(() => null) }
}

/** A file's bytes from the bridge; null when the bridge is off. */
export async function requestBridgeBytes(bridge: BridgeApiDeps, path: string): Promise<{ status: number; contentType: string; data: Buffer } | null> {
  const response = await send(bridge, 'GET', path, undefined, TIMEOUT_MS)
  if (!response) return null
  try {
    return { status: response.status, contentType: response.headers.get('content-type') ?? 'application/octet-stream', data: Buffer.from(await response.arrayBuffer()) }
  } catch {
    return null
  }
}

async function send(bridge: BridgeApiDeps, method: 'GET' | 'POST', path: string, body: Record<string, unknown> | undefined, timeoutMs: number): Promise<Response | null> {
  const url = bridge.url()
  const token = bridge.cockpitToken()
  if (!url || !token) return null
  try {
    return await fetch(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    return null
  }
}
