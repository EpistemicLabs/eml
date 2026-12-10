import * as path from 'node:path'
import { createRuntimeMigration, type MemoryPorts, type MigrationEffects, type RuntimeMigration } from './application/runtime-migration.js'
import { PROVIDER_IDS } from './domain/agent-provider.js'
import type { AgentRecord } from './domain/agent-runtime.js'
import { HOME_LOGIN_ID } from './domain/login.js'
import type { HeldSpace, HomeSession, MigrationHome } from './domain/runtime-migration.js'
import { ownRuntimeOf, type BrainSpace } from './brain-space.js'
import { brainForLocalToken, readBrainInfo } from './brain-info.js'
import { readCockpitConfig, updateCockpitConfig, type CockpitConfig } from './config.js'
import { platform } from './infrastructure/platform/index.js'
import { readAgentRuntime } from './infrastructure/agent-records.js'
import { carryOverChoices } from './infrastructure/legacy-choices.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { diskLoginFolders } from './infrastructure/login-folders.js'
import { chromeByDefault } from './infrastructure/providers/claude/chrome-default.js'
import { brainMemoryNotes } from './infrastructure/brain-memory-notes.js'
import { diskMigrationFiles, diskMigrationRuns, folderEntries, memoryProjects, presentPaths, registryFolders, setLoginFoldersAside, signedInIn, snapshotFileList } from './infrastructure/runtime-migration-files.js'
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
 * over the brain server (only where one runs: the host, not the CLI). It only wires: the files are
 * infrastructure/runtime-migration-files.ts, the brain client infrastructure/brain-memory-notes.ts.
 */

export const RUNTIME_MIGRATION_DIR = path.join(BACKUPS_DIR, 'agent-runtime')
const LEDGER_FILE = path.join(COCKPIT_HOME, 'sessions.json')
const SPACE_PLUGINS_FILE = path.join(PLUGINS_HOME, 'spaces.json')

export interface HostMigrationDeps {
  ledger: Pick<SessionLedger, 'list' | 'setLoginId'>
  log: (line: string) => void
  running: (spaceId?: string) => boolean
  /** The brain server the spaces' brains live on; absent (the CLI): the next start writes the memory notes. */
  brainUrl?: string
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

/**
 * The home as the migration plans it. `carry`: carry the settings of before over into subscriptions (writes them);
 * without it a look sees only what was carried already.
 */
export async function readMigrationHome(ledger: HostMigrationDeps['ledger'], options: { carry: boolean } = { carry: false }): Promise<MigrationHome> {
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
  const existing = presentPaths([
    ...logins.flatMap((l) => Object.values(l.configDirs)),
    ...agents.flatMap((a) => [...PROVIDER_IDS.map((p) => path.join(AGENTS_DIR, a.id, `${p}-config`)), ...folderEntries(path.join(AGENTS_DIR, a.id))]),
  ])
  return {
    os: platform.os,
    agentsDir: AGENTS_DIR,
    logins,
    defaultLogin: book.defaultId,
    agents,
    spaces: spacesOf(config).map(({ token: _token, ...space }) => space),
    sessions: sessionsOf(ledger),
    chrome: chromeByDefault(CONFIG_DIR),
    existing,
    taken: [...agents.map((a) => a.id), ...(config?.handle ? [config.handle] : [])],
    held: [],
    decisions: {},
    // What the agents run on after the move: carried over only while an agent still has to move, and once per login
    // (infrastructure/legacy-choices.ts); a look writes nothing.
    ...(agents.some((a) => !a.runtime || a.record?.version !== 2)
      ? { choices: carryOverChoices(subscriptionStore, logins.map((l) => ({ id: l.id, label: l.label, configDirs: l.configDirs })), { write: options.carry }) }
      : {}),
  }
}

/** The Claude memory files and where their notes go: the spaces' project folders, their brains over the brain server. */
function memoryPorts(brainUrl: string | undefined): MemoryPorts {
  const spaces = async () => spacesOf(await readCockpitConfig())
  return {
    projects: memoryProjects,
    folders: async () => registryFolders((await spaces()).map((s) => ({ space: s.id, file: s.main ? MAIN_REGISTRY_FILE : path.join(COCKPIT_HOME, 'spaces', s.id, 'projects.json') }))),
    write: brainUrl ? brainMemoryNotes({ brainUrl, tokenOf: async (space) => (await spaces()).find((s) => s.id === space)?.token ?? null }) : null,
  }
}

export function hostRuntimeMigration(deps: HostMigrationDeps): RuntimeMigration {
  const files = diskMigrationFiles()
  const runs = diskMigrationRuns({
    root: RUNTIME_MIGRATION_DIR,
    home: COCKPIT_HOME,
    files: () => snapshotFileList({
      configFile: CONFIG_FILE,
      ledgerFile: LEDGER_FILE,
      pluginsFile: SPACE_PLUGINS_FILE,
      agentsDir: AGENTS_DIR,
      loginClaudeDirs: [HOME_LOGIN_ID, ...folderEntries(LOGINS_DIR).map((dir) => path.basename(dir))].map((id) => loginConfigDirs(id).claude),
    }),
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
      setLoginFoldersAside(LOGINS_DIR, id, (dir) => files.moveAside(dir, run))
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
    home: (options) => readMigrationHome(deps.ledger, options),
    memory: memoryPorts(deps.brainUrl),
    appVersion: ownVersion(),
    now: () => new Date(),
    running: deps.running,
    log: deps.log,
  })
}

/** A space the migration holds runs no session on its agent's runtime until the user answers split or merge. */
export function holdSpace(space: Pick<BrainSpace, 'id' | 'runtime'>, held: HeldSpace[]): void {
  const waits = held.find((h) => h.space === space.id)
  const own = ownRuntimeOf(space)
  if (waits && own) own.setProblem(`space "${waits.spaceName}" runs on login "${waits.logins[1]}", its agent on "${waits.logins[0]}"; split it into an agent of its own or merge it into its agent in Settings › Agents first`)
}
