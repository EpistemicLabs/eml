import type * as http from 'node:http'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { ChatTools } from './application/chat-tools.js'
import { hostRoutesOf, PLUGIN_KEY_HEADER } from './domain/plugin-grants.js'
import { CALLER_HEADER, type CallerClaims } from './infrastructure/plugins/caller-assertion.js'

/**
 * The WhatsApp tools of a session, called by the whatsapp plugin's own process (plugins/whatsapp/mcp) with its
 * plugin key (X-EML-Plugin-Key, a plugin the host grants these routes: domain/plugin-grants.ts) and the caller
 * assertion of the tool call it serves (X-EML-Caller, made for that plugin, not run out): the tools act for the
 * session, space and task the assertion names, and for no session a body names.
 *
 *   POST /api/v1/chats/send      { to, text, send_id? }       → { text, isError }; a send id is minted per call and
 *                                given back with a result that is unclear or may be retried; the agent passes it
 *                                again only to retry that send, which the bridge then sends once
 *   POST /api/v1/chats/read      { chat?, limit? }             → { text, isError }
 *   POST /api/v1/chats/contacts  { query }                     → { text, isError }
 *   POST /api/v1/chats/link      { chat }                      → { text, isError }
 *
 * The answer is the tool's text; 400 for a body that does not fit, 403 without the key or the assertion.
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

export interface ChatsApiDeps {
  tools: Pick<ChatTools, 'send' | 'read' | 'contacts' | 'link'>
  /** The plugin a key belongs to (infrastructure/plugins/plugin-keys.ts), or null. */
  pluginOf(key: string | undefined): string | null
  /** Who an assertion for this plugin names, when it is valid (infrastructure/plugins/caller-assertion.ts verifyCaller). */
  callerOf(assertion: string | undefined, pluginId: string): CallerClaims | null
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

const chat = z.string().min(1).max(200)
const schemas = {
  // The send id is opaque: kept exactly as given.
  send: z.object({ to: chat, text: z.string().min(1).max(4096), send_id: z.string().min(1).max(200).optional() }),
  read: z.object({ chat: chat.nullish().transform((value) => value ?? null), limit: z.number().int().min(1).max(200).default(30) }),
  contacts: z.object({ query: z.string().min(1).max(200) }),
  link: z.object({ chat }),
}

const single = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)

export async function handleChatsApi(req: http.IncomingMessage, res: http.ServerResponse, deps: ChatsApiDeps, pathname: string, method: string, json: Json, readJson: ReadJson): Promise<boolean> {
  const tool = pathname.match(/^\/api\/v1\/chats\/(send|read|contacts|link)$/)?.[1]
  if (!tool || method !== 'POST') return false
  const pluginId = deps.pluginOf(single(req.headers[PLUGIN_KEY_HEADER]))
  const caller = pluginId && hostRoutesOf(pluginId) === 'chats' ? deps.callerOf(single(req.headers[CALLER_HEADER]), pluginId) : null
  if (!caller) {
    json(res, 403, { error: { code: 'FORBIDDEN', message: 'The plugin key or the caller assertion is missing, wrong or run out' } })
    return true
  }
  const body = await readJson(req)
  const invalid = (issues: z.ZodError) => json(res, 400, { error: { code: 'INVALID_INPUT', message: issues.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ') } })
  if (tool === 'send') {
    const parsed = schemas.send.safeParse(body)
    if (!parsed.success) invalid(parsed.error)
    else {
      const sendId = parsed.data.send_id ?? deps.newSendId()
      json(res, 200, await deps.tools.send(caller, { to: parsed.data.to, text: parsed.data.text, sendId, idempotencyKey: bridgeKey(caller.sessionId, sendId) }))
    }
  } else if (tool === 'read') {
    const parsed = schemas.read.safeParse(body)
    if (!parsed.success) invalid(parsed.error)
    else json(res, 200, await deps.tools.read(caller, parsed.data))
  } else if (tool === 'contacts') {
    const parsed = schemas.contacts.safeParse(body)
    if (!parsed.success) invalid(parsed.error)
    else json(res, 200, await deps.tools.contacts(caller, parsed.data))
  } else {
    const parsed = schemas.link.safeParse(body)
    if (!parsed.success) invalid(parsed.error)
    else json(res, 200, await deps.tools.link(caller, parsed.data))
  }
  return true
}
