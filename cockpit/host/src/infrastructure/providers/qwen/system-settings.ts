import * as fs from 'node:fs'
import * as path from 'node:path'
import type { PlatformOs } from '../../../domain/platform.js'

/**
 * Qwen Code's system settings, the layer above the user's settings.json: the file a session's
 * QWEN_CODE_SYSTEM_SETTINGS_PATH names, else the machine's (machineSettingsPath). The cockpit names a file of the
 * space's own (hooks/spaces/<id>/qwen-settings.json, claude/isolation.ts writeSpaceFiles) with the skills the space
 * switched off as skills.disabled. Qwen Code then reads that file in place of the machine's, so the machine's file
 * is taken into it, its skills.disabled joined with the space's (Qwen Code 0.29 adds up skills.disabled of the
 * layers; the shared settings.json holds none, qwen/index.ts).
 */

/** The environment variable that names a session's system settings file. */
export const QWEN_SYSTEM_SETTINGS_ENV = 'QWEN_CODE_SYSTEM_SETTINGS_PATH'
/**
 * The environment variable that names a session's system defaults file. Without it Qwen Code 0.29 looks for
 * system-defaults.json beside the system settings file, so a session naming the space's settings file names the
 * machine's defaults too (machineDefaultsPath): the operator's sandbox and trust policy stays in force.
 */
export const QWEN_SYSTEM_DEFAULTS_ENV = 'QWEN_CODE_SYSTEM_DEFAULTS_PATH'

/** Where Qwen Code 0.29 reads the machine's system settings when the environment names none (its getSystemSettingsPath). */
export function machineSettingsPath(os: PlatformOs): string {
  if (os === 'darwin') return '/Library/Application Support/QwenCode/settings.json'
  if (os === 'win32') return 'C:\\ProgramData\\qwen-code\\settings.json'
  return '/etc/qwen-code/settings.json'
}

/** Where Qwen Code 0.29 reads the machine's system defaults when the environment names neither file (its getSystemDefaultsPath). */
export function machineDefaultsPath(os: PlatformOs): string {
  const paths = os === 'win32' ? path.win32 : path.posix
  return paths.join(paths.dirname(machineSettingsPath(os)), 'system-defaults.json')
}

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)
const namesOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [])

/** The machine's file as an object; null when there is none, a problem when it cannot be read as one. */
function readMachine(file: string): { settings: Json | null; problem: string | null } {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { settings: null, problem: null }
    return { settings: null, problem: `the machine's Qwen Code settings ${file} cannot be read — ${(err as Error).message}` }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (isObject(parsed)) return { settings: parsed, problem: null }
  } catch { /* reported below */ }
  return { settings: null, problem: `the machine's Qwen Code settings ${file} are no JSON object: left out of the space's` }
}

/**
 * Writes a space's system settings file, owner-only: the machine's file (`machineFile`) when there is one, with
 * skills.disabled the union of its list and `disabled`. `merged`: the machine's file is in it; `problem`: it is
 * there but could not be taken in.
 */
export function writeSpaceQwenSettings(file: string, disabled: string[], machineFile: string): { merged: boolean; problem: string | null } {
  const machine = readMachine(machineFile)
  const base = machine.settings ?? {}
  const skills = isObject(base.skills) ? base.skills : {}
  const settings = { ...base, skills: { ...skills, disabled: [...new Set([...namesOf(skills.disabled), ...disabled])].sort() } }
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
  fs.chmodSync(file, 0o600)
  return { merged: machine.settings !== null, problem: machine.problem }
}

/** A Qwen home's settings.json without skills.disabled, and the names it held: a space's off list is its own file's. */
export function withoutDisabledSkills(settings: Json): { settings: Json; stripped: string[] } {
  if (!isObject(settings.skills) || !('disabled' in settings.skills)) return { settings, stripped: [] }
  const { disabled, ...rest } = settings.skills
  const { skills: _skills, ...others } = settings
  return { settings: Object.keys(rest).length > 0 ? { ...others, skills: rest } : others, stripped: namesOf(disabled) }
}
