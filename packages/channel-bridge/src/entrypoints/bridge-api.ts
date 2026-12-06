import { createServer } from 'http'
import type { IncomingMessage, Server, ServerResponse } from 'http'
import { timingSafeEqual } from 'crypto'
import { z } from 'zod'
import { readJobMessages } from '../application/read-job-messages'
import { replyToMessage } from '../application/reply-to-message'
import { startConversation } from '../application/start-conversation'
import { approveOutboxDraft } from '../application/approve-outbox-draft'
import { skipOutboxDraft } from '../application/skip-outbox-draft'
import { listJobDrafts } from '../application/list-job-drafts'
import { editOutboxDraft } from '../application/edit-outbox-draft'
import { renameJob } from '../application/rename-job'
import { handleThreadRoute } from './thread-routes'
import type { ThreadRouteDeps } from './thread-routes'
import { handleChatRoute } from './chat-routes'
import type { ChatRouteDeps } from './chat-routes'
import type { RenameJobDeps } from '../application/rename-job'
import type { RequestSendDeps } from '../application/request-send'
import type { ApproveDraftDeps } from '../application/approve-outbox-draft'

export type BridgeApiDeps = RequestSendDeps & ApproveDraftDeps & RenameJobDeps & ThreadRouteDeps & ChatRouteDeps

export type Log = (event: string, fields: Record<string, string | number | boolean>) => void

export interface BridgeApiOptions {
  /** Held by the job tools' MCP processes. */
  toolToken: string
  /** Held by the cockpit only: approving and skipping drafts. A job session never has it. */
  cockpitToken: string
  log: Log
}

const MAX_BODY_BYTES = 1_000_000
const replyBodySchema = z.object({ text: z.string().min(1).max(100_000) })
const newMailBodySchema = z.object({ to: z.string().min(3).max(320), subject: z.string().min(1).max(500), text: z.string().min(1).max(100_000) })
const renameBodySchema = z.object({ to: z.string().min(1).max(200) })
const readBodySchema = z.object({ ack: z.array(z.string()).max(1_000).default([]) })

type Result = { kind: string; reason?: string; retryable?: boolean }

/**
 * The bridge's loopback API, versioned /v1. Job tools read and reply for their job; the cockpit
 * approves and skips drafts, and says when a job got a new id. Each side has its own token, and
 * without both the API refuses to start.
 */
export function createBridgeApi(deps: BridgeApiDeps, options: BridgeApiOptions): Server {
  if (!options.toolToken || !options.cockpitToken || options.toolToken === options.cockpitToken) {
    throw new Error('the bridge API needs a tool token and a different cockpit token')
  }

  return createServer((req, res) => {
    handle(deps, options, req, res).catch(() => {
      options.log('api.error', { method: req.method ?? '' })
      send(res, 500, { kind: 'failed', reason: 'internal', retryable: true })
    })
  })
}

async function handle(deps: BridgeApiDeps, options: BridgeApiOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname
  if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true })

  if (/^\/v1\/(threads|tasks)\//.test(path)) {
    if (!authorized(req, options.cockpitToken)) return send(res, 401, { kind: 'refused', reason: 'unauthorized', retryable: false })
    const body = req.method === 'POST' ? await readBody(req) : {}
    const result = body === null ? ({ kind: 'refused', reason: 'invalid_request', retryable: false } as const) : await handleThreadRoute(deps, options.log, req.method ?? '', path, body)
    return send(res, result.kind === 'refused' && result.reason === 'invalid_request' ? 400 : statusOf(result), result)
  }

  if (/^\/v1\/(chats|accounts)(\/|$)/.test(path)) {
    if (!authorized(req, options.cockpitToken)) return send(res, 401, { kind: 'refused', reason: 'unauthorized', retryable: false })
    const body = req.method === 'POST' ? await readBody(req) : {}
    const result = body === null ? ({ kind: 'refused', reason: 'invalid_request', retryable: false } as const) : await handleChatRoute(deps, options.log, req.method ?? '', path, body)
    if (result.kind === 'file') {
      res.writeHead(200, { 'content-type': result.mimeType, 'x-content-type-options': 'nosniff' })
      res.end(Buffer.from(result.data))
      return
    }
    return send(res, result.kind === 'refused' && result.reason === 'invalid_request' ? 400 : statusOf(result), result)
  }

  const drafts = path.match(/^\/v1\/jobs\/([^/]+)\/drafts$/)
  if (req.method === 'GET' && drafts?.[1]) {
    if (!authorized(req, options.cockpitToken)) return send(res, 401, { kind: 'refused', reason: 'unauthorized', retryable: false })
    const jobId = decodeURIComponent(drafts[1])
    const result = await listJobDrafts(deps, { jobId })
    options.log('job.drafts', { jobId, count: result.drafts.length })
    return send(res, 200, result)
  }
  // A space's inbox: what no job took, of every account whose plugin is on in the space. Stored
  // once, it shows in each of them. Sender and subject only; the text stays for a job to read.
  if (req.method === 'GET' && path === '/v1/inbox') {
    if (!authorized(req, options.cockpitToken)) return send(res, 401, { kind: 'refused', reason: 'unauthorized', retryable: false })
    const space = new URL(req.url ?? '/', 'http://localhost').searchParams.get('space')
    if (!space) return send(res, 400, { kind: 'refused', reason: 'missing_space', retryable: false })
    const accounts = deps.channels.inSpace(space).map((account) => account.accountId)
    const messages = (await deps.store.inbox(accounts, 100)).map((m) => ({
      id: m.id, accountId: m.accountId, channel: m.channel, from: m.from, senderVerified: m.senderVerified,
      subject: m.subject, receivedAt: m.receivedAt, reason: m.routing.kind === 'inbox' ? m.routing.reason : null,
    }))
    options.log('space.inbox', { count: messages.length })
    return send(res, 200, { kind: 'inbox', messages })
  }
  if (req.method !== 'POST') return send(res, 404, { kind: 'refused', reason: 'unknown_route', retryable: false })

  const read = path.match(/^\/v1\/jobs\/([^/]+)\/messages\/read$/)
  const reply = path.match(/^\/v1\/jobs\/([^/]+)\/messages\/([^/]+)\/reply$/)
  const newMail = path.match(/^\/v1\/jobs\/([^/]+)\/messages\/new$/)
  const decide = path.match(/^\/v1\/outbox\/([^/]+)\/(approve|skip|edit)$/)
  const rename = path.match(/^\/v1\/jobs\/([^/]+)\/rename$/)

  if (read?.[1] || reply?.[1] || newMail?.[1]) {
    if (!authorized(req, options.toolToken)) return send(res, 401, { kind: 'refused', reason: 'unauthorized', retryable: false })
  } else if (decide?.[1] || rename?.[1]) {
    if (!authorized(req, options.cockpitToken)) return send(res, 401, { kind: 'refused', reason: 'unauthorized', retryable: false })
  } else {
    return send(res, 404, { kind: 'refused', reason: 'unknown_route', retryable: false })
  }

  const body = await readBody(req)
  if (body === null) return send(res, 400, { kind: 'refused', reason: 'invalid_request', retryable: false })

  if (rename?.[1]) {
    const parsed = renameBodySchema.safeParse(body)
    if (!parsed.success) return send(res, 400, { kind: 'refused', reason: 'invalid_request', retryable: false })
    const from = decodeURIComponent(rename[1])
    const result = await renameJob(deps, { from, to: parsed.data.to })
    options.log('job.rename', {
      from, to: parsed.data.to, outcome: result.kind,
      moved: result.kind === 'renamed' ? result.messages + result.wakeEntries + result.wakeRetries + result.outbox : 0,
      clashes: result.kind === 'renamed' ? result.clashes.length : 0,
    })
    return send(res, statusOf(result), result)
  }

  if (read?.[1]) {
    const parsed = readBodySchema.safeParse(body)
    if (!parsed.success) return send(res, 400, { kind: 'refused', reason: 'invalid_request', retryable: false })
    const jobId = decodeURIComponent(read[1])
    const result = await readJobMessages(deps, { jobId, ack: parsed.data.ack })
    options.log('job.read', { jobId, outcome: result.kind, count: result.kind === 'messages' ? result.messages.length : 0 })
    return send(res, statusOf(result), result)
  }

  if (newMail?.[1]) {
    const parsed = newMailBodySchema.safeParse(body)
    if (!parsed.success) return send(res, 400, { kind: 'refused', reason: 'invalid_request', retryable: false })
    const jobId = decodeURIComponent(newMail[1])
    const result = await startConversation(deps, { jobId, ...parsed.data })
    options.log('job.new', { jobId, outcome: result.kind, length: parsed.data.text.length })
    return send(res, statusOf(result), result)
  }

  if (reply?.[1] && reply[2]) {
    const parsed = replyBodySchema.safeParse(body)
    if (!parsed.success) return send(res, 400, { kind: 'refused', reason: 'invalid_request', retryable: false })
    const jobId = decodeURIComponent(reply[1])
    const result = await replyToMessage(deps, { jobId, messageId: decodeURIComponent(reply[2]), text: parsed.data.text })
    options.log('job.reply', { jobId, outcome: result.kind, length: parsed.data.text.length })
    return send(res, statusOf(result), result)
  }

  if (decide?.[1] && decide[2] === 'edit') {
    const parsed = replyBodySchema.safeParse(body)
    if (!parsed.success) return send(res, 400, { kind: 'refused', reason: 'invalid_request', retryable: false })
    const outboxId = decodeURIComponent(decide[1])
    const result = await editOutboxDraft(deps, { outboxId, text: parsed.data.text })
    options.log('outbox.edit', { outboxId, outcome: result.kind, length: parsed.data.text.length })
    return send(res, statusOf(result), result)
  }

  if (decide?.[1] && decide[2]) {
    const outboxId = decodeURIComponent(decide[1])
    const result = decide[2] === 'approve' ? await approveOutboxDraft(deps, { outboxId }) : await skipOutboxDraft(deps, { outboxId })
    options.log(`outbox.${decide[2]}`, { outboxId, outcome: result.kind })
    return send(res, statusOf(result), result)
  }
}

/** The status tells the caller whether to try again: 4xx when it cannot help, 5xx when it may. */
function statusOf(result: Result): number {
  if (result.kind === 'refused') {
    if (result.reason?.startsWith('unknown_')) return 404
    if (result.reason === 'not_a_draft') return 409
    return 403
  }
  if (result.kind === 'failed') return result.retryable ? 503 : 422
  if (result.kind === 'unavailable') return 503
  return 200
}

function authorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? ''
  const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '')
  const wanted = Buffer.from(token)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

/** The parsed JSON body, {} for none, or null for one that is too large or not JSON. */
async function readBody(req: IncomingMessage): Promise<unknown> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY_BYTES) return null
    chunks.push(chunk as Buffer)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return null
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
