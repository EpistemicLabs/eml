import * as fs from 'node:fs'
import type { TempLogEntry } from '../domain/temp-cleanup.js'

/**
 * The temp cleanup's log (paths.ts AGENT_TEMP_LOG_FILE): append-only, one JSON line per folder moved to the trash,
 * restored, deleted or not deleted. Ids, sizes and outcomes only, never a file name.
 */
export async function appendTempLog(file: string, entry: TempLogEntry): Promise<void> {
  await fs.promises.appendFile(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
}
