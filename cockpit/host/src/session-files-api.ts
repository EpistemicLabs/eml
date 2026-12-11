import type * as http from 'node:http'
import { ChatFileError, EMPTY_FILE_MESSAGE, type ChatFileStore } from './chat-files.js'
import { checkPluginCallback, type PluginCallbackDeps } from './plugin-callback.js'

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
 * gone or moved; 400 EMPTY_FILE for an empty body, 400 INVALID_INPUT without a name or for an upload that broke off;
 * 413 over 50 MB.
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void

export interface SessionFilesApiDeps extends PluginCallbackDeps {
  files: Pick<ChatFileStore, 'save' | 'resolve'>
  /** Whether the ledger still puts the session in this space (plugin-caller.ts sessionInSpace). */
  sessionIn(sessionId: string, spaceId: string): boolean
}

export async function handleSessionFilesApi(req: http.IncomingMessage, res: http.ServerResponse, deps: SessionFilesApiDeps, url: URL, method: string, json: Json): Promise<boolean> {
  if (url.pathname !== '/api/v1/session-files' || method !== 'POST') return false
  // A refusal drains the body, so the client reads a clean answer instead of a reset connection.
  const refuse = (status: number, code: string, message: string) => { req.resume(); json(res, status, { error: { code, message } }) }
  const checked = checkPluginCallback(req, deps, 'session-files')
  if (!checked.ok) {
    refuse(checked.status, checked.code, checked.message)
    return true
  }
  const { caller } = checked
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
    // The plugin tells an empty file apart from a bad request (an upload that broke off): its own code.
    const code = error.message === EMPTY_FILE_MESSAGE ? 'EMPTY_FILE' : error.code
    json(res, error.status, { error: { code, message: error.message } })
  }
  return true
}
