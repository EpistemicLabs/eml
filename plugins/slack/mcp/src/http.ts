import { timingSafeEqual } from 'crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { CALLER_HEADER, McpHttpEndpoint, verifyCaller, type McpHttpServer } from '@engramprotocol/mcp-server'
import type { HostSettings } from './host-client'
import { ConfigError } from './server'

/** This plugin's id: the audience a caller assertion must be made for. */
export const PLUGIN_ID = 'slack'

/** The line a shared server writes to stdout once it listens; the cockpit reads its port from it. */
export const LISTENING_PREFIX = 'EML_MCP_LISTENING '

const SWEEP_MS = 10 * 60_000

/** What the cockpit gives a shared process at start beside the token: its bearer key, the caller assertions' public key, the way back. */
export interface SharedSettings {
  key: string
  publicKey: string
  host: HostSettings
}

const ENV = { key: 'EML_MCP_HTTP_KEY', url: 'EML_COCKPIT_URL', pluginKey: 'EML_PLUGIN_KEY', publicKey: 'EML_CALLER_PUBLIC_KEY' } as const

/** The settings from the environment the cockpit starts the shared process with; without one of them it does not start. */
export function sharedSettingsFrom(env: NodeJS.ProcessEnv): SharedSettings {
  const read = (name: string): string => {
    const value = env[name]
    if (!value) throw new ConfigError(`${name} must be set: the shared Slack tools run as the cockpit's shared server, which the cockpit starts`)
    return value
  }
  const key = read(ENV.key)
  const publicKey = read(ENV.publicKey)
  return { key, publicKey, host: { url: read(ENV.url), pluginKey: read(ENV.pluginKey) } }
}

export interface SharedHttpOptions {
  /** The bearer key every request must carry (the cockpit sets it; nothing else on the machine knows it). */
  key: string
  /** The public key the caller assertions are verified with. */
  publicKey: string
  /** A fresh MCP server for each session that connects; they may share one Slack user token. */
  newServer: () => McpHttpServer
  /** A session not heard from this long is closed; its client starts a new one. */
  idleMs?: number
  port?: number
}

export interface SharedHttpServer {
  port: number
  sessions(): number
  close(): Promise<void>
}

/**
 * The server as the cockpit runs it once per sign-in for every session of the machine (a shared MCP part that needs
 * its caller): Streamable HTTP on the loopback address, every request with the cockpit's key and a caller assertion
 * the cockpit signed for this plugin; without one, no tool answers. An MCP session belongs to the caller that opened
 * it (McpHttpEndpoint): a request on it from another session or space is refused. The cockpit's relay is the only
 * caller; sessions never see this port or key.
 */
export async function serveShared(options: SharedHttpOptions): Promise<SharedHttpServer> {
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
    const caller = verifyCaller(Array.isArray(header) ? header[0] : header, options.publicKey, PLUGIN_ID)
    // 409, not 403: the answer reaches the session's agent CLI through the relay, and Claude Code skips a server
    // that answered 401 or 403 in every session after.
    if (!caller) return fail(res, 409, 'No valid caller: the cockpit names the calling session')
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
