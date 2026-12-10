import * as fs from 'node:fs'
import * as path from 'node:path'
import { createRuntimeMigration, type MemoryPorts, type MigrationEffects, type RuntimeMigration } from './application/runtime-migration.js'
import { PROVIDER_IDS } from './domain/agent-provider.js'
import type { AgentRecord } from './domain/agent-runtime.js'
import { planSubscriptionFolders, type HomeSession, type MigrationAccount, type MigrationHome } from './domain/runtime-migration.js'
import { SHARED_CHAT_DIRS, subscriptionFolderOf } from './domain/subscription-folders.js'
import { brainForLocalToken, readBrainInfo } from './brain-info.js'
import { readCockpitConfig, readRawCockpitConfig, updateCockpitConfig, type CockpitConfig } from './config.js'
import { platform } from './infrastructure/platform/index.js'
import { readAgentRuntime } from './infrastructure/agent-records.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { readClaudeAccount } from './infrastructure/providers/claude/login.js'
import { readCodexAccount, spawnAccountServer } from './infrastructure/providers/codex/account.js'
import { chromeByDefault } from './infrastructure/providers/claude/chrome-default.js'
import { brainMemoryNotes } from './infrastructure/brain-memory-notes.js'
import { subscriptionFolders } from './infrastructure/subscription-folders.js'
import { diskMigrationFiles, diskMigrationRuns, folderEntries, memoryProjects, presentPaths, registryFolders, setLoginFoldersAside, signedInIn, snapshotFileList } from './infrastructure/runtime-migration-files.js'
import { AGENTS_DIR, BACKUPS_DIR, COCKPIT_HOME, CONFIG_DIR, CONFIG_FILE, PLUGINS_HOME, SUBSCRIPTIONS_FILE } from './paths.js'
import { HOME_LOGIN_ID, LOGINS_DIR, addLogin, carryOverChoices, loginBookOf, loginConfigDirs, loginsOf, removeLoginFromBook, settleAtBoot, spaceLoginsOf, type SpaceLogins } from './infrastructure/runtime-migration-legacy.js'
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

/** The spaces of the config with their ids from control.db, main first; the login each named (0.26/0.27). */
function spacesOf(config: CockpitConfig | null, logins: SpaceLogins = { main: null, byToken: new Map() }): Array<{ id: string; name: string; main: boolean; agent: string | null; login: string | null; token: string; use?: CockpitConfig['mainUse']; onboarding?: boolean }> {
  if (!config) return []
  const main = { id: brainForLocalToken(config.token)?.id ?? 'main', name: config.mainName ?? 'Main', main: true, agent: config.agent ?? null, login: logins.main, token: config.token, use: config.mainUse, onboarding: config.onboarding === 'pending' }
  const extras = (config.spaces ?? []).flatMap((s) => {
    const row = brainForLocalToken(s.token)
    return row ? [{ id: row.id, name: s.name ?? row.name, main: false, agent: s.agent ?? null, login: logins.byToken.get(s.token) ?? null, token: s.token, use: s.use }] : []
  })
  return [main, ...extras]
}

const nameOf = (token: string, id: string): string => {
  try { return readBrainInfo(token).agents.find((a) => a.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1) } catch { return id }
}

const isRealFolder = (file: string): boolean => { try { return fs.lstatSync(file).isDirectory() } catch { return false } }

const sessionsOf = (ledger: HostMigrationDeps['ledger']): HomeSession[] =>
  ledger.list().map((s) => ({ sessionId: s.sessionId, spaceId: s.spaceId ?? null, provider: s.provider, providerSessionId: s.providerSessionId, loginId: s.loginId ?? null }))

/**
 * The home as the migration plans it. `carry`: carry the settings of before over into subscriptions (writes them);
 * without it a look sees only what was carried already.
 */
export async function readMigrationHome(ledger: HostMigrationDeps['ledger'], options: { carry: boolean } = { carry: false }): Promise<MigrationHome> {
  const config = await readCockpitConfig()
  const raw = await readRawCockpitConfig()
  const book = loginBookOf(raw)
  const logins = loginsOf(book).map((l) => ({ ...l, signedIn: signedInIn(l.configDirs, platform.os) }))
  const agents = (config?.agents ?? []).map((a) => {
    let record: AgentRecord | null = null
    try { record = readAgentRuntime(a.id) } catch { /* none, or one that can't be read */ }
    return { id: a.id, name: nameOf(a.token, a.id), runtime: a.runtime === true, record }
  })
  const folders = [
    ...logins.flatMap((l) => PROVIDER_IDS.map((p) => [p, l.configDirs[p]] as const)),
    ...agents.flatMap((a) => [
      ...PROVIDER_IDS.map((p) => [p, path.join(AGENTS_DIR, a.id, `${p}-config`)] as const),
      ...PROVIDER_IDS.flatMap((p) => (a.record?.harnesses[p] ? [[p, a.record.harnesses[p].configDir] as const] : [])),
      // Its account folders of alpha.1 (agents/<id>/accounts/<sub>/<cli>-config): the layout run reads them where they are.
      ...folderEntries(path.join(AGENTS_DIR, a.id, 'accounts')).flatMap((dir) => PROVIDER_IDS.map((p) => [p, path.join(dir, `${p}-config`)] as const)),
    ]),
  ]
  const existing = presentPaths([
    ...folders.map(([, dir]) => dir),
    ...agents.flatMap((a) => folderEntries(path.join(AGENTS_DIR, a.id))),
    // The subscriptions' folders there already (made by a layout run or the boot): none is planned again.
    ...subscriptionStore.list().map((sub) => subscriptionFolderOf(COCKPIT_HOME, sub.id, sub.cli)),
  ])
  // Which of them hold chats of their own: the layout run shares only those (a chat folder that is a link to the
  // shared one has nothing of its own).
  existing.push(...folders.flatMap(([p, dir]) => SHARED_CHAT_DIRS[p].map((name) => path.join(dir, name))).filter(isRealFolder))
  return {
    os: platform.os,
    agentsDir: AGENTS_DIR,
    logins,
    defaultLogin: book.defaultId,
    agents,
    spaces: spacesOf(config, spaceLoginsOf(raw)).map(({ token: _token, ...space }) => space),
    sessions: sessionsOf(ledger),
    chrome: chromeByDefault(CONFIG_DIR),
    existing,
    taken: [...agents.map((a) => a.id), ...(config?.handle ? [config.handle] : [])],
    held: [],
    // What the agents run on after the move: carried over only while an agent still has to move, and once per login
    // (infrastructure/runtime-migration-legacy.ts); a look writes nothing.
    ...(agents.some((a) => !a.runtime || a.record?.version !== 2) || spacesOf(config).some((space) => space.agent && !space.use)
      ? { choices: carryOverChoices(subscriptionStore, logins, { write: options.carry }) }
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

async function browserAccount(cli: 'claude' | 'codex', folder: string): Promise<MigrationAccount | null | undefined> {
  if (!fs.existsSync(folder)) return null
  if (cli === 'claude') {
    // The files say only that there may be a sign-in there. Claude reads the macOS Keychain at this exact path.
    if (!signedInIn({ claude: folder, codex: folder, qwen: folder }, platform.os).includes('claude')) return null
    const account = await readClaudeAccount(folder)
    if (!account) return undefined
    return account.loggedIn ? { email: account.email, plan: account.subscriptionType } : null
  }
  try {
    const account = await readCodexAccount(() => spawnAccountServer(folder), undefined, true)
    return account.browserSignedIn ? { email: account.email, plan: account.plan } : null
  } catch {
    // No stored evidence on Linux is enough to proceed if the CLI was never installed. On macOS a Keychain
    // sign-in may have no auth.json, so defer this folder when there are Codex settings or session history.
    const possible = fs.existsSync(path.join(folder, 'auth.json')) ||
      (platform.os === 'darwin' && ['config.toml', 'sessions'].some((file) => fs.existsSync(path.join(folder, file))))
    return possible ? undefined : null
  }
}

export function hostRuntimeMigration(deps: HostMigrationDeps): RuntimeMigration {
  const folders = subscriptionFolders(COCKPIT_HOME)
  const files = diskMigrationFiles({ folders })
  const runs = diskMigrationRuns({
    root: RUNTIME_MIGRATION_DIR,
    home: COCKPIT_HOME,
    files: () => [SUBSCRIPTIONS_FILE, ...snapshotFileList({
      configFile: CONFIG_FILE,
      ledgerFile: LEDGER_FILE,
      pluginsFile: SPACE_PLUGINS_FILE,
      agentsDir: AGENTS_DIR,
      loginClaudeDirs: [HOME_LOGIN_ID, ...folderEntries(LOGINS_DIR).map((dir) => path.basename(dir))].map((id) => loginConfigDirs(id).claude),
    })],
    configFile: CONFIG_FILE,
    ledgerFile: LEDGER_FILE,
    spaceIdOf: (token) => brainForLocalToken(token)?.id ?? null,
  })
  const effects: MigrationEffects = {
    ...files,
    putSubscription: (subscription) => subscriptionStore.put(subscription),
    async removeSubscription(id) {
      const config = await readCockpitConfig()
      if (!spacesOf(config).some((space) => Object.values(space.use ?? {}).includes(id))) subscriptionStore.remove(id)
    },
    async setSpaceUse(id, use) {
      await updateCockpitConfig((config) => {
        if (!config) throw new Error('Missing cockpit config')
        const space = spacesOf(config).find((item) => item.id === id)
        if (!space) throw new Error(`No space ${id}`)
        return space.main
          ? { ...config, mainUse: use }
          : { ...config, spaces: config.spaces?.map((item) => item.token === space.token ? { ...item, use } : item) }
      })
    },
    addLogin,
    async removeLogin(id, run) {
      await removeLoginFromBook(id)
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
    async settleChoices() {
      const initial = await readMigrationHome(deps.ledger, { carry: true })
      if (initial.choices) settleAtBoot(initial.agents.map((agent) => agent.id), () => initial.choices!, deps.log)
    },
    async subscriptionFolders({ held, stepped, fromLogin, shared }) {
      const home = { ...await readMigrationHome(deps.ledger), held, stepped, fromLogin, shared }
      const cache = new Map<string, MigrationAccount | null | undefined>()
      const needed = new Map<string, { cli: 'claude' | 'codex'; folder: string }>()
      const subscriptions = subscriptionStore.list()
      const unmappedAgents = new Set(home.spaces.filter((space) => !space.use && !space.onboarding).map((space) => space.agent))
      for (const { record } of home.agents) {
        if (record?.version !== 2 || !unmappedAgents.has(record.agentId)) continue
        for (const cli of ['claude', 'codex'] as const) {
          for (const [id, { configDir }] of Object.entries(record.accounts?.[cli] ?? {})) {
            const sub = subscriptions.find((entry) => entry.id === id && entry.kind === 'signin' && entry.cli === cli)
            if (!sub || sub.who) continue
            const account = await browserAccount(cli, configDir)
            if (account?.email) sub.who = account.email
          }
        }
      }
      const stamp = new Date().toISOString()
      const keyOf = (cli: 'claude' | 'codex', folder: string) => `${cli}:${folder}`
      // The same planner discovers exactly which old folders still need an account probe.
      planSubscriptionFolders(home, subscriptions, (cli, folder) => {
        needed.set(keyOf(cli, folder), { cli, folder })
        return undefined
      }, stamp)
      for (const { cli, folder } of needed.values()) cache.set(keyOf(cli, folder), await browserAccount(cli, folder))
      return planSubscriptionFolders(home, subscriptions, (cli, folder) => cache.get(keyOf(cli, folder)), stamp)
    },
    memory: memoryPorts(deps.brainUrl),
    appVersion: ownVersion(),
    now: () => new Date(),
    running: deps.running,
    log: deps.log,
  })
}
