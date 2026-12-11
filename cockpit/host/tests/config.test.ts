import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expectOwnerOnly } from './helpers/owner-only.js'

// paths.ts reads the home at import time — set it before loading the module.
const home = mkdtempSync(join(tmpdir(), 'cockpit-config-test-'))
process.env.EML_COCKPIT_HOME = home

describe('cockpit config writes', () => {
  let config: typeof import('../src/config.js')

  beforeAll(async () => {
    config = await import('../src/config.js')
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('keeps every change when writers run at once', async () => {
    await config.writeCockpitConfig({ token: 't', onboarding: 'pending' })
    // A space rename, the end of onboarding and a new space, all at once: each
    // reads the config and writes it back. Unserialised, the later writes would
    // drop the earlier changes.
    await Promise.all([
      config.updateCockpitConfig((c) => c && { ...c, mainName: 'Work' }),
      config.updateCockpitConfig((c) => c && { ...c, onboarding: 'done' }),
      config.updateCockpitConfig((c) => c && { ...c, spaces: [...(c.spaces ?? []), { token: 'u', name: 'Privat' }] }),
    ])
    expect(await config.readCockpitConfig()).toEqual({
      token: 't',
      onboarding: 'done',
      mainName: 'Work',
      spaces: [{ token: 'u', name: 'Privat' }],
    })
  })

  it('reads the human, the agents and each space\'s binding, and drops what is not an agent id', async () => {
    await config.writeCockpitConfig({
      token: 't', handle: 'alex', agent: 'juno', agents: [{ id: 'juno', token: 'j' }, { id: 'Bad Id', token: 'x' } as never, { id: 'scout', token: '' }],
      spaces: [{ token: 'u', name: 'Privat', agent: 'juno' }, { token: 'v', agent: 'NOT-AN-ID' }],
    })
    expect(await config.readCockpitConfig()).toEqual({
      token: 't', handle: 'alex', agent: 'juno', agents: [{ id: 'juno', token: 'j' }],
      spaces: [{ token: 'u', name: 'Privat', agent: 'juno' }, { token: 'v' }],
    })
    // Back to the shape the other tests build on.
    await config.writeCockpitConfig({ token: 't', onboarding: 'done', mainName: 'Work', spaces: [{ token: 'u', name: 'Privat' }] })
  })

  it('reads a config that still names a task system switch, and drops it on the next write', async () => {
    writeFileSync(join(home, 'config'), JSON.stringify({
      token: 't', mainTaskSystem: true, spaces: [{ token: 'u', name: 'Privat', taskSystem: true }, { token: 'v' }],
    }))
    expect(await config.readCockpitConfig()).toEqual({ token: 't', spaces: [{ token: 'u', name: 'Privat' }, { token: 'v' }] })
    await config.updateCockpitConfig((c) => c && { ...c, mainName: 'Work' })
    const written = readFileSync(join(home, 'config'), 'utf8')
    expect(written).not.toContain('askSystem')
  })

  it('keeps the keys it does not know, top level and per space, through a write', async () => {
    // The login keys of 0.26/0.27: the migration still reads them, and a rollback to those versions needs them.
    writeFileSync(join(home, 'config'), JSON.stringify({
      token: 't', mainLogin: 'work', defaultLogin: 'work', homeLoginLabel: 'Private', logins: [{ id: 'work', label: 'Work' }], fromNewer: { x: 1 },
      spaces: [{ token: 'u', name: 'Privat', login: 'home', later: true }, { token: 'v' }],
    }))
    await config.updateCockpitConfig((c) => c && { ...c, mainName: 'Work', spaces: [...(c.spaces ?? []).map((s) => ({ ...s, name: `${s.name ?? 'x'}!` })), { token: 'w' }] })
    const written = JSON.parse(readFileSync(join(home, 'config'), 'utf8')) as Record<string, unknown>
    expect(written).toEqual({
      token: 't', mainName: 'Work', mainLogin: 'work', defaultLogin: 'work', homeLoginLabel: 'Private', logins: [{ id: 'work', label: 'Work' }], fromNewer: { x: 1 },
      spaces: [{ token: 'u', name: 'Privat!', login: 'home', later: true }, { token: 'v', name: 'x!' }, { token: 'w' }],
    })
  })

  it('drops a known key that a write leaves out', async () => {
    writeFileSync(join(home, 'config'), JSON.stringify({ token: 't', mainName: 'Work', mainUse: { claude: null, codex: null, qwen: null }, spaces: [{ token: 'u', name: 'Privat', use: { claude: null, codex: null, qwen: null } }] }))
    await config.updateCockpitConfig((c) => {
      if (!c) return null
      const { mainUse: _main, ...rest } = c
      return { ...rest, spaces: (c.spaces ?? []).map(({ use: _use, ...s }) => s) }
    })
    expect(JSON.parse(readFileSync(join(home, 'config'), 'utf8'))).toEqual({ token: 't', mainName: 'Work', spaces: [{ token: 'u', name: 'Privat' }] })
  })

  it('keeps independent subscription choices for the main and additional spaces through config updates', async () => {
    const mainUse = { claude: 'sub-aaaaaa', codex: null, qwen: null }
    const use = { claude: 'sub-bbbbbb', codex: null, qwen: null }
    await config.writeCockpitConfig({ token: 't', mainUse, spaces: [{ token: 'u', use }] })

    await config.updateCockpitConfig((c) => c && { ...c, mainName: 'Work' })

    expect(await config.readCockpitConfig()).toEqual({
      token: 't', mainName: 'Work', mainUse, spaces: [{ token: 'u', use }],
    })
  })

  it('keeps each space\'s session settings next to its subscriptions, and drops them when a write leaves them out', async () => {
    const mainRun = { start: 'codex' as const, ask: false, chrome: false, codex: { sandboxNetwork: true, reasoningEffort: 'high' } }
    const run = { start: 'claude' as const, ask: true, chrome: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' } }
    await config.writeCockpitConfig({ token: 't', mainRun, spaces: [{ token: 'u', run }] })
    await config.updateCockpitConfig((c) => c && { ...c, mainName: 'Work' })
    expect(await config.readCockpitConfig()).toEqual({ token: 't', mainName: 'Work', mainRun, spaces: [{ token: 'u', run }] })
    await config.updateCockpitConfig((c) => {
      if (!c) return null
      const { mainRun: _main, ...rest } = c
      return { ...rest, spaces: (c.spaces ?? []).map(({ run: _run, ...s }) => s) }
    })
    expect(await config.readCockpitConfig()).toEqual({ token: 't', mainName: 'Work', spaces: [{ token: 'u' }] })
  })

  it('never writes what is not a config: a change returning something without its token is refused, the file kept', async () => {
    await config.writeCockpitConfig({ token: 't', mainName: 'Work' })
    const before = readFileSync(join(home, 'config'), 'utf8')
    // What a stale build once wrote: the carry's result in place of the config.
    await expect(config.updateCockpitConfig((c) => ({ carried: 0, config: c }) as never)).rejects.toThrow('The cockpit config was not written: it has no token')
    await expect(config.writeCockpitConfig({ token: '' })).rejects.toThrow('The cockpit config was not written: it has no token')
    expect(readFileSync(join(home, 'config'), 'utf8')).toBe(before)
  })

  it('leaves the file as it is when the change returns null', async () => {
    const before = readFileSync(join(home, 'config'), 'utf8')
    expect(await config.updateCockpitConfig(() => null)).toBeNull()
    expect(readFileSync(join(home, 'config'), 'utf8')).toBe(before)
  })

  it('keeps the chain going after a failed change', async () => {
    await expect(config.updateCockpitConfig(() => { throw new Error('boom') })).rejects.toThrow('boom')
    const next = await config.updateCockpitConfig((c) => c && { ...c, mainName: 'Again' })
    expect(next?.mainName).toBe('Again')
  })

  it('writes atomically: no temp file left, the config readable by the owner only', async () => {
    await config.updateCockpitConfig((c) => c && { ...c, mainName: 'Final' })
    expect(readdirSync(home).filter((f) => f.endsWith('.tmp'))).toEqual([])
    expectOwnerOnly(join(home, 'config'))
  })
})
