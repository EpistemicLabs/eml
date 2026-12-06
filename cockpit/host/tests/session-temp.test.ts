import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { DEFAULT_TEMP_SETTINGS, folderName, parseTempSettings, patchTempSettings, sessionTempEnv } from '../src/domain/session-temp.js'
import { createSessionTemp, type SessionTempDeps } from '../src/application/session-temp.js'

const UUID = '3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f'
const ROOT = join('/cache', 'eml-cockpit', '1234abcd', 's')

describe('a session\'s own temp folder (domain)', () => {
  it('points every temp variable the agent CLIs and their tools read at the folder', () => {
    expect(sessionTempEnv('/cache/sessions/s1')).toEqual({
      TMPDIR: '/cache/sessions/s1', TMP: '/cache/sessions/s1', TEMP: '/cache/sessions/s1', CLAUDE_CODE_TMPDIR: '/cache/sessions/s1',
    })
  })

  it('names the folder by a short hash of the session id: one safe path segment for any id, the same for the same id', () => {
    const name = folderName(UUID)
    expect(name).toMatch(/^[0-9a-f]{12}$/)
    expect(folderName(UUID)).toBe(name)
    expect(folderName('s1')).toMatch(/^[0-9a-f]{12}$/)
    expect(folderName('s1')).not.toBe(name)
    for (const odd of ['..', '/', 'a/b', '../etc', 'a'.repeat(500)]) expect(folderName(odd)).toMatch(/^[0-9a-f]{12}$/)
    expect(folderName('')).toBeNull()
  })

  it('reads the settings with a default for everything missing or invalid, and ignores keys it does not know', () => {
    expect(DEFAULT_TEMP_SETTINGS).toEqual({ enabled: true })
    expect(parseTempSettings(undefined)).toEqual({ enabled: true })
    expect(parseTempSettings(null)).toEqual({ enabled: true })
    expect(parseTempSettings([])).toEqual({ enabled: true })
    expect(parseTempSettings('off')).toEqual({ enabled: true })
    expect(parseTempSettings({ enabled: 'no' })).toEqual({ enabled: true })
    expect(parseTempSettings({ enabled: false })).toEqual({ enabled: false })
    expect(parseTempSettings({ enabled: false, budgetGb: 4 })).toEqual({ enabled: false })
  })

  it('patches a known key of the right type and refuses anything else', () => {
    expect(patchTempSettings({ enabled: true }, { enabled: false })).toEqual({ enabled: false })
    expect(patchTempSettings({ enabled: false }, {})).toEqual({ enabled: false })
    expect(patchTempSettings({ enabled: true }, { enabled: 'false' })).toBe('enabled must be true or false')
    expect(patchTempSettings({ enabled: true }, { budgetGb: 4 })).toBe('unknown setting budgetGb')
    expect(patchTempSettings({ enabled: true }, { enabled: false, other: 1 })).toBe('unknown setting other')
  })
})

describe('a session\'s own temp folder (application)', () => {
  const harness = (entries: Record<string, { ownTemp?: true }>, opts: { enabled?: boolean } = {}) => {
    const made: Array<{ dir: string; mode: number }> = []
    const logged: string[] = []
    const deps: SessionTempDeps = {
      entry: (sessionId) => entries[sessionId],
      enabled: () => opts.enabled ?? true,
      root: ROOT,
      makeFolder: (dir, mode) => { made.push({ dir, mode }) },
      log: (line) => { logged.push(line) },
    }
    return { temp: createSessionTemp(deps), made, logged }
  }

  it('leaves a session that started without its own folder on the system temp, and touches no folder', () => {
    const { temp, made } = harness({ old: {} })
    expect(temp.envFor('old')).toEqual({})
    expect(made).toEqual([])
  })

  it('makes the folder of a session that has one, owner-only, and points its temp variables there', () => {
    const { temp, made } = harness({ [UUID]: { ownTemp: true } })
    const dir = join(ROOT, folderName(UUID)!)
    expect(temp.envFor(UUID)).toEqual(sessionTempEnv(dir))
    expect(made).toEqual([{ dir, mode: 0o700 }])
  })

  it('decides a session the ledger has not recorded yet (its first start) by the switch', () => {
    const on = harness({})
    expect(on.temp.envFor(UUID)).toEqual(sessionTempEnv(join(ROOT, folderName(UUID)!)))
    const off = harness({}, { enabled: false })
    expect(off.temp.envFor(UUID)).toEqual({})
    expect(off.made).toEqual([])
  })

  it('never makes a folder for an empty session id, and says so in the log', () => {
    const { temp, made, logged } = harness({ '': { ownTemp: true } })
    expect(temp.envFor('')).toEqual({})
    expect(made).toEqual([])
    expect(logged).toEqual(['temp: empty session id; the session uses the system temp'])
  })

  it('leaves a session on the system temp when its folder cannot be made, and tries again at its next start', () => {
    const logged: string[] = []
    let fail = true
    const temp = createSessionTemp({
      entry: () => ({ ownTemp: true }), enabled: () => true, root: ROOT,
      makeFolder: () => { if (fail) throw new Error('EACCES: permission denied') },
      log: (line) => { logged.push(line) },
    })
    expect(temp.envFor('s1')).toEqual({})
    expect(logged).toEqual(['temp: folder of s1 not made (EACCES: permission denied); the session uses the system temp'])
    fail = false
    expect(temp.envFor('s1')).toEqual(sessionTempEnv(join(ROOT, folderName('s1')!)))
  })
})
