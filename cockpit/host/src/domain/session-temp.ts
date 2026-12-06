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

/** Whether a name is a session's folder name as folderName makes it: 12 lowercase hex characters. */
export function isFolderName(name: string): boolean {
  return /^[0-9a-f]{12}$/.test(name)
}

/**
 * agent-temp.json: whether new sessions get a temp folder of their own, and how the cleanup treats those folders
 * (domain/temp-cleanup.ts).
 */
export interface TempSettings {
  /** New sessions get a folder of their own; off: they use the system temp, and the cleanup moves and deletes nothing. */
  enabled: boolean
  /** Hours a session is put away before its folder may go to the trash; for a folder nobody owns, since its last change. */
  graceHours: number
  /** Days the trash keeps a folder. */
  trashDays: number
  /** Days the trash keeps a folder that holds files that look like data; never more than trashDays. */
  dataDays: number
  /** GB the folders and the trash may take together; near it, the oldest trash goes first. */
  budgetGb: number
  /** GB past which a running session's folder gets a notice; 0: never. */
  sessionWarnGb: number
  /** A folder whose time in the trash is up waits for the user's word before it is deleted. */
  confirmDeletes: boolean
}

export const DEFAULT_TEMP_SETTINGS: TempSettings = {
  enabled: true, graceHours: 24, trashDays: 7, dataDays: 3, budgetGb: 3, sessionWarnGb: 1, confirmDeletes: true,
}

interface SettingRow<T> { valid: (value: unknown) => value is T; expected: string }

const flag: SettingRow<boolean> = { valid: (value): value is boolean => typeof value === 'boolean', expected: 'true or false' }

/** A number from min to max; `whole`: no fractions. */
const range = (min: number, max: number, whole: boolean): SettingRow<number> => ({
  valid: (value): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!whole || Number.isInteger(value)),
  expected: `${whole ? 'a whole number' : 'a number'} from ${min} to ${max}`,
})

/** Each setting with the check of its value and what a refusal says; a new setting is one more row. */
const SETTINGS: { [K in keyof TempSettings]: SettingRow<TempSettings[K]> } = {
  enabled: flag,
  graceHours: range(1, 720, true),
  trashDays: range(1, 90, true),
  dataDays: range(1, 90, true),
  budgetGb: range(0.5, 1024, false),
  sessionWarnGb: range(0, 1024, false),
  confirmDeletes: flag,
}

const isSetting = (key: string): key is keyof TempSettings => Object.prototype.hasOwnProperty.call(SETTINGS, key)

const setValue = <K extends keyof TempSettings>(settings: TempSettings, key: K, value: unknown): boolean => {
  if (!SETTINGS[key].valid(value)) return false
  settings[key] = value
  return true
}

/**
 * The settings as stored, a default for every one missing or invalid; keys it does not know are ignored. Data files
 * never stay in the trash longer than the rest: a stored dataDays above trashDays reads as trashDays.
 */
export function parseTempSettings(stored: unknown): TempSettings {
  const settings = { ...DEFAULT_TEMP_SETTINGS }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return settings
  const record = stored as Record<string, unknown>
  for (const key of Object.keys(SETTINGS) as Array<keyof TempSettings>) setValue(settings, key, record[key])
  settings.dataDays = Math.min(settings.dataDays, settings.trashDays)
  return settings
}

/** A patch from Settings over the current settings: the new settings, or why it was refused (nothing changes then). */
export function patchTempSettings(current: TempSettings, patch: Record<string, unknown>): TempSettings | string {
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (!isSetting(key)) return `unknown setting ${key}`
    if (!setValue(next, key, value)) return `${key} must be ${SETTINGS[key].expected}`
  }
  if (next.dataDays > next.trashDays) return 'dataDays must not be above trashDays'
  return next
}
