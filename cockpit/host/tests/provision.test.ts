import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A home's brains (provision.ts, agents.ts): the first agent's brain seeded
// with its identity, the main space with the objects only, the config naming
// the human, the agent and both tokens; a further space bound to the agent;
// the agent brains loaded back from the config against control.db.

const home = mkdtempSync(join(tmpdir(), 'cockpit-provision-test-'))
process.env.EML_COCKPIT_HOME = home
const require = createRequire(import.meta.url)
const core = require('@engramprotocol/core')
const Database = require('better-sqlite3')

afterAll(() => rmSync(home, { recursive: true, force: true }))

describe('provisioning a home', () => {
  it('seeds the identity into the agent brain, the spaces get the objects only, every token under the handle', async () => {
    const { provisionBrain, provisionSpace } = await import('../src/provision.js')
    const { loadAgentBrains } = await import('../src/agents.js')
    const { readCockpitConfig } = await import('../src/config.js')
    const { DATA_DIR } = await import('../src/paths.js')
    const main = await provisionBrain({ userId: 'alex', userName: 'Alex Doe', agentId: 'juno', agentName: 'Juno' }, core)
    expect(main).toMatchObject({ reused: false, onboarding: 'pending' })

    const config = await readCockpitConfig()
    expect(config).toMatchObject({ token: main.token, onboarding: 'pending', handle: 'alex', name: 'Alex Doe', agent: 'juno' })
    expect(config?.agents).toHaveLength(1)
    expect(config?.agents?.[0].id).toBe('juno')
    expect(config?.agents?.[0].token).not.toBe(main.token)
    // The first agent runs in a runtime of its own from the start: a v2 record on the home login, its own folders.
    expect(config?.agents?.[0].runtime).toBe(true)
    const agentFolder = join(home, 'agents', 'juno')
    expect(JSON.parse(readFileSync(join(agentFolder, 'agent.json'), 'utf8'))).toEqual({
      version: 2, use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude', ask: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' }, agentId: 'juno', login: 'home', skills: 'all', chrome: true, tempDir: join(agentFolder, 'tmp'),
      harnesses: { claude: { configDir: join(agentFolder, 'claude-config') }, codex: { configDir: join(agentFolder, 'codex-config') }, qwen: { configDir: join(agentFolder, 'qwen-config') } },
    })
    // Its folder and its temp folder; no CLI folder of its own: its spaces run on their subscriptions' folders.
    for (const folder of ['', 'tmp']) {
      expect(existsSync(join(agentFolder, folder))).toBe(true)
      // Windows has no owner-only mode bits.
      if (process.platform !== 'win32') expect(statSync(join(agentFolder, folder)).mode & 0o777).toBe(0o700)
    }
    for (const folder of ['claude-config', 'codex-config', 'qwen-config']) expect(existsSync(join(agentFolder, folder))).toBe(false)
    // No shared config folders at the home root for its sessions.
    for (const shared of ['claude-config', 'codex-config', 'qwen-config']) expect(existsSync(join(home, shared))).toBe(false)

    const life = await provisionSpace('Life', { id: 'juno', name: 'Juno' }, { handle: 'alex', name: 'Alex Doe' }, core)
    expect((await readCockpitConfig())?.spaces).toEqual([{ token: life.token, name: 'Life', agent: 'juno' }])

    const control = new Database(join(DATA_DIR, 'control.db'), { readonly: true })
    const brains = control.prepare(
      'SELECT b.id, b.name, b.brain_file, t.name AS token_name FROM brains b JOIN tokens t ON t.brain_id = b.id ORDER BY b.created_at, b.rowid',
    ).all() as Array<{ id: string; name: string; brain_file: string; token_name: string }>
    control.close()
    expect(brains.map((b) => [b.name, b.token_name])).toEqual([['juno', 'alex'], ['Main', 'alex'], ['Life', 'alex']])
    expect(brains[1].id).toBe(main.brainId)
    expect(brains[2].id).toBe(life.brainId)

    const count = (file: string) => {
      const db = new Database(join(DATA_DIR, file), { readonly: true })
      try {
        return {
          engrams: (db.prepare('SELECT COUNT(*) AS n FROM engrams').get() as { n: number }).n,
          agents: (db.prepare('SELECT id FROM agents').all() as Array<{ id: string }>).map((a) => a.id),
          users: (db.prepare('SELECT id FROM users').all() as Array<{ id: string }>).map((u) => u.id),
        }
      } finally {
        db.close()
      }
    }
    expect(count(brains[0].brain_file)).toEqual({ engrams: 5, agents: ['juno'], users: ['alex'] })
    expect(count(brains[1].brain_file)).toEqual({ engrams: 0, agents: ['juno'], users: ['alex'] })
    expect(count(brains[2].brain_file)).toEqual({ engrams: 0, agents: ['juno'], users: ['alex'] })

    // Loaded back: the agent brain by its token, checked against the brain's name.
    const lines: string[] = []
    const agents = loadAgentBrains(await readCockpitConfig(), 'http://127.0.0.1:1', (l) => lines.push(l))
    expect(agents.list()).toEqual([{ id: 'juno', brainId: brains[0].id, url: 'http://127.0.0.1:1', token: config?.agents?.[0].token, runtime: true }])
    expect(lines).toEqual([])
    expect(agents.expectsRuntime('juno')).toBe(true)
    expect(loadAgentBrains({ token: 't', agents: [{ id: 'juno', token: config?.agents?.[0].token ?? '' }] }, 'http://127.0.0.1:1', () => {}).expectsRuntime('juno')).toBe(false)
    expect(agents.expectsRuntime('unknown-id')).toBe(true)
    expect(agents.expectsRuntime(null)).toBe(false)
    const withRuntime = loadAgentBrains({ token: 't', agents: [{ id: 'juno', token: 'no-such-token', runtime: true }] }, 'http://127.0.0.1:1', () => {})
    expect(withRuntime.list()).toEqual([])
    expect(withRuntime.expectsRuntime('juno')).toBe(true)
    const wrong = loadAgentBrains({ token: 't', agents: [{ id: 'juno', token: main.token }, { id: 'ghost', token: 'eml_nope' }] }, 'http://127.0.0.1:1', (l) => lines.push(l))
    expect(wrong.list()).toEqual([])
    expect(lines).toEqual(['agent juno: its token belongs to brain "Main" — skipped', 'agent ghost: the configured token matches no brain — skipped'])
  })

  it('gives a home from before the name its human\'s name once, from the agent brain, and leaves a set name alone', async () => {
    const { fillHumanName, homeHuman } = await import('../src/provision.js')
    const { readCockpitConfig, updateCockpitConfig } = await import('../src/config.js')
    // The home the first test made, as a home from before the config kept the name.
    await updateCockpitConfig((c) => c && (({ name: _name, ...rest }) => rest)(c))
    expect(homeHuman(await readCockpitConfig())).toEqual({ handle: 'alex', name: 'alex' })

    const lines: string[] = []
    await fillHumanName((l) => lines.push(l))
    expect((await readCockpitConfig())?.name).toBe('Alex Doe')
    expect(homeHuman(await readCockpitConfig())).toEqual({ handle: 'alex', name: 'Alex Doe' })
    expect(lines).toEqual(['human: name taken into the config for alex'])

    await updateCockpitConfig((c) => c && { ...c, name: 'Alex' })
    await fillHumanName((l) => lines.push(l))
    expect((await readCockpitConfig())?.name).toBe('Alex')
    expect(lines).toHaveLength(1)
    expect(homeHuman({ token: 't' })).toBeNull()

    // A handle without a users row: no name is written, the handle stands in, and the next start looks again.
    await updateCockpitConfig((c) => c && (({ name: _name, ...rest }) => ({ ...rest, handle: 'sam' }))(c))
    await fillHumanName((l) => lines.push(l))
    expect((await readCockpitConfig())?.name).toBeUndefined()
    expect(homeHuman(await readCockpitConfig())).toEqual({ handle: 'sam', name: 'sam' })
    expect(lines.at(-1)).toBe('human: no users row for sam in the brain, the handle stands in for the name')
  })
})
