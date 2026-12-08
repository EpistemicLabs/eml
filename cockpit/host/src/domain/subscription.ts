import type { ProviderId } from './agent-provider.js'

/**
 * What an agent's sessions run on, per agent CLI (Settings › Subscriptions & APIs): one subscription signed in once
 * serves any number of agents.
 *
 *   token  a Claude Code subscription signed in once (a long-lived token from `claude setup-token`), injected as
 *          CLAUDE_CODE_OAUTH_TOKEN into the sessions of every agent that picks it; any number of agents share it.
 *   api    an OpenAI-compatible endpoint with its model and key (Qwen Code), shared the same way.
 *   own    the sign-in in an agent's own config folder; Codex's always, since a ChatGPT sign-in can't be shared
 *          between folders (its refresh tokens are single-use). Not kept in the store: an agent's record names 'own'.
 *
 * The store keeps the token and the key; neither ever reaches the page. An agent's record names, per CLI, a
 * subscription's id, 'own', or null (that CLI can't run it).
 *
 * Domain layer: types and rules, no I/O.
 */

export type SubscriptionKind = 'token' | 'api' | 'signin' | 'own'

/** The kinds each agent CLI runs on: the shareable ones, and 'own' where it can run on its agent's own folder sign-in. */
export const KINDS: Record<ProviderId, ReadonlyArray<SubscriptionKind>> = {
  claude: ['token', 'own'],
  codex: ['own'],
  qwen: ['api'],
}

/** Whether a CLI takes a shareable subscription (token or API). */
export const takesShared = (cli: ProviderId): boolean => KINDS[cli].some((kind) => kind !== 'own')

/** A subscription as the store keeps it, without its secret. */
export interface Subscription {
  id: string
  cli: ProviderId
  kind: Exclude<SubscriptionKind, 'own'>
  /** What the user calls it (given when it is added, renamable): what the agent pickers show. */
  name: string
  /** The plan as the user knows it ("Claude Max"); for an API, its model. Null when nothing says. */
  label: string | null
  /** The account's email; for an API, the endpoint's host. Null when nothing says. */
  who: string | null
  /** An API's endpoint (not secret). */
  endpoint?: { baseUrl: string; model: string }
  /** The login whose sign-in or endpoint it was carried over from, once (the move from logins to subscriptions). */
  fromLogin?: string
  /** When it was added (ISO). */
  since: string
}

/** The secret of a subscription: the token, or the API's key (absent: an API without one). */
export interface SubscriptionSecret {
  token?: string
  apiKey?: string
}

/** What an agent's record names per CLI: a subscription's id, 'own' (its folder's sign-in), or null (none). */
export type AgentUse = Record<ProviderId, string | null>

export const OWN = 'own'

/** Ids the cockpit makes for subscriptions. */
export const SUBSCRIPTION_ID = /^sub-[a-z0-9]{6,32}$/

/** Whether a value can stand in a record's `use` for a CLI. */
export function isUseValue(cli: ProviderId, value: unknown): value is string | null {
  if (value === null) return true
  if (value === OWN) return KINDS[cli].includes('own')
  return typeof value === 'string' && takesShared(cli) && SUBSCRIPTION_ID.test(value)
}

const PRODUCTS: Partial<Record<ProviderId, string>> = { claude: 'Claude', codex: 'ChatGPT' }

/**
 * A plan as a CLI reports it (Claude Code "max", "claude_max"; Codex "go", "chatgpt_plus") in the user's words
 * ("Claude Max", "ChatGPT Plus"); null when it reports none.
 */
export function planLabel(cli: ProviderId, plan: string | null | undefined): string | null {
  if (!plan) return null
  const product = PRODUCTS[cli] ?? ''
  const bare = plan.toLowerCase().replace(new RegExp(`^${product.toLowerCase()}[_\\s-]*`), '').replace(/[_-]+/g, ' ').trim()
  const words = bare ? bare.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : ''
  return [product, words].filter(Boolean).join(' ') || null
}

// setup-tokens are OAuth tokens (sk-ant-oat…). An API key (sk-ant-api…) would bill the API instead of the
// subscription, so it is refused explicitly.
const OAUTH_PREFIX = 'sk-ant-oat'
const API_KEY_PREFIX = 'sk-ant-api'
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,512}$/

const NAME_MAX = 80
const NAME_NEEDED = 'Give it a name, such as its plan and email.'

/** A name the user gives a subscription, trimmed; an error in the user's words when it can't be one. */
export function validSubscriptionName(raw: unknown): { name: string } | { error: string } {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) return { error: NAME_NEEDED }
  if (name.length > NAME_MAX) return { error: `A name has at most ${NAME_MAX} characters.` }
  // One line: no control characters.
  if ([...name].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return { error: 'A name is one line of text.' }
  return { name }
}

/** The name suggested for what a CLI reports ("Claude Max · a@example.com", "qwen3 · host"); null when it reports neither. */
export function nameOf(label: string | null, who: string | null): string | null {
  return [label, who].filter(Boolean).join(' · ') || null
}

/** The name of a subscription kept before names, when nothing says more: what it is. */
export const KIND_NAMES: Record<Exclude<SubscriptionKind, 'own'>, string> = { token: 'Claude Code subscription', api: 'Qwen Code API', signin: 'Browser sign-in' }

/** A pasted Claude Code token, cleaned; an error in the user's words when it can't be one. */
export function validClaudeToken(raw: unknown): { token: string } | { error: string } {
  const token = typeof raw === 'string' ? raw.replace(/\s+/g, '') : ''
  if (!token) return { error: 'Paste the token printed by `claude setup-token`.' }
  if (token.startsWith(API_KEY_PREFIX)) return { error: 'This is an API key: it would bill the API, not your subscription. Use the token from `claude setup-token`.' }
  if (!token.startsWith(OAUTH_PREFIX) || !TOKEN_SHAPE.test(token)) return { error: 'That does not look like a token from `claude setup-token` (it starts with sk-ant-oat).' }
  return { token }
}

/** An API's endpoint and key as typed, cleaned; an error in the user's words when they can't be one. */
export function validApi(raw: { baseUrl?: unknown; model?: unknown; apiKey?: unknown }): { baseUrl: string; model: string; apiKey: string | null } | { error: string } {
  const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  if (!baseUrl) return { error: 'An API needs its base URL.' }
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    return { error: 'The base URL must be an http(s) URL.' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { error: 'The base URL must be an http(s) URL.' }
  if (!model) return { error: 'An API needs the model its sessions use.' }
  if (raw.apiKey !== undefined && raw.apiKey !== null && typeof raw.apiKey !== 'string') return { error: 'The API key must be text.' }
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : ''
  if (/\s/.test(apiKey)) return { error: 'The API key has no spaces.' }
  return { baseUrl, model, apiKey: apiKey || null }
}

/** The host of an endpoint, without scheme and path; the URL as given when it is none. */
export function endpointHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host || baseUrl
  } catch {
    return baseUrl
  }
}

/** An agent as the subscriptions see it. */
export interface SubscriptionAgent {
  id: string
  name: string
  /** Null for an agent without a v2 record (it runs on its space's folders). */
  use: AgentUse | null
  start: ProviderId | null
}

/** The agents that run on a subscription. */
export function agentsUsing<A extends Pick<SubscriptionAgent, 'use'>>(id: string, agents: A[]): A[] {
  return agents.filter((a) => a.use !== null && Object.values(a.use).includes(id))
}

/** Why a subscription can't be removed now, or null when it can. */
export function subscriptionRemovalProblem(usedBy: string[]): string | null {
  if (usedBy.length === 0) return null
  return `${usedBy.join(', ')} ${usedBy.length === 1 ? 'runs' : 'run'} on it; pick another subscription for ${usedBy.length === 1 ? 'that agent' : 'those agents'} in Settings › Agents first.`
}

/** Whoever runs on subscriptions, as usualChoices counts them: what it names per CLI, and the CLI it starts with if it has one. */
export interface SubscriptionUser {
  use: AgentUse | null
  start?: ProviderId | null
}

/**
 * What a new agent runs on: per CLI what most users (the agents) run on now, a subscription or their own sign-in (the
 * first added subscription on a tie, the own sign-in after them), else none; it starts with the CLI most users start
 * with (Claude Code on a tie).
 */
export function usualChoices(subscriptions: Pick<Subscription, 'id' | 'cli' | 'since'>[], users: SubscriptionUser[], includeOwn = true): { use: AgentUse; start: ProviderId } {
  const pick = (cli: ProviderId): string | null => {
    // The own sign-in counts like a subscription, after them on a tie (a subscription runs without signing in).
    const ids = [...subscriptions.filter((s) => s.cli === cli).map((s) => s.id), ...(includeOwn && KINDS[cli].includes('own') ? [OWN] : [])]
    const counted = ids
      .map((id, order) => ({ id, order, n: users.filter((u) => u.use?.[cli] === id).length }))
      .sort((a, b) => b.n - a.n || a.order - b.order)
    return counted[0]?.id ?? null
  }
  const starts = new Map<ProviderId, number>()
  for (const u of users) if (u.start) starts.set(u.start, (starts.get(u.start) ?? 0) + 1)
  const order: ProviderId[] = ['claude', 'codex', 'qwen']
  const start = order.reduce((best, cli) => ((starts.get(cli) ?? 0) > (starts.get(best) ?? 0) ? cli : best), 'claude' as ProviderId)
  return { use: { claude: pick('claude'), codex: pick('codex'), qwen: pick('qwen') }, start }
}

/** Why an agent's sessions of a CLI can't start for what its record names; null when they can. */
export function useProblem(cli: ProviderId, label: string, use: AgentUse, known: (id: string) => boolean): string | null {
  const value = use[cli]
  if (value === null) return `it has no ${label} ${KINDS[cli].includes('api') ? 'API' : 'subscription'}; pick one in Settings › Agents`
  if (value !== OWN && !known(value)) return `its ${label} subscription is gone; pick another one in Settings › Agents`
  return null
}
