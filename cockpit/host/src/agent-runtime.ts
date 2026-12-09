import * as path from 'node:path'
import type { AgentRecord } from './domain/agent-runtime.js'
import { PROVIDER_IDS } from './domain/agent-provider.js'
import type { AgentCredential, ProviderId, SessionAgentRuntime, SignInTarget } from './domain/agent-provider.js'
import type { FolderSet } from './domain/folder-set.js'
import type { SpaceUse } from './domain/space-use.js'
import { KINDS, OWN, SUBSCRIPTION_ID, useProblem, type AgentUse, type Subscription, type SubscriptionSecret } from './domain/subscription.js'
import { isPresent } from './infrastructure/agent-folders.js'
import { subscriptionFolders } from './infrastructure/subscription-folders.js'
import { subscriptionFolderOf } from './domain/subscription-folders.js'
import { COCKPIT_HOME } from './paths.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import type { SubscriptionStore } from './application/subscriptions.js'
import { agentMcpFile, readAgentRuntime } from './infrastructure/agent-records.js'

const CLI_LABEL: Record<ProviderId, string> = { claude: 'Claude Code', codex: 'Codex', qwen: 'Qwen Code' }

/**
 * What a session of an agent's CLI signs in with, read from the store at launch (domain/subscription.ts): its own
 * folder's sign-in when nothing is named (a v1 record) or 'own', a subscription's token or API, null for none or one
 * that is gone.
 */
export function credentialOf(use: AgentUse | null, provider: ProviderId, store: SubscriptionStore = subscriptionStore): AgentCredential | null {
  if (!use) return { kind: 'own' }
  const value = use[provider]
  if (value === null) return null
  if (value === OWN) return { kind: 'own' }
  let subscription: Subscription | undefined
  let secret: SubscriptionSecret | null
  try {
    subscription = store.get(value)
    if (subscription?.cli === provider && subscription.kind === 'signin') return { kind: 'own' }
    secret = store.secretOf(value)
  } catch {
    // The store can't be read: the problem (choiceProblem) says so.
    return null
  }
  if (!subscription || subscription.cli !== provider || !secret) return null
  if (subscription.kind === 'token') return secret.token ? { kind: 'token', token: secret.token } : null
  const endpoint = subscription.endpoint
  return endpoint ? { kind: 'api', baseUrl: endpoint.baseUrl, model: endpoint.model, apiKey: secret.apiKey ?? null, ...(endpoint.service ? { service: endpoint.service } : {}) } : null
}

/** Why what is named for a CLI can't run a session now; null when it can (or when nothing is named: its own folders). */
function choiceProblem(use: AgentUse | null, provider: ProviderId, store: SubscriptionStore): string | null {
  if (!use) return null
  try {
    return useProblem(provider, CLI_LABEL[provider], use, (id) => store.get(id)?.cli === provider)
  } catch (err) {
    return (err as Error).message
  }
}

/** What a record names per CLI; null for a v1 record, which runs on its own folders' sign-ins. */
const useOfRecord = (record: AgentRecord | null): AgentUse | null => (record?.version === 2 ? record.use : null)

/**
 * The runtime every space's sessions run in. Its kind says which:
 *
 *   'own'      the bound agent's own runtime (domain/agent-runtime.ts): its record, read at boot, and the files it
 *              names, looked at before every launch. Its sessions run in the folder of the subscription the space
 *              names per CLI (domain/subscription-folders.ts), the same for every agent on it; a CLI the space names
 *              nothing for runs in the record's folder.
 *   'unbound'  a space without an agent of its own runtime: no folders, and every session refused with the reason
 *              (the agent upgrade's, or that none is bound). There is no fallback to any other folder.
 *
 * The record and its files on disk are infrastructure/agent-records.ts and infrastructure/agent-folders.ts.
 */
export type SpaceRuntime = OwnSpaceRuntime | UnboundSpaceRuntime

/** A space without an agent of its own runtime: no folders; `problem` says why nothing starts. */
export interface UnboundSpaceRuntime extends FolderSet {
  kind: 'unbound'
  problem(provider: ProviderId): string
}

/** The unbound runtime of a space; `reason` is read on every call, so a reason given later is the one shown. */
export function unboundSpaceRuntime(reason: () => string): UnboundSpaceRuntime {
  return { kind: 'unbound', configDirs: {}, problem: () => reason() }
}

/** The bound agent's own runtime. */
export interface OwnSpaceRuntime extends SessionAgentRuntime {
  kind: 'own'
  /** The record, or null when it could not be read (then `problem` says why for every CLI). */
  record: AgentRecord | null
}

/** Where a subscription's name is looked up by its id. */
export interface SubscriptionNames { get(id: string): { name: string } | undefined }

/** What a start in a space not signed in to its browser sign-in is told: the sign-in to do, and where. */
export function signInHere(id: string | null | undefined, provider: ProviderId, store: SubscriptionNames): string {
  let name: string | undefined
  try {
    name = id ? store.get(id)?.name : undefined
  } catch {
    name = undefined
  }
  return name
    ? `Sign in to ${name} for this space in Settings › Subscriptions & APIs.`
    : `${CLI_LABEL[provider]} is not signed in for this space. Sign in in Settings › Subscriptions & APIs.`
}

const stop = (agentId: string, why: string) => `Agent "${agentId}": ${why}. The session did not start; it never falls back to the shared config.`

/**
 * Open the runtime of the agent bound to a space. Nothing is created here: a missing folder
 * stays missing and the space's sessions say so. `bootProblem` is what the boot
 * found (a broken record, a skill or definition missing); the folder and the MCP
 * files are looked at again before every launch, since they can go at any time.
 * `generated` names the file the cockpit writes into a CLI's folder with the MCP servers its sessions get
 * (Claude Code: the space's mcp.json; Codex: config.toml; Qwen Code: settings.json).
 * `use` names what its sessions sign in with per CLI, asked at every launch; null names nothing (its own folders'
 * sign-ins). Absent: what its record names.
 */
export function openSpaceRuntime(
  agentId: string,
  generated: (provider: ProviderId, configDir: string) => string,
  store: SubscriptionStore = subscriptionStore,
  use?: () => AgentUse | null,
  spaceUse?: SpaceUse,
): OwnSpaceRuntime {
  let record: AgentRecord | null = null
  let bootProblem: string | null = null
  try {
    record = readAgentRuntime(agentId)
  } catch (err) {
    bootProblem = (err as Error).message
  }
  const useNow = use ?? (() => spaceUse ?? useOfRecord(record))
  /** The subscription the space names for this CLI; undefined when it names none, or one that is gone. */
  function chosen(provider: ProviderId): Subscription | undefined {
    const id = spaceUse?.[provider]
    if (!id) return undefined
    try {
      const subscription = store.get(id)
      return subscription?.cli === provider ? subscription : undefined
    } catch {
      return undefined
    }
  }
  /** The subscription's folder for a CLI the space names one for (any kind); else the record's folder. */
  function configDirFor(provider: ProviderId): string | undefined {
    const subscription = chosen(provider)
    if (subscription) return subscriptionFolderOf(COCKPIT_HOME, subscription.id, provider)
    return record?.harnesses[provider]?.configDir
  }
  const runtime: OwnSpaceRuntime = {
    kind: 'own',
    id: agentId,
    record,
    get configDirs() {
      return Object.fromEntries(PROVIDER_IDS.flatMap((provider) => {
        const dir = configDirFor(provider)
        return dir ? [[provider, dir]] : []
      }))
    },
    tempDir: record?.tempDir ?? '',
    chrome: record?.chrome ?? false,
    ...(record?.version === 2 ? { ask: record.ask, start: record.start, codex: record.codex } : {}),
    credential: (provider) => !spaceUse || configDirFor(provider) ? credentialOf(useNow(), provider, store) : null,
    setProblem(why) { bootProblem = why },
    problem(provider) {
      if (bootProblem) return stop(agentId, bootProblem)
      // What is named per CLI: none, or a subscription that is gone, starts nothing.
      const selected = useNow()
      const choice = spaceUse
        ? (selected?.[provider] === null
            ? `it has no ${CLI_LABEL[provider]} subscription in this space; pick one in Settings › Subscriptions & APIs`
            : choiceProblem(selected, provider, store)?.replace('Settings › Agents', 'Settings › Subscriptions & APIs'))
        : choiceProblem(selected, provider, store)
      if (choice) return stop(agentId, choice)
      // A CLI without a sign-in of its own (Qwen Code) runs on an API only: one with nothing named (a v1 record) has none.
      if (!KINDS[provider].includes('own') && credentialOf(selected, provider, store)?.kind !== 'api') {
        return stop(agentId, `${CLI_LABEL[provider]} runs on an API only; pick one for this space in Settings › Subscriptions & APIs`)
      }
      const configDir = configDirFor(provider)
      if (!configDir && spaceUse) return signInHere(spaceUse[provider], provider, store)
      if (!configDir) return stop(agentId, `it has no config folder for ${provider}`)
      // A browser sign-in whose folder is not made yet: nobody signed in to it on this computer.
      if (chosen(provider)?.kind === 'signin' && !isPresent(configDir)) return signInHere(spaceUse?.[provider], provider, store)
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
 * An agent's runtime as the target of a sign-in outside any of its spaces: the folder of a subscription (made when
 * `create` asks for it, with its chat links; no record is written), else its record's main folders. Unlike a space's
 * runtime it needs no generated MCP file, only its record and the CLI's folder.
 */
export function agentSignInTarget(agentId: string, account?: { provider: ProviderId; id: string; create: boolean }): SignInTarget {
  let record: AgentRecord | null = null
  let problem: string | null = null
  try {
    record = readAgentRuntime(agentId)
  } catch (err) {
    problem = (err as Error).message
  }
  if (account && !SUBSCRIPTION_ID.test(account.id)) throw new Error('Invalid browser subscription id.')
  if (account?.create) subscriptionFolders(COCKPIT_HOME).ensureSubscriptionFolder(account.id, account.provider)
  const folder = account ? subscriptionFolderOf(COCKPIT_HOME, account.id, account.provider) : undefined
  const accountFolder = folder && isPresent(folder) ? folder : undefined
  const configDirs = account
    ? (accountFolder ? { [account.provider]: accountFolder } : {})
    : record ? Object.fromEntries(Object.entries(record.harnesses).map(([id, h]) => [id, h.configDir])) : {}
  const runtime: SessionAgentRuntime = {
    id: agentId,
    configDirs,
    tempDir: record?.tempDir ?? '',
    chrome: record?.chrome ?? false,
    ...(record?.version === 2 ? { ask: record.ask, start: record.start, codex: record.codex } : {}),
    credential: (provider) => account
      ? (provider === account.provider && accountFolder ? { kind: 'own' } : null)
      : credentialOf(useOfRecord(record), provider),
    setProblem(why) { problem = why },
    problem(provider) {
      if (problem) return stop(agentId, problem)
      const configDir = configDirs[provider]
      if (!configDir) return stop(agentId, `it has no config folder for ${provider}`)
      if (!isPresent(configDir)) return stop(agentId, `its config folder ${configDir} is missing`)
      return null
    },
  }
  return { runtime }
}
