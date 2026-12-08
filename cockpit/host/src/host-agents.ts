import { cockpitWideChoices } from './infrastructure/legacy-choices.js'
import { createRequire } from 'node:module'
import type { AgentBrains } from './agents.js'
import { agentSignInTarget } from './agent-runtime.js'
import { ownRuntimeOf, type BrainSpace, type BrainSpaces } from './brain-space.js'
import { createAgents, recordLogins, recordSubscriptionAgents, type AgentBrainStore, type Agents, type AgentSpaces, type LiveAgents, type SpaceSessionsDeps } from './application/agents.js'
import type { LoginAgents, Logins } from './application/logins.js'
import type { SubscriptionAgents } from './application/subscriptions.js'
import type { SpacePluginFiles } from './application/space-plugins.js'
import { PROVIDER_IDS, type AgentProvider } from './domain/agent-provider.js'
import { foldersOf, type AgentRecord } from './domain/agent-runtime.js'
import { readBrainInfo } from './brain-info.js'
import { readCockpitConfig } from './config.js'
import { diskAgentRecords } from './infrastructure/agent-records.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { qwenEndpointSet, readQwenSettings } from './infrastructure/providers/qwen/settings.js'
import { diskTranscripts } from './infrastructure/session-transcripts.js'
import { CORE_INDEX, loginById } from './paths.js'
import { bundledCore, forgetAgent, homeHuman, provisionAgent, type Core } from './provision.js'
import type { SessionLedger } from './session-ledger.js'

/**
 * The agents' use cases (application/agents.ts) on the running cockpit: the records and folders on disk, the brains
 * in control.db and the cockpit config, the agents and spaces open in this process, the session ledger and the
 * agent CLIs' transcript files. Made in two parts, since the logins need the agents' logins before the use cases
 * need the logins: hostAgentPorts first, then hostAgents with the logins.
 */

const require = createRequire(import.meta.url)

export interface HostAgentsDeps {
  agents: AgentBrains
  /** Asked on each call: the spaces open after the logins. */
  spaces: () => BrainSpaces
  providers: () => AgentProvider[]
  ledger: Pick<SessionLedger, 'list' | 'setLoginId'>
  /** Whether a session runs now (terminal or chat). */
  isRunning: (sessionId: string) => boolean
  /** What a space's session files get from its plugins now. */
  plugins: (spaceId: string) => Promise<SpacePluginFiles | undefined>
  /** The brain server an agent brain lives on. */
  brainUrl: string
  core?: Core
}

export interface HostAgentPorts {
  brains: AgentBrainStore
  live: LiveAgents
  loginAgents: LoginAgents
  /** The agents as the subscriptions see them (application/subscriptions.ts). */
  subscriptionAgents: SubscriptionAgents
}

/** The agent's name as its brain knows it, else its id. */
const nameOf = (agents: AgentBrains, id: string): string => {
  const agent = agents.get(id)
  if (!agent) return id
  try {
    return readBrainInfo(agent.token).agents.find((a) => a.id === id)?.name ?? id
  } catch {
    return id
  }
}

export function hostAgentPorts(deps: HostAgentsDeps): HostAgentPorts {
  const brains: AgentBrainStore = {
    async taken() {
      const config = await readCockpitConfig()
      return [...(config?.agents ?? []).map((a) => a.id), ...(config?.handle ? [config.handle] : [])]
    },
    async provision(agent) {
      const human = homeHuman(await readCockpitConfig())
      if (!human) throw new Error('This cockpit does not know its human yet; the agent upgrade sets it.')
      return provisionAgent(agent, human, deps.core ?? bundledCore(), { runtime: true })
    },
    forget: forgetAgent,
    list: () => deps.agents.list().map((agent) => ({ id: agent.id, name: nameOf(deps.agents, agent.id), ownRuntime: deps.agents.expectsRuntime(agent.id) })),
  }
  const live: LiveAgents = {
    open(agentId, brain) {
      deps.agents.add({ id: agentId, brainId: brain.brainId, url: deps.brainUrl, token: brain.token, runtime: true })
      // Each CLI's files in the agent's own folders (Codex's config.toml and hooks, Qwen Code's settings.json), as at
      // boot; never as a login's folder (prepareFolderSet), which would keep every login space's servers there.
      const { runtime } = agentSignInTarget(agentId)
      if (runtime) for (const provider of deps.providers()) provider.prepareRuntime?.(runtime)
    },
    async reopen(agentId) {
      for (const space of deps.spaces().list()) {
        if (space.agent === agentId) deps.spaces().rebindSpace(space, agentId, deps.agents.expectsRuntime(agentId), await deps.plugins(space.id))
      }
    },
    async signedIn(record) {
      const answers = await Promise.all(signInsOf(record, deps.providers())
        .map(async ({ provider, folders }) => [provider.id, await provider.auth.signedIn(folders).catch(() => false)] as const))
      return Object.fromEntries(answers)
    },
    async accounts(record) {
      const answers = await Promise.all(signInsOf(record, deps.providers())
        .map(async ({ provider, folders }) => {
          const signedIn = await provider.auth.signedIn(folders).catch(() => false)
          return [provider.id, signedIn ? await provider.auth.account(folders).catch(() => null) : null] as const
        }))
      return Object.fromEntries(answers)
    },
    qwenEndpoint(record) {
      if (!record.harnesses.qwen) return null
      const { baseUrl, model } = readQwenSettings(loginOfRecord(record))
      return qwenEndpointSet({ baseUrl, model }) ? { baseUrl, model } : null
    },
  }
  return { brains, live, loginAgents: recordLogins({ records: diskAgentRecords, brains, live }), subscriptionAgents: recordSubscriptionAgents({ records: diskAgentRecords, brains, live }) }
}

/** The login an agent's sessions run on: its v2 record's, else the home login. */
const loginOfRecord = (record: AgentRecord) => loginById(record.version === 2 ? record.login : 'home')

/**
 * Where an agent's sign-in is per CLI it runs with: the login it runs on, with the folder set of its record
 * (domain/agent-runtime.ts foldersOf) that has a folder for that CLI in place of the login's.
 */
const signInsOf = (record: AgentRecord, providers: AgentProvider[]) => {
  const login = loginOfRecord(record)
  return providers.flatMap((provider) => {
    const set = foldersOf(record).find((folders) => folders.configDirs[provider.id])
    return set ? [{ provider, folders: { ...login, configDirs: { ...login.configDirs, ...set.configDirs } } }] : []
  })
}

export function hostAgents(deps: HostAgentsDeps, ports: HostAgentPorts, logins: Pick<Logins, 'catalog' | 'assignAgent'>): Agents {
  const spaces: AgentSpaces = {
    get(spaceId) {
      const space = deps.spaces().get(spaceId)
      return space && { id: space.id, name: space.name, agent: space.agent, ledgerKey: space.ledgerKey, loginId: space.login.id }
    },
    running(spaceId) {
      const space = deps.spaces().get(spaceId)
      return !!space && deps.ledger.list(undefined, space.ledgerKey).some((s) => deps.isRunning(s.sessionId))
    },
    accountHomes(spaceId, agentId) {
      const space = deps.spaces().get(spaceId)
      const current = space && ownRuntimeOf(space)
      if (!space?.use || !current) return null
      const use = space.use
      const runtime = agentSignInTarget(agentId).runtime
      if (!deps.agents.expectsRuntime(agentId) || !runtime) throw new Error('The destination agent needs its own runtime.')
      const configDirs = { ...runtime.configDirs }
      for (const provider of PROVIDER_IDS) {
        const id = use[provider]
        if (!id || subscriptionStore.get(id)?.kind !== 'signin') continue
        const target = agentSignInTarget(agentId, { provider, id, create: true }).runtime
        const folder = target?.configDirs[provider]
        if (!folder) throw new Error(`The destination agent has no account folder for ${provider}.`)
        configDirs[provider] = folder
      }
      return { from: { configDirs: current.configDirs, loginId: null }, to: { configDirs, loginId: null } }
    },
    async bind(spaceId, agentId) {
      const space = deps.spaces().get(spaceId)
      if (!space) throw new Error('no such space')
      await deps.spaces().bindAgent(space, agentId, deps.agents.expectsRuntime(agentId), await deps.plugins(spaceId))
    },
  }
  const sessions: SpaceSessionsDeps = {
    sessions: (ledgerKey) => deps.ledger.list(undefined, ledgerKey).map((s) => ({ sessionId: s.sessionId, provider: s.provider, providerSessionId: s.providerSessionId, loginId: s.loginId ?? null })),
    setLogin: (sessionId, loginId) => deps.ledger.setLoginId(sessionId, loginId),
    transcripts: diskTranscripts,
  }
  return createAgents({
    records: diskAgentRecords,
    subscriptions: subscriptionStore,
    brains: ports.brains,
    live: ports.live,
    spaces,
    sessions,
    logins,
    loginFolders: (id) => loginById(id),
    slugify: (require(CORE_INDEX) as { slugifyIdentityName: (name: string) => string }).slugifyIdentityName,
    cockpitWide: cockpitWideChoices,
  })
}

/**
 * Each agent CLI's files in the own runtime of a space (Codex's config.toml and hooks, Qwen Code's settings.json), as a
 * login's folder gets them at boot: for every space at boot, a space added, and a space opened on another runtime.
 */
export function prepareSpaceRuntime(space: BrainSpace, providers: AgentProvider[], log: (line: string) => void): void {
  const own = ownRuntimeOf(space)
  if (!own) return
  for (const provider of providers) {
    try { provider.prepareRuntime?.(own) } catch (err) { log(`space ${space.name}: ${provider.label} files of ${own.id} not written — ${(err as Error).message}`) }
  }
}
