import type { AgentRecord, HomeSpaceRuntime } from './domain/agent-runtime.js'
import type { AgentCredential, LoginTarget, ProviderId, SessionAgentRuntime } from './domain/agent-provider.js'
import { HOME_LOGIN_ID } from './domain/login.js'
import { OWN, useProblem, type Subscription, type SubscriptionSecret } from './domain/subscription.js'
import { isPresent } from './infrastructure/agent-folders.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import type { SubscriptionStore } from './application/subscriptions.js'
import { loginById } from './paths.js'
import { agentMcpFile, readAgentRuntime } from './infrastructure/agent-records.js'

const CLI_LABEL: Record<ProviderId, string> = { claude: 'Claude Code', codex: 'Codex', qwen: 'Qwen Code' }

/**
 * What a session of an agent's CLI signs in with, read from the store at launch (domain/subscription.ts): its own
 * folder's sign-in for a v1 record or 'own', a subscription's token or API, null for none or one that is gone.
 */
export function credentialOf(record: AgentRecord | null, provider: ProviderId, store: SubscriptionStore = subscriptionStore): AgentCredential | null {
  if (!record || record.version !== 2) return { kind: 'own' }
  const value = record.use[provider]
  if (value === null) return null
  if (value === OWN) return { kind: 'own' }
  let subscription: Subscription | undefined
  let secret: SubscriptionSecret | null
  try {
    subscription = store.get(value)
    secret = store.secretOf(value)
  } catch {
    // The store can't be read: the problem (choiceProblem) says so.
    return null
  }
  if (!subscription || !secret) return null
  if (subscription.kind === 'token') return secret.token ? { kind: 'token', token: secret.token } : null
  const endpoint = subscription.endpoint
  return endpoint ? { kind: 'api', baseUrl: endpoint.baseUrl, model: endpoint.model, apiKey: secret.apiKey ?? null, ...(endpoint.service ? { service: endpoint.service } : {}) } : null
}

/** Why the record's choice for a CLI can't run a session now; null when it can (or for a v1 record, on its own folders). */
function choiceProblem(record: AgentRecord | null, provider: ProviderId, store: SubscriptionStore): string | null {
  if (!record || record.version !== 2) return null
  try {
    return useProblem(provider, CLI_LABEL[provider], record.use, (id) => store.get(id) !== undefined)
  } catch (err) {
    return (err as Error).message
  }
}

/**
 * The runtime every space's sessions run in. Its kind says which:
 *
 *   'own'   the bound agent's own runtime (domain/agent-runtime.ts): its record, read at boot, and the files it
 *           names, looked at before every launch. Its sessions run in its folders, whatever login the space names; a
 *           v2 record's own login must be there.
 *   'home'  an agent without a record of its own: the space's login folders, with the login's problem. It is never
 *           handed to a provider as a runtime (brain-space.ts sessionSpaceOf), so its sessions run in the login's
 *           folders; only its temp folder is the agent's (infrastructure/agent-folders.ts agentTempDir).
 *
 * The record and its files on disk are infrastructure/agent-records.ts and infrastructure/agent-folders.ts.
 */
export type SpaceRuntime = OwnSpaceRuntime | HomeSpaceRuntime

// The home runtime is pure (no files of its own), so it lives with the record's rules.
export { homeSpaceRuntime, type HomeSpaceRuntime } from './domain/agent-runtime.js'

/** The bound agent's own runtime. */
export interface OwnSpaceRuntime extends SessionAgentRuntime {
  kind: 'own'
  /** The record, or null when it could not be read (then `problem` says why for every CLI). */
  record: AgentRecord | null
}

const stop = (agentId: string, why: string) => `Agent "${agentId}": ${why}. The session did not start; it never falls back to the shared config.`

/**
 * Open the runtime of the agent bound to a space. Nothing is created here: a missing folder
 * stays missing and the space's sessions say so. `bootProblem` is what the boot
 * found (a broken record, a skill or definition missing); the folder and the MCP
 * files are looked at again before every launch, since they can go at any time.
 * `generated` names the file the cockpit writes into a CLI's folder with the MCP servers its sessions get
 * (Claude Code: the space's mcp.json; Codex: config.toml; Qwen Code: settings.json).
 */
export function openSpaceRuntime(agentId: string, generated: (provider: ProviderId, configDir: string) => string, store: SubscriptionStore = subscriptionStore): OwnSpaceRuntime {
  let record: AgentRecord | null = null
  let bootProblem: string | null = null
  try {
    record = readAgentRuntime(agentId)
  } catch (err) {
    bootProblem = (err as Error).message
  }
  const runtime: OwnSpaceRuntime = {
    kind: 'own',
    id: agentId,
    record,
    configDirs: record ? Object.fromEntries(Object.entries(record.harnesses).map(([id, h]) => [id, h.configDir])) : {},
    tempDir: record?.tempDir ?? '',
    chrome: record?.chrome ?? false,
    ...(record?.version === 2 ? { ask: record.ask, start: record.start, codex: record.codex } : {}),
    credential: (provider) => credentialOf(record, provider, store),
    setProblem(why) { bootProblem = why },
    problem(provider) {
      if (bootProblem) return stop(agentId, bootProblem)
      // A v2 record runs on what it names per CLI: none, or a subscription that is gone, starts nothing.
      const choice = choiceProblem(record, provider, store)
      if (choice) return stop(agentId, choice)
      const configDir = record?.harnesses[provider]?.configDir
      if (!configDir) return stop(agentId, `it has no config folder for ${provider}`)
      if (!isPresent(configDir)) return stop(agentId, `its config folder ${configDir} is missing`)
      // Only a v1 record keeps MCP definitions of its own; a v2 record's tools are the space's plugins.
      if (record?.version === 1 && !isPresent(agentMcpFile(agentId))) return stop(agentId, `its MCP file ${agentMcpFile(agentId)} is missing`)
      const file = generated(provider, configDir)
      if (!isPresent(file)) return stop(agentId, `its generated MCP file ${file} is missing; restart the cockpit to write it`)
      return null
    },
  }
  return runtime
}

/**
 * An agent's runtime as the target of a sign-in from Settings › Agents, outside any of its spaces: its record's
 * folders, on the login its record names (the subscription; Qwen Code's endpoint is kept per login). Unlike a space's
 * runtime it needs no generated MCP file, only its record and the CLI's folder.
 */
export function agentSignInTarget(agentId: string): LoginTarget {
  let record: AgentRecord | null = null
  let problem: string | null = null
  try {
    record = readAgentRuntime(agentId)
  } catch (err) {
    problem = (err as Error).message
  }
  const configDirs = record ? Object.fromEntries(Object.entries(record.harnesses).map(([id, h]) => [id, h.configDir])) : {}
  const runtime: SessionAgentRuntime = {
    id: agentId,
    configDirs,
    tempDir: record?.tempDir ?? '',
    chrome: record?.chrome ?? false,
    ...(record?.version === 2 ? { ask: record.ask, start: record.start, codex: record.codex } : {}),
    credential: (provider) => credentialOf(record, provider),
    setProblem(why) { problem = why },
    problem(provider) {
      if (problem) return stop(agentId, problem)
      const configDir = configDirs[provider]
      if (!configDir) return stop(agentId, `it has no config folder for ${provider}`)
      if (!isPresent(configDir)) return stop(agentId, `its config folder ${configDir} is missing`)
      return null
    },
  }
  return { login: loginById(record?.version === 2 ? record.login : HOME_LOGIN_ID), runtime }
}
