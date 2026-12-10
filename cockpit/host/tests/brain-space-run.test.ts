import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withRuntime } from './helpers/space-runtime.js'

// A space's session settings changed from Settings (brain-space.ts changeRun): one change at a time per space, each on
// the space's settings as they are then; a change whose plugin files can't be read changes nothing.

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-space-run-change-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

const fakeSpace = (id: string, main = false) => withRuntime({
  id, name: id, main, agent: 'juno', upgrade: null, shared: false, color: 'slate', token: `token-${id}`,
  ledgerKey: main ? null : id, url: 'http://127.0.0.1:1', files: { mcpConfig: '/m.json', settings: '/s.json', emlConfig: '/e' },
  run: { start: 'claude' as const, ask: true, chrome: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' } },
}, {})

describe('changing a space\'s session settings', () => {
  it('applies two changes sent at once one after the other, each on the settings as they are then', async () => {
    const config = await import('../src/config.js')
    const { BrainSpaces } = await import('../src/brain-space.js')
    await config.writeCockpitConfig({ token: 'token-main', agent: 'juno', spaces: [{ token: 'token-life', agent: 'juno' }] })
    const spaces = new BrainSpaces(fakeSpace('main', true) as never)
    const life = fakeSpace('life')
    spaces.add(life as never)
    const plugins = async () => undefined
    const [a, b] = await Promise.all([spaces.changeRun(life as never, { ask: false }, plugins), spaces.changeRun(life as never, { chrome: false }, plugins)])
    expect(a).toMatchObject({ run: { ask: false, chrome: true } })
    expect(b).toMatchObject({ run: { ask: false, chrome: false } })
    expect((await config.readCockpitConfig())?.spaces?.[0].run).toMatchObject({ ask: false, chrome: false })
    expect(await spaces.changeRun(life as never, { start: 'gpt' }, plugins)).toEqual({ problem: 'start must be one of claude, codex, qwen' })
  })

  it('changes nothing when the plugin files can\'t be read', async () => {
    const config = await import('../src/config.js')
    const { BrainSpaces } = await import('../src/brain-space.js')
    await config.writeCockpitConfig({ token: 'token-main', agent: 'juno', spaces: [{ token: 'token-life', agent: 'juno' }] })
    const spaces = new BrainSpaces(fakeSpace('main', true) as never)
    const life = fakeSpace('life')
    spaces.add(life as never)
    await expect(spaces.changeRun(life as never, { ask: false }, async () => { throw new Error('plugins unreadable') })).rejects.toThrow('plugins unreadable')
    expect(life.run.ask).toBe(true)
    expect((await config.readCockpitConfig())?.spaces?.[0].run).toBeUndefined()
    // The next change still goes through.
    expect(await spaces.changeRun(life as never, { ask: false }, async () => undefined)).toMatchObject({ run: { ask: false } })
  })
})
