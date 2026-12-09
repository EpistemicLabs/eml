import * as path from 'node:path'
import { PROVIDER_IDS, type ProviderId } from './agent-provider.js'
import type { FolderSet } from './folder-set.js'
import { SUBSCRIPTION_ID, OWN, isUseValue, type AgentUse } from './subscription.js'

/**
 * An agent's own runtime: its config folder per agent CLI, the login it signs
 * in with, its skills and its own temp folder. `agent` always means the agent
 * (identity, agent brain, agents.ts); this is where its sessions run. An agent
 * without one runs on its space's login as always (agent-runtime.ts, kind 'home').
 *
 *   <home>/agents/<agent id>/agent.json        the record, free of any one agent CLI's format
 *   <home>/agents/<agent id>/mcp-servers.json  a v1 record's definitions of its allowed MCP servers (chmod 600)
 *   <folder the record names>                  generated files and the CLI's own state
 *
 * Two versions are read. A v1 record (no version) names its MCP allowlist and no
 * login: the CLIs keep its sign-in in its own folders. A v2 record names the
 * login profile it runs on; its tools are the allowlist of each space in the
 * plugin store, not part of the record. Only v2 is made new (newAgentRecord).
 *
 * The config folder's path is stored in the record and never derived, so moving
 * it is a one-line change. That an agent has a runtime is the `runtime` of its
 * entry in the cockpit config (config.ts), not the presence of a folder: a
 * deleted runtime must stop its sessions, not send them into the shared folder.
 * The runtime follows the agent into every space that binds it.
 *
 * This is the runtime only: who the agent is lives in its brain (agents.ts).
 *
 * This separates context, not access: every agent runs as the same OS user, so
 * one agent's shell can read another agent's folder and login.
 *
 * Domain layer: the record and its rules, no I/O. Reading and writing the files is
 * infrastructure/agent-records.ts; a space's runtime is agent-runtime.ts.
 */

/** What a record of either version holds. */
interface AgentRecordBase {
  agentId: string
  /** Its own temp folder. */
  tempDir: string
  /** What each agent CLI this agent runs with keeps per agent; a CLI not named here cannot run this agent. */
  harnesses: Partial<Record<ProviderId, { configDir: string }>>
  /** Browser control (Claude in Chrome). It reaches every site the browser is signed in to. */
  chrome: boolean
  /** Per agent CLI what its sessions run on (domain/subscription.ts): a subscription's id, 'own' or null. */
  use: AgentUse
  /** The agent CLI its new sessions start with. */
  start: ProviderId
  /** Ask before risky actions: each CLI's ask/auto mode when on, its full-access mode when off. Workers always auto. */
  ask: boolean
  /** How its Codex sessions run: the sandbox's network and the reasoning effort a chat starts with. */
  codex: CodexChoices
}

/**
 * An agent's Codex settings (Settings › Agents › How it works):
 *   sandboxNetwork   off: shell commands in Codex's sandbox have no network; on: they do. Codex knows no narrower setting.
 *   reasoningEffort  'default' (each model's own) or an effort id ("low", "high", …) a chat session starts with, unless
 *                    it chose its own; a model that does not take it runs with its default.
 */
export interface CodexChoices {
  sandboxNetwork: boolean
  reasoningEffort: string
}

/** The model's own default effort; any other value is an effort id as Codex's `model/list` names them. */
export const DEFAULT_EFFORT = 'default'
export const EFFORT_ID = /^[a-z][a-z0-9_-]{0,31}$/
export const DEFAULT_CODEX: CodexChoices = Object.freeze({ sandboxNetwork: false, reasoningEffort: DEFAULT_EFFORT })

/**
 * agent.json from before version 2 (it names no version), as read: its config folders hold its own sign-in, so it
 * names no login; chrome is on only when the file sets it.
 */
export interface AgentRecordV1 extends AgentRecordBase {
  version: 1
  login: null
  /** The MCP servers its sessions get next to the brain; the boot import (plugins/mcp-import.ts) makes them plugins. */
  mcpServers: string[]
  /** The skills its sessions get next to the cockpit's managed ones. */
  skills: string[]
}

/**
 * agent.json version 2: what it runs on per CLI (`use`), the CLI it starts with, whether it asks before risky actions,
 * and its skills. Its tools are the space's plugins, not listed here. A file from before `use` reads with the defaults
 * below; the boot settles it (infrastructure/legacy-choices.ts settleAgentChoices).
 */
export interface AgentRecordV2 extends AgentRecordBase {
  version: 2
  accounts?: Partial<Record<ProviderId, Record<string, { configDir: string }>>>
  /** The login of 0.26/0.27 it was made on (RECORD_LOGIN); 'home' for one made by this version. Internal: kept for the migration and for 0.26/0.27, never shown. */
  login: string
  /** 'all': keep every skill the agent's folder has and refresh the managed ones; a list: these next to the managed ones. */
  skills: 'all' | string[]
}

export type AgentRecord = AgentRecordV1 | AgentRecordV2

/** The folder sets an agent's sessions run in, from its record: the folder per CLI it runs with. */
export function foldersOf(record: AgentRecord): FolderSet[] {
  const main = { configDirs: Object.fromEntries(Object.entries(record.harnesses).map(([id, harness]) => [id, harness.configDir])) }
  if (record.version !== 2) return [main]
  return [main, ...PROVIDER_IDS.flatMap((id) => {
    const folders = new Set(Object.values(record.accounts?.[id] ?? {}).map(({ configDir }) => configDir))
    folders.delete(record.harnesses[id]?.configDir ?? '')
    return [...folders].map((configDir) => ({ configDirs: { [id]: configDir } }))
  })]
}

/**
 * What a v2 record names as its login: the login of 0.26/0.27 it was made on, 'home' for a record this version makes.
 * Kept because 0.26/0.27 refuse a record without it, and the migration reads it; never shown, never a folder.
 */
const RECORD_LOGIN = /^[a-z0-9][a-z0-9-]{0,62}$/
/** The login a record this version makes names (RECORD_LOGIN). */
export const RECORD_HOME_LOGIN = 'home'

/** Also the agent's name in the brain (scope agent.<id>). */
export const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,62}$/
/** The MCP server name of the brain, which the host always adds itself. */
export const BRAIN_MCP_SERVER = 'eml_brain'

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string' && v.length > 0)
const isSkills = (value: unknown): value is 'all' | string[] => value === 'all' || isStringList(value)

type Choices = { use: AgentUse; start: ProviderId; ask: boolean; codex: CodexChoices }

/** What a record from before `use`, `start` and `ask` runs on until the boot settles it: its own sign-ins, Claude Code, asking. */
export const DEFAULT_CHOICES: Omit<Choices, 'codex'> = Object.freeze({
  use: Object.freeze({ claude: OWN, codex: OWN, qwen: null }) as AgentUse,
  start: 'claude' as ProviderId,
  ask: true,
})

/** Whether a record file names its choices (`use`); one that doesn't is settled at boot. */
export const choicesStored = (raw: unknown): boolean => !!raw && typeof raw === 'object' && 'use' in raw
/** Whether a record file names its Codex settings; one that doesn't gets the cockpit-wide ones of before at boot. */
export const codexStored = (raw: unknown): boolean => !!raw && typeof raw === 'object' && 'codex' in raw

/**
 * Codex settings as given (whole or a part of them, over `base`), or what is wrong with them. `strict`: a key it does
 * not know is wrong (a change asked for); without it, one is passed over (a record a newer cockpit may have written).
 */
export function parseCodexChoices(raw: unknown, base: CodexChoices = DEFAULT_CODEX, where = 'codex', strict = true): { codex: CodexChoices } | { problem: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { problem: `${where} must be an object` }
  const given = raw as Record<string, unknown>
  const unknown = Object.keys(given).find((key) => key !== 'sandboxNetwork' && key !== 'reasoningEffort')
  if (unknown && strict) return { problem: `${where}.${unknown} is not a Codex setting` }
  if (given.sandboxNetwork !== undefined && typeof given.sandboxNetwork !== 'boolean') return { problem: `${where}.sandboxNetwork must be true or false` }
  if (given.reasoningEffort !== undefined && (typeof given.reasoningEffort !== 'string' || !EFFORT_ID.test(given.reasoningEffort))) return { problem: `${where}.reasoningEffort must be "default" or an effort id` }
  return { codex: { sandboxNetwork: (given.sandboxNetwork as boolean | undefined) ?? base.sandboxNetwork, reasoningEffort: (given.reasoningEffort as string | undefined) ?? base.reasoningEffort } }
}

function parseChoices(parsed: Record<string, unknown>, file: string): Choices | { problem: string } {
  let use: AgentUse = { ...DEFAULT_CHOICES.use }
  if (parsed.use !== undefined) {
    const raw = parsed.use
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { problem: `${file}: use must name what each agent CLI runs on` }
    const named = raw as Record<string, unknown>
    use = Object.fromEntries(PROVIDER_IDS.map((id) => [id, named[id] ?? null])) as AgentUse
    const wrong = PROVIDER_IDS.find((id) => !isUseValue(id, use[id]))
    if (wrong) return { problem: `${file}: use.${wrong} must be a subscription's id, "own" or null` }
  }
  if (parsed.start !== undefined && !(PROVIDER_IDS as readonly unknown[]).includes(parsed.start)) return { problem: `${file}: start must be one of ${PROVIDER_IDS.join(', ')}` }
  if (parsed.ask !== undefined && typeof parsed.ask !== 'boolean') return { problem: `${file}: ask must be true or false` }
  let codex: CodexChoices = { ...DEFAULT_CODEX }
  if (parsed.codex !== undefined) {
    const read = parseCodexChoices(parsed.codex, DEFAULT_CODEX, `${file}: codex`, false)
    if ('problem' in read) return read
    codex = read.codex
  }
  return { use, start: (parsed.start as ProviderId | undefined) ?? DEFAULT_CHOICES.start, ask: (parsed.ask as boolean | undefined) ?? DEFAULT_CHOICES.ask, codex }
}

/** The record of an agent out of its parsed agent.json (`file` names it in the problem), or what is wrong with it. */
export function parseAgentRecord(raw: unknown, agentId: string, file: string): { record: AgentRecord } | { problem: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { problem: `${file} is not a record` }
  const parsed = raw as Record<string, unknown>
  if (parsed.version !== undefined && parsed.version !== 2) return { problem: `${file}: unknown version ${JSON.stringify(parsed.version)}` }
  if (parsed.agentId !== agentId) return { problem: `${file} names another agent` }
  const v2 = parsed.version === 2
  if (!v2 && !isStringList(parsed.mcpServers)) return { problem: `${file}: mcpServers must be a list of names` }
  if (v2 && (typeof parsed.login !== 'string' || !RECORD_LOGIN.test(parsed.login))) return { problem: `${file}: login must be a login's id` }
  if (v2 ? !isSkills(parsed.skills) : !isStringList(parsed.skills)) return { problem: v2 ? `${file}: skills must be "all" or a list of names` : `${file}: skills must be a list of names` }
  if (typeof parsed.tempDir !== 'string' || !path.isAbsolute(parsed.tempDir)) return { problem: `${file}: tempDir must be an absolute path` }
  const harnesses = parsed.harnesses
  if (!harnesses || typeof harnesses !== 'object') return { problem: `${file} names no config folder` }
  if ((v2 || parsed.chrome !== undefined) && typeof parsed.chrome !== 'boolean') return { problem: `${file}: chrome must be true or false` }
  for (const harness of Object.values(harnesses) as Array<{ configDir?: unknown } | undefined>) {
    if (typeof harness?.configDir !== 'string' || !path.isAbsolute(harness.configDir)) return { problem: `${file}: configDir must be an absolute path` }
  }
  const named = harnesses as Partial<Record<string, { configDir: string }>>
  const choices = v2 ? parseChoices(parsed, file) : { ...DEFAULT_CHOICES, use: { ...DEFAULT_CHOICES.use }, codex: { ...DEFAULT_CODEX } }
  if ('problem' in choices) return choices
  const base = {
    agentId,
    tempDir: parsed.tempDir,
    harnesses: Object.fromEntries(PROVIDER_IDS.flatMap((id) => { const h = named[id]; return h ? [[id, { configDir: h.configDir }]] : [] })),
    chrome: parsed.chrome === true,
    ...choices,
  }
  const accounts = readAccounts(parsed.accounts)
  return v2
    ? { record: { version: 2, ...base, ...(accounts ? { accounts } : {}), login: parsed.login as string, skills: parsed.skills as AgentRecordV2['skills'] } }
    : { record: { version: 1, ...base, login: null, mcpServers: parsed.mcpServers as string[], skills: parsed.skills as string[] } }
}

function readAccounts(raw: unknown): AgentRecordV2['accounts'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const accounts: NonNullable<AgentRecordV2['accounts']> = {}
  for (const provider of PROVIDER_IDS) {
    const entries = (raw as Record<string, unknown>)[provider]
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue
    accounts[provider] = Object.fromEntries(Object.entries(entries).flatMap(([id, entry]) => {
      const dir: unknown = entry?.configDir
      return SUBSCRIPTION_ID.test(id) && typeof dir === 'string' && path.isAbsolute(dir)
        ? [[id, { configDir: dir }]]
        : []
    }))
  }
  return accounts
}

/** agent.json as it is written: a v2 record as it is, a v1 record in the shape it had before versions. */
export function agentRecordFile(record: AgentRecord): Record<string, unknown> {
  if (record.version === 2) {
    return {
      version: 2, agentId: record.agentId, login: record.login, use: record.use, start: record.start, ask: record.ask, codex: record.codex,
      ...(record.accounts ? { accounts: record.accounts } : {}), skills: record.skills, chrome: record.chrome, tempDir: record.tempDir, harnesses: record.harnesses,
    }
  }
  return { agentId: record.agentId, mcpServers: record.mcpServers, skills: record.skills, tempDir: record.tempDir, harnesses: record.harnesses, ...(record.chrome ? { chrome: true } : {}) }
}

/**
 * A v2 record for a new agent whose own folder is `folder`: a config folder per agent CLI and a temp folder in it.
 * Chrome is on for a new agent unless it is asked off. Throws with what is wrong.
 */
export function newAgentRecord(input: {
  agentId: string; folder: string; skills: 'all' | string[]; chrome?: boolean
  use?: AgentUse; start?: ProviderId; ask?: boolean; codex?: CodexChoices
}): AgentRecordV2 {
  if (!AGENT_ID.test(input.agentId)) throw new Error(`agent id "${input.agentId}" is not valid`)
  if (!path.isAbsolute(input.folder)) throw new Error('the agent\'s folder must be an absolute path')
  if (!isSkills(input.skills)) throw new Error('skills must be "all" or a list of names')
  const use = input.use ?? { ...DEFAULT_CHOICES.use }
  const wrong = PROVIDER_IDS.find((id) => !isUseValue(id, use[id]))
  if (wrong) throw new Error(`use.${wrong} must be a subscription's id, "own" or null`)
  return {
    version: 2,
    agentId: input.agentId,
    login: RECORD_HOME_LOGIN,
    use,
    start: input.start ?? DEFAULT_CHOICES.start,
    ask: input.ask ?? DEFAULT_CHOICES.ask,
    codex: { ...(input.codex ?? DEFAULT_CODEX) },
    skills: input.skills,
    chrome: input.chrome ?? true,
    tempDir: path.join(input.folder, 'tmp'),
    harnesses: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { configDir: path.join(input.folder, `${id}-config`) }])),
  }
}

/** The definitions out of an agent's parsed MCP file (`file` names it in the problem), by name. Values are never part of a message. */
export function parseAgentMcpDefinitions(raw: unknown, file: string): { definitions: Record<string, unknown> } | { problem: string } {
  const servers = (raw as { mcpServers?: unknown }).mcpServers
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return { problem: `its MCP file ${file} has no mcpServers object` }
  return { definitions: servers as Record<string, unknown> }
}

/** The allowed servers out of the definitions; a name without a definition, or one that claims the brain's name, is an error. */
export function allowedMcpServers(allowed: string[], definitions: Record<string, unknown>): Record<string, unknown> {
  const servers: Record<string, unknown> = {}
  for (const name of allowed) {
    if (name === BRAIN_MCP_SERVER) throw new Error(`"${BRAIN_MCP_SERVER}" is the brain's server and cannot be listed`)
    if (!(name in definitions)) throw new Error(`the allowed MCP server "${name}" has no definition in its MCP file`)
    servers[name] = definitions[name]
  }
  return servers
}

/** A space whose agent has no runtime of its own: its login's folders (agent-runtime.ts SpaceRuntime, kind 'home'). */
export interface HomeSpaceRuntime extends FolderSet {
  kind: 'home'
  /** Why a session can't start on the space's login now (the one it names is gone); null when it can. */
  problem(provider: ProviderId): string | null
}

/**
 * The runtime of a space whose agent has none of its own: the folders and the problem of the login the space runs
 * on now, read from `space` on every call, so a login given to the space later is the one its sessions use.
 */
export function homeSpaceRuntime(space: { login: FolderSet; loginProblem: string | null }): HomeSpaceRuntime {
  return {
    kind: 'home',
    get configDirs() { return space.login.configDirs },
    problem: () => space.loginProblem,
  }
}
