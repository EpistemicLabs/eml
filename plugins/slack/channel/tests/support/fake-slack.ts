import { createServer } from 'http'
import type { IncomingMessage, Server } from 'http'
import { WebSocketServer } from 'ws'
import type { WebSocket as ServerSocket } from 'ws'

type Body = Record<string, unknown>

/** A Slack that answers the Web API and pushes events over real HTTP and a real WebSocket. */
export class FakeSlack {
  readonly users: Record<string, Body> = {
    U_ME: { id: 'U_ME', team_id: 'T1', name: 'me' },
    U_KIM: { id: 'U_KIM', team_id: 'T1', profile: { real_name: 'Kim Lee' } },
    U_GUEST: { id: 'U_GUEST', team_id: 'T1', name: 'guest', is_restricted: true },
    U_EXT: { id: 'U_EXT', team_id: 'T2', name: 'ext' },
    U_BOT: { id: 'U_BOT', team_id: 'T1', name: 'bot', is_bot: true },
  }
  readonly calls: { method: string; params: URLSearchParams; token: string }[] = []
  readonly acks: string[] = []
  replies: Body[] = []
  pageSize = 100
  /** Opens connections without a hello. */
  silent = false
  /** Answers a connection's handshake with an error. */
  refuseSockets = false
  /** Never answers a close. */
  deaf = false
  private failures = new Map<string, { status?: number; error?: string; retryAfter?: number; garbage?: boolean }>()
  private server!: Server
  private sockets!: WebSocketServer
  private open: ServerSocket[] = []
  private nextEnvelope = 1

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.answer(req).then(([status, body, retryAfter]) => { res.writeHead(status, { 'content-type': 'application/json', ...(retryAfter ? { 'retry-after': String(retryAfter) } : {}) }); res.end(JSON.stringify(body)) }))
    this.sockets = new WebSocketServer({ server: this.server, verifyClient: () => !this.refuseSockets })
    this.sockets.on('connection', (socket) => {
      this.open.push(socket)
      if (this.deaf) (socket as unknown as { _receiver: { removeAllListeners(event: string): void } })._receiver.removeAllListeners('conclude')
      socket.on('message', (data) => this.acks.push((JSON.parse(String(data)) as { envelope_id: string }).envelope_id))
      socket.on('close', () => { this.open = this.open.filter((other) => other !== socket) })
      if (!this.silent) socket.send(JSON.stringify({ type: 'hello', num_connections: this.open.length }))
    })
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
  }

  async stop(): Promise<void> {
    for (const socket of this.open) socket.terminate()
    this.sockets.close()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  get url(): string {
    const address = this.server.address()
    return `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  }

  get connections(): number {
    return this.open.length
  }

  fail(method: string, how: { status?: number; error?: string; retryAfter?: number; garbage?: boolean } | null): void {
    if (how) this.failures.set(method, how)
    else this.failures.delete(method)
  }

  push(event: Body): string {
    const envelope_id = `e-${this.nextEnvelope++}`
    for (const socket of this.open) socket.send(JSON.stringify({ type: 'events_api', envelope_id, payload: { event: { type: 'message', channel: 'C1', channel_type: 'channel', ...event } } }))
    return envelope_id
  }

  refresh(): void {
    for (const socket of this.open) socket.send(JSON.stringify({ type: 'disconnect', reason: 'refresh_requested' }))
  }

  private async answer(req: IncomingMessage): Promise<[number, Body, number?]> {
    let text = ''
    for await (const chunk of req) text += String(chunk)
    const params = new URLSearchParams(text)
    const method = (req.url ?? '').slice(1)
    this.calls.push({ method, params, token: (req.headers.authorization ?? '').slice(7) })
    const failure = this.failures.get(method)
    if (failure?.garbage) return [200, { page: 'an error page' }]
    if (failure) return [failure.status ?? 200, { ok: false, error: failure.error }, failure.retryAfter]
    switch (method) {
      case 'auth.test': return [200, { ok: true, user_id: 'U_ME', team_id: 'T1' }]
      case 'apps.connections.open': return [200, { ok: true, url: `${this.url.replace('http', 'ws')}/link` }]
      case 'users.info': return this.users[params.get('user') ?? ''] ? [200, { ok: true, user: this.users[params.get('user') ?? ''] }] : [200, { ok: false, error: 'user_not_found' }]
      case 'conversations.replies': {
        const start = Number(params.get('cursor') ?? '0')
        // As Slack does: the first message of the thread comes with every page, whatever `oldest` says.
        const parent = { ts: params.get('ts'), thread_ts: params.get('ts'), user: 'U_ME', text: 'the question' }
        const matching = this.replies.filter((reply) => String(reply.ts) > (params.get('oldest') ?? '0'))
        const next = start + this.pageSize < matching.length ? String(start + this.pageSize) : ''
        return [200, { ok: true, messages: [parent, ...matching.slice(start, start + this.pageSize)], response_metadata: { next_cursor: next } }]
      }
      default: return [200, { ok: false, error: 'unknown_method' }]
    }
  }
}
