import * as fs from 'node:fs'
import * as path from 'node:path'
import { CONFIG_DIR } from '../../../paths.js'

/**
 * Claude in Chrome as a login folder holds it today: Claude Code's own "Enabled by default" key,
 * set off with /chrome or the per-login switch the cockpit once had. Claude in Chrome is switched
 * per agent now (its record), so the cockpit only reads this key: for a space whose agent has not
 * moved to its own runtime yet, and once in the migration, which carries it into the agent's record.
 * Claude Code takes the key as off when missing, so every start that wants Chrome gets the flag.
 */
const KEY = 'claudeInChromeDefaultEnabled'

const claudeJsonIn = (configDir: string) => path.join(configDir, '.claude.json')

/** The .claude.json of a config folder: {} when there is none, null when it is there but cannot be read as an object. */
export function readClaudeJson(configDir: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(claudeJsonIn(configDir), 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? {} : null
  }
}

export function writeClaudeJson(configDir: string, data: Record<string, unknown>): void {
  fs.writeFileSync(claudeJsonIn(configDir), JSON.stringify(data, null, 2), { mode: 0o600 })
  fs.chmodSync(claudeJsonIn(configDir), 0o600)
}

/** No choice made is on. A file that cannot be read is off: it may hold an off. */
export function chromeByDefault(configDir: string = CONFIG_DIR): boolean {
  const config = readClaudeJson(configDir)
  if (config === null) return false
  return config[KEY] === undefined || config[KEY] === true
}
