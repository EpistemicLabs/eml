import * as fs from 'node:fs'
import * as path from 'node:path'
import { AGENTS_DIR, CLAUDE_TURN_HOOK_CONFIG, COCKPIT_SKILLS_DIR, CONFIG_DIR, LEGACY_EML_HOOK_CONFIG, MCP_SKILLS_DIR, spaceConfigDir, spaceEmlDir } from '../../../paths.js'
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
  installManagedSkills, listAgentsHookCommand, quote, sendMessageHookCommand, taskHookCommand, turnHookCommand, writeEmlHookConfig, writeTurnHookConfig, type HookCommand,
} from '../shared.js'
import { platform } from '../../platform/index.js'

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
 * Every login (domain/login.ts) has a folder of its own like this one; the
 * home login's is CONFIG_DIR.
 *
 * Files written here, shared by every brain space (writeIsolationFiles):
 *   - turn-hook.json (chmod 600): URL and per-boot token for the turn-state
 *     hook (turn-hook.ts), so the token stays out of the hook command line.
 *     One copy in CONFIG_DIR for every login: a space's settings.json names
 *     it by its path, whichever folder the session runs in.
 * In each login's folder (writeLoginFiles):
 *   - skills/<name>/SKILL.md: the EML skills (consolidate, checkpoint, getting-started) from the
 *     bundled mcp-server plus the cockpit's own (schedule, task-run), refreshed each
 *     boot; a skill of the same name without the managed marker is left alone.
 *   - .claude.json: first-run state pre-seeded (onboarding done, theme) so an
 *     INTERACTIVE spawn opens the session instead of the "Choose the text
 *     style" wizard; per-project trust is seeded by ensureProjectTrusted().
 *     Merged over whatever claude already wrote there (machineID, migrations,
 *     …); user-changeable keys (theme) are only seeded when absent. The theme
 *     is seeded as `auto` — Claude Code then matches the pane's background,
 *     so it follows the cockpit's light/dark theme (see seededClaudeTheme).
 *
 * Per brain space, under spaces/<id>/ of its login's folder or its agent's own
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
  writeClaudeJson(configDir, {
    ...existing,
    hasCompletedOnboarding: true,
    lastOnboardingVersion: claudeVersion(),
    hasAcknowledgedCostThreshold: true,
    // Claude Code's diff sidebar auto-opens on the first file edit when the
    // pane is wide enough; it narrows the conversation column mid-render and
    // leaves wrapped fragments behind. Panes in the cockpit never want it.
    diffSidebarOpen: false,
    theme,
    projects: existing.projects ?? {},
  })
}

/**
 * Mark a project directory as trusted in the app's .claude.json so the TUI
 * doesn't open with the "Do you trust the files in this folder?" dialog.
 * Idempotent; called when a project is registered and before every spawn.
 */
export function ensureProjectTrusted(projectPath: string, configDir: string = CONFIG_DIR): void {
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
 * Write one space's mcp.json, settings.json and EML hook config, the same for every kind of space: in the cockpit's
 * Claude folder, or in `agentConfigDir`, its agent's own. Called once per space on every boot, after
 * writeIsolationFiles (the shared files), and again when its plugins change.
 */
export function writeSpaceFiles(
  spaceId: string,
  turnHookConfig: string,
  host: SpaceHost,
  servers: SpaceServers = { mcpServers: {}, outsideOn: [] },
  agentConfigDir?: string,
): SpaceFiles {
  const dir = agentConfigDir ? runtimeSpaceDir(agentConfigDir, spaceId) : spaceConfigDir(spaceId)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
  const mcpConfig = path.join(dir, 'mcp.json')
  const settings = path.join(dir, 'settings.json')
  const emlConfig = path.join(spaceEmlDir(spaceId), 'config')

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
      hooks: {
        SessionStart: [eml('session-start'), eml('project-block'), entry(taskHookCommand(), TASK_HOOK_OPTIONS)],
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
  return { mcpConfig, settings, emlConfig }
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

/** A space that leaves the cockpit (a shared space removed, brain-space.ts) takes its session files with it, also those in its agent's runtime folder. */
export function removeSpaceFiles(spaceId: string, runtimeConfigDir?: string): void {
  fs.rmSync(spaceConfigDir(spaceId), { recursive: true, force: true })
  fs.rmSync(spaceEmlDir(spaceId), { recursive: true, force: true })
  if (runtimeConfigDir) fs.rmSync(runtimeSpaceDir(runtimeConfigDir, spaceId), { recursive: true, force: true })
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

/** Where a space with an agent keeps its session files: in the agent's own folder. */
const runtimeSpaceDir = (configDir: string, spaceId: string) => path.join(configDir, 'spaces', spaceId)

/** The paths writeSpaceFiles uses under an agent's folder, known before anything is written. */
export function runtimeMcpConfigPath(configDir: string, spaceId: string): string {
  return path.join(runtimeSpaceDir(configDir, spaceId), 'mcp.json')
}

/** Copy skills into an agent's folder: real files, so no agent can change another's through a link. */
export function copyAgentSkills(skills: string[], fromDir: string, configDir: string): void {
  for (const skill of skills) {
    const target = path.join(configDir, 'skills', skill)
    fs.rmSync(target, { recursive: true, force: true })
    fs.cpSync(path.join(fromDir, skill), target, { recursive: true, dereference: true })
  }
}

/**
 * Whether a skill is a link into another agent's folder, through which that agent could change this one's skill.
 * A link the user made to a folder of their own (a skills repository) is theirs to keep.
 */
function linksIntoAnotherAgent(skillsDir: string, entry: fs.Dirent, configDir: string): boolean {
  if (!entry.isSymbolicLink()) return false
  let target: string
  try {
    target = fs.realpathSync(path.join(skillsDir, entry.name))
  } catch {
    return false
  }
  let agents: string
  try {
    agents = fs.realpathSync(AGENTS_DIR)
  } catch {
    return false
  }
  const own = (() => { try { return fs.realpathSync(configDir) } catch { return configDir } })()
  const inside = (dir: string) => target === dir || target.startsWith(dir + path.sep)
  return inside(agents) && !inside(own)
}

/** Where an account folder's own skills folder is set aside when its link is made: the first free name. */
function asideName(dir: string): string {
  const base = path.join(dir, 'skills.before-link')
  for (let i = 1; ; i += 1) {
    const name = i === 1 ? base : `${base}.${i}`
    if (!fs.existsSync(name)) return name
  }
}

/** Whether `link` is a link to the folder `target`. */
function linksTo(link: string, target: string): boolean {
  try {
    return fs.lstatSync(link).isSymbolicLink() && fs.realpathSync(link) === fs.realpathSync(target)
  } catch {
    return false
  }
}

/**
 * An account folder of an agent (agents/<id>/accounts/<sub>/claude-config) sees the skills of the agent's main folder:
 * its skills folder is a link to the main one (a junction on Windows), so a skill added in any folder of the agent
 * shows in all of them. A real skills folder it has is merged first: each skill the main folder lacks is renamed into
 * it, and what is left is set aside as skills.before-link, never deleted. Linked already: nothing changes.
 */
export function linkAgentSkills(mainDir: string, accountDir: string): void {
  const mainSkills = path.join(mainDir, 'skills')
  const skills = path.join(accountDir, 'skills')
  fs.mkdirSync(mainSkills, { recursive: true, mode: 0o700 })
  if (linksTo(skills, mainSkills)) return
  let stat: fs.Stats | null = null
  try { stat = fs.lstatSync(skills) } catch { stat = null }
  if (stat?.isDirectory()) {
    for (const entry of fs.readdirSync(skills)) {
      if (!fs.existsSync(path.join(mainSkills, entry))) fs.renameSync(path.join(skills, entry), path.join(mainSkills, entry))
    }
    if (fs.readdirSync(skills).length === 0) fs.rmdirSync(skills)
    else fs.renameSync(skills, asideName(accountDir))
  } else if (stat) {
    fs.renameSync(skills, asideName(accountDir))
  }
  fs.symlinkSync(mainSkills, skills, platform.os === 'win32' ? 'junction' : 'dir')
}

/**
 * Hold an agent's skills to its list plus the cockpit's managed ones: whatever
 * else is there goes, the managed ones are refreshed. Returns the listed skills
 * that are not there. With 'all' it keeps every skill the agent's folder has (a
 * migrated agent's folder brings the home's skills along) and refreshes the
 * managed ones. Either way a link goes: skills are real files, so no agent can
 * change another's through one.
 */
export function syncAgentSkills(allowed: 'all' | string[], configDir: string): string[] {
  const skillsDir = path.join(configDir, 'skills')
  fs.mkdirSync(skillsDir, { recursive: true })
  if (allowed === 'all') {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (linksIntoAnotherAgent(skillsDir, entry, configDir)) fs.rmSync(path.join(skillsDir, entry.name), { recursive: true, force: true })
    }
    installManagedSkills([MCP_SKILLS_DIR, COCKPIT_SKILLS_DIR], configDir)
    return []
  }
  const managed = [MCP_SKILLS_DIR, COCKPIT_SKILLS_DIR].flatMap((dir) => {
    try {
      return fs.readdirSync(dir).filter((name) => fs.existsSync(path.join(dir, name, 'SKILL.md')))
    } catch {
      return []
    }
  })
  const keep = new Set([...allowed, ...managed])
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!keep.has(entry.name) || linksIntoAnotherAgent(skillsDir, entry, configDir)) fs.rmSync(path.join(skillsDir, entry.name), { recursive: true, force: true })
  }
  installManagedSkills([MCP_SKILLS_DIR, COCKPIT_SKILLS_DIR], configDir)
  return allowed.filter((skill) => !fs.existsSync(path.join(skillsDir, skill, 'SKILL.md')))
}

/**
 * What an agent's sessions start with, written once per boot: the first-run
 * state, the skills, its copy of the turn-hook config, and the space's session
 * files (writeSpaceFiles, as for every space) in its own folder. Nothing here
 * creates the folder: a missing one is the agent's problem to report. On a
 * problem nothing is written and the problem goes to the agent.
 */
export function writeRuntimeFiles(
  runtime: OwnSpaceRuntime,
  spaceId: string,
  turnHookConfig: string,
  host: SpaceHost,
  /** The space's servers (space-plugins.ts); without them, a v1 agent.json's list (a v2 record lists none) and no outside server. */
  plugins?: SpaceServers,
): void {
  const configDir = runtime.configDirs.claude
  const record = runtime.record
  if (!configDir || record === null || !fs.existsSync(configDir)) return
  try {
    // An own runtime's sessions load only what its space switched on: the allowlist holds while the space waits for its carry.
    const { pendingOff: _pending, ...servers } = plugins ?? { mcpServers: record.version === 1 ? allowedMcpServers(record.mcpServers, readAgentMcpDefinitions(runtime.id)) : {}, outsideOn: [] }
    // An account folder links the main folder's skills; they are held to the agent's list there only.
    const mainDir = record.harnesses.claude?.configDir
    const skillsHome = mainDir && mainDir !== configDir && fs.existsSync(mainDir) ? mainDir : configDir
    const missing = syncAgentSkills(record.skills, skillsHome)
    if (skillsHome !== configDir) linkAgentSkills(skillsHome, configDir)
    if (missing.length > 0) throw new Error(`the listed skills ${missing.join(', ')} are not in its folder (run eml-cockpit agent sync-skills)`)
    seedClaudeJson(configDir)
    const hookConfig = path.join(configDir, 'turn-hook.json')
    fs.copyFileSync(turnHookConfig, hookConfig)
    fs.chmodSync(hookConfig, 0o600)
    writeSpaceFiles(spaceId, hookConfig, host, servers, configDir)
    makeTempDir(runtime.tempDir)
  } catch (err) {
    runtime.setProblem((err as Error).message)
  }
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
export function writeIsolationFiles(hookUrl: string, hookToken: string, configDirs: string[] = [CONFIG_DIR]): IsolationFiles {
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
  installManagedSkills([MCP_SKILLS_DIR, COCKPIT_SKILLS_DIR], configDir)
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
 * settings.json in CONFIG_DIR is Claude Code's own user-settings file. Before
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
