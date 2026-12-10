import * as fs from 'node:fs'
import * as path from 'node:path'
import { readCockpitConfig, updateCockpitConfig } from './config.js'
import type { AgentRecord } from './domain/agent-runtime.js'
import { carriedRuns } from './domain/space-run.js'
import { readAgentRuntime } from './infrastructure/agent-records.js'
import { BACKUPS_DIR, CONFIG_FILE } from './paths.js'

/** The agent's record as it is now; null when it can't be read (its spaces then take the defaults). */
const recordOf = (agentId: string): AgentRecord | null => {
  try {
    return readAgentRuntime(agentId)
  } catch {
    return null
  }
}

/**
 * At boot, before the spaces open: every space without its own session settings takes its agent's (domain/space-run.ts
 * carriedRuns), once. The config is copied into backups/space-run/ first. A home whose every space has its own is left
 * as it is.
 */
export async function carrySpaceRuns(log: (line: string) => void): Promise<void> {
  const config = await readCockpitConfig()
  if (!config || !carriedRuns(config, recordOf)) return
  const dir = path.join(BACKUPS_DIR, 'space-run')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const backup = path.join(dir, `config-${new Date().toISOString().replace(/[-:.]/g, '')}`)
  fs.copyFileSync(CONFIG_FILE, backup)
  fs.chmodSync(backup, 0o600)
  await updateCockpitConfig((current) => current && (carriedRuns(current, recordOf) ?? current))
  log(`spaces: ${1 + (config.spaces?.length ?? 0)} spaces keep their agents' session settings as their own now (config copied to ${backup})`)
}
