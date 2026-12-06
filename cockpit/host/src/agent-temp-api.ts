import type * as http from 'node:http'
import type { MoveAnyway, TempCleanup } from './application/temp-cleanup.js'
import { isFolderName, type TempSettings } from './domain/session-temp.js'
import { validSegment } from './infrastructure/temp-folder-store.js'

/**
 * The sessions' own temp folders and their cleanup for the UI (domain/session-temp.ts, application/temp-cleanup.ts):
 *
 *   GET   /api/agent-temp   → { settings, root, usage, kept, trash, cleanup }: the settings, where the folders live, and
 *                           the cleanup's report (TempReport)
 *   PATCH /api/agent-temp   { enabled?, graceHours?, trashDays?, dataDays?, budgetGb?, sessionWarnGb?, confirmDeletes? }
 *                           → { settings, root } as they are now; 400 INVALID_INPUT with the reason for an unknown
 *                           setting, a wrong type, a value out of its bounds or dataDays above trashDays, and nothing changes
 *   POST  /api/agent-temp/trash/<id>/restore        → { outcome: 'restored' }; 404 NOT_FOUND; 404 ITEM_BROKEN when the
 *                           item has no folder left; 409 TARGET_EXISTS when the session has a folder again
 *   POST  /api/agent-temp/trash/<id>/keep { kept }  → { item }; 404 NOT_FOUND
 *   POST  /api/agent-temp/purge { ids }             → { results: { <id>: 'deleted' | 'not_found' | 'failed' } }: exactly
 *                           those items; not_found: gone already; failed: it stays, a retry may help. 409
 *                           CLEANUP_UNSUPPORTED when this system deletes nothing (the OS cleans its temp space): no retry helps
 *   POST  /api/agent-temp/sessions/<id>/trash       → { item }: a folder kept for unsaved work, moved to the trash on
 *                           the user's word; 409 NOT_UNSAVED with the reason it is kept otherwise; 409 OTHER_VOLUME
 *                           when the trash is on another disk; 422 NOT_A_FOLDER when the folder is a link or a file;
 *                           404 NOT_FOUND
 *   POST  /api/agent-temp/folders/<folder>/trash    → the same for a folder no session owns, by its 12-hex name; 409
 *                           FOLDER_OWNED when a session owns it (move it through that session)
 *
 * A restore or a move-anyway sent again answers the state already reached: restored when the item is gone and its
 * folder is back, the item when the session's folder is in the trash already.
 * An id that is not one safe path segment is refused with 400 INVALID_INPUT before anything is touched. A change of
 * the settings holds from the next session that starts, and for the cleanup from its next tick.
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

export interface AgentTempApiDeps {
  read(): TempSettings
  /** The new settings, or why the patch was refused. */
  write(patch: Record<string, unknown>): TempSettings | string
  /** Where the folders live (Platform.sessionTempRoot). */
  root: string
  cleanup: TempCleanup
}

const BASE = '/api/agent-temp'
const TRASH_ACTION = /^\/api\/agent-temp\/trash\/([^/]+)\/(restore|keep)$/
const SESSION_TRASH = /^\/api\/agent-temp\/sessions\/([^/]+)\/trash$/
const FOLDER_TRASH = /^\/api\/agent-temp\/folders\/([^/]+)\/trash$/
const SESSION_ID = /^[A-Za-z0-9_.:-]{1,128}$/
/** The most items one purge may name. */
const PURGE_MAX = 1000

/** A path segment decoded; null when it does not decode. */
const decoded = (segment: string): string | null => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

const invalid = (json: Json, res: http.ServerResponse, message: string) => json(res, 400, { error: { code: 'INVALID_INPUT', message } })
const notFound = (json: Json, res: http.ServerResponse, message: string) => json(res, 404, { error: { code: 'NOT_FOUND', message } })

export async function handleAgentTempApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AgentTempApiDeps,
  pathname: string,
  method: string,
  json: Json,
  readJson: ReadJson,
): Promise<boolean> {
  if (pathname === BASE) {
    if (method === 'GET') {
      json(res, 200, { settings: deps.read(), root: deps.root, ...await deps.cleanup.report() })
      return true
    }
    if (method === 'PATCH') {
      const body: unknown = await readJson(req)
      const result = body && typeof body === 'object' && !Array.isArray(body) ? deps.write(body as Record<string, unknown>) : 'expected an object'
      if (typeof result === 'string') invalid(json, res, result)
      else json(res, 200, { settings: result, root: deps.root })
      return true
    }
    return false
  }
  if (method !== 'POST') return false

  const trash = TRASH_ACTION.exec(pathname)
  if (trash) {
    const id = decoded(trash[1])
    if (id === null || !validSegment(id)) {
      invalid(json, res, 'invalid trash item id')
      return true
    }
    if (trash[2] === 'restore') {
      const outcome = await deps.cleanup.restore(id)
      if (outcome === 'restored') json(res, 200, { outcome })
      else if (outcome === 'target_exists') json(res, 409, { error: { code: 'TARGET_EXISTS', message: 'the session has a folder again: restoring would overwrite it' } })
      else if (outcome === 'broken') json(res, 404, { error: { code: 'ITEM_BROKEN', message: 'this trash item has no folder left to restore' } })
      else notFound(json, res, 'no such trash item')
      return true
    }
    const body = await readJson(req)
    if (typeof body.kept !== 'boolean') {
      invalid(json, res, 'kept must be true or false')
      return true
    }
    const item = await deps.cleanup.setKept(id, body.kept)
    if (item) json(res, 200, { item })
    else notFound(json, res, 'no such trash item')
    return true
  }

  if (pathname === `${BASE}/purge`) {
    const body = await readJson(req)
    const ids = body.ids
    if (!Array.isArray(ids) || ids.length > PURGE_MAX || !ids.every((id): id is string => typeof id === 'string' && validSegment(id))) {
      invalid(json, res, `ids must be a list of at most ${PURGE_MAX} trash item ids`)
      return true
    }
    const results = await deps.cleanup.approve(ids)
    if (results === 'unsupported') json(res, 409, { error: { code: 'CLEANUP_UNSUPPORTED', message: 'this system cleans its temp space itself: the cockpit deletes nothing here' } })
    else json(res, 200, { results })
    return true
  }

  const session = SESSION_TRASH.exec(pathname)
  if (session) {
    const sessionId = decoded(session[1])
    if (sessionId === null || !SESSION_ID.test(sessionId)) {
      invalid(json, res, 'invalid session id')
      return true
    }
    answerMove(res, json, await deps.cleanup.moveAnyway(sessionId), { missing: 'this session has no temp folder', folder: 'the session\'s temp folder' })
    return true
  }

  const folder = FOLDER_TRASH.exec(pathname)
  if (folder) {
    const name = decoded(folder[1])
    if (name === null || !isFolderName(name)) {
      invalid(json, res, 'invalid folder name')
      return true
    }
    answerMove(res, json, await deps.cleanup.moveFolderAnyway(name), { missing: 'no such temp folder', folder: 'the temp folder' })
    return true
  }
  return false
}

/** A move-anyway's outcome as an answer; `words` name what is missing and the folder in the refusals. */
function answerMove(res: http.ServerResponse, json: Json, result: MoveAnyway, words: { missing: string; folder: string }): void {
  if ('moved' in result) json(res, 200, { item: result.moved })
  else if (result.refused === 'not_found') notFound(json, res, words.missing)
  else if (result.refused === 'owned') json(res, 409, { error: { code: 'FOLDER_OWNED', message: 'a session owns this folder: move it through its session' } })
  else if (result.refused === 'other_volume') json(res, 409, { error: { code: 'OTHER_VOLUME', message: 'the trash is on another disk than the folder: nothing was moved' } })
  else if (result.refused === 'not_a_folder') json(res, 422, { error: { code: 'NOT_A_FOLDER', message: `${words.folder} is not a real folder: nothing was moved` } })
  else json(res, 409, { error: { code: 'NOT_UNSAVED', message: 'only a folder kept for unsaved work can be moved to the trash by hand', reason: result.refused } })
}
