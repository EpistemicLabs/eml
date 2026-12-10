import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The one-time carry at boot (space-run-host.ts): each space without its own session settings takes its agent's, with
// a copy of the config made first; a second boot changes nothing.

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-space-run-test-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

describe('carrying the agents\' settings to their spaces at boot', () => {
  it('writes each space its agent\'s values after a copy of the config, once', async () => {
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { writeAgentRuntime } = await import('../src/infrastructure/agent-records.js')
    const { readCockpitConfig } = await import('../src/config.js')
    const { carrySpaceRuns } = await import('../src/space-run-host.js')
    writeAgentRuntime({ ...newAgentRecord({ agentId: 'ada', folder: join(home, 'agents', 'ada'), skills: 'all', start: 'codex', ask: false }), chrome: false })
    const before = JSON.stringify({ token: 'main-token', agent: 'ada', spaces: [{ token: 'u', agent: 'ada' }] })
    writeFileSync(join(home, 'config'), before)
    const lines: string[] = []
    await carrySpaceRuns((line) => { lines.push(line) }, { state: 'applied', problems: [] })
    const run = { start: 'codex', ask: false, chrome: false, codex: { sandboxNetwork: false, reasoningEffort: 'default' } }
    expect(await readCockpitConfig()).toMatchObject({ mainRun: run, spaces: [{ token: 'u', agent: 'ada', run }] })
    const backups = readdirSync(join(home, 'backups', 'space-run'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(home, 'backups', 'space-run', backups[0]), 'utf8')).toBe(before)
    expect(lines.join(' ')).toMatch(/2 spaces took their agent's session settings/)
    await carrySpaceRuns(() => {}, { state: 'applied', problems: [] })
    expect(readdirSync(join(home, 'backups', 'space-run'))).toHaveLength(1)
  })

  it('carries nothing while the runtime migration is not done, and leaves a space of an agent with a v1 record without', async () => {
    const { readCockpitConfig } = await import('../src/config.js')
    const { carrySpaceRuns } = await import('../src/space-run-host.js')
    writeFileSync(join(home, 'config'), JSON.stringify({ token: 'main-token', agent: 'old', spaces: [{ token: 'u', agent: 'ada' }] }))
    await carrySpaceRuns(() => {}, { state: 'failed', problems: ['it was taken back'] })
    expect((await readCockpitConfig())?.spaces?.[0].run).toBeUndefined()
    await carrySpaceRuns(() => {}, { state: 'applied', problems: [] })
    const config = await readCockpitConfig()
    // old has no readable v2 record: its space waits; ada's is carried.
    expect(config?.mainRun).toBeUndefined()
    expect(config?.spaces?.[0].run).toMatchObject({ start: 'codex' })
    expect(config).not.toHaveProperty('spaceRunsCarried')
  })

  it('on a config whose spaces have their settings already, writes the mark only: the file stays a config', async () => {
    const { readCockpitConfig } = await import('../src/config.js')
    const { carrySpaceRuns } = await import('../src/space-run-host.js')
    // As on dev a at 04:10Z: every space carried by an earlier build, no mark yet.
    const run = { start: 'claude', ask: true, chrome: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' } }
    const use = { claude: 'sub-aaaaaaaaaaaa', codex: 'sub-bbbbbbbbbbbb', qwen: null }
    const before = { token: 'main-token', onboarding: 'done', handle: 'alex', name: 'Alex', agent: 'ada', mainColor: 'coral', mainUse: use, spaces: [{ token: 'u', name: 'Work', agent: 'ada', use, run }], agents: [{ id: 'ada', token: 'ada-token', runtime: true }], mainRun: run }
    writeFileSync(join(home, 'config'), JSON.stringify(before))
    const backups = readdirSync(join(home, 'backups', 'space-run')).length
    await carrySpaceRuns(() => {}, { state: 'applied', problems: [] })
    const raw = JSON.parse(readFileSync(join(home, 'config'), 'utf8')) as Record<string, unknown>
    expect(raw).toEqual({ ...before, spaceRunsCarried: true })
    expect(await readCockpitConfig()).toMatchObject({ token: 'main-token', spaceRunsCarried: true })
    // Nothing carried: no copy of the config is made.
    expect(readdirSync(join(home, 'backups', 'space-run'))).toHaveLength(backups)
  })

  it('does nothing without a config', async () => {
    const { carrySpaceRuns } = await import('../src/space-run-host.js')
    rmSync(join(home, 'config'))
    await carrySpaceRuns(() => {}, { state: 'none', problems: [] })
    expect(existsSync(join(home, 'config'))).toBe(false)
  })
})
