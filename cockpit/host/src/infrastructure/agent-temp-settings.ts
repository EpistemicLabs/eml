import * as fs from 'node:fs'
import { parseTempSettings, patchTempSettings, type TempSettings } from '../domain/session-temp.js'
import { AGENT_TEMP_FILE, COCKPIT_HOME } from '../paths.js'

/**
 * agent-temp.json: the settings of the sessions' own temp folders (domain/session-temp.ts). Read on every use, so a
 * change holds from the next session that starts; a file that is missing or damaged reads as the defaults.
 */

export function readAgentTempSettings(file = AGENT_TEMP_FILE): TempSettings {
  let stored: unknown
  try { stored = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* none yet, or damaged */ }
  return parseTempSettings(stored)
}

/** Merge a patch from Settings; returns the new settings, or why the patch was refused (the file stays as it was). */
export function writeAgentTempSettings(patch: Record<string, unknown>, file = AGENT_TEMP_FILE): TempSettings | string {
  const next = patchTempSettings(readAgentTempSettings(file), patch)
  if (typeof next === 'string') return next
  if (file === AGENT_TEMP_FILE) fs.mkdirSync(COCKPIT_HOME, { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
  return next
}
