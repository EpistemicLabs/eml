import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { restoreHomeOf } from '../src/skill-restore-host.js'
import type { CockpitConfig } from '../src/config.js'

// What the restore reads of a home (skill-restore-host.ts): the spaces with the subscriptions they run on, and each
// agent with its spaces, the skill list of its agent.json, read tolerantly, and the folders and login its record names;
// and that it runs at boot only once the runtime migration is done or not needed, without problems.

const config = {
  token: 'main-token',
  agent: 'atlas',
  mainUse: { claude: 'sub-aaaaaa', codex: 'sub-bbbbbb', qwen: null },
  spaces: [
    { token: 'work-token', name: 'Work', agent: 'atlas', use: { claude: 'sub-aaaaaa', codex: null, qwen: null } },
    { token: 'life-token', name: 'Life', agent: 'sachi', use: { claude: 'sub-cccccc', codex: null, qwen: null } },
    { token: 'gone-token', name: 'Gone', agent: 'sachi' },
  ],
} as unknown as CockpitConfig

const ids: Record<string, string> = { 'main-token': 'main', 'work-token': 'work', 'life-token': 'life' }

describe('the home as the restore reads it', () => {
  it('names the spaces on each subscription and each agent\'s spaces and skills', () => {
    const raw: Record<string, unknown> = { atlas: { skills: 'all' }, sachi: { skills: ['invoice', 7] }, ebisu: { skills: 'some' }, hercules: null }
    const home = restoreHomeOf(config, ['atlas', 'ebisu', 'hercules', 'sachi'], (token) => ids[token] ?? null, (agent) => raw[agent])
    expect(home.spaces).toEqual({ bySubscription: { 'sub-aaaaaa': ['main', 'work'], 'sub-bbbbbb': ['main'], 'sub-cccccc': ['life'] } })
    const none = { configDirs: [], accountDirs: [], login: null }
    expect(home.agents).toEqual([
      { id: 'atlas', skills: 'all', spaces: ['main', 'work'], ...none },
      { id: 'ebisu', skills: 'all', spaces: [], ...none },
      { id: 'hercules', skills: 'all', spaces: [], ...none },
      { id: 'sachi', skills: ['invoice'], spaces: ['life'], ...none },
    ])
  })

  it('names the folders and the login a record names, each read on its own', () => {
    const h = resolve('/h')
    const raw: Record<string, unknown> = {
      atlas: {
        version: 2, agentId: 'atlas', login: 'work', skills: 'all', chrome: true, tempDir: join(h, 'agents', 'atlas', 'tmp'),
        harnesses: { claude: { configDir: join(h, 'logins', 'work', 'claude-config') }, codex: { configDir: join(h, 'agents', 'atlas', 'codex-config') } },
        accounts: {
          claude: { 'sub-aaaaaa': { configDir: join(h, 'agents', 'atlas', 'accounts', 'sub-aaaaaa', 'claude-config') } },
          codex: { 'sub-bbbbbb': { configDir: join(h, 'agents', 'atlas', 'accounts', 'sub-bbbbbb', 'codex-config') } },
        },
      },
      sachi: { version: 2, agentId: 'sachi', login: 7, skills: ['invoice'], harnesses: { claude: { configDir: 'relative' }, codex: 'none' }, accounts: { claude: { 'sub-cccccc': {} }, codex: [] } },
    }
    const home = restoreHomeOf(config, ['atlas', 'sachi'], (token) => ids[token] ?? null, (agent) => raw[agent])
    expect(home.agents).toEqual([
      {
        id: 'atlas', skills: 'all', spaces: ['main', 'work'], login: 'work',
        configDirs: [join(h, 'logins', 'work', 'claude-config'), join(h, 'agents', 'atlas', 'codex-config')],
        accountDirs: [join(h, 'agents', 'atlas', 'accounts', 'sub-aaaaaa', 'claude-config'), join(h, 'agents', 'atlas', 'accounts', 'sub-bbbbbb', 'codex-config')],
      },
      { id: 'sachi', skills: ['invoice'], spaces: ['life'], configDirs: [], accountDirs: [], login: null },
    ])
  })

  it('reads the folders and the login of a record another field of which is not valid: its login folder stays its own', () => {
    const h = resolve('/h')
    const raw = {
      version: 2, agentId: 'atlas', login: 'work', skills: 'all', chrome: true, tempDir: join(h, 'agents', 'atlas', 'tmp'), use: 'broken',
      harnesses: { claude: { configDir: join(h, 'logins', 'work', 'claude-config') } },
      accounts: { claude: { 'sub-aaaaaa': { configDir: join(h, 'agents', 'atlas', 'accounts', 'sub-aaaaaa', 'claude-config') } } },
    }
    const [atlas] = restoreHomeOf(config, ['atlas'], (token) => ids[token] ?? null, () => raw).agents
    expect(atlas).toEqual({
      id: 'atlas', skills: 'all', spaces: ['main', 'work'], login: 'work',
      configDirs: [join(h, 'logins', 'work', 'claude-config')],
      accountDirs: [join(h, 'agents', 'atlas', 'accounts', 'sub-aaaaaa', 'claude-config')],
    })
  })
})

describe('the restore at boot', () => {
  it('runs only after a runtime migration that was applied or not needed, without problems', async () => {
    const home = process.env.EML_COCKPIT_HOME as string
    const { restoreAtBoot } = await import('../src/skill-restore-host.js')
    const { SkillStore } = await import('../src/infrastructure/plugins/skill-store.js')
    writeFileSync(join(home, 'config'), JSON.stringify({ token: 'main-token' }))
    mkdirSync(join(home, 'agents', 'atlas', 'claude-config', 'skills', 'deploy'), { recursive: true })
    writeFileSync(join(home, 'agents', 'atlas', 'claude-config', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\n---\n')
    const store = new SkillStore(join(home, 'plugins', 'skills.json'))
    const log: string[] = []
    for (const migration of [null, { state: 'failed' as const, problems: [] }, { state: 'held' as const, problems: [] }, { state: 'applied' as const, problems: ['a step failed'] }]) {
      await restoreAtBoot((line) => log.push(line), migration, store)
    }
    expect(existsSync(store.file)).toBe(false)
    expect(existsSync(join(home, 'library', 'skills', 'deploy'))).toBe(false)
    expect(log).toEqual([])
    await restoreAtBoot((line) => log.push(line), { state: 'applied', problems: [] }, store)
    // No Claude subscription yet: the plugin carry stays pending for the first one.
    expect((await store.read()).done).toEqual(['restore:0.28', 'restore:0.28.1'])
    expect(existsSync(join(home, 'library', 'skills', 'deploy', 'SKILL.md'))).toBe(true)
  })

  it('restores a skill of the login folder an agent\'s record names, on everywhere when the agent runs in no space', async () => {
    const home = process.env.EML_COCKPIT_HOME as string
    const { restoreAtBoot } = await import('../src/skill-restore-host.js')
    const { SkillStore } = await import('../src/infrastructure/plugins/skill-store.js')
    writeFileSync(join(home, 'config'), JSON.stringify({ token: 'main-token' }))
    const loginSkills = join(home, 'logins', 'work', 'claude-config', 'skills')
    mkdirSync(join(loginSkills, 'report'), { recursive: true })
    writeFileSync(join(loginSkills, 'report', 'SKILL.md'), '---\nname: report\n---\n')
    mkdirSync(join(home, 'agents', 'ebisu'), { recursive: true })
    writeFileSync(join(home, 'agents', 'ebisu', 'agent.json'), JSON.stringify({
      version: 2, agentId: 'ebisu', login: 'work', skills: 'all', chrome: true, tempDir: join(home, 'agents', 'ebisu', 'tmp'),
      harnesses: { claude: { configDir: join(home, 'logins', 'work', 'claude-config') } },
    }))
    const store = new SkillStore(join(home, 'plugins', 'skills-ebisu.json'))
    await restoreAtBoot(() => undefined, { state: 'applied', problems: [] }, store)
    expect(existsSync(join(home, 'library', 'skills', 'report', 'SKILL.md'))).toBe(true)
    expect((await store.read()).skills['lib:report']).toBeUndefined()
    expect((await store.read()).done).toEqual(['restore:0.28', 'restore:0.28.1'])
  })

  it('logs a plugin carry that fails as plugins: …, and keeps the skill restore it ran after', async () => {
    const home = process.env.EML_COCKPIT_HOME as string
    const { restoreAtBoot } = await import('../src/skill-restore-host.js')
    const { SkillStore } = await import('../src/infrastructure/plugins/skill-store.js')
    const { subscriptionStore } = await import('../src/infrastructure/subscription-store.js')
    writeFileSync(join(home, 'config'), JSON.stringify({ token: 'main-token' }))
    subscriptionStore.put({ id: 'sub-aaaaaa', cli: 'claude', kind: 'signin', name: 'Work', label: null, who: null, since: '2026-12-10T00:00:00Z' })
    const plugins = join(home, 'claude-config', 'plugins')
    const entry = join(plugins, 'cache', 'official', 'review', '1.0.0')
    mkdirSync(entry, { recursive: true })
    writeFileSync(join(plugins, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'review@official': [{ scope: 'user', installPath: entry, version: '1.0.0' }] } }))
    // backups/claude-plugins is a file: the carry cannot make its run folder.
    mkdirSync(join(home, 'backups'), { recursive: true })
    writeFileSync(join(home, 'backups', 'claude-plugins'), 'in the way')
    const store = new SkillStore(join(home, 'plugins', 'skills-plugins.json'))
    const log: string[] = []
    await restoreAtBoot((line) => log.push(line), { state: 'applied', problems: [] }, store)
    expect(log.filter((line) => line.startsWith('plugins: not carried yet, again at the next start — '))).toHaveLength(1)
    expect((await store.read()).done).toEqual(['restore:0.28', 'restore:0.28.1'])
  })
})
