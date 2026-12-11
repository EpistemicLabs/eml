import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { CALLER_HEADER, verifyCaller } from './caller-assertion'
import { McpHttpEndpoint, type McpHttpServer } from './http-endpoint'

/**
 * The shared server of a plugin MCP part that needs its caller, as the EML cockpit runs one (once for the plugin, or
 * once per sign-in): Streamable HTTP on the loopback address, every request with the cockpit's key and a caller
 * assertion the cockpit signed for this plugin (caller-assertion.ts). An MCP session belongs to the caller that opened
 * it (McpHttpEndpoint): a request on it from another session or space is refused. The cockpit's relay is the only
 * caller; sessions never see this port or key.
 */

/** The line the process writes to stdout once it listens; the cockpit reads its port from it. */
export const LISTENING_PREFIX = 'EML_MCP_LISTENING '

/** The variables the cockpit starts a shared plugin process with. */
export const SHARED_PLUGIN_ENV = { key: 'EML_MCP_HTTP_KEY', publicKey: 'EML_CALLER_PUBLIC_KEY', url: 'EML_COCKPIT_URL', pluginKey: 'EML_PLUGIN_KEY' } as const

/** How the process reaches the cockpit back: its address and the plugin's key. */
export interface PluginHostSettings {
  url: string
  pluginKey: string
}

/**
 * What the cockpit gives the process at start: its bearer key, the caller assertions' public key, and, for a plugin it
 * grants host routes, the way back.
 */
export interface SharedPluginSettings {
  key: string
  publicKey: string
  host?: PluginHostSettings
}

/** A variable's value, or the plugin's error for it missing. */
const reader = (env: NodeJS.ProcessEnv, missing: (name: string) => Error) => (name: string): string => {
  const value = env[name]
  if (!value) throw missing(name)
  return value
}

/**
 * The settings from the environment the cockpit starts the process with. Without the key or the public key it does
 * not start: the plugin's `missing` makes the error, in its own words. The way back is there when both its values are:
 * the cockpit passes them only to a plugin it grants host routes (cockpit/host infrastructure/plugins/shared-mcp.ts).
 */
export function sharedPluginSettingsFrom(env: NodeJS.ProcessEnv, missing: (name: string) => Error): SharedPluginSettings {
  const read = reader(env, missing)
  const settings: SharedPluginSettings = { key: read(SHARED_PLUGIN_ENV.key), publicKey: read(SHARED_PLUGIN_ENV.publicKey) }
  const url = env[SHARED_PLUGIN_ENV.url]
  const pluginKey = env[SHARED_PLUGIN_ENV.pluginKey]
  return url && pluginKey ? { ...settings, host: { url, pluginKey } } : settings
}

/** The way back to the cockpit, for a plugin that calls it; without one of its values, the plugin's error for the first. */
export function hostSettingsFrom(env: NodeJS.ProcessEnv, missing: (name: string) => Error): PluginHostSettings {
  const read = reader(env, missing)
  const url = read(SHARED_PLUGIN_ENV.url)
  return { url, pluginKey: read(SHARED_PLUGIN_ENV.pluginKey) }
}

export interface SharedPluginOptions {
  /** The plugin's id: the audience a caller assertion must be made for. */
  pluginId: string
  /** The bearer key every request must carry (the cockpit sets it; nothing else on the machine knows it). */
  key: string
  /** The public key the caller assertions are verified with. */
  publicKey: string
  /** The MCP server of a new MCP session; one per session that connects. */
  newServer: () => McpHttpServer
  /** What a request without a valid caller assertion is told. */
  refusal?: string
  /** An MCP session no request reached this long is closed; its client starts a new one. */
  idleMs?: number
  port?: number
}

export interface SharedPluginServer {
  port: number
  /** The MCP sessions open now. */
  sessions(): number
  close(): Promise<void>
}

const SWEEP_MS = 10 * 60_000
const NO_CALLER = 'No valid caller: the cockpit names the calling session'

export async function serveSharedPlugin(options: SharedPluginOptions): Promise<SharedPluginServer> {
  const key = Buffer.from(options.key)
  const endpoint = new McpHttpEndpoint({ createServer: () => options.newServer() })
  const idleMs = options.idleMs ?? 24 * 60 * 60_000

  const fail = (res: ServerResponse, status: number, message: string) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }))
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const given = Buffer.from(String(req.headers.authorization ?? '').replace(/^Bearer /, ''))
    if (given.length !== key.length || !timingSafeEqual(given, key)) return fail(res, 401, 'Wrong key')
    const header = req.headers[CALLER_HEADER]
    const caller = verifyCaller(Array.isArray(header) ? header[0] : header, options.publicKey, options.pluginId)
    // 409, not 403: the answer reaches the session's agent CLI through the relay, and Claude Code skips a server
    // that answered 401 or 403 in every session after.
    if (!caller) return fail(res, 409, options.refusal ?? NO_CALLER)
    return endpoint.handle(req, res, { owner: caller.space, sessionId: caller.sessionId })
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((err: Error) => { if (!res.headersSent) fail(res, 500, err.message) })
  })
  const sweep = setInterval(() => { void endpoint.closeIdle(idleMs) }, Math.min(SWEEP_MS, idleMs))
  sweep.unref()

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve())
  })
  return {
    port: (server.address() as AddressInfo).port,
    sessions: () => endpoint.size,
    close: async () => {
      clearInterval(sweep)
      await endpoint.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
