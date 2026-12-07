import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  AgentProvider, AgentRuntime, Capability, IsolationContext, LaunchRequest, LaunchSpec, ProviderCapabilities, SessionAgentRuntime, SessionRef, SessionSpace, SessionSummary,
  TurnSignal,
} from '../../../domain/agent-provider.js'
import { type LoginAccount, type SessionLogin } from '../../../domain/login.js'
import { folderFor, type FolderSet } from '../../../domain/folder-set.js'
import type { ModelOption, SessionRuntimeFactory, SessionRuntimeKind } from '../../../domain/session-runtime.js'
import { COCKPIT_SKILLS_DIR, MCP_SKILLS_DIR, QWEN_CONFIG_DIR } from '../../../paths.js'
import {
  COCKPIT_MCP_SERVER, EML_HOOK_CONFIG_ENV, EML_HOOK_OPTIONS, MCP_TOKEN_ENV, TASK_HOOK_OPTIONS, TURN_HOOK_OPTIONS,
  agentTempEnv, emlHookCommand, ensureHookNode, chatCapabilities, installManagedSkills, noMessageInTerminal, shellLine, spacesOfHome, taskHookCommand, turnHookCommand,
  writeTurnHookConfig, type HookCommand,
} from '../shared.js'
import { asAgentRuntime } from '../managed-runtime.js'
import { createQwenChatRuntimes } from './chat-runtime.js'
import { findChat } from './chats.js'
import { qwenRuntime } from './runtime.js'
import { readChatSummary } from './session-summary.js'
import { qwenEndpointOf, qwenEndpointSet, qwenModeOf, qwenSandboxed, qwenSettings, readQwenSettings } from './settings.js'
import { envHeaders, qwenPluginEntries, qwenServerArgs } from './plugin-servers.js'
import { qwenEnv } from './env.js'
import type { McpServerConfig } from '../../../domain/space-plugins.js'

/**
 * Qwen Code as an agent provider, for open and own models behind an
 * OpenAI-compatible endpoint (decision open-models-via-qwen-code-provider).
 *
 * Shaped like the Codex adapter: the app's own Qwen environment is one
 * directory per login (domain/login.ts), QWEN_HOME = the login's qwen folder
 * (the home login's: <home>/qwen-config) — settings.json, the chats and Qwen
 * Code's own state live there, fully separate from the user's ~/.qwen.
 * Sessions run in the user's real projects (cwd = project path), with the Qwen
 * home and endpoint of their space's login; a session's conversation stays in
 * the home of the login it started on. A space whose agent has a runtime of its
 * own (agent-runtime.ts) runs in that agent's Qwen folder instead, the one its
 * record names (prepareRuntime); without one the agent runs no Qwen Code.
 *
 * Every Qwen home gets the same files below, and one Qwen home serves every
 * brain space on its login (or of its agent), so nothing written here names a brain. A session gets its space through its environment: the space's
 * per-boot MCP token (COCKPIT_MCP_TOKEN) and its session id, which Qwen Code
 * puts into the headers to the host's MCP endpoints (settings.json
 * expands ${VAR} from the session's env), and EML_HOOK_CONFIG, the path of the
 * space's EML hook config. No brain token reaches a session.
 *
 * Files written here, into each login's Qwen home:
 *   - settings.json: telemetry, Qwen Code's own update check, prompt
 *     suggestions and its own memory off (the brain is the memory): the managed
 *     auto-memory and its dream, the skills it would write itself, and its memory
 *     tools (save_memory writes QWEN.md);
 *     Qwen Code's own scrolling viewport, which survives a pane resize; the
 *     brain MCP server (eml_brain) and the cockpit's own session tools
 *     (cockpit, the host's endpoint for terminal sessions) trusted and their
 *     tools loaded up front; the hooks. Qwen Code keeps its own state in the same file, so only these keys
 *     are replaced. No token in it.
 *   - turn-hook.json (chmod 600): URL and per-boot token for the turn-state hook.
 *   - skills/<name>/SKILL.md: the EML skills and the cockpit's own.
 *
 * The model endpoint (base URL, model, optional key) is the login's setting
 * (settings.ts) and reaches the session as OPENAI_* in its environment. The
 * key is then readable by the model's shell commands; a keyless local
 * endpoint has no such exposure.
 *
 * Environment: Qwen Code hands its whole environment to every stdio MCP server
 * it starts, so the process gets only the names env.ts lists (launch envOnly),
 * and a stdio server's entry blanks those of the session (plugin-servers.ts).
 *
 * A session runs in the chat through Qwen Code's SDK
 * (chat-runtime.ts), workers too, and can be sent a message
 * there. With Settings › Advanced › Terminal fallback on, the user can open one in a
 * terminal instead (launch below): the same home, hooks and MCP servers either way.
 *
 * Sandbox: on macOS Qwen Code's sandbox-exec profile for every mode but off. On
 * Linux none, as for Claude Code: Qwen Code's own Linux sandboxes do not fit (its
 * tool sandbox refuses MCP servers and SDK sessions, its container sandbox needs
 * Docker), so a session there runs on its classifier alone in auto (decision
 * qwen-linux-unattended-classifier-only).
 */

/** settings.json of a Qwen home: what the cockpit writes there, the MCP servers included. */
export const qwenSettingsFile = (qwenHome: string) => path.join(qwenHome, 'settings.json')
const settingsJson = qwenSettingsFile
const turnHookConfig = (qwenHome: string) => path.join(qwenHome, 'turn-hook.json')
/** Which entries of settings.json are plugin servers, so the next write replaces exactly those. */
const pluginServersFile = (qwenHome: string) => path.join(qwenHome, 'plugin-servers.json')

/** Qwen Code's own memory tools: save_memory writes QWEN.md, the others its managed memory. Never in a session. */
const MEMORY_TOOLS = ['save_memory', 'manage_memory', 'search_memory']

/** Qwen Code's sandbox-exec profile has five slots for extra writable folders (INCLUDE_DIR_0..4). */
const MAX_INCLUDE_DIRS = 5

type Json = Record<string, unknown>

function readSettings(qwenHome: string): Json {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsJson(qwenHome), 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Json : {}
  } catch {
    return {}
  }
}

/** `patch` merged into `base`, objects key by key; anything else replaces. */
function merge(base: Json, patch: Json): Json {
  const out: Json = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    const current = out[key]
    out[key] = value && typeof value === 'object' && !Array.isArray(value) && current && typeof current === 'object' && !Array.isArray(current)
      ? merge(current as Json, value as Json)
      : value
  }
  return out
}

/** The Qwen homes of every login known this boot (prepare, prepareFolderSet); the home login's always. */
const qwenHomes = new Set<string>([QWEN_CONFIG_DIR])
/** The Qwen homes of the agents' own runtimes written this boot (prepareRuntime). */
const ownHomes = new Set<string>()
/** The spaces' plugin servers as last written, for a home written after that. */
let pluginServers: Record<string, Record<string, McpServerConfig>> = {}
/** The runtime of each space that has one of its own, as last written. */
let ownRuntimes: Record<string, FolderSet> = {}
/** The plugin servers each settings.json holds now, by space (writeQwenPluginServers). */
let pluginServerNames: Record<string, string[]> = {}

/**
 * Writes the spaces' plugin servers into the settings.json of the Qwen homes; a session starts only its own space's
 * (plugin-servers.ts, --allowed-mcp-server-names). A login's home gets the servers of every space on a login: such a
 * space may move to another login at any time. An agent's own home gets its own spaces' only (`runtimes`: the runtime
 * of each space that has one), never another agent's; an agent's own folder that is a login's home gets both. Called at boot once the spaces are open and after every change
 * of a space's plugins.
 */
export function writeQwenPluginServers(bySpace: Record<string, Record<string, McpServerConfig>>, runtimes: Record<string, FolderSet> = {}): void {
  pluginServers = bySpace
  ownRuntimes = runtimes
  for (const qwenHome of new Set([...qwenHomes, ...ownHomes])) writeHomeServers(qwenHome)
  pluginServerNames = qwenPluginEntries(bySpace).names
}

/** The plugin servers one home holds (shared.ts spacesOfHome): a login's, an agent's own, or both. */
function writeHomeServers(qwenHome: string): void {
  const { servers, names } = qwenPluginEntries(pluginServers)
  const held = new Set(spacesOfHome(Object.keys(pluginServers), ownRuntimes, 'qwen', qwenHome, qwenHomes.has(qwenHome)).flatMap((spaceId) => names[spaceId] ?? []))
  writePluginEntries(qwenHome, Object.fromEntries(Object.entries(servers).filter(([name]) => held.has(name))))
}

function writePluginEntries(qwenHome: string, servers: Json): void {
  // Without Qwen Code set up there (prepare writes settings.json) there is nothing to start.
  if (!fs.existsSync(settingsJson(qwenHome))) return
  let previous: string[] = []
  try { previous = JSON.parse(fs.readFileSync(pluginServersFile(qwenHome), 'utf8')) as string[] } catch { /* none yet */ }
  const settings = readSettings(qwenHome)
  const current = settings.mcpServers && typeof settings.mcpServers === 'object' ? { ...settings.mcpServers as Json } : {}
  for (const name of previous) delete current[name]
  writeSettings(qwenHome, { ...settings, mcpServers: { ...current, ...servers } })
  fs.writeFileSync(pluginServersFile(qwenHome), JSON.stringify(Object.keys(servers)), { mode: 0o600 })
}

function writeSettings(qwenHome: string, settings: Json): void {
  const file = settingsJson(qwenHome)
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
  fs.chmodSync(file, 0o600)
}

/** The Qwen home a space's sessions run in; refused for an agent with folders of its own but none for Qwen Code. */
function qwenHomeOf(space: Pick<SessionSpace, 'login' | 'runtime'>): string {
  const qwenHome = folderFor(space, 'qwen')
  if (!qwenHome) throw new Error('This agent has no Qwen Code folder of its own, so it cannot run Qwen Code.')
  return qwenHome
}

/** Where a session's chat is filed: in the Qwen home of the login it started on. */
function chatOf(session: SessionRef): string | null {
  const qwenHome = folderFor(session, 'qwen')
  return session.providerSessionId && qwenHome ? findChat(session.providerSessionId, qwenHome) : null
}

// --- provider -----------------------------------------------------------------

class QwenProvider implements AgentProvider {
  readonly id = 'qwen' as const
  readonly label = 'Qwen Code'
  /** Qwen Code starts under the cockpit's id (--session-id). */
  readonly adoptsSessionId = true
  readonly settings = qwenSettings
  readonly capabilities: ProviderCapabilities = chatCapabilities(this.label)

  /** The cockpit's own folders a session writes to (IsolationContext), as of the last prepare. */
  private writableDirs: string[] = []
  /** What the last prepare wrote with, for a login added after it. */
  private context: IsolationContext | null = null

  /** Qwen Code through its SDK (chat-runtime.ts), in the same sandbox a terminal session gets. */
  private runtimes = createQwenChatRuntimes(undefined, {
    sandboxArgs: (mode, space) => this.sandboxArgs(mode === 'yolo', space),
    configuredModel: (space) => qwenEndpointOf(space).model,
  })

  /** Every session runs in the chat; the terminal is only the hidden fallback (terminal-fallback.ts). */
  get chatRuntime(): SessionRuntimeFactory {
    return this.runtimes
  }

  /**
   * An OpenAI-compatible endpoint lists no models to Qwen Code: the one its API names, the API the space's agent runs
   * on (Settings › Subscriptions & APIs), else the space's login's; without a space, the home login's.
   */
  chatModels(space?: SessionSpace): Promise<ModelOption[]> {
    const { model } = space ? qwenEndpointOf(space) : readQwenSettings()
    return Promise.resolve(model ? [{ id: model, label: model, description: 'The model of its Qwen Code API', resolved: model }] : [])
  }

  /**
   * Qwen Code's sandbox for a session (macOS: sandbox-exec), none for one that runs without (`off`) or where
   * the cockpit has none for it (Linux). Writes stay in the project folder, temp and QWEN_HOME, plus the
   * cockpit's own folders a session writes to and the space's EML folder: the sandbox confines the whole CLI,
   * its hooks included, and the EML hooks keep their state and logs next to the space's hook config.
   */
  private sandboxArgs(off: boolean, space: SessionSpace): string[] {
    if (off || !qwenSandboxed()) return []
    const writable = [...this.writableDirs, path.dirname(space.files.emlConfig)].slice(0, MAX_INCLUDE_DIRS)
    return ['--sandbox', 'sandbox-exec', ...(writable.length ? ['--include-directories', writable.join(',')] : [])]
  }

  /**
   * Sessions need the CLI. The model endpoint is a login's (settings.ts): a login without one is not signed in
   * (auth below), so its spaces do not offer Qwen Code.
   */
  readonly runtime: AgentRuntime = asAgentRuntime(qwenRuntime, 'Settings › About › Qwen Code: "Set up now" installs it; then pick its API in Settings › Agents and reopen this pane.')

  /** "Signed in" here: the login has an endpoint. Read from the settings on every call, so nothing to cache. */
  readonly auth = {
    signedIn: (login?: SessionLogin) => Promise.resolve(qwenRuntime.currentVersion() !== null && qwenEndpointSet(readQwenSettings(login))),
    /** No account behind an endpoint: the account line names its host. */
    account: async (login: SessionLogin): Promise<LoginAccount | null> => {
      if (!await this.auth.signedIn(login)) return null
      const { baseUrl } = readQwenSettings(login)
      let host: string | null = null
      try { host = new URL(baseUrl).host || null } catch { /* stored before the check: no host to name */ }
      return { email: null, plan: host }
    },
    invalidate: () => {},
  }

  prepare(ctx: IsolationContext, folderSets: FolderSet[]): void {
    this.context = ctx
    ensureHookNode()
    for (const set of folderSets) {
      const qwenHome = set.configDirs.qwen
      if (!qwenHome) continue
      qwenHomes.add(qwenHome)
      this.prepareHome(qwenHome, ctx)
    }
    this.writableDirs = ctx.writableDirs
  }

  prepareFolderSet(folderSet: FolderSet): void {
    if (!this.context) throw new Error('Qwen Code is not prepared yet.')
    const qwenHome = folderSet.configDirs.qwen
    if (!qwenHome) return
    qwenHomes.add(qwenHome)
    this.prepareHome(qwenHome, this.context)
    // The spaces' plugin servers, as every other login's home has them.
    writeHomeServers(qwenHome)
  }

  /** An agent's own Qwen folder, when its record names one and it is there; nothing is created for a missing one. */
  prepareRuntime(runtime: SessionAgentRuntime): void {
    if (!this.context) throw new Error('Qwen Code is not prepared yet.')
    const qwenHome = runtime.configDirs.qwen
    if (!qwenHome || !fs.existsSync(qwenHome)) return
    // A login's folder is prepared as such already; it holds the agent's spaces' servers beside the login spaces'.
    if (qwenHomes.has(qwenHome)) return writeHomeServers(qwenHome)
    ownHomes.add(qwenHome)
    this.prepareHome(qwenHome, this.context)
    writeHomeServers(qwenHome)
  }

  private prepareHome(qwenHome: string, ctx: IsolationContext): void {
    fs.mkdirSync(qwenHome, { recursive: true, mode: 0o700 })
    fs.chmodSync(qwenHome, 0o700)
    installManagedSkills([MCP_SKILLS_DIR, COCKPIT_SKILLS_DIR], qwenHome)

    writeTurnHookConfig(turnHookConfig(qwenHome), ctx.hookUrl, ctx.hookToken)
    const entry = (cmd: HookCommand, options: Record<string, unknown>) => ({ hooks: [{ type: 'command', command: shellLine(cmd), ...options }] })
    const turn = entry(turnHookCommand(turnHookConfig(qwenHome)), TURN_HOOK_OPTIONS)
    // The EML hooks name no config: they read the space's from the session's
    // env (EML_HOOK_CONFIG_ENV, one settings file for every space). Qwen Code
    // takes plain stdout as context for SessionStart and UserPromptSubmit.
    const eml = (hook: Parameters<typeof emlHookCommand>[0], flags: string[] = []) =>
      entry(emlHookCommand(hook, undefined, false, flags), EML_HOOK_OPTIONS)

    const current = readSettings(qwenHome)
    const tools = current.tools && typeof current.tools === 'object' ? current.tools as Json : {}
    const excluded = Array.isArray(tools.exclude) ? tools.exclude.filter((name): name is string => typeof name === 'string') : []
    const settings = merge(current, {
      privacy: { usageStatisticsEnabled: false },
      telemetry: { enabled: false },
      // The cockpit updates its own Qwen Code (runtime.ts).
      general: { disableAutoUpdate: true },
      security: { auth: { selectedType: 'openai' } },
      // Qwen Code's own viewport with mouse tracking (its default): it scrolls on
      // the wheel and selects and copies itself (OSC 52), and redraws cleanly on a
      // resize — its append-only mode leaves gaps in a pane after one. Option-drag
      // still selects in the pane. A prompt suggestion is taken by Enter — a
      // message sent into the pane would submit it.
      ui: { useTerminalBuffer: true, mouseTracking: true, enablePromptSuggestions: false },
      // The brain is the memory: none of Qwen Code's own, nor skills it would write from a session.
      memory: { enableManagedAutoMemory: false, enableManagedAutoDream: false, enableAutoSkill: false },
      tools: {
        // MCP tools up front, not behind tool_search: the boot names the brain tools.
        toolSearch: { enabled: false },
        // Its memory tools out, next to what the user excluded.
        exclude: [...excluded, ...MEMORY_TOOLS.filter((name) => !excluded.includes(name))],
      },
    })
    const mcpServers = settings.mcpServers && typeof settings.mcpServers === 'object' ? settings.mcpServers as Json : {}
    // One of the host's MCP endpoints: the session's space and session id from the session's env (launch), trusted.
    const hostServer = (httpUrl: string) => ({
      httpUrl,
      headers: envHeaders(),
      trust: true,
    })
    writeSettings(qwenHome, {
      ...settings,
      // eml_brain, cockpit and the hooks are the cockpit's: replaced whole, so nothing an older cockpit wrote lingers.
      mcpServers: {
        ...mcpServers,
        eml_brain: hostServer(ctx.mcpUrl),
        // The cockpit's own session tools (cockpit-mcp.ts).
        [COCKPIT_MCP_SERVER]: hostServer(ctx.cockpitMcpUrl),
      },
      hooks: {
        // The project block (mcp-server hooks/project-block.ts), as for Claude: a second
        // SessionStart command; it brings the session's project, so the reminder drops
        // its guess from the working directory.
        // The task hook (task-hook.ts) a third: the session's task, as plain stdout like the others.
        SessionStart: [eml('session-start'), eml('project-block'), entry(taskHookCommand(true), TASK_HOOK_OPTIONS)],
        UserPromptSubmit: [turn, eml('user-prompt-submit', ['--no-cwd-nudge'])],
        PermissionRequest: [turn],
        // Back to "working" once an approved tool ran.
        PostToolUse: [turn],
        // The EML stop hook may block the stop once to consolidate (mcp-server hooks/compaction.ts).
        Stop: [turn, eml('stop')],
      },
    })
  }

  /** Qwen Code's folder trust is off by default (security.folderTrust): no prompt to answer. */
  trustProject(): void {}

  launch(req: LaunchRequest): LaunchSpec {
    const qwenHome = qwenHomeOf(req.space)
    // The API the agent's record names; a space whose agent has no v2 record: its login's endpoint.
    const settings = qwenEndpointOf(req.space)
    const apiKey = settings.apiKey
    // Unattended sessions (workers, task runs) always run in auto mode, whatever
    // the user chose for their own sessions: nobody is watching them. An
    // attended one follows its agent's "Ask before risky actions".
    const mode = req.unattended ? 'auto' : qwenModeOf(req.space.runtime)
    const permissions = mode === 'off'
      ? ['--approval-mode', 'yolo']
      : [
        // Qwen Code's classifier allows safe actions and refuses risky ones; in
        // `default` every edit and command comes to the user.
        '--approval-mode', mode === 'auto' ? 'auto' : 'default',
        ...this.sandboxArgs(false, req.space),
      ]
    const args = [
      qwenRuntime.bin,
      ...(req.resume && req.providerSessionId ? ['--resume', req.providerSessionId] : ['--session-id', req.sessionId]),
      // The cockpit's servers and the plugin servers of the session's space; the other spaces' stay off.
      ...qwenServerArgs(pluginServerNames[req.space.id] ?? [], req.toolProfile?.mcpServers),
      ...permissions,
      ...(!req.resume && req.initialPrompt ? ['--prompt-interactive', req.initialPrompt] : []),
    ]
    return {
      // The host's node: the bundle needs node 22, and a session's PATH may have none.
      bin: process.execPath,
      args,
      // Every stdio server it starts inherits its environment: only what env.ts names.
      envOnly: qwenEnv(),
      env: {
        QWEN_HOME: qwenHome,
        // The session's space: Qwen Code sends its MCP token as a header to the
        // host's MCP endpoints (settings.json); the hooks read the space's config.
        [MCP_TOKEN_ENV]: req.space.mcpToken,
        [EML_HOOK_CONFIG_ENV]: req.space.files.emlConfig,
        OPENAI_BASE_URL: settings.baseUrl,
        OPENAI_MODEL: settings.model,
        ...(apiKey ? { OPENAI_API_KEY: apiKey } : {}),
        // Its agent's temp folder.
        ...agentTempEnv(req.space),
      },
    }
  }


  /** Only a session in the chat can be handed a message; one that ran in a terminal is never typed into. */
  messagingOf(session: { runtime: SessionRuntimeKind } | undefined): Capability {
    const messaging = this.capabilities.messaging
    if (!messaging.supported || session?.runtime !== 'terminal') return messaging
    return { supported: false, reason: noMessageInTerminal(this.label) }
  }

  canResume(session: SessionRef): boolean {
    return chatOf(session) !== null
  }

  resumeNotFound(earlyOutput: string): boolean {
    return /No saved session found/i.test(earlyOutput)
  }

  /**
   * Qwen Code's hooks (settings.json above):
   *
   *   UserPromptSubmit, PostToolUse → working   (UserPromptSubmit also comes,
   *                                             with an empty prompt, after each tool batch:
   *                                             only one with a prompt is the user's, a new turn)
   *   PermissionRequest             → waiting   (a tool waits for the user's approval)
   *   Stop                          → done
   */
  turnSignal(payload: Record<string, unknown>): TurnSignal | null {
    const providerSessionId = payload.session_id
    if (typeof providerSessionId !== 'string' || !providerSessionId) return null
    switch (payload.hook_event_name) {
      case 'UserPromptSubmit':
        return typeof payload.prompt === 'string' && payload.prompt !== ''
          ? { kind: 'turn', providerSessionId, state: 'working', prompt: true }
          : { kind: 'turn', providerSessionId, state: 'working' }
      case 'PostToolUse': return { kind: 'turn', providerSessionId, state: 'working' }
      case 'PermissionRequest': return { kind: 'turn', providerSessionId, state: 'waiting' }
      case 'Stop': return { kind: 'turn', providerSessionId, state: 'done' }
      default: return null
    }
  }

  summary(session: SessionRef): SessionSummary {
    return readChatSummary(chatOf(session), session.greeted)
  }

  deleteTranscript(session: SessionRef): void {
    const chat = chatOf(session)
    if (chat) try { fs.unlinkSync(chat) } catch { /* absent */ }
  }
}

export function createQwenProvider(): AgentProvider {
  return new QwenProvider()
}
