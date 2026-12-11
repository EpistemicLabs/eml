import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'

/** The token every test signs in with; no output of the plugin may ever contain it. */
export const SENTINEL = 'xoxp-test-sentinel'

/** What the fake answers to one call of a Web API method. */
export interface FakeReply {
  status?: number
  headers?: Record<string, string>
  /** A JSON value, or a string or the bytes of a Buffer sent as they are (not JSON). */
  body?: unknown
  /** Closes the socket without an answer. */
  destroy?: boolean
  /** Waits this long before answering (a slow Slack). */
  delayMs?: number
  /** Sends the body as these pieces, one at a time, instead of `body`. */
  chunks?: Buffer[]
  /** Waits this long before each piece after the first. */
  chunkDelayMs?: number
  /** Closes the socket after the pieces, without ending the answer (a download that breaks off). */
  breakAfterChunks?: boolean
}

/** One call the fake received. */
export interface FakeCall {
  method: string
  url: string
  authorization: string | undefined
  contentType: string | undefined
  /** The form fields of the body. */
  form: Record<string, string>
  rawBody: string
  /** The body as received, byte for byte (the file of an upload). */
  bytes: Buffer
  /** How many pieces of a reply in `chunks` were written before it ended or the client went away. */
  chunksWritten: number
  /** The client closed the connection before the reply was complete. */
  closedEarly: boolean
}

type Replier = FakeReply | ((call: FakeCall, index: number) => FakeReply)

/**
 * A local HTTP fake of Slack's Web API. Each method answers from a queue of replies in order (the last
 * one repeats), or from a function; a method nobody set up answers `unknown_method` (an upload answers 200, a download
 * 404). Every call is
 * recorded, with the headers and the form body, so a test can see what was sent where.
 */
export class FakeSlackWeb {
  calls: FakeCall[] = []
  /** The x-oauth-scopes header of every answer; null leaves the header out. */
  scopes: string | null = 'channels:history,groups:history,im:history,mpim:history,channels:read,groups:read,im:read,mpim:read,users:read,search:read,chat:write,files:write'
  private readonly repliers = new Map<string, Replier[]>()
  private readonly used = new Map<string, number>()
  private server: Server | null = null
  base = ''

  /** The address a byte upload of this file id goes to; calls to it are recorded as the method `upload`. */
  uploadUrl(id: string): string {
    return `${new URL(this.base).origin}/upload/${id}`
  }

  /** The address the bytes of this file id are downloaded from; calls to it are recorded as the method `download`. */
  downloadUrl(id: string): string {
    return `${new URL(this.base).origin}/files/${id}`
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => { void this.handle(req, res) })
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', () => resolve()))
    this.base = `http://127.0.0.1:${(this.server?.address() as AddressInfo).port}/api`
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections()
    await new Promise<void>((resolve) => this.server?.close(() => resolve()))
  }

  /** Sets up the replies of a method, replacing what it had; a reply with `ok` fields only is a JSON answer. */
  on(method: string, ...replies: Array<Replier | Record<string, unknown>>): void {
    this.repliers.set(method, replies.map((r) => (typeof r === 'function' || 'body' in r || 'status' in r || 'destroy' in r || 'delayMs' in r || 'chunks' in r ? r as Replier : { body: r })))
    this.used.set(method, 0)
  }

  reset(): void {
    this.calls = []
    this.repliers.clear()
    this.used.clear()
  }

  callsTo(method: string): FakeCall[] {
    return this.calls.filter((c) => c.method === method)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const bytes = Buffer.concat(chunks)
    const rawBody = bytes.toString('utf8')
    const isUpload = (req.url ?? '').startsWith('/upload/')
    const isDownload = (req.url ?? '').startsWith('/files/')
    const method = isUpload ? 'upload' : isDownload ? 'download' : (req.url ?? '').replace(/^\/api\//, '').split('?')[0]
    const call: FakeCall = {
      method,
      url: req.url ?? '',
      authorization: req.headers.authorization,
      contentType: req.headers['content-type'],
      form: isUpload || isDownload ? {} : Object.fromEntries(new URLSearchParams(rawBody)),
      rawBody,
      bytes,
      chunksWritten: 0,
      closedEarly: false,
    }
    this.calls.push(call)
    const queue = this.repliers.get(method)
    const index = this.used.get(method) ?? 0
    this.used.set(method, index + 1)
    const unset: FakeReply = isUpload ? { body: 'OK' } : isDownload ? { status: 404, body: 'Not found' } : { body: { ok: false, error: 'unknown_method' } }
    const picked = queue ? queue[Math.min(index, queue.length - 1)] : unset
    const reply = typeof picked === 'function' ? picked(call, index) : picked
    if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs))
    if (reply.destroy) return void req.socket.destroy()
    const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8', ...reply.headers }
    if (this.scopes !== null) headers['x-oauth-scopes'] = this.scopes
    res.writeHead(reply.status ?? 200, headers)
    if (reply.chunks) return this.writeChunks(req, res, call, reply)
    res.end(typeof reply.body === 'string' || Buffer.isBuffer(reply.body) ? reply.body : JSON.stringify(reply.body ?? { ok: true }))
  }

  private async writeChunks(req: IncomingMessage, res: ServerResponse, call: FakeCall, reply: FakeReply): Promise<void> {
    res.on('close', () => { if (!res.writableFinished) call.closedEarly = true })
    for (const [index, chunk] of (reply.chunks ?? []).entries()) {
      if (index > 0 && reply.chunkDelayMs) await new Promise((resolve) => setTimeout(resolve, reply.chunkDelayMs))
      if (res.destroyed || call.closedEarly) return
      res.write(chunk)
      call.chunksWritten++
    }
    if (reply.breakAfterChunks) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return void req.socket.destroy()
    }
    res.end()
  }
}
