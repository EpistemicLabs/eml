import { createHash } from 'node:crypto'

/**
 * A session's own temp folder. The agent CLIs and every tool they run put their scratch files where the temp
 * variables point; left to the system temp, they pile up there, and on a Linux whose /tmp is a small RAM disk they
 * fill it. A session started while the switch is on gets a folder of its own under the platform's root
 * (Platform.sessionTempRoot), named after its session id (folderName), for its whole life. One started before, or while the
 * switch was off, keeps the system temp: what it holds there stays where it is.
 *
 * Domain layer: the rules only. Where the folders live is the platform's, making them is the application's.
 */

/** The variables that point a session at its temp folder: the POSIX one, the Windows ones, Claude Code's own. */
export function sessionTempEnv(dir: string): Record<string, string> {
  return { TMPDIR: dir, TMP: dir, TEMP: dir, CLAUDE_CODE_TMPDIR: dir }
}

/**
 * The folder name of a session: the first 12 hex characters of the sha256 of its id. One safe path segment for any id,
 * the same for the same id, so a folder maps back to its session through the ledger's ids. Short on purpose: tools put
 * unix sockets in their temp folder, whose paths may not exceed 104 bytes (macOS) or 108 (Linux). Null for an empty id.
 */
export function folderName(sessionId: string): string | null {
  return sessionId ? createHash('sha256').update(sessionId).digest('hex').slice(0, 12) : null
}

/** agent-temp.json: whether new sessions get a temp folder of their own. */
export interface TempSettings {
  enabled: boolean
}

export const DEFAULT_TEMP_SETTINGS: TempSettings = { enabled: true }

/** Each setting with the check of its value and what a refusal says; a new setting is one more row. */
const SETTINGS: { [K in keyof TempSettings]: { valid: (value: unknown) => value is TempSettings[K]; expected: string } } = {
  enabled: { valid: (value): value is boolean => typeof value === 'boolean', expected: 'true or false' },
}

const isSetting = (key: string): key is keyof TempSettings => Object.prototype.hasOwnProperty.call(SETTINGS, key)

/** The settings as stored, a default for every one missing or invalid; keys it does not know are ignored. */
export function parseTempSettings(stored: unknown): TempSettings {
  const settings = { ...DEFAULT_TEMP_SETTINGS }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return settings
  const record = stored as Record<string, unknown>
  for (const key of Object.keys(SETTINGS) as Array<keyof TempSettings>) {
    const value = record[key]
    if (SETTINGS[key].valid(value)) settings[key] = value
  }
  return settings
}

/** A patch from Settings over the current settings: the new settings, or why it was refused (nothing changes then). */
export function patchTempSettings(current: TempSettings, patch: Record<string, unknown>): TempSettings | string {
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (!isSetting(key)) return `unknown setting ${key}`
    if (!SETTINGS[key].valid(value)) return `${key} must be ${SETTINGS[key].expected}`
    next[key] = value
  }
  return next
}
