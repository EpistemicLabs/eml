import type * as http from 'node:http'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { ChatTools } from './application/chat-tools.js'

/**
 * The WhatsApp tools of a session (the whatsapp plugin's MCP part, plugins/whatsapp/mcp), with the per-boot spawn
 * token in X-Cockpit-Token and the calling session in `fromSession`:
 *
 *   POST /api/v1/chats/send      { to, text, send_id? }       → { text, isError }; a send id is minted per call and
 *                                given back with a result that is unclear or may be retried; the agent passes it
 *                                again only to retry that send, which the bridge then sends once
 *   POST /api/v1/chats/read      { chat?, limit? }             → { text, isError }
 *   POST /api/v1/chats/contacts  { query }                     → { text, isError }
 *   POST /api/v1/chats/link      { chat }                      → { text, isError }
 *
 * The answer is the tool's text; 400 for a body that does not fit, 403 without the token.
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

export interface ChatsApiDeps {
  tools: Pick<ChatTools, 'send' | 'read' | 'contacts' | 'link'>
  spawnToken: string
  /** A new send id: the idempotency key of a send that names none. */
  newSendId(): string
}

/**
 * The bridge's key of a send: the session and its send id together, so a send id one session made up or reused is no
 * other session's. The send id itself is opaque and taken as given.
 */
export function bridgeKey(sessionId: string, sendId: string): string {
  return createHash('sha256').update(JSON.stringify([sessionId, sendId])).digest('hex')
}

const session = z.string().min(1).max(200)
const chat = z.string().min(1).max(200)
const schemas = {
  // The send id is opaque: kept exactly as given.
  send: z.object({ fromSession: session, to: chat, text: z.string().min(1).max(4096), send_id: z.string().min(1).max(200).optional() }),
  read: z.object({ fromSession: session, chat: chat.nullish().transform((value) => value ?? null), limit: z.number().int().min(1).max(200).default(30) }),
  contacts: z.object({ fromSession: session, query: z.string().min(1).max(200) }),
  link: z.object({ fromSession: session, chat }),
}

export async function handleChatsApi(req: http.IncomingMessage, res: http.ServerResponse, deps: ChatsApiDeps, pathname: string, method: string, json: Json, readJson: ReadJson): Promise<boolean> {
  const tool = pathname.match(/^\/api\/v1\/chats\/(send|read|contacts|link)$/)?.[1]
  if (!tool || method !== 'POST') return false
  if (req.headers['x-cockpit-token'] !== deps.spawnToken) {
    json(res, 403, { error: { code: 'FORBIDDEN', message: 'The cockpit token is missing or wrong' } })
    return true
  }
  const body = await readJson(req)
  const invalid = (issues: z.ZodError) => json(res, 400, { error: { code: 'INVALID_INPUT', message: issues.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ') } })
  if (tool === 'send') {
    const parsed = schemas.send.safeParse(body)
    if (!parsed.success) invalid(parsed.error)
    else {
      const sendId = parsed.data.send_id ?? deps.newSendId()
      json(res, 200, await deps.tools.send(parsed.data.fromSession, { to: parsed.data.to, text: parsed.data.text, sendId, idempotencyKey: bridgeKey(parsed.data.fromSession, sendId) }))
    }
  } else if (tool === 'read') {
    const parsed = schemas.read.safeParse(body)
    if (!parsed.success) invalid(parsed.error)
    else json(res, 200, await deps.tools.read(parsed.data.fromSession, parsed.data))
  } else if (tool === 'contacts') {
    const parsed = schemas.contacts.safeParse(body)
    if (!parsed.success) invalid(parsed.error)
    else json(res, 200, await deps.tools.contacts(parsed.data.fromSession, parsed.data))
  } else {
    const parsed = schemas.link.safeParse(body)
    if (!parsed.success) invalid(parsed.error)
    else json(res, 200, await deps.tools.link(parsed.data.fromSession, parsed.data))
  }
  return true
}
