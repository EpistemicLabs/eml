import * as fs from 'node:fs'
import * as path from 'node:path'
import { createRuntimeMigration, type MemoryPorts, type MigrationEffects, type RuntimeMigration } from './application/runtime-migration.js'
import { PROVIDER_IDS, type ProviderId } from './domain/agent-provider.js'
import type { AgentRecord } from './domain/agent-runtime.js'
import { HOME_LOGIN_ID } from './domain/login.js'
import type { HomeSession, MigrationHome } from './domain/runtime-migration.js'
import { brainForLocalToken, readBrainInfo } from './brain-info.js'
import { readCockpitConfig, updateCockpitConfig, type CockpitConfig } from './config.js'
import { platform } from './infrastructure/platform/index.js'
import { agentRuntimeFile, readAgentRuntime } from './infrastructure/agent-records.js'
import { diskLoginFolders } from './infrastructure/login-folders.js'
import { chromeByDefault } from './infrastructure/providers/claude/chrome-default.js'
import { diskMigrationFiles, diskMigrationRuns, memoryProjects, registryFolders, signedInIn } from './infrastructure/runtime-migration-files.js'
import { bookOf, configLoginRepository } from './login-book.js'
import { AGENTS_DIR, BACKUPS_DIR, COCKPIT_HOME, CONFIG_DIR, CONFIG_FILE, LOGINS_DIR, PLUGINS_HOME, loginConfigDirs } from './paths.js'
import { MAIN_REGISTRY_FILE } from './project-registry.js'
import { bundledCore, forgetAgent, homeHuman, provisionAgent } from './provision.js'
import type { SessionLedger } from './session-ledger.js'
import { ownVersion } from './app-update.js'

/**
 * The agent runtime migration (application/runtime-migration.ts) on this home: the home read from the cockpit config,
 * control.db, the records and the session ledger; its runs under backups/agent-runtime/; the config, the login book
 * and the ledger changed through their own writers; the Claude memory files written as notes into the spaces' brains
 * over the brain server (only where one runs: the host, not the CLI).
 */

export const RUNTIME_MIGRATION_DIR = path.join(BACKUPS_DIR, 'agent-runtime')
const LEDGER_FILE = path.join(COCKPIT_HOME, 'sessions.json')
const SPACE_PLUGINS_FILE = path.join(PLUGINS_HOME, 'spaces.json')
/** How long one request to the brain server for a memory note may take. */
const BRAIN_TIMEOUT_MS = 15_000

export interface HostMigrationDeps {
  ledger: Pick<SessionLedger, 'list' | 'setLoginId'>
  log: (line: string) => void
  running: (spaceId?: string) => boolean
  /** The brain server the spaces' brains live on; absent (the CLI): the next start writes the memory notes. */
  brainUrl?: string
}

const entries = (dir: string): string[] => {
  try { return fs.readdirSync(dir).map((name) => path.join(dir, name)) } catch { return [] }
}

/** The spaces of the config with their ids from control.db, main first. */
function spacesOf(config: CockpitConfig | null): Array<{ id: string; name: string; main: boolean; agent: string | null; login: string | null; token: string }> {
  if (!config) return []
  const main = { id: brainForLocalToken(config.token)?.id ?? 'main', name: config.mainName ?? 'Main', main: true, agent: config.agent ?? null, login: config.mainLogin ?? null, token: config.token }
  const extras = (config.spaces ?? []).flatMap((s) => {
    const row = brainForLocalToken(s.token)
    return row ? [{ id: row.id, name: s.name ?? row.name, main: false, agent: s.agent ?? null, login: s.login ?? null, token: s.token }] : []
  })
  return [main, ...extras]
}

const nameOf = (token: string, id: string): string => {
  try { return readBrainInfo(token).agents.find((a) => a.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1) } catch { return id }
}

const sessionsOf = (ledger: HostMigrationDeps['ledger']): HomeSession[] =>
  ledger.list().map((s) => ({ sessionId: s.sessionId, spaceId: s.spaceId ?? null, provider: s.provider, providerSessionId: s.providerSessionId, loginId: s.loginId ?? null }))

/** The home as the migration plans it. */
export async function readMigrationHome(ledger: HostMigrationDeps['ledger']): Promise<MigrationHome> {
  const config = await readCockpitConfig()
  const book = bookOf(config)
  const logins = [{ id: HOME_LOGIN_ID, label: book.homeLabel }, ...book.added].map((l) => {
    const configDirs = loginConfigDirs(l.id)
    return { ...l, configDirs, signedIn: signedInIn(configDirs, platform.os) }
  })
  const agents = (config?.agents ?? []).map((a) => {
    let record: AgentRecord | null = null
    try { record = readAgentRuntime(a.id) } catch { /* none, or one that can't be read */ }
    return { id: a.id, name: nameOf(a.token, a.id), runtime: a.runtime === true, record }
  })
  const existing = [
    ...logins.flatMap((l) => Object.values(l.configDirs)),
    ...agents.flatMap((a) => [...PROVIDER_IDS.map((p) => path.join(AGENTS_DIR, a.id, `${p}-config`)), ...entries(path.join(AGENTS_DIR, a.id))]),
  ].filter((p) => fs.existsSync(p))
  return {
    os: platform.os,
    agentsDir: AGENTS_DIR,
    logins,
    defaultLogin: book.defaultId,
    agents,
    spaces: spacesOf(config).map(({ token: _token, ...space }) => space),
    sessions: sessionsOf(ledger),
    chrome: chromeByDefault(CONFIG_DIR),
    existing: [...new Set(existing)],
    taken: [...agents.map((a) => a.id), ...(config?.handle ? [config.handle] : [])],
    held: [],
    decisions: {},
  }
}

/** The files a run's snapshot keeps. */
function snapshotFiles(): string[] {
  const claudeDirs = [
    ...loginDirsOfBook().map((dirs) => dirs.claude),
    ...entries(AGENTS_DIR).map((dir) => path.join(dir, 'claude-config')),
  ]
  return [
    CONFIG_FILE,
    ...entries(AGENTS_DIR).map((dir) => agentRuntimeFile(path.basename(dir))),
    SPACE_PLUGINS_FILE,
    LEDGER_FILE,
    ...claudeDirs.map((dir) => path.join(dir, '.claude.json')),
  ]
}

function loginDirsOfBook(): Array<Record<ProviderId, string>> {
  return [loginConfigDirs(HOME_LOGIN_ID), ...entries(LOGINS_DIR).map((dir) => loginConfigDirs(path.basename(dir)))]
}

/** A note per memory file in its space's brain, once by title, over the brain server. */
function brainMemory(brainUrl: string | undefined): MemoryPorts {
  const tokenOf = async (space: string) => spacesOf(await readCockpitConfig()).find((s) => s.id === space)?.token ?? null
  const registries = () => {
    const config = (() => { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) as CockpitConfig } catch { return null } })()
    return spacesOf(config).map((s) => ({ space: s.id, file: s.main ? MAIN_REGISTRY_FILE : path.join(COCKPIT_HOME, 'spaces', s.id, 'projects.json') }))
  }
  return {
    projects: memoryProjects,
    folders: () => registryFolders(registries()),
    write: brainUrl ? async (note) => {
      const token = await tokenOf(note.space)
      if (!token) throw new Error(`space ${note.space} has no token`)
      const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' }
      // Once by title: an engram's origin is one of core's own, so the title is what tells these notes apart.
      const query = new URLSearchParams({ type: 'note', title: note.title, limit: '1' })
      const listed = await fetch(`${brainUrl}/list?${query}`, { headers, signal: AbortSignal.timeout(BRAIN_TIMEOUT_MS) })
      if (!listed.ok) throw new Error(`brain /list → ${listed.status}`)
      if (((await listed.json()) as { engrams?: unknown[] }).engrams?.length) return false
      const content = fs.readFileSync(note.file, 'utf8').trim() || '(empty)'
      const made = await fetch(`${brainUrl}/engram/note`, { method: 'POST', headers, body: JSON.stringify({ scope: note.scope, title: note.title, content }), signal: AbortSignal.timeout(BRAIN_TIMEOUT_MS) })
      if (made.status !== 201) throw new Error(`brain /engram/note → ${made.status} ${(await made.text()).slice(0, 300)}`)
      return true
    } : null,
  }
}

export function hostRuntimeMigration(deps: HostMigrationDeps): RuntimeMigration {
  const files = diskMigrationFiles()
  const runs = diskMigrationRuns({
    root: RUNTIME_MIGRATION_DIR,
    home: COCKPIT_HOME,
    files: snapshotFiles,
    configFile: CONFIG_FILE,
    ledgerFile: LEDGER_FILE,
    spaceIdOf: (token) => brainForLocalToken(token)?.id ?? null,
  })
  const effects: MigrationEffects = {
    ...files,
    async addLogin(id, label) {
      await configLoginRepository.update((book) => (book.added.some((l) => l.id === id) ? book : { ...book, added: [...book.added, { id, label }] }))
      diskLoginFolders.create(id)
    },
    async removeLogin(id, run) {
      await configLoginRepository.update((book) => ({ ...book, added: book.added.filter((l) => l.id !== id) }))
      const dir = path.join(LOGINS_DIR, id)
      if (fs.existsSync(dir)) files.moveAside(dir, run)
      // The logins folder the login made, when nothing else is in it.
      if (fs.existsSync(LOGINS_DIR) && fs.readdirSync(LOGINS_DIR).length === 0) fs.rmdirSync(LOGINS_DIR)
    },
    async setRuntime(agentId, on) {
      await updateCockpitConfig((config) => config && {
        ...config,
        agents: (config.agents ?? []).map((a) => {
          if (a.id !== agentId) return a
          const { runtime: _was, ...rest } = a
          return on ? { ...rest, runtime: true as const } : rest
        }),
      })
    },
    async provision(agent) {
      const config = await readCockpitConfig()
      if (config?.agents?.some((a) => a.id === agent.id)) return
      const human = homeHuman(config)
      if (!human) throw new Error('This cockpit does not know its human yet; the agent upgrade sets it.')
      await provisionAgent(agent, human, bundledCore(), { runtime: true })
    },
    forget: forgetAgent,
    async bind(spaceId, agentId) {
      await updateCockpitConfig((config) => {
        if (!config) return null
        const space = spacesOf(config).find((s) => s.id === spaceId)
        if (!space) throw new Error(`no space ${spaceId}`)
        return space.main
          ? { ...config, agent: agentId }
          : { ...config, spaces: (config.spaces ?? []).map((s) => (s.token === space.token ? { ...s, agent: agentId } : s)) }
      })
    },
    ledger: {
      sessions: () => sessionsOf(deps.ledger),
      setLogin: (sessionId, loginId) => deps.ledger.setLoginId(sessionId, loginId),
    },
  }
  return createRuntimeMigration({
    runs,
    effects,
    home: () => readMigrationHome(deps.ledger),
    memory: brainMemory(deps.brainUrl),
    appVersion: ownVersion(),
    now: () => new Date(),
    running: deps.running,
    log: deps.log,
  })
}
