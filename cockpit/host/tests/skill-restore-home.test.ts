import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CockpitConfig } from '../src/config.js'
import { isOnIn, libraryDirOf } from '../src/domain/space-skills.js'
import { restoreClaudePlugins } from '../src/infrastructure/plugins/claude-plugin-restore.js'
import { restoreSkills } from '../src/infrastructure/plugins/skill-restore.js'
import { SkillStore } from '../src/infrastructure/plugins/skill-store.js'
import { restoreHomeOf } from '../src/skill-restore-host.js'

// The restore end to end on a home an older cockpit left (skill-restore-host.ts, then
// infrastructure/plugins/skill-restore.ts): agents with real agent.json files, one made on a login of 0.27 whose record
// names that login's folders, account folders, a login folder no agent names, the old home folder, a copy in a
// subscription folder, a link into a repo, an agent in no space and synced/ folders. Every skill reaches the library and
// is on in each space that had it; the Claude Code plugins of the old home folder reach every Claude subscription
// folder, an agent's those of its spaces; the old folders stay as they were; the next boot does nothing.

const posix = process.platform !== 'win32'

let home: string
let repo: string
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'cockpit-skill-restore-home-'))
  repo = fs.mkdtempSync(join(tmpdir(), 'cockpit-skill-restore-home-repo-'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(repo, { recursive: true, force: true })
})

const skill = (dir: string, name: string) => {
  fs.mkdirSync(join(dir, name), { recursive: true })
  fs.writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\nBody of ${name}\n`)
}
const writeRecord = (id: string, record: Record<string, unknown>) => {
  fs.mkdirSync(join(home, 'agents', id), { recursive: true })
  fs.writeFileSync(join(home, 'agents', id, 'agent.json'), JSON.stringify({ agentId: id, tempDir: join(home, 'agents', id, 'tmp'), ...record }))
}

/** Every path under a folder with what it is: a link's target, a file's text. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (at: string, rel: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name)
      const key = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) out[key] = `-> ${fs.readlinkSync(full)}`
      else if (entry.isDirectory()) walk(full, key)
      else out[key] = fs.readFileSync(full, 'utf8')
    }
  }
  walk(dir, '')
  return out
}

/** A Claude Code plugin installed and enabled in a config folder, beside the ones there. */
const plugin = (dir: string, name: string) => {
  const id = `${name}@official`
  const entry = join(dir, 'plugins', 'cache', 'official', name, '1.0.0')
  fs.mkdirSync(join(entry, '.claude-plugin'), { recursive: true })
  fs.writeFileSync(join(entry, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }))
  const file = join(dir, 'plugins', 'installed_plugins.json')
  const installed = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as { version: 2; plugins: Record<string, unknown> } : { version: 2, plugins: {} }
  fs.writeFileSync(file, JSON.stringify({ version: 2, plugins: { ...installed.plugins, [id]: [{ scope: 'user', installPath: entry, version: '1.0.0' }] } }))
  const settings = join(dir, 'settings.json')
  const enabled = fs.existsSync(settings) ? (JSON.parse(fs.readFileSync(settings, 'utf8')) as { enabledPlugins: Record<string, boolean> }).enabledPlugins : {}
  fs.writeFileSync(settings, JSON.stringify({ enabledPlugins: { ...enabled, [id]: true } }))
}

/** The older home: what each agent, login and folder held. */
function olderHome(): void {
  const agentFolder = (id: string, cli: string) => join(home, 'agents', id, `${cli}-config`)
  // atlas: made by 0.28, its own folders per CLI; the record names Claude Code's and Codex's, not Qwen Code's.
  writeRecord('atlas', {
    version: 2, login: 'home', skills: 'all', chrome: true,
    harnesses: { claude: { configDir: agentFolder('atlas', 'claude') }, codex: { configDir: agentFolder('atlas', 'codex') } },
  })
  skill(join(agentFolder('atlas', 'claude'), 'skills'), 'deploy')
  skill(join(agentFolder('atlas', 'codex'), 'skills'), 'codex-tool')
  skill(join(agentFolder('atlas', 'qwen'), 'skills'), 'qwen-tool')
  skill(join(agentFolder('atlas', 'claude'), 'skills', 'synced', 'acct'), 'pdf')
  skill(join(repo, 'skills'), 'linked')
  if (posix) fs.symlinkSync(join(repo, 'skills', 'linked'), join(agentFolder('atlas', 'claude'), 'skills', 'linked'))
  // sachi: taken over from a login of 0.27, whose folders its record names in place; an account folder of alpha.1.
  writeRecord('sachi', {
    version: 2, login: 'sachi', skills: ['invoice', 'account-only'], chrome: false,
    harnesses: { claude: { configDir: join(home, 'logins', 'sachi', 'claude-config') } },
    accounts: { claude: { 'sub-cccccc': { configDir: join(home, 'agents', 'sachi', 'accounts', 'sub-cccccc', 'claude-config') } } },
  })
  skill(join(home, 'logins', 'sachi', 'claude-config', 'skills'), 'invoice')
  skill(join(home, 'agents', 'sachi', 'accounts', 'sub-cccccc', 'claude-config', 'skills'), 'account-only')
  // ebisu: a v1 record, bound to no space.
  writeRecord('ebisu', { mcpServers: [], skills: ['tidy'], harnesses: { claude: { configDir: agentFolder('ebisu', 'claude') } } })
  skill(join(agentFolder('ebisu', 'claude'), 'skills'), 'tidy')
  // A login no agent names, the old home folder, a copy made in a subscription folder and its synced/.
  skill(join(home, 'logins', 'old', 'codex-config', 'skills'), 'handy-old')
  skill(join(home, 'claude-config', 'skills'), 'handy')
  skill(join(home, 'subscriptions', 'sub-aaaaaa', 'claude-config', 'skills'), 'mine')
  skill(join(home, 'subscriptions', 'sub-aaaaaa', 'claude-config', 'skills', 'synced', 'acct'), 'pdf')
  // Claude Code plugins: one of the old home folder, one of atlas's own folder.
  plugin(join(home, 'claude-config'), 'handy-plugin')
  plugin(agentFolder('atlas', 'claude'), 'deploy-plugin')
}

const config = {
  token: 'main-token',
  agent: 'atlas',
  mainUse: { claude: 'sub-aaaaaa', codex: null, qwen: null },
  spaces: [
    { token: 'work-token', name: 'Work', agent: 'atlas', use: { claude: 'sub-aaaaaa', codex: null, qwen: null } },
    { token: 'life-token', name: 'Life', agent: 'sachi', use: { claude: 'sub-cccccc', codex: null, qwen: null } },
  ],
} as unknown as CockpitConfig
const ids: Record<string, string> = { 'main-token': 'main', 'work-token': 'work', 'life-token': 'life' }

async function boot(store: SkillStore, now: string) {
  const readRecord = (id: string): unknown => { try { return JSON.parse(fs.readFileSync(join(home, 'agents', id, 'agent.json'), 'utf8')) } catch { return null } }
  const agentIds = fs.readdirSync(join(home, 'agents')).sort()
  const shared = {
    home,
    store,
    subscriptions: [{ id: 'sub-aaaaaa', cli: 'claude' as const }, { id: 'sub-cccccc', cli: 'claude' as const }],
    now: () => new Date(now),
    ...restoreHomeOf(config, agentIds, (token) => ids[token] ?? null, readRecord),
  }
  const skills = await restoreSkills({ ...shared, libraryDir: libraryDirOf(home), backupsDir: join(home, 'backups', 'skills') })
  const plugins = await restoreClaudePlugins({ ...shared, backupsDir: join(home, 'backups', 'claude-plugins') })
  return { skills, plugins }
}
const installedIn = (sub: string): string[] =>
  Object.keys((JSON.parse(fs.readFileSync(join(home, 'subscriptions', sub, 'claude-config', 'plugins', 'installed_plugins.json'), 'utf8')) as { plugins: Record<string, unknown> }).plugins).sort()

describe('the restore on a home an older cockpit left', () => {
  it.runIf(posix)('brings every skill into the library, on in each space that had it, the old folders as they were', async () => {
    olderHome()
    const old = { agents: tree(join(home, 'agents')), logins: tree(join(home, 'logins')), home: tree(join(home, 'claude-config')) }
    const store = new SkillStore(join(home, 'plugins', 'skills.json'))

    const { skills: report, plugins } = await boot(store, '2026-12-11T08:00:00.000Z')
    expect(report?.clashes).toEqual([])
    expect(report?.skipped).toEqual([])
    const library = libraryDirOf(home)
    expect(fs.readdirSync(library).sort()).toEqual(['account-only', 'codex-tool', 'deploy', 'handy', 'handy-old', 'invoice', 'linked', 'mine', 'qwen-tool', 'tidy'])
    expect(fs.readlinkSync(join(library, 'linked'))).toBe(join(repo, 'skills', 'linked'))

    const state = await store.read()
    const reached: Record<string, string[]> = {
      deploy: ['main', 'work'], 'codex-tool': ['main', 'work'], 'qwen-tool': ['main', 'work'], linked: ['main', 'work'], mine: ['main', 'work'],
      invoice: ['life'], 'account-only': ['life'],
      tidy: ['main', 'work', 'life'], handy: ['main', 'work', 'life'], 'handy-old': ['main', 'work', 'life'],
    }
    for (const [name, spaces] of Object.entries(reached)) {
      for (const space of spaces) expect(isOnIn(state, `lib:${name}`, space), `${name} in ${space}`).toBe(true)
    }
    for (const name of ['tidy', 'handy', 'handy-old']) expect(state.skills[`lib:${name}`], name).toBeUndefined()
    expect(state.done).toEqual(['restore:0.28', 'restore:0.28.1', 'restore:0.28-plugins'])
    expect(plugins?.skipped).toEqual([])
    expect(installedIn('sub-aaaaaa')).toEqual(['deploy-plugin@official', 'handy-plugin@official'])
    expect(installedIn('sub-cccccc')).toEqual(['handy-plugin@official'])
    expect(state.skills['ccplugin:deploy-plugin@official']).toEqual({ on: ['main', 'work'], newSpaces: false })
    expect(state.skills['ccplugin:handy-plugin@official']).toBeUndefined()
    expect({ agents: tree(join(home, 'agents')), logins: tree(join(home, 'logins')), home: tree(join(home, 'claude-config')) }).toEqual(old)

    const bytes = fs.readFileSync(store.file, 'utf8')
    const libraryTree = tree(library)
    const subscriptions = tree(join(home, 'subscriptions'))
    expect(await boot(store, '2026-12-12T08:00:00.000Z')).toEqual({ skills: null, plugins: null })
    expect(tree(join(home, 'subscriptions'))).toEqual(subscriptions)
    expect(fs.readFileSync(store.file, 'utf8')).toBe(bytes)
    expect(tree(library)).toEqual(libraryTree)
    expect(fs.readdirSync(join(home, 'backups', 'skills'))).toEqual(['20261211T080000000Z'])
    expect(fs.readdirSync(join(home, 'backups', 'claude-plugins'))).toEqual(['20261211T080000000Z'])
  })
})
