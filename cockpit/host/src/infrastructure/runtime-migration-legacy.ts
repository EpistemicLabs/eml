import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ProviderId } from '../domain/agent-provider.js'
import { choicesStored, codexStored, parseAgentRecord, type CodexChoices } from '../domain/agent-runtime.js'
import { migratedChoices, type MigrationChoices } from '../domain/runtime-migration.js'
import { KIND_NAMES, OWN, endpointHost, nameOf } from '../domain/subscription.js'
import type { SubscriptionStore } from '../application/subscriptions.js'
import { readRawCockpitConfig, updateRawCockpitConfig } from '../config.js'
import { COCKPIT_HOME, CODEX_CONFIG_DIR, CONFIG_DIR, QWEN_API_KEY_FILE, QWEN_CONFIG_DIR } from '../paths.js'
import { readAgentSettings, readDefaultProvider } from '../provider-settings.js'
import { readPermissionMode } from './providers/claude/login.js'
import { codexChoicesOf, readCodexSettings } from './providers/codex/settings.js'
import { readQwenSettings } from './providers/qwen/settings.js'
import { agentRuntimeFile, writeAgentRuntime } from './agent-records.js'

/**
 * The login model of 0.26/0.27 as the migration reads it, and nothing else does: the logins in the cockpit config
 * (`logins`, `homeLoginLabel`, `defaultLogin`, `mainLogin`, `login` per space), their folders, the home login's
 * setup-token and its mode, the Qwen Code endpoint and key of each login, and how those become subscriptions and the
 * choices of an agent's record (carryOverChoices, settleAgentChoices). The keys stay in the files, unread by the rest
 * of the cockpit: a rollback to 0.26/0.27 runs on them.
 *
 * Only the runtime migration's files (runtime-migration*) import this module (tests/login-model-gone.test.ts).
 */

/** The login with the home's original folders. */
export const HOME_LOGIN_ID = 'home'
/** Ids of the logins a user added. */
const LOGIN_ID = /^[a-z0-9][a-z0-9-]{0,62}$/
/** What the home login was called until the user renamed it. */
const HOME_LOGIN_LABEL = 'My login'

/** Whether a stored value can be a login's id; one that can't (a path, say) is never made into folders. */
export function isLoginId(value: unknown): value is string {
  return typeof value === 'string' && (value === HOME_LOGIN_ID || LOGIN_ID.test(value))
}

/** The folders of the logins a user added: <home>/logins/<id>/ with one config folder per agent CLI and its Qwen key. */
export const LOGINS_DIR = path.join(COCKPIT_HOME, 'logins')

/** A login's config folder per agent CLI: the home's own for the home login. */
export function loginConfigDirs(loginId: string): Record<ProviderId, string> {
  return loginId === HOME_LOGIN_ID
    ? { claude: CONFIG_DIR, codex: CODEX_CONFIG_DIR, qwen: QWEN_CONFIG_DIR }
    : { claude: path.join(LOGINS_DIR, loginId, 'claude-config'), codex: path.join(LOGINS_DIR, loginId, 'codex-config'), qwen: path.join(LOGINS_DIR, loginId, 'qwen-config') }
}

/** A login as the migration reads it: its id, its name, its folders. */
export interface LegacyLogin {
  id: string
  label: string
  configDirs: Record<ProviderId, string>
}

/** The logins of the config: the home login's name, the ones the user added, the default. */
export interface LoginBook {
  homeLabel: string
  added: Array<{ id: string; label: string }>
  defaultId: string
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** The login book out of the raw config. */
export function loginBookOf(raw: Record<string, unknown> | null): LoginBook {
  const added: LoginBook['added'] = []
  for (const entry of Array.isArray(raw?.logins) ? raw.logins : []) {
    if (!isObject(entry)) continue
    const { id, label } = entry
    if (typeof id !== 'string' || !LOGIN_ID.test(id) || id === HOME_LOGIN_ID || added.some((l) => l.id === id)) continue
    if (typeof label !== 'string' || !label.trim()) continue
    added.push({ id, label: label.trim() })
  }
  const homeLabel = typeof raw?.homeLoginLabel === 'string' && raw.homeLoginLabel.trim() ? raw.homeLoginLabel.trim() : HOME_LOGIN_LABEL
  const defaultId = typeof raw?.defaultLogin === 'string' && LOGIN_ID.test(raw.defaultLogin) ? raw.defaultLogin : HOME_LOGIN_ID
  return { homeLabel, added, defaultId }
}

/** Every login of the book, the home login first, with its folders. */
export const loginsOf = (book: LoginBook): LegacyLogin[] =>
  [{ id: HOME_LOGIN_ID, label: book.homeLabel }, ...book.added].map((l) => ({ ...l, configDirs: loginConfigDirs(l.id) }))

/** The logins of the home as the config names them now. */
export async function readLoginBook(): Promise<LoginBook> {
  return loginBookOf(await readRawCockpitConfig())
}

/** The login each space named: the main space's (`mainLogin`), the others' by their token (`login`); none: the default. */
export interface SpaceLogins {
  main: string | null
  byToken: Map<string, string>
}

export function spaceLoginsOf(raw: Record<string, unknown> | null): SpaceLogins {
  const main = typeof raw?.mainLogin === 'string' && LOGIN_ID.test(raw.mainLogin) ? raw.mainLogin : null
  const byToken = new Map<string, string>()
  for (const entry of Array.isArray(raw?.spaces) ? raw.spaces : []) {
    if (isObject(entry) && typeof entry.token === 'string' && typeof entry.login === 'string' && LOGIN_ID.test(entry.login)) byToken.set(entry.token, entry.login)
  }
  return { main, byToken }
}

export async function readSpaceLogins(): Promise<SpaceLogins> {
  return spaceLoginsOf(await readRawCockpitConfig())
}

/**
 * A login in the book again, with its folders (a run of 0.26/0.27 that added one, resumed); nothing when it is there.
 * Only for finishing such a run: this version adds no login.
 */
export async function addLogin(id: string, label: string): Promise<void> {
  await updateRawCockpitConfig((raw) => {
    if (!raw) throw new Error('no cockpit config')
    const logins = Array.isArray(raw.logins) ? raw.logins : []
    if (logins.some((l) => isObject(l) && l.id === id)) return null
    return { ...raw, logins: [...logins, { id, label }] }
  })
  fs.mkdirSync(path.join(LOGINS_DIR, id), { recursive: true, mode: 0o700 })
  fs.chmodSync(path.join(LOGINS_DIR, id), 0o700)
  for (const dir of Object.values(loginConfigDirs(id))) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
}

/** A login out of the book (the take-back of a run of 0.26/0.27 that added it); its folders are the caller's. */
export async function removeLoginFromBook(id: string): Promise<void> {
  await updateRawCockpitConfig((raw) => {
    if (!raw || !Array.isArray(raw.logins)) return null
    const logins = raw.logins.filter((l) => !(isObject(l) && l.id === id))
    const { logins: _all, ...rest } = raw
    return logins.length > 0 ? { ...rest, logins } : rest
  })
}

// --- the home login's setup-token, and each login's Qwen Code endpoint -----------------------------------------

/** The home login's setup-token, owner-only; its sessions got it in token mode. */
export const CLAUDE_LOGIN_FILE = path.join(COCKPIT_HOME, 'claude-login')

/** The home login's setup-token when it ran in token mode (agents.json loginMode); else null. */
export function readHomeSetupToken(): string | null {
  if (readAgentSettings().loginMode !== 'token') return null
  try {
    return fs.readFileSync(CLAUDE_LOGIN_FILE, 'utf8').trim() || null
  } catch {
    return null
  }
}

/** A login's Qwen Code endpoint: the home login's in agents.json, another's in <logins>/<id>/qwen-endpoint.json. */
export function readLoginQwenEndpoint(loginId: string): { baseUrl: string; model: string } {
  let endpoint: Record<string, unknown> = {}
  if (loginId === HOME_LOGIN_ID) {
    const stored = readAgentSettings()
    endpoint = { baseUrl: stored.qwenBaseUrl, model: stored.qwenModel }
  } else {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(LOGINS_DIR, loginId, 'qwen-endpoint.json'), 'utf8')) as unknown
      endpoint = isObject(parsed) ? parsed : {}
    } catch { /* none */ }
  }
  return {
    baseUrl: typeof endpoint.baseUrl === 'string' ? endpoint.baseUrl : '',
    model: typeof endpoint.model === 'string' ? endpoint.model : '',
  }
}

/** A login's Qwen Code key, or null when none is set. */
export function readLoginQwenApiKey(loginId: string): string | null {
  const file = loginId === HOME_LOGIN_ID ? QWEN_API_KEY_FILE : path.join(LOGINS_DIR, loginId, 'qwen-api-key')
  try {
    return fs.readFileSync(file, 'utf8').trim() || null
  } catch {
    return null
  }
}

// --- the choices of before, carried over --------------------------------------------------------------------------

/**
 * The cockpit-wide settings (agents.json) and the logins, carried into per-agent choices and subscriptions
 * (domain/subscription.ts):
 *
 *   - the CLI new sessions start with becomes each agent's `start`; the permission modes its `ask` (off only when every
 *     CLI acts without asking); Codex's network in the sandbox and reasoning effort its `codex`;
 *   - the home login's setup-token in token mode becomes a Claude Code subscription, and the Qwen Code endpoint of each
 *     login an API: the agents on that login run on them.
 *
 * Each is carried over once per login (`fromLogin`, and the store's `carried` marks). A look (`write` false) plans the
 * same in memory: the subscription it would make, by an id it would not keep.
 */
export function carryOverChoices(store: SubscriptionStore, logins: Array<Pick<LegacyLogin, 'id'>>, options: { write: boolean } = { write: true }): MigrationChoices {
  const carried = (cli: 'claude' | 'qwen', login: string, make: () => string): string | undefined => {
    const found = store.list().find((s) => s.cli === cli && s.fromLogin === login)?.id
    if (found || store.wasCarried(cli, login)) return found
    return options.write ? make() : plannedId(cli, login)
  }
  const claudeByLogin: Record<string, string> = {}
  const token = readHomeSetupToken()
  if (token) {
    const id = carried('claude', HOME_LOGIN_ID, () => store.add({ cli: 'claude', kind: 'token', name: KIND_NAMES.token, label: null, who: null, fromLogin: HOME_LOGIN_ID }, { token }).id)
    if (id) claudeByLogin[HOME_LOGIN_ID] = id
  }
  const qwenByLogin: Record<string, string> = {}
  for (const login of logins) {
    const endpoint = readLoginQwenEndpoint(login.id)
    if (endpoint.baseUrl === '' || endpoint.model === '') continue
    const apiKey = readLoginQwenApiKey(login.id)
    const id = carried('qwen', login.id, () => store.add(
      { cli: 'qwen', kind: 'api', name: nameOf(endpoint.model, endpointHost(endpoint.baseUrl)) ?? KIND_NAMES.api, label: endpoint.model, who: endpointHost(endpoint.baseUrl), endpoint: { baseUrl: endpoint.baseUrl, model: endpoint.model }, fromLogin: login.id },
      apiKey ? { apiKey } : {},
    ).id)
    if (id) qwenByLogin[login.id] = id
  }
  return { start: readDefaultProvider() ?? 'claude', ask: askedBefore(), codex: codexChoicesOf(null), claudeByLogin, qwenByLogin }
}

/**
 * "Ask before risky actions" for an agent's record, from the cockpit-wide permission modes, the safer way: off only when
 * every agent CLI acts without asking (Claude Code bypassPermissions, Codex and Qwen Code off), so no CLI that asks
 * stops asking.
 */
function askedBefore(): boolean {
  const bypassed = readPermissionMode() === 'bypassPermissions' && readCodexSettings().permissionMode === 'off' && readQwenSettings().permissionMode === 'off'
  return !bypassed
}

/**
 * Writes `use`, `start` and `ask` into each v2 record that has none yet (one made before them): what its login's
 * carried-over subscriptions and the cockpit-wide choices say, but its own Claude Code sign-in (a v2 record's sessions
 * run in its own folders); and `codex` into one without it, the cockpit-wide Codex settings (`codexBefore`). A record
 * that names them, a v1 record and one that can't be read are left as they are. Returns the ids of the agents settled.
 */
export function settleAgentChoices(agentIds: string[], carry: () => MigrationChoices, codexBefore: () => CodexChoices = () => codexChoicesOf(null)): string[] {
  const settled: string[] = []
  // Carried over only when a record needs it: a subscription the user removed later is not made again.
  let choices: MigrationChoices | null = null
  for (const agentId of agentIds) {
    const file = agentRuntimeFile(agentId)
    let raw: unknown
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    const needsChoices = !choicesStored(raw)
    if (!needsChoices && codexStored(raw)) continue
    const parsed = parseAgentRecord(raw, agentId, file)
    if ('problem' in parsed || parsed.record.version !== 2) continue
    if (needsChoices) {
      choices ??= carry()
      const carried = migratedChoices(choices, parsed.record.login)
      // A v2 record ran in its own folders: its Claude Code sessions used its own sign-in, never the home's token.
      writeAgentRuntime({ ...parsed.record, ...carried, use: { ...carried.use, claude: OWN } })
    } else {
      writeAgentRuntime({ ...parsed.record, codex: codexBefore() })
    }
    settled.push(agentId)
  }
  return settled
}

/**
 * settleAgentChoices at boot: a store that can't be read (or any other failure) is said in the log and the carry-over
 * waits for the next start; the host starts all the same, and a session on a subscription says what is wrong.
 */
export function settleAtBoot(agentIds: string[], carry: () => MigrationChoices, log: (line: string) => void): string[] {
  try {
    return settleAgentChoices(agentIds, carry)
  } catch (err) {
    log(`agents: what they run on was not settled (${(err as Error).message}); tried again at the next start`)
    return []
  }
}

/** The id a look gives a subscription it would carry over (a valid id, never stored). */
const plannedId = (cli: string, login: string): string => `sub-${createHash('sha256').update(`planned:${cli}:${login}`).digest('hex').slice(0, 12)}`
