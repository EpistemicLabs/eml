import * as fs from 'node:fs'
import * as path from 'node:path'
import { readCockpitConfig, updateCockpitConfig } from './config.js'
import type { AgentRecord } from './domain/agent-runtime.js'
import type { MigrationReport } from './domain/runtime-migration.js'
import { carriedRuns } from './domain/space-run.js'
import { readAgentRuntime } from './infrastructure/agent-records.js'
import { BACKUPS_DIR, CONFIG_FILE } from './paths.js'

/** The agent's v2 record as it is now; null when it can't be read or is from before version 2 (its spaces wait). */
const recordOf = (agentId: string): AgentRecord | null => {
  try {
    const record = readAgentRuntime(agentId)
    return record.version === 2 ? record : null
  } catch {
    return null
  }
}

/**
 * At boot, before the spaces open: every space without its own session settings takes its agent's (domain/space-run.ts
 * carriedRuns), once, and only after the runtime migration is done or not needed (`migration`: its report; null when
 * it could not run). The config is copied into backups/space-run/ before the one-time carry. Once it is done, a space
 * without its own (made since) takes those of its agent's other space, else the defaults.
 */
export async function carrySpaceRuns(log: (line: string) => void, migration: Pick<MigrationReport, 'state' | 'problems'> | null): Promise<void> {
  if (!migration || !['applied', 'none'].includes(migration.state) || migration.problems.length > 0) return
  const config = await readCockpitConfig()
  const planned = config && carriedRuns(config, recordOf)
  if (!config || !planned) return
  let backup: string | null = null
  if (!config.spaceRunsCarried && planned.carried > 0) {
    const dir = path.join(BACKUPS_DIR, 'space-run')
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    backup = path.join(dir, `config-${new Date().toISOString().replace(/[-:.]/g, '')}`)
    fs.copyFileSync(CONFIG_FILE, backup)
    fs.chmodSync(backup, 0o600)
  }
  let carried = 0
  await updateCockpitConfig((current) => {
    const next = current && carriedRuns(current, recordOf)
    carried = next?.carried ?? 0
    return next?.config ?? current
  })
  if (carried > 0) {
    log(config.spaceRunsCarried
      ? `spaces: ${carried} ${carried === 1 ? 'space' : 'spaces'} without session settings took those of their agent's other space, or the defaults`
      : `spaces: ${carried} ${carried === 1 ? 'space' : 'spaces'} took their agent's session settings (config copied to ${backup})`)
  }
}
