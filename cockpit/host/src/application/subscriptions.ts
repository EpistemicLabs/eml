import type { ProviderId } from '../domain/agent-provider.js'
import type { LoginAccount } from '../domain/login.js'
import {
  OWN, agentsUsing, claudePlanLabel, endpointHost, subscriptionRemovalProblem, validApi, validClaudeToken,
  type AgentUse, type Subscription, type SubscriptionKind, type SubscriptionSecret,
} from '../domain/subscription.js'

/**
 * Settings › Subscriptions & APIs (domain/subscription.ts): the Claude Code subscriptions and the Qwen Code APIs the
 * agents run on, each with the agents on it, and the sign-ins agents keep in their own folders (Claude Code's own,
 * Codex's always). A subscription is added once and removed only when no agent runs on it. The token and the key stay
 * in the store; nothing here hands them out.
 */

/** The subscriptions as the home keeps them (infrastructure/subscription-store.ts). */
export interface SubscriptionStore {
  list(): Subscription[]
  get(id: string): Subscription | undefined
  /** The token or key of a subscription; null when there is no such subscription. */
  secretOf(id: string): SubscriptionSecret | null
  add(entry: Omit<Subscription, 'id' | 'since'>, secret: SubscriptionSecret): Subscription
  remove(id: string): boolean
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
  accounts(agentId: string): Promise<Partial<Record<ProviderId, LoginAccount | null>>>
}

/** Who a Claude Code token belongs to, as Anthropic says (best effort); null when it can't say. */
export type TokenProfile = (token: string) => Promise<LoginAccount | null>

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
  label: string | null
  who: string | null
  agents: Array<{ id: string; name: string }>
  removable: boolean
  removalProblem: string | null
  endpoint?: { baseUrl: string; model: string }
}

export interface Subscriptions {
  list(): Promise<SubscriptionView[]>
  /** A Claude Code subscription from a token of `claude setup-token`; `hint`: who it is when Anthropic does not say (an agent's own sign-in it is made from). */
  addClaudeToken(raw: unknown, hint?: LoginAccount | null): Promise<SubscriptionView>
  addApi(raw: { baseUrl?: unknown; model?: unknown; apiKey?: unknown }): Promise<SubscriptionView>
  remove(id: string): Promise<void>
}

export interface SubscriptionsDeps {
  store: SubscriptionStore
  agents: SubscriptionAgents
  profile: TokenProfile
}

/** The plan as Codex reports it ("go", "plus") in the user's words ("ChatGPT Go"). */
export function codexPlanLabel(plan: string | null | undefined): string | null {
  if (!plan) return null
  const bare = plan.toLowerCase().replace(/^chatgpt[_\s-]*/, '').replace(/[_-]+/g, ' ').trim()
  if (!bare) return 'ChatGPT'
  return `ChatGPT ${bare.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')}`
}

export function createSubscriptions(deps: SubscriptionsDeps): Subscriptions {
  const view = (s: Subscription, agents: SubscriptionAgentView[]): SubscriptionView => {
    const on = agentsUsing(s.id, agents)
    const problem = subscriptionRemovalProblem(on.map((a) => a.name))
    return {
      id: s.id, cli: s.cli, kind: s.kind, label: s.label, who: s.who,
      agents: on.map((a) => ({ id: a.id, name: a.name })),
      removable: problem === null,
      removalProblem: problem,
      ...(s.endpoint ? { endpoint: s.endpoint } : {}),
    }
  }

  /** The sign-ins in the agents' own folders: Claude Code's of each agent on it, Codex's by account. */
  const ownViews = async (agents: SubscriptionAgentView[]): Promise<SubscriptionView[]> => {
    const onOwn = agents.filter((a) => a.use !== null && (a.use.claude === OWN || a.use.codex === OWN))
    const accounts = await Promise.all(onOwn.map(async (a) => ({ agent: a, accounts: await deps.agents.accounts(a.id).catch((): Partial<Record<ProviderId, LoginAccount | null>> => ({})) })))
    const own = (cli: ProviderId, key: string, label: string | null, who: string | null, on: SubscriptionAgentView[]): SubscriptionView => ({
      id: `own:${cli}:${key}`, cli, kind: 'own', label, who,
      agents: on.map((a) => ({ id: a.id, name: a.name })),
      removable: false,
      removalProblem: 'An agent\'s own sign-in stays with it.',
    })
    const claude = accounts.flatMap(({ agent, accounts: a }) => {
      const account = agent.use?.claude === OWN ? a.claude : null
      return account ? [own('claude', agent.id, claudePlanLabel(account.plan), account.email, [agent])] : []
    })
    const byAccount = new Map<string, { account: LoginAccount; agents: SubscriptionAgentView[] }>()
    for (const { agent, accounts: a } of accounts) {
      const account = agent.use?.codex === OWN ? a.codex : null
      if (!account) continue
      const key = account.email?.toLowerCase() ?? agent.id
      const entry = byAccount.get(key) ?? { account, agents: [] }
      entry.agents.push(agent)
      byAccount.set(key, entry)
    }
    const codex = [...byAccount.entries()].map(([key, e]) => own('codex', key, codexPlanLabel(e.account.plan), e.account.email, e.agents))
    return [...claude, ...codex]
  }

  const viewOf = async (s: Subscription): Promise<SubscriptionView> => view(s, await deps.agents.list())

  return {
    async list() {
      const agents = await deps.agents.list()
      const stored = deps.store.list().map((s) => view(s, agents))
      const own = await ownViews(agents)
      const order: ProviderId[] = ['claude', 'codex', 'qwen']
      return [...stored, ...own].sort((a, b) => order.indexOf(a.cli) - order.indexOf(b.cli))
    },

    async addClaudeToken(raw, hint) {
      const valid = validClaudeToken(raw)
      if ('error' in valid) throw new SubscriptionError('INVALID_INPUT', valid.error)
      const profile = await deps.profile(valid.token).catch(() => null)
      const who = profile?.email ?? hint?.email ?? null
      const label = claudePlanLabel(profile?.plan ?? hint?.plan ?? null)
      return viewOf(deps.store.add({ cli: 'claude', kind: 'token', label, who }, { token: valid.token }))
    },

    async addApi(raw) {
      const valid = validApi(raw)
      if ('error' in valid) throw new SubscriptionError('INVALID_INPUT', valid.error)
      const made = deps.store.add(
        { cli: 'qwen', kind: 'api', label: valid.model, who: endpointHost(valid.baseUrl), endpoint: { baseUrl: valid.baseUrl, model: valid.model } },
        valid.apiKey ? { apiKey: valid.apiKey } : {},
      )
      return viewOf(made)
    },

    async remove(id) {
      const s = deps.store.get(id)
      if (!s) throw new SubscriptionError('NO_SUCH_SUBSCRIPTION', 'There is no such subscription.')
      const problem = subscriptionRemovalProblem(agentsUsing(id, await deps.agents.list()).map((a) => a.name))
      if (problem) throw new SubscriptionError('IN_USE', problem)
      deps.store.remove(id)
    },
  }
}
