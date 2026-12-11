import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { DEFAULT_TEMP_SETTINGS, folderName, isFolderName, parseTempSettings, patchTempSettings, sessionTempEnv } from '../src/domain/session-temp.js'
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

  it('tells a folder name from anything else: 12 lowercase hex characters', () => {
    expect(isFolderName(folderName(UUID)!)).toBe(true)
    for (const odd of ['', '..', 'abc', '0123456789AB', '0123456789abc', '0123456789a/', 'g123456789ab']) expect(isFolderName(odd), odd).toBe(false)
  })

  const DEFAULTS = { enabled: true, graceHours: 24, trashDays: 7, dataDays: 3, budgetGb: 3, sessionWarnGb: 1, confirmDeletes: true }

  it('reads the settings with a default for everything missing or invalid, and ignores keys it does not know', () => {
    expect(DEFAULT_TEMP_SETTINGS).toEqual(DEFAULTS)
    expect(parseTempSettings(undefined)).toEqual(DEFAULTS)
    expect(parseTempSettings(null)).toEqual(DEFAULTS)
    expect(parseTempSettings([])).toEqual(DEFAULTS)
    expect(parseTempSettings('off')).toEqual(DEFAULTS)
    expect(parseTempSettings({ enabled: 'no' })).toEqual(DEFAULTS)
    expect(parseTempSettings({ enabled: false })).toEqual({ ...DEFAULTS, enabled: false })
    expect(parseTempSettings({ enabled: false, other: 4 })).toEqual({ ...DEFAULTS, enabled: false })
    expect(parseTempSettings({ graceHours: 48, trashDays: 14, dataDays: 5, budgetGb: 0.5, sessionWarnGb: 0, confirmDeletes: false }))
      .toEqual({ enabled: true, graceHours: 48, trashDays: 14, dataDays: 5, budgetGb: 0.5, sessionWarnGb: 0, confirmDeletes: false })
  })

  it('reads a value out of its bounds, or of the wrong type, as the default', () => {
    for (const [key, values] of [
      ['graceHours', [0, 721, 1.5, '24', Number.NaN]],
      ['trashDays', [0, 91, 2.5]],
      ['dataDays', [0, 91]],
      ['budgetGb', [0.4, 1025, -1, Number.POSITIVE_INFINITY]],
      ['sessionWarnGb', [-0.1, 1025]],
      ['confirmDeletes', ['yes', 1]],
    ] as const) {
      for (const value of values) expect(parseTempSettings({ [key]: value }), `${key} ${String(value)}`).toEqual(DEFAULTS)
    }
    expect(parseTempSettings({ graceHours: 1, trashDays: 90, budgetGb: 1024, sessionWarnGb: 1024 }))
      .toEqual({ ...DEFAULTS, graceHours: 1, trashDays: 90, budgetGb: 1024, sessionWarnGb: 1024 })
  })

  it('never keeps data files longer than the rest: a stored dataDays above trashDays reads as trashDays', () => {
    expect(parseTempSettings({ trashDays: 2, dataDays: 5 })).toEqual({ ...DEFAULTS, trashDays: 2, dataDays: 2 })
    expect(parseTempSettings({ trashDays: 2 })).toEqual({ ...DEFAULTS, trashDays: 2, dataDays: 2 })
  })

  it('patches a known key of the right type within its bounds and refuses anything else', () => {
    expect(patchTempSettings(DEFAULTS, { enabled: false })).toEqual({ ...DEFAULTS, enabled: false })
    expect(patchTempSettings(DEFAULTS, {})).toEqual(DEFAULTS)
    expect(patchTempSettings(DEFAULTS, { graceHours: 72, budgetGb: 10, sessionWarnGb: 0, confirmDeletes: false }))
      .toEqual({ ...DEFAULTS, graceHours: 72, budgetGb: 10, sessionWarnGb: 0, confirmDeletes: false })
    expect(patchTempSettings(DEFAULTS, { enabled: 'false' })).toBe('enabled must be true or false')
    expect(patchTempSettings(DEFAULTS, { graceHours: 0 })).toBe('graceHours must be a whole number from 1 to 720')
    expect(patchTempSettings(DEFAULTS, { trashDays: 91 })).toBe('trashDays must be a whole number from 1 to 90')
    expect(patchTempSettings(DEFAULTS, { budgetGb: 0.25 })).toBe('budgetGb must be a number from 0.5 to 1024')
    expect(patchTempSettings(DEFAULTS, { sessionWarnGb: -1 })).toBe('sessionWarnGb must be a number from 0 to 1024')
    expect(patchTempSettings(DEFAULTS, { budget: 4 })).toBe('unknown setting budget')
    expect(patchTempSettings(DEFAULTS, { enabled: false, other: 1 })).toBe('unknown setting other')
  })

  it('refuses a patch that would keep data files in the trash longer than the rest', () => {
    expect(patchTempSettings(DEFAULTS, { dataDays: 8 })).toBe('dataDays must not be above trashDays')
    expect(patchTempSettings(DEFAULTS, { trashDays: 2 })).toBe('dataDays must not be above trashDays')
    expect(patchTempSettings(DEFAULTS, { trashDays: 2, dataDays: 2 })).toEqual({ ...DEFAULTS, trashDays: 2, dataDays: 2 })
    expect(patchTempSettings(DEFAULTS, { dataDays: 7 })).toEqual({ ...DEFAULTS, dataDays: 7 })
  })
})

describe('a session\'s own temp folder (application)', () => {
  const harness = (entries: Record<string, { ownTemp?: true }>, opts: { enabled?: boolean; restoreFails?: boolean } = {}) => {
    const made: Array<{ dir: string; mode: number }> = []
    const logged: string[] = []
    const steps: string[] = []
    const deps: SessionTempDeps = {
      entry: (sessionId) => entries[sessionId],
      enabled: () => opts.enabled ?? true,
      root: ROOT,
      makeFolder: (dir, mode) => { made.push({ dir, mode }); steps.push(`make ${dir}`) },
      restore: (sessionId, folder) => {
        steps.push(`restore ${sessionId} ${folder}`)
        if (opts.restoreFails) throw new Error('EXDEV')
      },
      log: (line) => { logged.push(line) },
    }
    return { temp: createSessionTemp(deps), made, logged, steps }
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

  it('first puts back the folder from the trash, when the cleanup moved it there, then makes sure it is there', () => {
    const { temp, steps } = harness({ [UUID]: { ownTemp: true } })
    const name = folderName(UUID)!
    temp.envFor(UUID)
    expect(steps).toEqual([`restore ${UUID} ${name}`, `make ${join(ROOT, name)}`])
  })

  it('starts with a new folder when the one in the trash cannot be put back, and says so in the log', () => {
    const { temp, steps, logged } = harness({ [UUID]: { ownTemp: true } }, { restoreFails: true })
    expect(temp.envFor(UUID)).toEqual(sessionTempEnv(join(ROOT, folderName(UUID)!)))
    expect(steps.at(-1)).toBe(`make ${join(ROOT, folderName(UUID)!)}`)
    expect(logged).toEqual([`temp: folder of ${UUID} not restored from the trash (EXDEV); it starts with a new one`])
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
      restore: () => {},
      log: (line) => { logged.push(line) },
    })
    expect(temp.envFor('s1')).toEqual({})
    expect(logged).toEqual(['temp: folder of s1 not made (EACCES: permission denied); the session uses the system temp'])
    fail = false
    expect(temp.envFor('s1')).toEqual(sessionTempEnv(join(ROOT, folderName('s1')!)))
  })
})
