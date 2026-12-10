import * as fs from 'node:fs'
import * as path from 'node:path'
import { CLAUDE_TURN_HOOK_CONFIG, LEGACY_EML_HOOK_CONFIG, spaceConfigDir, spaceEmlDir } from '../../../paths.js'
import { makeTempDir } from '../../agent-folders.js'
import { currentVersion } from './runtime.js'
import { readClaudeJson, writeClaudeJson } from './chrome-default.js'
import { claudeThemeMigrated, markClaudeThemeMigrated } from './login.js'
import { HOOK_TOKEN_HEADER } from '../../../domain/agent-provider.js'
import type { OwnSpaceRuntime } from '../../../agent-runtime.js'
import { allowedMcpServers } from '../../../domain/agent-runtime.js'
import { readAgentMcpDefinitions } from '../../agent-records.js'
import type { McpServerConfig, OutsideOn } from '../../../domain/space-plugins.js'
import { allowlistFor, entryOf, uniqueEntries, type McpAllowEntry } from '../../../domain/mcp-allowlist.js'
import { RELAY_PATH } from '../../plugins/mcp-relay.js'
import { pluginIdSchema } from '../../../domain/plugin-manifest.js'
import {
  EML_HOOK_OPTIONS, LEGACY_CURL_CONFIG, LIST_AGENTS_HOOK_OPTIONS, SEND_MESSAGE_HOOK_OPTIONS, TASK_HOOK_OPTIONS, TURN_HOOK_OPTIONS, brainMcpServer, callerHeaders, claudeHook, emlHookCommand, ensureHookNode,
  linkManagedSkills, listAgentsHookCommand, quote, sendMessageHookCommand, taskHookCommand, turnHookCommand, writeEmlHookConfig, writeTurnHookConfig, type HookCommand,
} from '../shared.js'
import { platform } from '../../platform/index.js'
import { noSkillsOff, type SkillOffLists } from '../../../domain/space-skills.js'
import { machineSettingsPath, writeSpaceQwenSettings } from '../qwen/system-settings.js'

/**
 * The app's own Claude environment (decision cockpit-isolation-scope-clarified):
 * everything global to Claude Code — settings, .claude.json, sessions, MCP
 * registration, auth — lives in this CLAUDE_CONFIG_DIR, fully separate from the
 * user's ~/.claude / ~/.claude.json. Sessions themselves run in the user's real
 * projects (cwd = project path), so a project's CLAUDE.md, .claude/settings.json
 * and .claude/settings.local.json load as intended. The brain MCP is injected via
 * --mcp-config; of the MCPs configured anywhere else (user scope in this dir's
 * .claude.json, claude.ai connectors, Claude Code plugins) only those the space
 * switched on load: settings.json names them in allowedMcpServers. A project's own
 * .claude/settings.json may add its .mcp.json servers to that list.
 *
 * Every Claude Code folder is one like this: a subscription's (one per
 * subscription, shared by every agent and space on it), and an agent's main
 * folder, where a space without a choice runs.
 *
 * Files written here, shared by every brain space (writeIsolationFiles):
 *   - turn-hook.json (chmod 600): URL and per-boot token for the turn-state
 *     hook (turn-hook.ts), so the token stays out of the hook command line.
 *     One copy in the cockpit's hooks/ folder, outside every Claude Code
 *     folder: a space's settings.json names it by its path, whichever folder
 *     the session runs in.
 * In each folder (writeLoginFiles):
 *   - skills/<name>: a link to each skill of the library (shared.ts linkManagedSkills), the EML
 *     skills (consolidate, checkpoint, getting-started) from the bundled mcp-server and the
 *     cockpit's own (schedule, task-run) among them, refreshed each boot; a skill of the same
 *     name without the managed marker is left alone.
 *   - .claude.json: first-run state pre-seeded (onboarding done, theme) so an
 *     INTERACTIVE spawn opens the session instead of the "Choose the text
 *     style" wizard; per-project trust is seeded by ensureProjectTrusted().
 *     Merged over whatever claude already wrote there (machineID, migrations,
 *     …); user-changeable keys (theme) are only seeded when absent. The theme
 *     is seeded as `auto` — Claude Code then matches the pane's background,
 *     so it follows the cockpit's light/dark theme (see seededClaudeTheme).
 *
 * Per brain space, in the cockpit's hooks/spaces/<id>/ (spaceConfigDir), outside
 * every Claude Code folder, so a subscription folder holds nothing of one space
 * (writeSpaceFiles, called by brain-space.ts), the same for every kind of space:
 *   - mcp.json (chmod 600): the space's plugin servers and the brain MCP server
 *     (eml_brain), the host's MCP endpoint over HTTP with the space's per-boot MCP
 *     token (brain-mcp.ts); the brain token itself stays in the host.
 *   - settings.json (passed via --settings): allowedMcpServers, the only MCP servers
 *     its sessions load (domain/mcp-allowlist.ts: the brain, mcp.json's servers, the
 *     outside servers on in the space); skips the interactive "Bypass
 *     Permissions mode" acceptance dialog that --dangerously-skip-permissions
 *     otherwise shows on every TUI start; carries the session hooks — turn
 *     state to the host, and the EML hooks (boot, reminder, consolidate at stop) from the bundled
 *     @engramprotocol/mcp-server, reading the space's EML config.
 *     It switches off the skills and Claude Code plugins that are off in the space
 *     (skillOverrides, enabledPlugins; domain/space-skills.ts), only when there are any.
 *   - qwen-settings.json (chmod 600): Qwen Code's system settings for the space's sessions
 *     (qwen/system-settings.ts), the skills off in the space as skills.disabled, the machine's
 *     own system settings taken in.
 *   - <home>/eml/spaces/<id>/config (chmod 600): the host's hook routes and the
 *     space's MCP token for those EML hooks — the app's own EML client config,
 *     never the user's ~/.eml. No brain token in any of them.
 */

/** The shared isolation files of this boot; a space's own files are SpaceFiles. */
export interface IsolationFiles {
  /** The turn-state hook's config (URL + per-boot token, shared.ts writeTurnHookConfig). */
  turnHookConfig: string
}


/** The cockpit's own Claude Code version (runtime.ts) — never the user's install. */
export function claudeVersion(): string {
  return currentVersion() ?? '2.1.0'
}

/** The JSON object in a file, or null when the file is missing, unreadable or not an object. */
function readJsonObject(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Claude Code's own theme for cockpit sessions. `auto` ("match terminal") asks
 * the terminal for its background when a session starts — the pane answers
 * with the cockpit theme's colour, and COLORFGBG (pty-bridge.ts) says the same.
 *
 * Cockpits before the light theme seeded `dark`, which is unreadable on a
 * light pane, so that value is switched to `auto` once (`migrated` records
 * it). Any other value, and a `dark` chosen after the switch, is the user's
 * own /theme choice and stays.
 */
export function seededClaudeTheme(existing: unknown, migrated: boolean): string {
  if (typeof existing !== 'string' || !existing) return 'auto'
  if (existing === 'dark' && !migrated) return 'auto'
  return existing
}

function seedClaudeJson(configDir: string, themeMigrated: boolean = claudeThemeMigrated()): void {
  const existing = readClaudeJson(configDir)
  // A file that cannot be read stays as it is: writing over it would lose the user's choices.
  if (existing === null) return
  const theme = seededClaudeTheme(existing.theme, themeMigrated)
  markClaudeThemeMigrated()
  const seeded: Record<string, unknown> = {
    hasCompletedOnboarding: true,
    lastOnboardingVersion: claudeVersion(),
    hasAcknowledgedCostThreshold: true,
    // Claude Code's diff sidebar auto-opens on the first file edit when the
    // pane is wide enough; it narrows the conversation column mid-render and
    // leaves wrapped fragments behind. Panes in the cockpit never want it.
    diffSidebarOpen: false,
    theme,
    projects: existing.projects ?? {},
  }
  // Written only when something differs: sessions in the folder write the file too.
  if (Object.entries(seeded).every(([key, value]) => existing[key] === value)) return
  writeClaudeJson(configDir, { ...existing, ...seeded })
}

/**
 * Mark a project directory as trusted in the app's .claude.json so the TUI
 * doesn't open with the "Do you trust the files in this folder?" dialog.
 * Idempotent; called when a project is registered and before every spawn.
 */
export function ensureProjectTrusted(projectPath: string, configDir: string): void {
  const existing = readClaudeJson(configDir)
  if (existing === null) return
  const projects = { ...((existing.projects as Record<string, unknown>) ?? {}) }
  const current = (projects[projectPath] as Record<string, unknown>) ?? {}
  if (current.hasTrustDialogAccepted === true) return
  projects[projectPath] = { ...current, hasTrustDialogAccepted: true }
  writeClaudeJson(configDir, { ...existing, projects })
}

/** How much of an API key Claude Code keeps to remember that the user approved it (its customApiKeyResponses). */
const APPROVED_KEY_TAIL = 20

/**
 * Approve an Anthropic API key in the folder's .claude.json, as Claude Code does when the user answers Yes to
 * "Detected a custom API key in your environment": else a session that gets the key as ANTHROPIC_API_KEY opens with
 * that question, and its default answer is No. Claude Code keeps only the key's last 20 characters, and so does this.
 * Idempotent; called before every launch on an Anthropic API.
 */
export function ensureApiKeyApproved(apiKey: string, configDir: string): void {
  const existing = readClaudeJson(configDir)
  if (existing === null) return
  const tail = apiKey.slice(-APPROVED_KEY_TAIL)
  const responses = (existing.customApiKeyResponses && typeof existing.customApiKeyResponses === 'object' ? existing.customApiKeyResponses : {}) as Record<string, unknown>
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])
  const approved = list(responses.approved)
  const rejected = list(responses.rejected)
  if (approved.includes(tail) && !rejected.includes(tail)) return
  writeClaudeJson(configDir, {
    ...existing,
    customApiKeyResponses: { ...responses, approved: approved.includes(tail) ? approved : [...approved, tail], rejected: rejected.filter((r) => r !== tail) },
  })
}

export { HOOK_TOKEN_HEADER, brainMcpServer }

/** The files a brain space's sessions start with (brain-space.ts). */
export interface SpaceFiles {
  /** --mcp-config: the brain MCP endpoint with this space's MCP token. */
  mcpConfig: string
  /** --settings: the session hooks, with the EML hooks reading `emlConfig`. */
  settings: string
  /** EML client config of this space for those hooks (the host's hook routes + the space's MCP token). */
  emlConfig: string
  /** Qwen Code's system settings for this space's sessions (QWEN_CODE_SYSTEM_SETTINGS_PATH): the skills off in it. */
  qwenSettings: string
}

/** What a space's session files point at: the host's brain MCP endpoint and hook routes, with the space's per-boot MCP token. */
export interface SpaceHost {
  mcpUrl: string
  hooksUrl: string
  mcpToken: string
}

/** What a space's sessions may load beside the brain: its plugin servers (mcp.json) and the outside servers on in it. */
export interface SpaceServers {
  mcpServers: Record<string, unknown>
  outsideOn: OutsideOn[]
  /** While the space's outside servers are not carried over yet: its sessions load every one but these (application/space-plugins.ts). */
  pendingOff?: string[]
  /** The servers of the projects' own .mcp.json switched on in the space: allowed, and enabled so Claude Code asks nothing. */
  projectOn?: Array<{ name: string; url?: string }>
  /** The names of the project servers switched off in the space: disabled, which touches .mcp.json servers only. */
  projectOff?: string[]
}

/**
 * Which MCP servers a space's sessions load, as settings.json says it: the allowlist, never left out (that would allow
 * every server); while the space's outside servers are not carried over yet, no allowlist and those switched off
 * denied by name, so what loads there stays as it is until its on list is written. The project servers' switches
 * apply either way.
 */
function mcpServerRules(host: SpaceHost, mcpServers: Record<string, unknown>, servers: SpaceServers): Record<string, unknown> {
  const projectOn = servers.projectOn ?? []
  const projectOff = servers.projectOff ?? []
  const project = {
    // Claude Code asks the user to approve a project's .mcp.json server unless its name is enabled; the allowlist alone does not skip that.
    ...(projectOn.length > 0 ? { enabledMcpjsonServers: [...new Set(projectOn.map((server) => server.name))] } : {}),
    // Beats a project that allows its server itself, and touches .mcp.json servers only: a plugin of the same name stays.
    ...(projectOff.length > 0 ? { disabledMcpjsonServers: projectOff } : {}),
  }
  if (servers.pendingOff) return { ...(servers.pendingOff.length > 0 ? { deniedMcpServers: servers.pendingOff.map((serverName) => ({ serverName })) } : {}), ...project }
  // Its problems (an outside server whose address is unknown) reach the log through the space's plugin files (space-plugins.ts).
  return {
    allowedMcpServers: allowlistFor({ brainUrl: host.mcpUrl, pluginServers: mcpServers, outsideOn: servers.outsideOn, projectOn }).entries,
    ...project,
  }
}

/**
 * Write one space's mcp.json, settings.json, qwen-settings.json and EML hook config, the same for every kind of space,
 * in hooks/spaces/<id>/ (spaceConfigDir). Called once per space on every boot, after writeIsolationFiles (the shared
 * files), and again when its plugins or its skills change.
 */
export function writeSpaceFiles(
  spaceId: string,
  turnHookConfig: string,
  host: SpaceHost,
  servers: SpaceServers = { mcpServers: {}, outsideOn: [] },
  skills: SkillOffLists = noSkillsOff(),
): SpaceFiles {
  const dir = spaceConfigDir(spaceId)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
  const mcpConfig = path.join(dir, 'mcp.json')
  const settings = path.join(dir, 'settings.json')
  const emlConfig = path.join(spaceEmlDir(spaceId), 'config')
  const qwenSettings = path.join(dir, 'qwen-settings.json')

  writeEmlHookConfig(emlConfig, host.hooksUrl, host.mcpToken)
  const mcpServers = { ...withCaller(servers.mcpServers, host), eml_brain: brainMcpServer(host.mcpUrl, host.mcpToken) }
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers }), { mode: 0o600 })
  fs.chmodSync(mcpConfig, 0o600)
  const entry = (cmd: HookCommand, options: Record<string, unknown>) => ({ hooks: [claudeHook(cmd, platform.os, options)] })
  const turn = entry(turnHookCommand(turnHookConfig), TURN_HOOK_OPTIONS)
  const eml = (hook: Parameters<typeof emlHookCommand>[0], flags: string[] = []) =>
    entry(emlHookCommand(hook, emlConfig, false, flags), EML_HOOK_OPTIONS)
  // The project block (mcp-server hooks/project-block.ts): a second SessionStart
  // command, so its own output limit, on every source (startup, resume,
  // compact, clear). It brings the session's project, so the reminder drops
  // its guess from the working directory. The task hook (task-hook.ts) a third:
  // the session's task.
  fs.writeFileSync(
    settings,
    JSON.stringify({
      skipDangerousModePermissionPrompt: true,
      ...mcpServerRules(host, mcpServers, servers),
      ...skillRules(skills),
      hooks: {
        SessionStart: [eml('session-start'), eml('mission-block'), entry(taskHookCommand(), TASK_HOOK_OPTIONS)],
        UserPromptSubmit: [turn, eml('user-prompt-submit', ['--no-cwd-nudge'])],
        // The EML stop hook may block the stop once to consolidate (mcp-server hooks/compaction.ts).
        Stop: [turn, eml('stop')],
        // Every notification type reaches the host; turn-state.ts decides which
        // mean "waiting" and logs the others, so a new type shows up in host.log.
        Notification: [turn],
        // SendMessage only reaches a running session; the host wakes a stopped one (send-message-hook.ts).
        PreToolUse: [{ matcher: 'SendMessage', ...entry(sendMessageHookCommand(), SEND_MESSAGE_HOOK_OPTIONS) }],
        // ListAgents shows running sessions only; the host adds the stopped ones and what each is about (list-agents-hook.ts).
        PostToolUse: [{ matcher: 'ListAgents', ...entry(listAgentsHookCommand(), LIST_AGENTS_HOOK_OPTIONS) }],
      },
    }, null, 2),
    { mode: 0o600 },
  )
  fs.chmodSync(settings, 0o600)
  const machine = machineSettingsPath(platform.os)
  const qwen = writeSpaceQwenSettings(qwenSettings, skills.qwen, machine)
  if (qwen.merged) process.stderr.write(`[isolation] space ${spaceId}: its Qwen Code settings take in the machine's ${machine}\n`)
  if (qwen.problem) process.stderr.write(`[isolation] space ${spaceId}: ${qwen.problem}\n`)
  return { mcpConfig, settings, emlConfig, qwenSettings }
}

/** The skills and Claude Code plugins off in a space, as settings.json says it: each key only when it holds something. */
function skillRules(skills: SkillOffLists): Record<string, unknown> {
  const { skillOverrides, enabledPlugins } = skills.claude
  return {
    ...(Object.keys(skillOverrides).length > 0 ? { skillOverrides } : {}),
    ...(Object.keys(enabledPlugins).length > 0 ? { enabledPlugins } : {}),
  }
}

/**
 * The space's servers as Claude Code takes them: a server that needs its caller (domain/space-plugins.ts
 * McpServerConfig `caller`) gets the space's MCP token and the session id as headers, and the flag goes. Only an
 * entry for this cockpit's plugin relay (<cockpit>/mcp-relay/plugin/<id>, the cockpit being where its brain endpoint
 * is): an entry from elsewhere, an agent's own MCP file among them, never gets them by saying `caller`.
 */
function withCaller(servers: Record<string, unknown>, host: SpaceHost): Record<string, unknown> {
  // Without a brain endpoint address there is no relay to tell apart: no entry gets the headers.
  const relay = URL.canParse(host.mcpUrl) ? `${new URL(host.mcpUrl).origin}${RELAY_PATH}/plugin/` : null
  return Object.fromEntries(Object.entries(servers).map(([name, config]) => {
    if (!relay || !isCallerEntry(config) || !config.url.startsWith(relay) || !pluginIdSchema.safeParse(config.url.slice(relay.length)).success) return [name, config]
    const { caller: _caller, ...entry } = config
    return [name, { ...entry, headers: { ...entry.headers, ...callerHeaders(host.mcpToken) } }]
  }))
}

const isCallerEntry = (config: unknown): config is Extract<McpServerConfig, { caller?: true }> =>
  typeof config === 'object' && config !== null && (config as { caller?: unknown }).caller === true && typeof (config as { url?: unknown }).url === 'string'

/** A space that leaves the cockpit (a shared space removed, brain-space.ts) takes its session files with it. */
export function removeSpaceFiles(spaceId: string): void {
  fs.rmSync(spaceConfigDir(spaceId), { recursive: true, force: true })
  fs.rmSync(spaceEmlDir(spaceId), { recursive: true, force: true })
}

/** A session's servers: the listed ones (all, for null) and always the brain, and the extra ones it is given. */
export function limitMcpServers(
  config: { mcpServers: Record<string, unknown> },
  allowed: string[] | null,
  extra: Record<string, unknown> = {},
): { mcpServers: Record<string, unknown> } {
  const mcpServers = Object.fromEntries(
    Object.entries(config.mcpServers).filter(([name]) => allowed === null || name === 'eml_brain' || allowed.includes(name)),
  )
  return { mcpServers: { ...mcpServers, ...extra } }
}

/**
 * The settings.json of a session given servers beside its space's (a channel job's bridge): its space's, with those
 * allowed too, beside it. Owner-only, as the space's.
 */
export function writeLimitedSettings(spaceSettings: string, sessionId: string, extra: Record<string, unknown>): string {
  const settings = JSON.parse(fs.readFileSync(spaceSettings, 'utf8')) as Record<string, unknown>
  const file = path.join(path.dirname(spaceSettings), `settings-${sessionId}.json`)
  // A space without an allowlist (its outside servers not carried over yet) loads every server: the extra ones too.
  const allowed = Array.isArray(settings.allowedMcpServers)
    ? { allowedMcpServers: uniqueEntries([...(settings.allowedMcpServers as McpAllowEntry[]), ...Object.entries(extra).map(([name, config]) => entryOf(name, config))]) }
    : {}
  fs.writeFileSync(file, JSON.stringify({ ...settings, ...allowed }, null, 2), { mode: 0o600 })
  fs.chmodSync(file, 0o600)
  return file
}

/** The mcp.json of a session limited to `allowed`, beside its space's. Owner-only: it holds the same secrets. */
export function writeLimitedMcpConfig(spaceMcpConfig: string, sessionId: string, allowed: string[] | null, extra: Record<string, unknown> = {}): string {
  const config = JSON.parse(fs.readFileSync(spaceMcpConfig, 'utf8')) as { mcpServers: Record<string, unknown> }
  const file = path.join(path.dirname(spaceMcpConfig), `mcp-${sessionId}.json`)
  fs.writeFileSync(file, JSON.stringify(limitMcpServers(config, allowed, extra), null, 2), { mode: 0o600 })
  fs.chmodSync(file, 0o600)
  return file
}

/**
 * What an agent's sessions in a space start with, written once per boot and when its plugins change: the space's
 * session files (writeSpaceFiles, as for every space) and its agent's temp folder. Nothing is written into a Claude
 * Code folder: its first-run state and the managed skills are the same for every agent on it (writeIsolationFiles).
 * On a problem the problem goes to the agent.
 */
export function writeRuntimeFiles(
  runtime: OwnSpaceRuntime,
  spaceId: string,
  turnHookConfig: string,
  host: SpaceHost,
  /** The space's servers (space-plugins.ts); without them, a v1 agent.json's list (a v2 record lists none) and no outside server. */
  plugins?: SpaceServers,
  /** The skills off in the space (application/space-skills.ts); none without them. */
  skills?: SkillOffLists,
): SpaceFiles {
  const record = runtime.record
  let servers: SpaceServers = { mcpServers: {}, outsideOn: [] }
  try {
    // An own runtime's sessions load only what its space switched on: the allowlist holds while the space waits for its carry.
    const { pendingOff: _pending, ...own } = plugins ?? { mcpServers: record?.version === 1 ? allowedMcpServers(record.mcpServers, readAgentMcpDefinitions(runtime.id)) : {}, outsideOn: [] }
    servers = own
    if (record) makeTempDir(runtime.tempDir)
  } catch (err) {
    runtime.setProblem((err as Error).message)
  }
  return writeSpaceFiles(spaceId, turnHookConfig, host, servers, skills)
}

/** Whether Claude Code holds a login in this folder: read from its file, without starting `claude`, no value leaves here. */
export function agentLoginStatus(configDir: string): { state: string; expiresAt: string | null; changedAt: string | null } {
  if (platform.os === 'darwin') return { state: 'unknown here (macOS keeps it in the keychain)', expiresAt: null, changedAt: null }
  const file = path.join(configDir, '.credentials.json')
  const stored = readJsonObject(file)
  const oauth = stored?.claudeAiOauth as { accessToken?: unknown; refreshToken?: unknown; expiresAt?: unknown } | undefined
  if (!oauth?.accessToken || !oauth.refreshToken) return { state: 'none, run /login in a session of this space', expiresAt: null, changedAt: null }
  return {
    state: 'stored',
    expiresAt: typeof oauth.expiresAt === 'number' ? new Date(oauth.expiresAt).toISOString() : null,
    changedAt: fs.statSync(file).mtime.toISOString(),
  }
}

/**
 * Write the files every space shares: the turn-hook config with the token, and
 * the files of each login's folder (writeLoginFiles). The per-space files
 * (mcp.json, settings.json, EML hook config) follow in writeSpaceFiles.
 */
export function writeIsolationFiles(hookUrl: string, hookToken: string, configDirs: string[]): IsolationFiles {
  fs.mkdirSync(path.dirname(CLAUDE_TURN_HOOK_CONFIG), { recursive: true, mode: 0o700 })
  ensureHookNode()
  writeTurnHookConfig(CLAUDE_TURN_HOOK_CONFIG, hookUrl, hookToken)
  // Read once: the first folder seeded marks the theme switch as done for the others.
  const themeMigrated = claudeThemeMigrated()
  for (const configDir of configDirs) writeLoginFiles(configDir, themeMigrated)
  return { turnHookConfig: CLAUDE_TURN_HOOK_CONFIG }
}

/** A login's folder, created owner-only when it is new: the skills, the seeded .claude.json, no stale host files. */
export function writeLoginFiles(configDir: string, themeMigrated: boolean = claudeThemeMigrated()): void {
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 })
  linkManagedSkills(configDir)
  seedClaudeJson(configDir, themeMigrated)

  // Before spaces, mcp.json and eml/config sat here carrying the brain token
  // — stale copies of a secret, so they go.
  // So did the curl config of the turn-state hooks up to 0.17.19.
  for (const legacy of [path.join(configDir, 'mcp.json'), LEGACY_EML_HOOK_CONFIG, path.join(configDir, LEGACY_CURL_CONFIG)]) {
    fs.rmSync(legacy, { force: true })
  }
  removeLegacyHostHooks(path.join(configDir, 'settings.json'))
}

/**
 * settings.json in a Claude Code folder is Claude Code's own user-settings file. Before
 * spaces (≤ 0.17.3) the host wrote its session hooks into it: the EML hooks
 * reading the removed eml/config, and the turn-state curl hooks posting to the
 * host's /api/hook (with the token in the URL up to 0.17.1, via hook-curl.conf
 * from 0.17.2). Claude Code still loads the file next to the space's
 * --settings, so those hooks ran on in every session — the curl ones doubled
 * the turn-state posts, the EML ones named the cli.js of the version installed
 * back then, which an update removes, so every prompt showed a MODULE_NOT_FOUND
 * hook error. The host's commands are recognised by what every version wrote
 * (the legacy config path, the loopback /api/hook URL) and removed one by one;
 * what Claude Code wrote itself since (model, permissions, its own hooks, also
 * inside the same matcher group) stays. A file left with nothing but the
 * host's skipDangerousModePermissionPrompt goes.
 */
function removeLegacyHostHooks(settingsFile: string): void {
  const settings = readJsonObject(settingsFile)
  if (!settings) return
  const events = settings.hooks
  if (!events || typeof events !== 'object' || Array.isArray(events)) return

  const legacyEmlConfig = `--config ${quote(LEGACY_EML_HOOK_CONFIG)}`
  const hostHookUrl = /--data-binary @- 'http:\/\/127\.0\.0\.1:\d+\/api\/hook['?]/
  const isHostCommand = (h: unknown) => {
    const command = (h as { command?: unknown } | null)?.command
    return typeof command === 'string' && (command.includes(legacyEmlConfig) || hostHookUrl.test(command))
  }

  let changed = false
  for (const [event, entries] of Object.entries(events as Record<string, unknown>)) {
    if (!Array.isArray(entries)) continue
    const kept: unknown[] = []
    for (const entry of entries) {
      const commands = (entry as { hooks?: unknown } | null)?.hooks
      if (!Array.isArray(commands)) { kept.push(entry); continue }
      const own = commands.filter((h) => !isHostCommand(h))
      if (own.length === commands.length) { kept.push(entry); continue }
      changed = true
      if (own.length > 0) kept.push({ ...(entry as object), hooks: own })
    }
    if (kept.length > 0) (events as Record<string, unknown>)[event] = kept
    else delete (events as Record<string, unknown>)[event]
  }
  if (!changed) return
  if (Object.keys(events).length === 0) delete settings.hooks

  const own = Object.keys(settings).filter((k) => k !== 'skipDangerousModePermissionPrompt')
  if (own.length === 0) {
    fs.rmSync(settingsFile, { force: true })
    return
  }
  // Claude Code reads this file on every session start: replace it atomically, keeping its
  // mode. If that fails, the stale hooks stay for another boot — better than a host that does not start.
  const tmp = `${settingsFile}.${process.pid}.tmp`
  try {
    const mode = fs.statSync(settingsFile).mode & 0o777
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode })
    fs.renameSync(tmp, settingsFile)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    process.stderr.write(`[isolation] could not rewrite ${settingsFile}: ${(err as Error).message}\n`)
  }
}
