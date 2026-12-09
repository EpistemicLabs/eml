import { createRequire } from 'node:module'
import type { AgentBrains } from './agents.js'
import { agentSignInTarget } from './agent-runtime.js'
import { ownRuntimeOf, type BrainSpace, type BrainSpaces } from './brain-space.js'
import { createAgents, recordSubscriptionAgents, type AgentBrainStore, type Agents, type AgentSpaces, type LiveAgents, type SpaceSessionsDeps } from './application/agents.js'
import type { SubscriptionAgents } from './application/subscriptions.js'
import type { SpacePluginFiles } from './application/space-plugins.js'
import { PROVIDER_IDS, type AgentProvider } from './domain/agent-provider.js'
import { foldersOf, type AgentRecord } from './domain/agent-runtime.js'
import { readBrainInfo } from './brain-info.js'
import { readCockpitConfig } from './config.js'
import { diskAgentRecords } from './infrastructure/agent-records.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { diskTranscripts } from './infrastructure/session-transcripts.js'
import { COCKPIT_HOME, CORE_INDEX } from './paths.js'
import { isPresent } from './infrastructure/agent-folders.js'
import { subscriptionFolders } from './infrastructure/subscription-folders.js'
import type { FolderSet } from './domain/folder-set.js'
import type { SpaceUse } from './domain/space-use.js'
import type { Subscription } from './domain/subscription.js'
import { subscriptionFolderOf, subscriptionsDirOf } from './domain/subscription-folders.js'
import * as path from 'node:path'
import { bundledCore, forgetAgent, homeHuman, provisionAgent, type Core } from './provision.js'
import type { SessionLedger } from './session-ledger.js'

/**
 * The agents' use cases (application/agents.ts) on the running cockpit: the records and folders on disk, the brains
 * in control.db and the cockpit config, the agents and spaces open in this process, the session ledger and the
 * agent CLIs' transcript files. Made in two parts: hostAgentPorts first (the subscriptions need them), then hostAgents.
 */

const require = createRequire(import.meta.url)

export interface HostAgentsDeps {
  agents: AgentBrains
  /** Asked on each call: the spaces open after the agents' ports are made. */
  spaces: () => BrainSpaces
  providers: () => AgentProvider[]
  ledger: Pick<SessionLedger, 'list'>
  /** Whether a session runs now (terminal or chat). */
  isRunning: (sessionId: string) => boolean
  /** What a space's session files get from its plugins now. */
  plugins: (spaceId: string) => Promise<SpacePluginFiles | undefined>
  /** The brain server an agent brain lives on. */
  brainUrl: string
  /** The host's log: ids and paths, never a value. */
  log: (line: string) => void
  core?: Core
}

export interface HostAgentPorts {
  brains: AgentBrainStore
  live: LiveAgents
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
      // Each CLI's files in the agent's own folders (Codex's config.toml and hooks, Qwen Code's settings.json), as at boot.
      const { runtime } = agentSignInTarget(agentId)
      if (!runtime) return
      // Its folders are fresh: their chat folders link the shared ones from the start.
      linkChats(runtime, deps.log)
      for (const provider of deps.providers()) provider.prepareRuntime?.(runtime)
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
  }
  return { brains, live, subscriptionAgents: recordSubscriptionAgents({ records: diskAgentRecords, brains, live }) }
}

/**
 * The plugin servers written into the Codex and Qwen Code homes again after every rebind of a space (a switch of its
 * subscriptions, another agent): the home it runs in now holds them at once. A failure is logged.
 */
export function followRebinds(spaces: Pick<BrainSpaces, 'onRebind'>, write: () => Promise<void>, log: (line: string) => void): void {
  spaces.onRebind(() => { void write().catch((err: Error) => log(`plugins: Codex and Qwen config — ${err.message}`)) })
}

/**
 * The folders a space runs in on another agent: the subscription's folder for every CLI it names one for, of any kind
 * (the same as before the move, so no chat moves), else that agent's record folder.
 */
export function destinationFolders(record: FolderSet['configDirs'], use: SpaceUse, store: { get(id: string): Pick<Subscription, 'cli'> | undefined }): FolderSet['configDirs'] {
  const configDirs = { ...record }
  for (const provider of PROVIDER_IDS) {
    const id = use[provider]
    if (id && store.get(id)?.cli === provider) configDirs[provider] = subscriptionFolderOf(COCKPIT_HOME, id, provider)
  }
  return configDirs
}

/** Every folder of a set that is there links its chat folders to the shared ones (subscription-folders.ts ensureChatLinks). */
function linkChats(set: FolderSet, log: (line: string) => void, oldFolders = true): void {
  const subscriptions = subscriptionsDirOf(COCKPIT_HOME) + path.sep
  for (const provider of PROVIDER_IDS) {
    const dir = set.configDirs[provider]
    if (!dir || !isPresent(dir) || (!oldFolders && !dir.startsWith(subscriptions))) continue
    try { subscriptionFolders(COCKPIT_HOME).ensureChatLinks(dir, provider) } catch (err) { log(`${provider} folder ${dir}: chats not linked — ${(err as Error).message}`) }
  }
}

/** Where an agent's sign-in is per CLI it runs with: the folder set of its record that has a folder for that CLI (foldersOf). */
const signInsOf = (record: AgentRecord, providers: AgentProvider[]) =>
  providers.flatMap((provider) => {
    const folders = foldersOf(record).find((set) => set.configDirs[provider.id])
    return folders ? [{ provider, folders }] : []
  })

export function hostAgents(deps: HostAgentsDeps, ports: HostAgentPorts): Agents {
  const spaces: AgentSpaces = {
    get(spaceId) {
      const space = deps.spaces().get(spaceId)
      return space && { id: space.id, name: space.name, agent: space.agent, ledgerKey: space.ledgerKey }
    },
    running(spaceId) {
      const space = deps.spaces().get(spaceId)
      return !!space && deps.ledger.list(undefined, space.ledgerKey).some((s) => deps.isRunning(s.sessionId))
    },
    accountHomes(spaceId, agentId) {
      const space = deps.spaces().get(spaceId)
      const current = space && ownRuntimeOf(space)
      if (!space?.use || !current) return null
      const runtime = agentSignInTarget(agentId).runtime
      if (!deps.agents.expectsRuntime(agentId) || !runtime) throw new Error('The destination agent needs its own runtime.')
      return { from: { configDirs: current.configDirs }, to: { configDirs: destinationFolders(runtime.configDirs, space.use, subscriptionStore) } }
    },
    async bind(spaceId, agentId) {
      const space = deps.spaces().get(spaceId)
      if (!space) throw new Error('no such space')
      await deps.spaces().bindAgent(space, agentId, deps.agents.expectsRuntime(agentId), await deps.plugins(spaceId))
    },
  }
  const sessions: SpaceSessionsDeps = {
    sessions: (ledgerKey) => deps.ledger.list(undefined, ledgerKey).map((s) => ({ sessionId: s.sessionId, provider: s.provider, providerSessionId: s.providerSessionId })),
    transcripts: diskTranscripts,
  }
  return createAgents({
    records: diskAgentRecords,
    subscriptions: subscriptionStore,
    brains: ports.brains,
    live: ports.live,
    spaces,
    sessions,
    slugify: (require(CORE_INDEX) as { slugifyIdentityName: (name: string) => string }).slugifyIdentityName,
  })
}

/**
 * Each agent CLI's files in every folder a space's sessions may run in (Claude Code's first-run state and managed
 * skills, Codex's config.toml and hooks, Qwen Code's settings.json): the folders the space runs on (its subscriptions'),
 * and its agent's record's folders, where a CLI it names nothing for runs. For every space at boot, a space added, and
 * a space opened on another runtime.
 */
export function prepareSpaceRuntime(space: BrainSpace, providers: AgentProvider[], log: (line: string) => void, options: { linkOldFolders: boolean } = { linkOldFolders: false }): void {
  const own = ownRuntimeOf(space)
  if (!own) return
  const sets = [own, ...(own.record ? foldersOf(own.record).map((folders) => ({ ...own, configDirs: folders.configDirs })) : [])]
  // Each of them links its chat folders to the shared ones, so a switch between them keeps the chats: a subscription's
  // always, an agent's own (an old folder) only while a layout run is in force, which shared its chats first.
  for (const set of sets) linkChats(set, log, options.linkOldFolders)
  for (const provider of providers) {
    const prepared = new Set<string>()
    for (const runtime of sets) {
      const dir = runtime.configDirs[provider.id]
      if (!dir || prepared.has(dir)) continue
      prepared.add(dir)
      try { provider.prepareRuntime?.(runtime) } catch (err) { log(`space ${space.name}: ${provider.label} files of ${own.id} not written — ${(err as Error).message}`) }
    }
  }
}
