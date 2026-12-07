import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { choicesStored, codexStored, parseAgentRecord, type CodexChoices } from '../domain/agent-runtime.js'
import type { SessionLogin } from '../domain/login.js'
import { migratedChoices, type MigrationChoices } from '../domain/runtime-migration.js'
import { KIND_NAMES, OWN, endpointHost, nameOf } from '../domain/subscription.js'
import type { SubscriptionStore } from '../application/subscriptions.js'
import type { CockpitWideChoices } from '../application/agents.js'
import { readDefaultProvider, writeDefaultProvider } from '../provider-settings.js'
import { readClaudeLogin, readLoginMode, readPermissionMode, writePermissionMode } from './providers/claude/login.js'
import { codexChoicesOf, codexSettings, readCodexSettings } from './providers/codex/settings.js'
import { qwenEndpointSet, qwenSettings, readQwenApiKey, readQwenSettings } from './providers/qwen/settings.js'
import { agentRuntimeFile, writeAgentRuntime } from './agent-records.js'

/**
 * The move from the cockpit-wide settings and the logins to per-agent choices and subscriptions (domain/subscription.ts):
 *
 *   - the CLI new sessions started with and the permission modes (Settings › Models of before, agents.json) become each agent's
 *     `start` and `ask` (off only when every CLI acted without asking), Codex's network in the sandbox and reasoning effort (Settings › About) its `codex`;
 *   - the home login's setup-token in token mode becomes a Claude Code subscription, and the Qwen Code endpoint of each
 *     login an API: the agents on that login run on them.
 *
 * Each carried-over subscription remembers its login (`fromLogin`), so carrying over again adds nothing. The old files
 * stay as they are: the migration's undo and a space whose agent has no runtime of its own still read them.
 */

/** The cockpit-wide choices of before, with a subscription per login for what its sign-in or endpoint was. */
export function carryOverChoices(store: SubscriptionStore, logins: SessionLogin[], options: { write: boolean } = { write: true }): MigrationChoices {
  // Once per login and CLI: what was carried over is its subscription, or nothing once the user removed it. A look
  // (`write` false) plans the same in memory: the subscription it would make, by an id it would not keep.
  const carried = (cli: 'claude' | 'qwen', login: string, make: () => string): string | undefined => {
    const found = store.list().find((s) => s.cli === cli && s.fromLogin === login)?.id
    if (found || store.wasCarried(cli, login)) return found
    return options.write ? make() : plannedId(cli, login)
  }
  const claudeByLogin: Record<string, string> = {}
  const token = readLoginMode() === 'token' ? readClaudeLogin() : null
  if (token) {
    const id = carried('claude', 'home', () => store.add({ cli: 'claude', kind: 'token', name: KIND_NAMES.token, label: null, who: null, fromLogin: 'home' }, { token }).id)
    if (id) claudeByLogin.home = id
  }
  const qwenByLogin: Record<string, string> = {}
  for (const login of logins) {
    const endpoint = readQwenSettings(login)
    if (!qwenEndpointSet(endpoint)) continue
    const apiKey = readQwenApiKey(login)
    const id = carried('qwen', login.id, () => store.add(
      { cli: 'qwen', kind: 'api', name: nameOf(endpoint.model, endpointHost(endpoint.baseUrl)) ?? KIND_NAMES.api, label: endpoint.model, who: endpointHost(endpoint.baseUrl), endpoint: { baseUrl: endpoint.baseUrl, model: endpoint.model }, fromLogin: login.id },
      apiKey ? { apiKey } : {},
    ).id)
    if (id) qwenByLogin[login.id] = id
  }
  return { start: readDefaultProvider() ?? 'claude', ask: askedBefore(), codex: codexChoicesOf(null), claudeByLogin, qwenByLogin }
}

/**
 * "Ask before risky actions" from the permission modes of before, the safer way: it is off only when every agent CLI
 * acted without asking (Claude Code bypassPermissions, Codex and Qwen Code off), so no CLI that asked stops asking.
 */
function askedBefore(): boolean {
  const bypassed = readPermissionMode() === 'bypassPermissions' && readCodexSettings().permissionMode === 'off' && readQwenSettings().permissionMode === 'off'
  return !bypassed
}

/**
 * Writes `use`, `start` and `ask` into each v2 record that has none yet (one made before them): what its login's
 * carried-over subscriptions and the choices of before say, but its own Claude Code sign-in (its sessions ran in its
 * own folders); and `codex` into one without it, the Codex settings of
 * before (`codexBefore`). A record that names them, a v1 record and one that can't be read are left as they are.
 * Returns the ids of the agents settled.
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

/** Whether every agent CLI asks before risky actions (none on Claude Code bypassPermissions, Codex or Qwen Code off). */
function everyCliAsks(): boolean {
  return readPermissionMode() !== 'bypassPermissions' && readCodexSettings().permissionMode !== 'off' && readQwenSettings().permissionMode !== 'off'
}

/**
 * The cockpit-wide choices an agent without a runtime of its own runs on (agents.json): the CLI new sessions start
 * with, and "ask" for every agent CLI at once: on only when every CLI asks; set on, each CLI that acts without asking
 * asks in its auto mode; set off, Claude Code bypassPermissions, Codex and Qwen Code off.
 */
export const cockpitWideChoices: CockpitWideChoices = {
  // On only when every agent CLI asks: what the switch shows is what each of its sessions does.
  read: () => ({ start: readDefaultProvider() ?? 'claude', ask: everyCliAsks() }),
  write(change) {
    if (change.start !== undefined) writeDefaultProvider(change.start)
    if (change.ask === false) {
      writePermissionMode('bypassPermissions')
      codexSettings.write({ permissionMode: 'off' })
      qwenSettings.write({ permissionMode: 'off' })
    } else if (change.ask === true) {
      if (readPermissionMode() === 'bypassPermissions') writePermissionMode('auto')
      if (readCodexSettings().permissionMode === 'off') codexSettings.write({ permissionMode: 'auto' })
      if (readQwenSettings().permissionMode === 'off') qwenSettings.write({ permissionMode: 'auto' })
    }
  },
}
