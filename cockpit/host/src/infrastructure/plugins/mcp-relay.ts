import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { ConfigValue, McpPart } from '../../domain/plugin-manifest.js'
import { dueForRenewal, pluginTargetId, type Connection } from '../../domain/space-plugins.js'
import { CALLER_HEADER, type CallerClaims } from '@engramprotocol/mcp-server'
import type { CallerSigner } from './caller-assertion.js'
import { oauthValuesOf, type McpOAuth, type OAuthValues } from './mcp-oauth.js'
import { connectionTarget, type SharedMcpHost, type SharedTarget } from './shared-mcp.js'

/**
 * Where a space's sessions reach a signed-in server: <cockpit>/mcp-relay/<connection id>; the one process of a
 * plugin without secrets that needs its caller: <cockpit>/mcp-relay/plugin/<plugin id>.
 */
export const RELAY_PATH = '/mcp-relay'
export const RELAY_KEY_HEADER = 'x-eml-relay-key'

/** The targets below RELAY_PATH/: a sign-in's id, and plugin/<plugin id>. */
const SIGN_IN_TARGET = /^[a-z0-9][a-z0-9-]{0,62}$/
const PLUGIN_TARGET = /^plugin\/([a-z][a-z0-9-]{0,39})$/

/** Whether what follows RELAY_PATH/ in an address (without its query) names a target of the relay. */
export function isRelayTarget(rest: string): boolean {
  return SIGN_IN_TARGET.test(rest) || PLUGIN_TARGET.test(rest)
}

/** Request headers the server sees from the session; everything else stays here (cookies, hosts, the key). */
const FORWARDED = ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id']
const RETURNED = ['content-type', 'mcp-session-id', 'cache-control']
const EARLY_MS = 60_000
/** How often a sign-in's "last used" time is written: once per this long at most. */
const USED_EVERY_MS = 5 * 60_000

type Renewal = OAuthValues | 'refused' | 'unreachable'

/** Answers a request with a status, a code the session's client can branch on, and a message. */
type Refuse = (status: number, code: string, message: string) => void

/**
 * Who calls through the relay, checked on every request to a plugin that needs its caller (plugin-caller.ts): the
 * session, its space and task, or why not and the status to answer with.
 */
export type RelayCaller = (req: IncomingMessage) => CallerClaims | { refused: string; status: number; code: string }

export interface RelayDeps {
  connections(): Promise<Connection[]>
  /** Writes a connection's new values without rewriting the spaces' session files. */
  update(id: string, change: (connection: Connection) => Connection): Promise<void>
  /** A plugin's remote mcp part (its URL and headers, either may name a secret), or null when it has none. */
  server(pluginId: string): Promise<Extract<McpPart, { transport: 'http' | 'sse' }> | null>
  oauth: Pick<McpOAuth, 'refresh'>
  /** The server refused to renew a sign-in: the user is told to sign in again. */
  onRefused?: (connection: Connection) => void
  now?: () => number
  isLocal(req: IncomingMessage): boolean
  /** The servers the cockpit runs once for every session (a stdio part with `shared`). */
  shared?: Pick<SharedMcpHost, 'keyFor' | 'isShared' | 'endpoint' | 'discard'>
  /**
   * A plugin's stdio mcp part, or null when it has none: one with `caller` is served at /mcp-relay/plugin/<id>, or,
   * with secrets, at /mcp-relay/<sign-in id>, and gets a caller assertion either way.
   */
  part?: (pluginId: string) => Promise<Extract<McpPart, { transport: 'stdio' }> | null>
  /** Whether the plugin and its mcp part are on in a space. */
  pluginOn?: (spaceId: string, pluginId: string) => Promise<boolean>
  /** Signs the caller assertion a plugin that needs its caller gets (caller-assertion.ts). */
  signer?: Pick<CallerSigner, 'mint'>
  log?: (line: string) => void
}

/**
 * The relay between a space's sessions and an MCP server they share: a remote server the user signed
 * in to here, or a server the cockpit runs once for all sessions (shared-mcp.ts). For a remote one it
 * adds a current access token to every request and renews it before it runs out, so a running session
 * never sees an expired sign-in; a refused renewal marks the sign-in for "Sign in again". A shared one
 * it starts when needed and passes its key. Only sessions on this machine reach it, with the
 * connection's own key (it is in their MCP config).
 */
export class McpRelay {
  /** One renewal per connection at a time; requests in between wait for it. */
  private readonly renewing = new Map<string, Promise<Renewal>>()
  /** Who calls; set once the spaces and the ledger are (index.ts). Until then a plugin that needs its caller is refused. */
  private caller: RelayCaller | null = null

  constructor(private readonly deps: RelayDeps) {}

  onCaller(caller: RelayCaller): void {
    this.caller = caller
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rest = /^\/mcp-relay\/([^?]*)(?:\?.*)?$/.exec(req.url ?? '')?.[1] ?? ''
    const id = SIGN_IN_TARGET.test(rest) ? rest : undefined
    const pluginId = PLUGIN_TARGET.exec(rest)?.[1]
    const refuse: Refuse = (status, code, message) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code, message } }))
    }
    const local = this.deps.isLocal(req)
    if (pluginId && local) return this.handleCaller(req, res, pluginId, refuse)
    if (!id || !local) return refuse(403, 'FORBIDDEN', 'The relay serves sessions on this machine only')
    const connection = (await this.deps.connections()).find((c) => c.id === id)
    const shared = connection && this.deps.shared && (await this.deps.shared.isShared(connectionTarget(connection))) ? this.deps.shared : null
    const given = Buffer.from(String(req.headers[RELAY_KEY_HEADER] ?? ''))
    const key = Buffer.from(connection ? (shared ? shared.keyFor(connection.id) : (connection.values.relayKey ?? '')) : '')
    if (!connection || key.length === 0 || given.length !== key.length || !timingSafeEqual(given, key)) return refuse(403, 'FORBIDDEN', 'Unknown sign-in or wrong key')
    if (shared) {
      // A sign-in's process that needs its caller: checked and named like the one process of a plugin (handleCaller).
      if (!(await this.deps.part?.(connection.plugin))?.caller) return this.handleShared(req, res, connectionTarget(connection), shared, refuse)
      const caller = await this.signedCaller(req, connection.plugin, refuse)
      if (caller) return this.handleShared(req, res, connectionTarget(connection), shared, refuse, caller)
      return
    }
    this.markUsed(connection)
    const part = await this.deps.server(connection.plugin)
    let values = oauthValuesOf(connection.values)
    if (part && !values) return this.handleStatic(req, res, connection, part, refuse)
    const upstream = part && typeof part.url === 'string' ? part.url : null
    if (!upstream || !values) return refuse(404, 'NOT_FOUND', 'This sign-in names no server it can reach')

    const body = await readBody(req)
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    if (values.expiresAt && Number(values.expiresAt) - EARLY_MS < Date.now()) {
      const early = await this.renew(connection.id, values)
      if (typeof early === 'object') values = early
    }
    let response = await this.forward(req, upstream, values.accessToken, body, controller.signal).catch(() => null)
    if (response?.status === 401) {
      // Revoked or expired earlier than it said: renew once and try again.
      await response.body?.cancel().catch(() => undefined)
      const renewed = await this.renew(connection.id, values)
      if (renewed === 'refused') return refuse(401, 'FORBIDDEN', `The sign-in "${connection.label}" has run out: sign in again in Settings › Plugins`)
      response = renewed === 'unreachable' ? null : await this.forward(req, upstream, renewed.accessToken, body, controller.signal).catch(() => null)
    }
    if (!response) {
      if (!res.headersSent) refuse(502, 'FORBIDDEN', 'The server cannot be reached right now')
      return
    }
    pipeResponse(response, res)
  }

  /**
   * The one process of a plugin that needs its caller: the relay key first, then the calling session (a session the
   * ledger knows in the space whose MCP token it sends, plugin-caller.ts), then the plugin on in that space. The
   * process gets a caller assertion signed for this request and nothing the session said about itself. A refusal of
   * a local caller is 409, never 401 or 403: Claude Code would skip the server in every session after (brain-mcp.ts mcpStatus).
   */
  private async handleCaller(req: IncomingMessage, res: ServerResponse, pluginId: string, refuse: Refuse): Promise<void> {
    const { shared, part } = this.deps
    const target: SharedTarget = { id: pluginTargetId(pluginId), plugin: pluginId, connection: null }
    const declared = shared && part ? (await part(pluginId))?.caller === true && (await shared.isShared(target)) : false
    const given = Buffer.from(String(req.headers[RELAY_KEY_HEADER] ?? ''))
    const key = Buffer.from(declared && shared ? shared.keyFor(target.id) : '')
    if (!shared || key.length === 0 || given.length !== key.length || !timingSafeEqual(given, key)) return refuse(403, 'FORBIDDEN', 'Unknown plugin or wrong key')
    const caller = await this.signedCaller(req, pluginId, refuse)
    if (caller) return this.handleShared(req, res, target, shared, refuse, caller)
  }

  /**
   * The caller assertion header for a request to a plugin that needs its caller, after its relay key passed: the
   * calling session (plugin-caller.ts), then the plugin on in that session's space. Null once it has refused.
   */
  private async signedCaller(req: IncomingMessage, pluginId: string, refuse: Refuse): Promise<Record<string, string> | null> {
    const { pluginOn, signer } = this.deps
    if (!this.caller || !pluginOn || !signer) {
      refuse(503, 'UNAVAILABLE', 'The cockpit cannot check who calls yet; try again in a moment')
      return null
    }
    const who = this.caller(req)
    if ('refused' in who) {
      refuse(who.status, who.code, who.refused)
      return null
    }
    if (!(await pluginOn(who.space, pluginId))) {
      refuse(409, 'PLUGIN_OFF', 'The plugin is not on in this session\'s space')
      return null
    }
    return { [CALLER_HEADER]: signer.mint(who, pluginId) }
  }

  /** A shared server: started when it isn't running, and once more when it ended in between. */
  private async handleShared(
    req: IncomingMessage,
    res: ServerResponse,
    target: SharedTarget,
    shared: NonNullable<RelayDeps['shared']>,
    refuse: Refuse,
    extra: Record<string, string> = {},
  ): Promise<void> {
    const body = await readBody(req)
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    const attempt = async () => {
      const endpoint = await shared.endpoint(target)
      if (!endpoint) throw new Error('the target has no shared server')
      return this.forward(req, endpoint.url, endpoint.token, body, controller.signal, extra)
    }
    // A server that does not answer is replaced once; a call it got never reaches the new one (its
    // session id is unknown there), so nothing runs twice.
    const response = await attempt().catch(() => {
      if (controller.signal.aborted) throw new Error('the session went away')
      shared.discard(target.id)
      return attempt()
    }).catch((err: Error) => {
      this.deps.log?.(`[plugins] the shared server of ${target.id} cannot be reached: ${err.message}`)
      return null
    })
    if (!response) {
      if (!res.headersSent) refuse(502, 'FORBIDDEN', 'The server cannot be reached right now')
      return
    }
    pipeResponse(response, res)
  }

  /** A server with a stored secret (an API key in a header or the URL): filled in here, never in the session's config. */
  private async handleStatic(
    req: IncomingMessage,
    res: ServerResponse,
    connection: Connection,
    part: Extract<McpPart, { transport: 'http' | 'sse' }>,
    refuse: Refuse,
  ): Promise<void> {
    const fill = (value: ConfigValue): string | null => typeof value === 'string' ? value : (connection.values[value.secret] ?? (value.optional ? '' : null))
    const upstream = fill(part.url)
    const headers = Object.entries(part.headers).map(([name, value]) => [name.toLowerCase(), fill(value)] as const)
    if (!upstream || headers.some(([, value]) => value === null)) return refuse(404, 'NOT_FOUND', `The sign-in "${connection.label}" lacks a value its server needs: set it again in Settings › Plugins`)
    const body = await readBody(req)
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    const extra = Object.fromEntries(headers.filter(([, value]) => value !== '')) as Record<string, string>
    const response = await this.forward(req, upstream, null, body, controller.signal, extra).catch(() => null)
    if (!response) {
      if (!res.headersSent) refuse(502, 'FORBIDDEN', 'The server cannot be reached right now')
      return
    }
    pipeResponse(response, res)
  }

  /**
   * Renews every OAuth sign-in that runs out soon, so one no session used for a while is still good
   * when the next one starts, and a refresh token the server stopped honouring shows up on the page
   * (and as a notification) before a session needs it. Returns how each one went.
   */
  async renewDue(): Promise<Record<string, 'renewed' | 'refused' | 'unreachable'>> {
    const outcome: Record<string, 'renewed' | 'refused' | 'unreachable'> = {}
    for (const { id } of dueForRenewal(await this.deps.connections(), this.now())) {
      // Read again right before: a session's request may have renewed it meanwhile, and a rotated
      // refresh token must never be sent twice (servers revoke the grant on reuse).
      const connection = (await this.deps.connections()).find((c) => c.id === id)
      if (!connection || dueForRenewal([connection], this.now()).length === 0) continue
      const values = oauthValuesOf(connection.values)
      if (!values) continue
      const answer = await this.renew(connection.id, values)
      outcome[connection.id] = typeof answer === 'object' ? 'renewed' : answer
    }
    return outcome
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** Notes that a session reached the sign-in's server, at most once per USED_EVERY_MS; never in the way of the request. */
  private markUsed(connection: Connection): void {
    const last = connection.usedAt ? Date.parse(connection.usedAt) : 0
    if (this.now() - last < USED_EVERY_MS) return
    const at = new Date(this.now()).toISOString()
    void this.deps.update(connection.id, (c) => ({ ...c, usedAt: at })).catch(() => undefined)
  }

  private forward(req: IncomingMessage, upstream: string, token: string | null, body: Buffer | null, signal: AbortSignal, extra: Record<string, string> = {}): Promise<Response> {
    const headers: Record<string, string> = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }
    for (const name of FORWARDED) {
      const value = req.headers[name]
      if (typeof value === 'string') headers[name] = value
    }
    const query = (req.url ?? '').includes('?') ? (req.url ?? '').slice((req.url ?? '').indexOf('?') + 1) : ''
    // An upstream URL may carry its own query (a key kept as a secret): the session's joins it.
    const target = query ? `${upstream}${upstream.includes('?') ? '&' : '?'}${query}` : upstream
    return fetch(target, { method: req.method ?? 'GET', headers, body: body && body.length > 0 ? new Uint8Array(body) : undefined, signal })
  }

  /** New tokens, kept in the connection; `refused` marks the sign-in for signing in again. */
  private renew(id: string, values: OAuthValues): Promise<Renewal> {
    const running = this.renewing.get(id)
    if (running) return running
    const work = (async () => {
      const answer = await this.deps.oauth.refresh(values)
      if (answer.kind === 'unreachable') return 'unreachable' as const
      if (answer.kind === 'refused') {
        this.deps.log?.(`[plugins] the sign-in ${id} was refused on renewal: it needs signing in again`)
        let before: Connection | undefined
        await this.deps.update(id, (c) => { before = c; return { ...c, signInNeeded: true } })
        // Told once, when it changes: a sweep that finds it refused again stays quiet.
        if (before && !before.signInNeeded) this.deps.onRefused?.(before)
        return 'refused' as const
      }
      const at = new Date(this.now()).toISOString()
      await this.deps.update(id, (c) => ({ ...c, signInNeeded: false, renewedAt: at, values: { ...c.values, ...stringValues(answer.values) } }))
      return answer.values
    })()
    this.renewing.set(id, work)
    return work.finally(() => this.renewing.delete(id))
  }
}

/** OAuth values as a connection stores them: strings, nothing undefined. */
export function stringValues(values: OAuthValues): Record<string, string> {
  return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

/** The server's answer to the session: its status, the headers it may see, the body streamed. */
function pipeResponse(response: Response, res: ServerResponse): void {
  const headers: Record<string, string> = {}
  for (const name of RETURNED) {
    const value = response.headers.get(name)
    if (value) headers[name] = value
  }
  res.writeHead(response.status, headers)
  if (!response.body) return void res.end()
  Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]).on('error', () => res.destroy()).pipe(res)
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE') return null
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}
