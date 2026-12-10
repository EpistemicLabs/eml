import * as fs from 'node:fs'
import * as path from 'node:path'
import { platform } from '../../platform/index.js'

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

/** Errors of a rename over a file another process holds open on Windows. */
const HELD = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RENAME_TRIES = 5
const RENAME_PAUSE_MS = 20

/**
 * Replaces a file in one step: a temp file beside its real path (a symlinked file stays a link) renamed over it, so a
 * session reading it never sees half of it. On Windows a rename another process blocks is tried again briefly, then
 * the file is written in place, as before.
 */
export function replaceFile(file: string, text: string, options: { rename?: (from: string, to: string) => void; os?: string } = {}): void {
  const rename = options.rename ?? fs.renameSync
  let target = file
  try { target = fs.realpathSync(file) } catch { /* not there yet */ }
  const tmp = `${target}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 })
    fs.chmodSync(tmp, 0o600)
    for (let tries = 1; ; tries += 1) {
      try {
        rename(tmp, target)
        return
      } catch (err) {
        if ((options.os ?? platform.os) !== 'win32' || !HELD.has((err as NodeJS.ErrnoException).code ?? '')) throw err
        if (tries >= RENAME_TRIES) break
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_PAUSE_MS)
      }
    }
    fs.writeFileSync(target, text, { mode: 0o600 })
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

export function writeClaudeJson(configDir: string, data: Record<string, unknown>): void {
  replaceFile(claudeJsonIn(configDir), JSON.stringify(data, null, 2))
}

/** No choice made is on. A file that cannot be read is off: it may hold an off. */
export function chromeByDefault(configDir: string): boolean {
  const config = readClaudeJson(configDir)
  if (config === null) return false
  return config[KEY] === undefined || config[KEY] === true
}
