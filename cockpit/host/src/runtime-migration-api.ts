import type * as http from 'node:http'
import type { RuntimeMigration } from './application/runtime-migration.js'

/**
 * The agent runtime migration for the UI (application/runtime-migration.ts):
 *
 *   GET  /api/runtime-migration       → { state, at?, agents, held (always empty), accounts, subscriptions, memoryNotes,
 *                                         unmatched, problems }
 *
 * Nothing takes the migration back: there is no way back to an older version, only the backup made before the update.
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void

export interface RuntimeMigrationApiDeps {
  migration: Pick<RuntimeMigration, 'status'>
}

export function handleRuntimeMigrationApi(res: http.ServerResponse, deps: RuntimeMigrationApiDeps, pathname: string, method: string, json: Json): boolean {
  if (pathname !== '/api/runtime-migration' || method !== 'GET') return false
  json(res, 200, deps.migration.status())
  return true
}
