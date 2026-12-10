import { createRequire } from 'node:module'
import type { AgentBrains } from './agents.js'
import { ownRuntimeOf, type BrainSpace, type BrainSpaces } from './brain-space.js'
import { createAgents, recordSubscriptionAgents, type AgentBrainStore, type Agents, type AgentSpaces, type LiveAgents } from './application/agents.js'
import type { SubscriptionAgents } from './application/subscriptions.js'
import type { SpacePluginFiles } from './application/space-plugins.js'
import type { AgentProvider } from './domain/agent-provider.js'
import { foldersOf, type AgentRecord } from './domain/agent-runtime.js'
import { readBrainInfo } from './brain-info.js'
import { readCockpitConfig } from './config.js'
import { diskAgentRecords } from './infrastructure/agent-records.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { CORE_INDEX } from './paths.js'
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
      // Its spaces run on their subscriptions' folders: nothing is written into folders of its own.
      deps.agents.add({ id: agentId, brainId: brain.brainId, url: deps.brainUrl, token: brain.token, runtime: true })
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
    async bind(spaceId, agentId) {
      const space = deps.spaces().get(spaceId)
      if (!space) throw new Error('no such space')
      await deps.spaces().bindAgent(space, agentId, deps.agents.expectsRuntime(agentId), await deps.plugins(spaceId))
    },
  }
  return createAgents({
    records: diskAgentRecords,
    subscriptions: subscriptionStore,
    brains: ports.brains,
    live: ports.live,
    spaces,
    slugify: (require(CORE_INDEX) as { slugifyIdentityName: (name: string) => string }).slugifyIdentityName,
  })
}

/**
 * Each agent CLI's files in the folders a space's sessions run in, its subscriptions' (Claude Code's first-run state and
 * managed skills, Codex's config.toml and hooks, Qwen Code's settings.json). For every space at boot, a space added,
 * and a space opened on another runtime. An agent's own folders are old folders: nothing is written there.
 */
export function prepareSpaceRuntime(space: BrainSpace, providers: AgentProvider[], log: (line: string) => void): void {
  const own = ownRuntimeOf(space)
  if (!own) return
  for (const provider of providers) {
    if (!own.configDirs[provider.id]) continue
    try { provider.prepareRuntime?.(own) } catch (err) { log(`space ${space.name}: ${provider.label} files of ${own.id} not written — ${(err as Error).message}`) }
  }
}
