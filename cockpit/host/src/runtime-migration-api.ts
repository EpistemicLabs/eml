import type * as http from 'node:http'
import { MigrationError, type RuntimeMigration } from './application/runtime-migration.js'

/**
 * The agent runtime migration for the UI (application/runtime-migration.ts):
 *
 *   GET  /api/runtime-migration                              → { state, at?, agents, held, memoryNotes, unmatched, problems }
 *   POST /api/runtime-migration/decision { space, choice }   → the new state; choice: split | merge
 *   POST /api/runtime-migration/undo                         → the new state
 *
 * Errors: { error: { code, message } }: 400 INVALID_CHOICE; 409 NOT_HELD, NOTHING_TO_UNDO, SESSIONS_RUNNING,
 * MIGRATION_REFUSED (it can't be done now; nothing changed), MIGRATION_FAILED (it failed and was taken back); 503
 * BUSY with Retry-After (another answer or undo runs); 500 MIGRATION_ERROR for anything else. The running cockpit
 * follows every change, a failed one too, but no refusal.
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

export interface RuntimeMigrationApiDeps {
  migration: Pick<RuntimeMigration, 'status' | 'decide' | 'undo'>
  /** The running cockpit follows a change: its agents and spaces open on what the config and records say now. */
  afterChange: (what: 'decision' | 'undone') => Promise<void>
  log: (line: string) => void
}

/** Refusals that changed nothing: the cockpit has nothing to follow. */
const UNCHANGED = new Set(['INVALID_CHOICE', 'NOT_HELD', 'NOTHING_TO_UNDO', 'SESSIONS_RUNNING', 'MIGRATION_REFUSED', 'BUSY'])
const STATUS: Record<string, number> = { INVALID_CHOICE: 400, NOT_HELD: 409, NOTHING_TO_UNDO: 409, SESSIONS_RUNNING: 409, MIGRATION_REFUSED: 409, MIGRATION_FAILED: 409, BUSY: 503 }
/** Seconds after which a change refused as BUSY may be asked again. */
const RETRY_AFTER_S = 2

export async function handleRuntimeMigrationApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: RuntimeMigrationApiDeps,
  pathname: string,
  method: string,
  json: Json,
  readJson: ReadJson,
): Promise<boolean> {
  const fail = (err: unknown) => {
    if (err instanceof MigrationError) {
      if (err.code === 'BUSY') res.setHeader('Retry-After', String(RETRY_AFTER_S))
      json(res, STATUS[err.code] ?? 409, { error: { code: err.code, message: err.message } })
    } else {
      json(res, 500, { error: { code: 'MIGRATION_ERROR', message: (err as Error).message } })
    }
  }
  /** Runs a change; afterwards, when it changed anything (a failure taken back too), the cockpit follows it. */
  const change = async (what: 'decision' | 'undone', run: () => Promise<unknown>) => {
    let changed = true
    try {
      json(res, 200, await run())
    } catch (err) {
      changed = !(err instanceof MigrationError && UNCHANGED.has(err.code))
      fail(err)
    }
    // The answer is sent: nothing may escape from here.
    if (changed) await deps.afterChange(what).catch((err: Error) => deps.log(`runtime migration: the cockpit did not follow the ${what} — ${err.message}`))
  }
  if (pathname === '/api/runtime-migration' && method === 'GET') {
    json(res, 200, deps.migration.status())
    return true
  }
  if (pathname === '/api/runtime-migration/decision' && method === 'POST') {
    await change('decision', async () => {
      const body = await readJson(req)
      return deps.migration.decide(body.space, body.choice)
    })
    return true
  }
  if (pathname === '/api/runtime-migration/undo' && method === 'POST') {
    await change('undone', () => deps.migration.undo())
    return true
  }
  return false
}
