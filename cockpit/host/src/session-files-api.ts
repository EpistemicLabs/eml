import type * as http from 'node:http'
import { CALLER_HEADER, type VerifiedCaller } from '@engramprotocol/mcp-server'
import { ChatFileError, type ChatFileStore } from './chat-files.js'
import type { SeenAssertions } from './chats-api.js'
import { hostRoutesOf, PLUGIN_KEY_HEADER } from './domain/plugin-grants.js'

/**
 * A file a plugin's own process stores for the session it serves, e.g. a Slack file the slack plugin downloaded
 * (plugins/slack/mcp), called with its plugin key (X-EML-Plugin-Key, a plugin the host grants this route:
 * domain/plugin-grants.ts) and the caller assertion of the tool call it serves (X-EML-Caller, made for that plugin, not
 * run out, taken once: SeenAssertions). The file goes to the session the assertion names, while the ledger still puts
 * it in the assertion's space, and to no folder the request names: the host is the only writer of the chat files.
 *
 *   POST /api/v1/session-files?name=<file name>   body: the raw file   → { path, name, size }
 *
 * Stored as a chat message's file is (chat-files.ts): <home>/chat-files/<session id>/<upload id>/<sanitized name>,
 * owner-only, at most 50 MB. 403 without the key, the grant or a valid assertion, for a replayed one and for a session
 * gone or moved; 400 without a name or for an empty body; 413 over 50 MB.
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void

export interface SessionFilesApiDeps {
  files: Pick<ChatFileStore, 'save' | 'resolve'>
  /** The plugin a key belongs to (infrastructure/plugins/plugin-keys.ts), or null. */
  pluginOf(key: string | undefined): string | null
  /** Who an assertion for this plugin names, when it is valid (@engramprotocol/mcp-server verifyCaller). */
  callerOf(assertion: string | undefined, pluginId: string): VerifiedCaller | null
  /** The assertions already taken: shared with every route that takes them. */
  seen: Pick<SeenAssertions, 'take'>
  /** Whether the ledger still puts the session in this space (plugin-caller.ts sessionInSpace). */
  sessionIn(sessionId: string, spaceId: string): boolean
}

const single = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)

export async function handleSessionFilesApi(req: http.IncomingMessage, res: http.ServerResponse, deps: SessionFilesApiDeps, url: URL, method: string, json: Json): Promise<boolean> {
  if (url.pathname !== '/api/v1/session-files' || method !== 'POST') return false
  // A refusal drains the body, so the client reads a clean answer instead of a reset connection.
  const refuse = (status: number, code: string, message: string) => { req.resume(); json(res, status, { error: { code, message } }) }
  const pluginId = deps.pluginOf(single(req.headers[PLUGIN_KEY_HEADER]))
  const caller = pluginId && hostRoutesOf(pluginId) === 'session-files' ? deps.callerOf(single(req.headers[CALLER_HEADER]), pluginId) : null
  if (!caller) {
    refuse(403, 'FORBIDDEN', 'The plugin key or the caller assertion is missing, wrong or run out')
    return true
  }
  if (!deps.seen.take(caller.jti, caller.expiresAt)) {
    refuse(403, 'REPLAYED', 'This caller assertion was used already: each one serves one call')
    return true
  }
  if (!deps.sessionIn(caller.sessionId, caller.space)) {
    refuse(403, 'UNKNOWN_SESSION', 'The cockpit does not know this session in this space')
    return true
  }
  const name = url.searchParams.get('name') ?? ''
  if (!name.trim()) {
    refuse(400, 'INVALID_INPUT', 'The file needs a name.')
    return true
  }
  try {
    const stored = await deps.files.save(caller.sessionId, name, req)
    json(res, 200, { path: deps.files.resolve(caller.sessionId, stored.id).path, name: stored.name, size: stored.size })
  } catch (error) {
    // A write that failed mid-file (a full disk) left the rest of the body unread.
    req.resume()
    if (!(error instanceof ChatFileError)) throw error
    json(res, error.status, { error: { code: error.code, message: error.message } })
  }
  return true
}
