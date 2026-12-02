import * as fs from 'node:fs'
import * as path from 'node:path'
import { CONFIG_DIR } from '../../../paths.js'

/**
 * Claude in Chrome for the sessions on the shared config: on unless the user turned it off, in
 * Settings › Models or with /chrome. It is Claude Code's own "Enabled by default" key, which Claude
 * Code takes as off when missing, so every start gets the flag.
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

/** The switch in Settings: on goes back to the default. Returns an error message for the UI, or null on success. */
export function writeChromeByDefault(raw: unknown, configDir: string = CONFIG_DIR): string | null {
  if (typeof raw !== 'boolean') return 'chrome is true or false.'
  const config = readClaudeJson(configDir)
  if (config === null) return `${claudeJsonIn(configDir)} cannot be read. Claude in Chrome stays off until it is repaired.`
  const { [KEY]: _choice, ...rest } = config
  writeClaudeJson(configDir, raw ? rest : { ...rest, [KEY]: false })
  return null
}
