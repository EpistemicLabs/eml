import type { ProviderId } from './agent-provider.js'

/**
 * What an agent's sessions run on, per agent CLI (Settings › Subscriptions & APIs): one subscription signed in once
 * serves any number of agents.
 *
 *   token  a Claude Code subscription signed in once (a long-lived token from `claude setup-token`), injected as
 *          CLAUDE_CODE_OAUTH_TOKEN into the sessions of every agent that picks it; any number of agents share it.
 *   api    an endpoint with its key, billed per token, shared the same way: Qwen Code's OpenAI-compatible endpoint
 *          with its model; Claude Code's Anthropic API or Microsoft Foundry (Azure) endpoint (`service`), its model
 *          optional (Claude Code's default otherwise); Codex's Azure OpenAI or OpenAI API endpoint (`service`).
 *   own    the sign-in in an agent's own config folder; for Codex the only sign-in, since a ChatGPT sign-in can't be
 *          shared between folders (its refresh tokens are single-use). Not kept in the store: an agent's record names 'own'.
 *
 * The store keeps the token and the key; neither ever reaches the page. An agent's record names, per CLI, a
 * subscription's id, 'own', or null (that CLI can't run it).
 *
 * Domain layer: types and rules, no I/O.
 */

export type SubscriptionKind = 'token' | 'api' | 'signin' | 'own'

/**
 * The kinds each agent CLI runs on: the shareable ones (a token, an API), and 'own' where it can run on its agent's own
 * folder sign-in. A Codex sign-in is per agent; only its APIs are shared.
 */
export const KINDS: Record<ProviderId, ReadonlyArray<SubscriptionKind>> = {
  claude: ['token', 'api', 'own'],
  codex: ['api', 'own'],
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
  endpoint?: SubscriptionEndpoint
  /** The login whose sign-in or endpoint it was carried over from, once (the move from logins to subscriptions). */
  fromLogin?: string
  /** When it was added (ISO). */
  since: string
}

/**
 * Where a Claude Code API runs: the Anthropic API (its key as ANTHROPIC_API_KEY), or Microsoft Foundry on Azure
 * (CLAUDE_CODE_USE_FOUNDRY, its key or else the Azure sign-in of `az login`).
 */
export type ClaudeService = 'anthropic' | 'foundry'
export const CLAUDE_SERVICES: readonly ClaudeService[] = ['anthropic', 'foundry']

/** Where a Codex API runs: Azure OpenAI (the model is the deployment's name) or the OpenAI API. */
export type CodexService = 'azure' | 'openai'
export const CODEX_SERVICES: readonly CodexService[] = ['azure', 'openai']

export type ApiService = ClaudeService | CodexService

/**
 * An API's endpoint: its base URL and model ('' for Claude Code and the OpenAI API: the CLI's default model), and
 * for Claude Code and Codex its service.
 */
export interface SubscriptionEndpoint {
  baseUrl: string
  model: string
  service?: ApiService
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

const CLI_NAMES: Record<ProviderId, string> = { claude: 'Claude Code', codex: 'Codex', qwen: 'Qwen Code' }

/**
 * What a browser sign-in is called once its CLI reports the account in its folder: the plan and email ("Claude Max ·
 * you@example.com"), else "<CLI> subscription" when the CLI reports neither.
 */
/** Who a browser sign-in in a folder belongs to, for the account line; each part null when the CLI does not say. */
export interface SignedInAccount {
  email: string | null
  /** The plan or account kind as the CLI names it ("max", "team", "chatgpt plus"); for an endpoint, its host. */
  plan: string | null
}

export function accountName(cli: ProviderId, account: { email: string | null; plan: string | null } | null): Pick<Subscription, 'name' | 'label' | 'who'> {
  const label = planLabel(cli, account?.plan)
  const who = account?.email ?? null
  return { name: nameOf(label, who) ?? `${CLI_NAMES[cli]} subscription`, label, who }
}

/**
 * Whether Claude in Chrome (and the claude.ai connectors) can work for a session on this kind: only on a browser
 * sign-in, or a folder's own one. A setup-token or an API has no claude.ai sign-in behind it.
 */
export function chromeWorksOn(kind: SubscriptionKind): boolean {
  return kind === 'signin' || kind === 'own'
}

/** The name of a subscription kept before names, when nothing says more: what it is. */
export const KIND_NAMES: Record<Exclude<SubscriptionKind, 'own'>, string> = { token: 'Claude Code subscription', api: 'Qwen Code API', signin: 'Browser sign-in' }

/** What an API is called by its service. */
export const SERVICE_NAMES: Record<ApiService, string> = { anthropic: 'Anthropic API', foundry: 'Microsoft Foundry', azure: 'Azure OpenAI', openai: 'OpenAI API' }

/** A pasted Claude Code token, cleaned; an error in the user's words when it can't be one. */
export function validClaudeToken(raw: unknown): { token: string } | { error: string } {
  const token = typeof raw === 'string' ? raw.replace(/\s+/g, '') : ''
  if (!token) return { error: 'Paste the token printed by `claude setup-token`.' }
  if (token.startsWith(API_KEY_PREFIX)) return { error: 'This is an API key: it bills the API, not your subscription. Add it as an API key instead, or use the token from `claude setup-token`.' }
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

export const ANTHROPIC_API_URL = 'https://api.anthropic.com'
// An Azure resource name: letters, digits and hyphens (Foundry builds https://<resource>.services.ai.azure.com/anthropic).
const AZURE_RESOURCE = /^[a-z0-9][a-z0-9-]{0,62}$/i

// The hosts of Azure's own endpoints: Azure OpenAI, Azure AI Services, Microsoft Foundry.
const AZURE_HOST = /\.(openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)$/i
// An Azure deployment's URL as the portal shows it ("Target URI"): …/openai/deployments/<name>/chat/completions?api-version=…
const AZURE_DEPLOYMENT_PATH = /\/openai\/deployments\/([^/]+)/i

/**
 * The endpoint an Azure resource name or URL stands for, with the path the CLI's API takes there (`apiPath`); null
 * when it is neither. On an Azure host only the host counts: the portal's Target URI of a deployment (its path and
 * api-version) is taken for its resource. Any other https URL (a private endpoint, a gateway) is used as given,
 * without a query.
 */
function azureEndpoint(raw: string, resourceHost: string, apiPath: string): string | null {
  if (AZURE_RESOURCE.test(raw)) return `https://${raw.toLowerCase()}.${resourceHost}${apiPath}`
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') return null
    if (AZURE_HOST.test(url.hostname)) return `${url.origin}${apiPath}`
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
  } catch {
    return null
  }
}

/** The deployment an Azure URL names in its path (the portal's Target URI); null when it names none. */
export function azureDeploymentOf(raw: string): string | null {
  try {
    const name = AZURE_DEPLOYMENT_PATH.exec(new URL(raw).pathname)?.[1]
    return name ? decodeURIComponent(name) : null
  } catch {
    return null
  }
}

/** The Foundry endpoint a resource name or URL stands for; null when it is neither. */
export function foundryBaseUrl(raw: string): string | null {
  return azureEndpoint(raw, 'services.ai.azure.com', '/anthropic')
}

/**
 * A Claude Code API as typed, cleaned; an error in the user's words when it can't be one. The Anthropic API needs its
 * key and takes another base URL only for a gateway; Microsoft Foundry needs its resource name or
 * endpoint URL, and without a key signs in with Azure (`az login`). The model is optional.
 */
export function validClaudeApi(raw: { service?: unknown; baseUrl?: unknown; model?: unknown; apiKey?: unknown }):
  { service: ClaudeService; baseUrl: string; model: string; apiKey: string | null } | { error: string } {
  const service = raw.service as ClaudeService
  if (!CLAUDE_SERVICES.includes(service)) return { error: 'Pick where the API runs: the Anthropic API or Microsoft Foundry.' }
  for (const [field, value] of [['base URL', raw.baseUrl], ['model', raw.model], ['API key', raw.apiKey]] as const) {
    if (value !== undefined && value !== null && typeof value !== 'string') return { error: `The ${field} must be text.` }
  }
  const typed = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : ''
  if (/\s/.test(apiKey)) return { error: 'The API key has no spaces.' }
  if (/\s/.test(model)) return { error: 'The model has no spaces.' }
  if (apiKey.startsWith(OAUTH_PREFIX)) return { error: 'This is a subscription token from `claude setup-token`, not an API key. Add it as a subscription instead.' }
  if (service === 'foundry') {
    if (!typed) return { error: 'Microsoft Foundry needs its resource name or endpoint URL.' }
    const baseUrl = foundryBaseUrl(typed)
    if (!baseUrl) return { error: 'Give the Foundry resource name (my-resource) or its https endpoint URL.' }
    return { service, baseUrl, model, apiKey: apiKey || null }
  }
  // No check of its shape beyond that: keys come in more than one form (a gateway's own), and a wrong one is refused
  // by the API on the first call, in its own words.
  if (!apiKey) return { error: 'The Anthropic API needs its API key.' }
  let baseUrl = ANTHROPIC_API_URL
  if (typed) {
    try {
      const url = new URL(typed)
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error()
    } catch {
      return { error: 'The base URL must be an http(s) URL.' }
    }
    baseUrl = typed.replace(/\/+$/, '')
  }
  return { service, baseUrl, model, apiKey }
}

export const OPENAI_API_URL = 'https://api.openai.com/v1'

/** The Azure OpenAI endpoint (its v1 API, which Codex's Responses calls take) a resource name or URL stands for; null when it is neither. */
export function azureOpenAiBaseUrl(raw: string): string | null {
  return azureEndpoint(raw, 'openai.azure.com', '/openai/v1')
}

/**
 * A Codex API as typed, cleaned; an error in the user's words when it can't be one. Azure OpenAI needs its resource
 * name or endpoint URL, its key (Codex can't sign in with Azure) and the deployment's name as the model; the OpenAI
 * API needs its key, and takes another base URL only for a gateway and a model only to start with another than Codex's.
 */
export function validCodexApi(raw: { service?: unknown; baseUrl?: unknown; model?: unknown; apiKey?: unknown }):
  { service: CodexService; baseUrl: string; model: string; apiKey: string } | { error: string } {
  const service = raw.service as CodexService
  if (!CODEX_SERVICES.includes(service)) return { error: 'Pick where the API runs: Azure OpenAI or the OpenAI API.' }
  for (const [field, value] of [['base URL', raw.baseUrl], ['model', raw.model], ['API key', raw.apiKey]] as const) {
    if (value !== undefined && value !== null && typeof value !== 'string') return { error: `The ${field} must be text.` }
  }
  const typed = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : ''
  if (/\s/.test(apiKey)) return { error: 'The API key has no spaces.' }
  if (!/^[A-Za-z0-9._:-]*$/.test(model)) return { error: 'The model is a name of letters, digits, dots, dashes and underscores.' }
  if (service === 'azure') {
    if (!typed) return { error: 'Azure OpenAI needs its resource name or endpoint URL.' }
    const baseUrl = azureOpenAiBaseUrl(typed)
    if (!baseUrl) return { error: 'Give the Azure resource name (my-resource) or its https endpoint URL.' }
    if (!apiKey) return { error: 'Azure OpenAI needs its API key: Codex can\'t sign in with Azure.' }
    // The portal's Target URI names the deployment; a model typed in wins.
    const deployment = model || azureDeploymentOf(typed) || ''
    if (!deployment) return { error: 'Azure OpenAI needs the name of the deployment its sessions use.' }
    return { service, baseUrl, model: deployment, apiKey }
  }
  if (!apiKey) return { error: 'The OpenAI API needs its API key.' }
  let baseUrl = OPENAI_API_URL
  if (typed) {
    try {
      const url = new URL(typed)
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error()
    } catch {
      return { error: 'The base URL must be an http(s) URL.' }
    }
    baseUrl = typed.replace(/\/+$/, '')
  }
  return { service, baseUrl, model, apiKey }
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
  const shared = KINDS[cli].filter((kind) => kind !== 'own')
  const onlyApis = shared.length > 0 && shared.every((kind) => kind === 'api')
  if (value === null) return `it has no ${label} ${onlyApis ? 'API' : 'subscription'}; pick one in Settings › Agents`
  if (value !== OWN && !known(value)) return `its ${label} subscription is gone; pick another one in Settings › Agents`
  return null
}
