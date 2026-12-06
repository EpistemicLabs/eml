import type * as http from 'node:http'
import type { TempSettings } from './domain/session-temp.js'

/**
 * The sessions' own temp folders for the UI (domain/session-temp.ts, application/session-temp.ts):
 *
 *   GET   /api/agent-temp   → { settings, root }: the settings, and where the folders live
 *   PATCH /api/agent-temp   { enabled?, graceHours?, trashDays?, dataDays?, budgetGb?, sessionWarnGb?, confirmDeletes? }
 *                           → { settings, root } as they are now; 400 INVALID_INPUT with the reason for an unknown
 *                           setting, a wrong type, a value out of its bounds or dataDays above trashDays, and nothing changes
 *
 * A change holds from the next session that starts; a session keeps what it started with.
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

export interface AgentTempApiDeps {
  read(): TempSettings
  /** The new settings, or why the patch was refused. */
  write(patch: Record<string, unknown>): TempSettings | string
  /** Where the folders live (Platform.sessionTempRoot). */
  root: string
}

export async function handleAgentTempApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AgentTempApiDeps,
  pathname: string,
  method: string,
  json: Json,
  readJson: ReadJson,
): Promise<boolean> {
  if (pathname !== '/api/agent-temp') return false
  if (method === 'GET') {
    json(res, 200, { settings: deps.read(), root: deps.root })
    return true
  }
  if (method === 'PATCH') {
    const body: unknown = await readJson(req)
    const result = body && typeof body === 'object' && !Array.isArray(body) ? deps.write(body as Record<string, unknown>) : 'expected an object'
    if (typeof result === 'string') json(res, 400, { error: { code: 'INVALID_INPUT', message: result } })
    else json(res, 200, { settings: result, root: deps.root })
    return true
  }
  return false
}
