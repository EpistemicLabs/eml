import type { ProviderId } from '../domain/agent-provider.js'
import type { SignedInAccount } from '../domain/subscription.js'
import {
  SERVICE_NAMES, OWN, accountName, agentsUsing, endpointHost, planLabel, nameOf, subscriptionRemovalProblem, validApi, validClaudeApi, validClaudeToken, validCodexApi, validSubscriptionName,
  type AgentUse, type Subscription, type SubscriptionEndpoint, type SubscriptionKind, type SubscriptionSecret,
} from '../domain/subscription.js'

/**
 * Settings › Subscriptions & APIs (domain/subscription.ts): the Claude Code subscriptions and the Qwen Code APIs the
 * agents run on, each with the agents on it, and the sign-ins agents keep in their own folders (Claude Code's own,
 * Codex's always). A subscription is added once and removed only when no space selects it and no agent runs on it. The token and the key stay
 * in the store; nothing here hands them out.
 */

/** The subscriptions as the home keeps them (infrastructure/subscription-store.ts). */
export interface SubscriptionStore {
  list(): Subscription[]
  get(id: string): Subscription | undefined
  /** The token or key of a subscription; null when there is no such subscription. */
  secretOf(id: string): SubscriptionSecret | null
  add(entry: Omit<Subscription, 'id' | 'since'>, secret: SubscriptionSecret): Subscription
  rename(id: string, name: string): boolean
  /** Its name with the plan and who it was signed in as (a browser sign-in once signed in); false for no such one. */
  describe(id: string, described: Pick<Subscription, 'name' | 'label' | 'who'>): boolean
  remove(id: string): boolean
  /** Whether a subscription was carried over from this login's settings once (it may have been removed since). */
  wasCarried(cli: ProviderId, login: string): boolean
}

/** An agent as the subscriptions see it. */
export interface SubscriptionAgentView {
  id: string
  name: string
  /** What its v2 record names per CLI; null without one. */
  use: AgentUse | null
  start: ProviderId | null
}

export interface SubscriptionAgents {
  list(): Promise<SubscriptionAgentView[]>
  /** Per agent CLI, the sign-in in the agent's own folder; null where none is. */
  accounts(agentId: string): Promise<Partial<Record<ProviderId, SignedInAccount | null>>>
}

/** The tokens sign-ins hold until the page names them (infrastructure/providers/claude/setup-token.ts). */
export interface HeldTokens {
  heldToken(attemptId: string): string | null
  dropToken(attemptId: string): void
}

/** Who a Claude Code token belongs to, as Anthropic says (best effort); null when it can't say. */
export type TokenProfile = (token: string) => Promise<SignedInAccount | null>

export type SubscriptionErrorCode = 'INVALID_INPUT' | 'NO_SUCH_SUBSCRIPTION' | 'IN_USE'

export class SubscriptionError extends Error {
  constructor(readonly code: SubscriptionErrorCode, message: string) {
    super(message)
  }
}

/** A subscription as the page sees it: never its token or key. */
export interface SubscriptionView {
  id: string
  cli: ProviderId
  kind: SubscriptionKind
  /** What the pickers show: the name the user gave, or for an agent's own sign-in its plan and who. */
  name: string
  label: string | null
  who: string | null
  agents: Array<{ id: string; name: string }>
  /** The spaces that run on it, by name. */
  spaces: string[]
  removable: boolean
  removalProblem: string | null
  endpoint?: SubscriptionEndpoint
}

export interface Subscriptions {
  list(): Promise<SubscriptionView[]>
  /** A Claude Code subscription from a token of `claude setup-token`, named `name`; without one, by its plan and email when Claude Code says them. */
  addClaudeToken(raw: unknown, name?: unknown): Promise<SubscriptionView>
  /**
   * A Claude Code subscription from the token a sign-in holds, named `name`. The sign-in lets go of the token only once
   * the subscription is made: a refused name or a failed write keeps it for the next try.
   */
  addFromSignIn(signIns: HeldTokens, attemptId: unknown, name: unknown): Promise<SubscriptionView>
  /** The name suggested for a token: its plan and email as Claude Code says them; null when it says neither. */
  nameFor(token: string): Promise<string | null>
  /**
   * A Claude Code API (the Anthropic API or Microsoft Foundry), named `name`; without one, by its service and host.
   * Its key bills per token: it is never a subscription's token.
   */
  addClaudeApi(raw: { service?: unknown; baseUrl?: unknown; model?: unknown; apiKey?: unknown; name?: unknown }): Promise<SubscriptionView>
  /** A Codex API (Azure OpenAI or the OpenAI API), named `name`; without one, by its service, model and host. */
  addCodexApi(raw: { service?: unknown; baseUrl?: unknown; model?: unknown; apiKey?: unknown; name?: unknown }): Promise<SubscriptionView>
  /** A Qwen Code API, named `name`; without one, by its model and host. */
  addApi(raw: { baseUrl?: unknown; model?: unknown; apiKey?: unknown; name?: unknown }): Promise<SubscriptionView>
  addBrowserSignIn(cli: unknown, name: unknown): Promise<SubscriptionView>
  /**
   * A browser sign-in named from the account its CLI reports once an agent signed in for it (domain accountName): its
   * plan and email, else "<CLI> subscription". Only the first run's subscription is named so
   * (application/first-run-sign-in.ts); one added in Settings keeps the name the user gave.
   */
  nameFromAccount(id: string, account: SignedInAccount | null): Promise<SubscriptionView>
  rename(id: string, name: unknown): Promise<SubscriptionView>
  remove(id: string): Promise<void>
}

export interface SubscriptionsDeps {
  store: SubscriptionStore
  agents: SubscriptionAgents
  profile: TokenProfile
  spacesUsing?: (id: string) => string[]
}

/** Whether a name was given at all (a blank one is given, and refused). */
const isGiven = (name: unknown): boolean => name !== undefined && name !== null

/** Names as a sentence says them: "Main", "Main and test 2", "Main, test 2 and Research". */
const namesInWords = (names: string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('')

export function createSubscriptions(deps: SubscriptionsDeps): Subscriptions {
  const removalProblem = (s: Pick<Subscription, 'id' | 'name'>, agents: SubscriptionAgentView[]): string | null => {
    const id = s.id
    const spaces = deps.spacesUsing?.(id) ?? []
    return spaces.length
      ? `${namesInWords(spaces)} still ${spaces.length === 1 ? 'runs' : 'run'} on ${s.name}. Switch ${spaces.length === 1 ? 'it' : 'them'} to another subscription first.`
      : subscriptionRemovalProblem(agentsUsing(id, agents).map((agent) => agent.name))
  }
  const view = (s: Subscription, agents: SubscriptionAgentView[]): SubscriptionView => {
    const on = agentsUsing(s.id, agents)
    const problem = removalProblem(s, agents)
    return {
      id: s.id, cli: s.cli, kind: s.kind, name: s.name, label: s.label, who: s.who,
      agents: on.map((a) => ({ id: a.id, name: a.name })),
      spaces: deps.spacesUsing?.(s.id) ?? [],
      removable: problem === null,
      removalProblem: problem,
      ...(s.endpoint ? { endpoint: s.endpoint } : {}),
    }
  }

  /** The sign-ins in the agents' own folders: Claude Code's of each agent on it, Codex's by account. */
  const ownViews = async (agents: SubscriptionAgentView[]): Promise<SubscriptionView[]> => {
    const onOwn = agents.filter((a) => a.use !== null && (a.use.claude === OWN || a.use.codex === OWN))
    const accounts = await Promise.all(onOwn.map(async (a) => ({ agent: a, accounts: await deps.agents.accounts(a.id).catch((): Partial<Record<ProviderId, SignedInAccount | null>> => ({})) })))
    const own = (cli: ProviderId, key: string, name: string, label: string | null, who: string | null, on: SubscriptionAgentView[]): SubscriptionView => ({
      id: `own:${cli}:${key}`, cli, kind: 'own', name, label, who,
      agents: on.map((a) => ({ id: a.id, name: a.name })),
      spaces: [],
      removable: false,
      removalProblem: 'An agent\'s own sign-in stays with it.',
    })
    const claude = accounts.flatMap(({ agent, accounts: a }) => {
      const account = agent.use?.claude === OWN ? a.claude : null
      if (!account) return []
      const label = planLabel('claude', account.plan)
      const name = [nameOf(label, account.email), `${agent.name}'s own sign-in`].filter(Boolean).join(' · ')
      return [own('claude', agent.id, name, label, account.email, [agent])]
    })
    const byAccount = new Map<string, { account: SignedInAccount; agents: SubscriptionAgentView[] }>()
    for (const { agent, accounts: a } of accounts) {
      const account = agent.use?.codex === OWN ? a.codex : null
      if (!account) continue
      const key = account.email?.toLowerCase() ?? agent.id
      const entry = byAccount.get(key) ?? { account, agents: [] }
      entry.agents.push(agent)
      byAccount.set(key, entry)
    }
    const codex = [...byAccount.entries()].map(([key, e]) => {
      const label = planLabel('codex', e.account.plan)
      return own('codex', key, nameOf(label, e.account.email) ?? `Signed in for ${e.agents.map((a) => a.name).join(', ')}`, label, e.account.email, e.agents)
    })
    return [...claude, ...codex]
  }

  const viewOf = async (s: Subscription): Promise<SubscriptionView> => view(s, await deps.agents.list())

  const subscriptions: Subscriptions = {
    async list() {
      const agents = await deps.agents.list()
      const stored = deps.store.list().map((s) => view(s, agents))
      const own = await ownViews(agents)
      const order: ProviderId[] = ['claude', 'codex', 'qwen']
      return [...stored, ...own].sort((a, b) => order.indexOf(a.cli) - order.indexOf(b.cli))
    },

    async addClaudeToken(raw, name) {
      const valid = validClaudeToken(raw)
      if ('error' in valid) throw new SubscriptionError('INVALID_INPUT', valid.error)
      const profile = await deps.profile(valid.token).catch(() => null)
      const label = planLabel('claude', profile?.plan)
      const who = profile?.email ?? null
      const named = validSubscriptionName(isGiven(name) ? name : nameOf(label, who))
      if ('error' in named) throw new SubscriptionError('INVALID_INPUT', named.error)
      return viewOf(deps.store.add({ cli: 'claude', kind: 'token', name: named.name, label, who }, { token: valid.token }))
    },

    async addFromSignIn(signIns, attemptId, name) {
      const named = validSubscriptionName(name)
      if ('error' in named) throw new SubscriptionError('INVALID_INPUT', named.error)
      const token = typeof attemptId === 'string' ? signIns.heldToken(attemptId) : null
      if (!token || typeof attemptId !== 'string') throw new SubscriptionError('INVALID_INPUT', 'This sign-in is no longer open. Sign in again.')
      const made = await subscriptions.addClaudeToken(token, named.name)
      signIns.dropToken(attemptId)
      return made
    },

    async nameFor(token) {
      const profile = await deps.profile(token).catch(() => null)
      return profile ? nameOf(planLabel('claude', profile.plan), profile.email) : null
    },

    async addClaudeApi(raw) {
      const valid = validClaudeApi(raw)
      if ('error' in valid) throw new SubscriptionError('INVALID_INPUT', valid.error)
      const host = endpointHost(valid.baseUrl)
      const label = [SERVICE_NAMES[valid.service], valid.model].filter(Boolean).join(' · ')
      const named = validSubscriptionName(isGiven(raw.name) ? raw.name : nameOf(label, host))
      if ('error' in named) throw new SubscriptionError('INVALID_INPUT', named.error)
      const made = deps.store.add(
        { cli: 'claude', kind: 'api', name: named.name, label, who: host, endpoint: { baseUrl: valid.baseUrl, model: valid.model, service: valid.service } },
        valid.apiKey ? { apiKey: valid.apiKey } : {},
      )
      return viewOf(made)
    },

    async addCodexApi(raw) {
      const valid = validCodexApi(raw)
      if ('error' in valid) throw new SubscriptionError('INVALID_INPUT', valid.error)
      const host = endpointHost(valid.baseUrl)
      const label = [SERVICE_NAMES[valid.service], valid.model].filter(Boolean).join(' · ')
      const named = validSubscriptionName(isGiven(raw.name) ? raw.name : nameOf(label, host))
      if ('error' in named) throw new SubscriptionError('INVALID_INPUT', named.error)
      const made = deps.store.add(
        { cli: 'codex', kind: 'api', name: named.name, label, who: host, endpoint: { baseUrl: valid.baseUrl, model: valid.model, service: valid.service } },
        { apiKey: valid.apiKey },
      )
      return viewOf(made)
    },

    async addApi(raw) {
      const valid = validApi(raw)
      if ('error' in valid) throw new SubscriptionError('INVALID_INPUT', valid.error)
      const host = endpointHost(valid.baseUrl)
      const named = validSubscriptionName(isGiven(raw.name) ? raw.name : nameOf(valid.model, host))
      if ('error' in named) throw new SubscriptionError('INVALID_INPUT', named.error)
      const made = deps.store.add(
        { cli: 'qwen', kind: 'api', name: named.name, label: valid.model, who: host, endpoint: { baseUrl: valid.baseUrl, model: valid.model } },
        valid.apiKey ? { apiKey: valid.apiKey } : {},
      )
      return viewOf(made)
    },

    async addBrowserSignIn(cli, name) {
      if (cli !== 'claude' && cli !== 'codex') throw new SubscriptionError('INVALID_INPUT', 'Browser sign-in is available for Claude Code and Codex.')
      const named = validSubscriptionName(name)
      if ('error' in named) throw new SubscriptionError('INVALID_INPUT', named.error)
      return viewOf(deps.store.add({ cli, kind: 'signin', name: named.name, label: null, who: null }, {}))
    },

    async nameFromAccount(id, account) {
      const s = deps.store.get(id)
      if (s?.kind !== 'signin') throw new SubscriptionError('NO_SUCH_SUBSCRIPTION', 'There is no such browser subscription.')
      deps.store.describe(id, accountName(s.cli, account))
      const named = deps.store.get(id)
      if (!named) throw new SubscriptionError('NO_SUCH_SUBSCRIPTION', 'There is no such browser subscription.')
      return viewOf(named)
    },

    async rename(id, name) {
      if (!deps.store.get(id)) throw new SubscriptionError('NO_SUCH_SUBSCRIPTION', 'There is no such subscription.')
      const named = validSubscriptionName(name)
      if ('error' in named) throw new SubscriptionError('INVALID_INPUT', named.error)
      deps.store.rename(id, named.name)
      const renamed = deps.store.get(id)
      if (!renamed) throw new SubscriptionError('NO_SUCH_SUBSCRIPTION', 'There is no such subscription.')
      return viewOf(renamed)
    },

    async remove(id) {
      const s = deps.store.get(id)
      if (!s) throw new SubscriptionError('NO_SUCH_SUBSCRIPTION', 'There is no such subscription.')
      const problem = removalProblem(s, await deps.agents.list())
      if (problem) throw new SubscriptionError('IN_USE', problem)
      deps.store.remove(id)
    },
  }
  return subscriptions
}
