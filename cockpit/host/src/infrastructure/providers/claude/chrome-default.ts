import * as fs from 'node:fs'
import * as path from 'node:path'

/**
 * Claude in Chrome as a login folder of 0.26/0.27 holds it: Claude Code's own "Enabled by default" key,
 * set off with /chrome or the per-login switch the cockpit once had. Claude in Chrome is switched
 * per agent now (its record), so only the migration reads this key, once, into the agent's record.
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

/** Replaces the file in one step (a temp file renamed over it): a session reading it never sees half of it. */
export function writeClaudeJson(configDir: string, data: Record<string, unknown>): void {
  const file = claudeJsonIn(configDir)
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    fs.chmodSync(tmp, 0o600)
    fs.renameSync(tmp, file)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

/** No choice made is on. A file that cannot be read is off: it may hold an off. */
export function chromeByDefault(configDir: string): boolean {
  const config = readClaudeJson(configDir)
  if (config === null) return false
  return config[KEY] === undefined || config[KEY] === true
}
