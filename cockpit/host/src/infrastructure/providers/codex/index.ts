import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  AgentProvider, IsolationContext, LaunchRequest, LaunchSpec, SessionAgentRuntime, SessionRef, SessionSpace, SessionSummary, TurnSignal,
} from '../../../domain/agent-provider.js'
import { HOME_LOGIN_ID, type LoginAccount, type SessionLogin } from '../../../domain/login.js'
import { folderFor, type FolderSet } from '../../../domain/folder-set.js'
import { COCKPIT_SKILLS_DIR, CODEX_CONFIG_DIR, MCP_SKILLS_DIR, loginById } from '../../../paths.js'
import {
  COCKPIT_MCP_SERVER, EML_HOOK_CONFIG_ENV, EML_HOOK_OPTIONS, LEGACY_CURL_CONFIG, MCP_ENV_HEADERS, MCP_TOKEN_ENV, TASK_HOOK_OPTIONS, TURN_HOOK_OPTIONS, agentTempEnv, codexHook,
  emlHookCommand, ensureHookNode, chatCapabilities, installManagedSkills, noMessageInTerminal, spacesOfHome, taskHookCommand, turnHookCommand, writeTurnHookConfig,
  type HookCommand,
} from '../shared.js'
import type { Capability, ProviderCapabilities } from '../../../domain/agent-provider.js'
import type { ModelOption, SessionRuntimeFactory, SessionRuntimeKind } from '../../../domain/session-runtime.js'
import { MEMORIES_OFF, createCodexChatRuntimes } from './chat-runtime.js'
import { CodexSignIn, readCodexAccount, spawnAccountServer, type CodexAccount } from './account.js'
import { CodexModels, listCodexModels } from './models.js'
import { platform } from '../../platform/index.js'
import { readRolloutSummary } from './session-summary.js'
import { asAgentRuntime } from '../managed-runtime.js'
import { codexRuntime } from './runtime.js'
import { codexApiLaunch, codexChoicesOf, codexModeOf, codexSettings, readCodexSettings } from './settings.js'
import { hasTable, removeTables, setTopLevelKey, tomlString, upsertTables, type TomlTable } from './toml.js'
import { codexPluginArgs, codexPluginTables } from './plugin-servers.js'
import { hooksSourcePath, trustOwnHooks, type CodexHooks } from './hook-trust.js'
import type { McpServerConfig } from '../../../domain/space-plugins.js'

/**
 * Codex CLI as an agent provider (ARCHITECTURE.md, "Spike findings").
 *
 * The app's own Codex environment is one directory per login (domain/login.ts),
 * CODEX_HOME = the login's codex folder (the home login's: <home>/codex-config):
 * sign-in, config.toml, hooks.json and the sessions live there, fully separate
 * from the user's ~/.codex. Sessions run in the user's real projects (cwd =
 * project path), with the Codex home of their space's login; a session's
 * conversation stays in the home of the login it started on. A space whose
 * agent has a runtime of its own (agent-runtime.ts) runs in that agent's Codex
 * folder instead, the one its record names (prepareRuntime); without one the
 * agent runs no Codex.
 *
 * Every Codex home gets the same files below, and one Codex home serves every
 * brain space on its login (or of its agent), so nothing written here names a brain. A session gets its space through its environment instead: the
 * space's per-boot MCP token (COCKPIT_MCP_TOKEN) and its session id, which
 * Codex sends as headers to the host's MCP endpoints (`env_http_headers`
 * in config.toml; brain-mcp.ts, cockpit-mcp.ts), and EML_HOOK_CONFIG, the path of the space's
 * EML hook config, which the EML hooks read themselves (see shared.ts,
 * EML_HOOK_CONFIG_ENV). No brain token reaches a session.
 *
 * Files written here, into each login's Codex home:
 *   - config.toml: Codex's own update check off; the brain MCP server (eml_brain,
 *     the host's endpoint over streamable HTTP) with its tool calls pre-approved
 *     (Codex asks per call otherwise, and fails the call where nobody can
 *     answer), and the same way the cockpit's own session tools (cockpit, the
 *     host's endpoint for terminal sessions: end_turn, schedule, send_message,
 *     list_sessions); one `projects."<path>"` table per trusted folder; the
 *     trust of the cockpit's own hooks (hooks.json, below). Codex keeps
 *     its own state in the same file, so only these tables are replaced. No
 *     token in it.
 *   - turn-hook.json (chmod 600): URL and per-boot token for the turn-state hook.
 *   - hooks.json: turn state to the host, and the EML hooks (boot, project block, reminder,
 *     consolidate at stop).
 *     Codex runs a hook only once its current text is trusted. The cockpit
 *     trusts its own hooks right after writing them (hook-trust.ts: one
 *     `hooks.state` table per hook in config.toml, only for this hooks.json),
 *     so neither the chat nor a terminal waits for the user's "Trust all".
 *     Nothing per boot or per space is in the hook text, so the file and its
 *     trust stay the same from boot to boot.
 *
 *   - skills/<name>/SKILL.md: the EML skills (consolidate, checkpoint,
 *     getting-started) from the bundled mcp-server and the cockpit's own
 *     (schedule, task-run), refreshed each boot. The folders those two
 *     write to — the spawn inbox (session requests), the tasks folder — are extra writable roots
 *     of the sandbox (config.toml, sandbox_workspace_write).
 *
 * A session runs in the chat through `codex app-server`
 * (chat-runtime.ts), workers too, and can be sent a message
 * there. With Settings › Advanced › Terminal fallback on, the user can open one in a
 * terminal instead (launch below): the same home, hooks and MCP servers either way.
 *
 * The binary is the cockpit's own (runtime.ts), installed when the user sets
 * Codex up; sign-in is Codex's own screen in the pane. What a session may do
 * without asking is the user's setting (settings.ts).
 */

/**
 * Codex cuts a hook's context off at about 2,500 tokens unless the hook raises
 * the limit. The boot context of a grown brain is larger than that, and so is
 * a full project block.
 */
const BOOT_CONTEXT_LIMIT = 20_000

/**
 * How long a permission request may stay unanswered in auto mode before the
 * session counts as waiting for the user. A review took 3–4 s when tried.
 */
const REVIEW_SETTLE_MS = 12_000

/** config.toml of a Codex home: what the cockpit writes there, the MCP servers included. */
export const codexConfigFile = (codexHome: string) => path.join(codexHome, 'config.toml')
const configToml = codexConfigFile
const hooksJson = (codexHome: string) => path.join(codexHome, 'hooks.json')
const turnHookConfig = (codexHome: string) => path.join(codexHome, 'turn-hook.json')
/** Which tables of config.toml are plugin servers, so the next write replaces exactly those. */
const pluginServersFile = (codexHome: string) => path.join(codexHome, 'plugin-servers.json')

function readConfig(codexHome: string): string {
  try { return fs.readFileSync(configToml(codexHome), 'utf8') } catch { return '' }
}

function writeConfig(codexHome: string, text: string): void {
  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 })
  const file = configToml(codexHome)
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  fs.renameSync(tmp, file)
  fs.chmodSync(file, 0o600)
}

/** The Codex homes of every login known this boot (prepare, prepareFolderSet); the home login's always. */
const codexHomes = new Set<string>([CODEX_CONFIG_DIR])
/** The Codex homes of the agents' own runtimes written this boot (prepareRuntime). */
const ownHomes = new Set<string>()
/** The spaces' plugin servers as last written, for a home written after that. */
let pluginServers: Record<string, Record<string, McpServerConfig>> = {}
/** The runtime of each space that has one of its own, as last written. */
let ownRuntimes: Record<string, FolderSet> = {}
/** The plugin servers each config.toml holds now, by space (writeCodexPluginServers). */
let pluginServerNames: Record<string, string[]> = {}

/**
 * Writes the spaces' plugin servers into the config.toml of the Codex homes, each off until a session of its space
 * switches it on (plugin-servers.ts). A login's home gets the servers of every space on a login: such a space may move
 * to another login at any time, and the names a session switches on are then the same in each. An agent's own home
 * gets its own spaces' only (`runtimes`: the runtime of each space that has one), never another agent's; an agent's
 * own folder that is a login's home gets both. Called at boot once the spaces are open and after every change of a space's plugins.
 */
export function writeCodexPluginServers(bySpace: Record<string, Record<string, McpServerConfig>>, runtimes: Record<string, FolderSet> = {}): void {
  pluginServers = bySpace
  ownRuntimes = runtimes
  for (const codexHome of new Set([...codexHomes, ...ownHomes])) writeHomeServers(codexHome)
  pluginServerNames = codexPluginTables(bySpace).names
}

/** The plugin servers one home holds (shared.ts spacesOfHome): a login's, an agent's own, or both. */
function writeHomeServers(codexHome: string): void {
  const { tables, names } = codexPluginTables(pluginServers)
  const held = new Set(spacesOfHome(Object.keys(pluginServers), ownRuntimes, 'codex', codexHome, codexHomes.has(codexHome)).flatMap((spaceId) => names[spaceId] ?? []))
  writePluginTables(codexHome, tables.filter((table) => held.has(table.header.slice('mcp_servers.'.length))))
}

function writePluginTables(codexHome: string, tables: TomlTable[]): void {
  // Without Codex set up there (prepare writes config.toml) there is nothing to switch on.
  if (!fs.existsSync(configToml(codexHome))) return
  let previous: string[] = []
  try { previous = JSON.parse(fs.readFileSync(pluginServersFile(codexHome), 'utf8')) as string[] } catch { /* none yet */ }
  writeConfig(codexHome, upsertTables(removeTables(readConfig(codexHome), previous.map((name) => `mcp_servers.${name}`)), tables))
  fs.writeFileSync(pluginServersFile(codexHome), JSON.stringify(tables.map((table) => table.header.slice('mcp_servers.'.length))), { mode: 0o600 })
}

// --- transcripts --------------------------------------------------------------

/** Codex files a conversation as sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, in the Codex home of the session's login. */
function findRollout(session: SessionRef): string | null {
  const codexHome = folderFor(session, 'codex')
  const providerSessionId = session.providerSessionId
  if (!codexHome || !providerSessionId) return null
  const walk = (dir: string, depth: number): string | null => {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return null }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory() && depth > 0) {
        const found = walk(full, depth - 1)
        if (found) return found
      } else if (entry.isFile() && entry.name.endsWith(`-${providerSessionId}.jsonl`)) {
        return full
      }
    }
    return null
  }
  return walk(path.join(codexHome, 'sessions'), 3)
}

/** The Codex home a space's sessions run in; refused for an agent with folders of its own but none for Codex. */
function codexHomeOf(space: Pick<SessionSpace, 'login' | 'runtime'>): string {
  const codexHome = folderFor(space, 'codex')
  if (!codexHome) throw new Error('This agent has no Codex folder of its own, so it cannot run Codex.')
  return codexHome
}

// --- provider -----------------------------------------------------------------

class CodexProvider implements AgentProvider {
  readonly id = 'codex' as const
  readonly label = 'Codex'
  /** Codex assigns the session id itself and reports it with the first hook. */
  readonly adoptsSessionId = false
  readonly capabilities: ProviderCapabilities = chatCapabilities(this.label)
  private writableDirs: string[] = []
  /** What the last prepare wrote with, for a login added after it. */
  private context: IsolationContext | null = null
  /** Codex through its app-server (chat-runtime.ts). */
  private runtimes = createCodexChatRuntimes(undefined, {
    pluginServers: (spaceId) => pluginServerNames[spaceId] ?? [],
    writableDirs: () => this.writableDirs,
  })

  /** Every session runs in the chat; the terminal is only the hidden fallback (terminal-fallback.ts). */
  get chatRuntime(): SessionRuntimeFactory {
    return this.runtimes
  }

  readonly runtime = asAgentRuntime(codexRuntime, 'Settings › About › Codex › "Set up now" installs it; then reopen this pane.')
  readonly settings = codexSettings

  /**
   * What `account/read` says (account.ts) is a process per call, and the UI
   * asks on every pane title and window focus — so the answer is kept, per
   * Codex home, until a sign-in ends, a Codex session ends (it can sign in
   * inside one) or the user asks for a fresh look.
   */
  private accountCache = new Map<string, Promise<CodexAccount | null>>()

  readonly auth = {
    signedIn: async (login?: SessionLogin) => (await this.account(login))?.signedIn === true,
    account: async (login: SessionLogin): Promise<LoginAccount | null> => {
      const account = await this.account(login)
      return account?.signedIn ? { email: account.email, plan: account.plan } : null
    },
    invalidate: (login?: SessionLogin) => {
      if (login) this.forget(login.configDirs.codex)
      else {
        this.accountCache.clear()
        this.models.clear()
      }
    },
  }

  private forget(codexHome: string): void {
    this.accountCache.delete(codexHome)
    this.models.delete(codexHome)
  }

  private models = new Map<string, CodexModels>()

  chatModels(space?: SessionSpace): Promise<ModelOption[]> {
    const folder = space ? folderFor(space, 'codex') : CODEX_CONFIG_DIR
    if (!folder) return Promise.resolve([])
    let models = this.models.get(folder)
    if (!models) {
      models = new CodexModels({
        version: () => codexRuntime.currentVersion(),
        list: () => listCodexModels(() => spawnAccountServer(folder)),
      })
      this.models.set(folder, models)
    }
    return models.get()
  }

  /** The device-code sign-in through app-server, from Settings › Agents (account.ts). */
  readonly signIn = new CodexSignIn({ signedIn: (codexHome) => this.forget(codexHome) })

  /** The account a login's Codex home holds (absent: the home login's); null when Codex is not set up or could not say. */
  private account(login: SessionLogin = loginById(HOME_LOGIN_ID)): Promise<CodexAccount | null> {
    if (!codexRuntime.currentVersion()) return Promise.resolve(null)
    const codexHome = login.configDirs.codex
    let cached = this.accountCache.get(codexHome)
    if (!cached) {
      cached = readCodexAccount(() => spawnAccountServer(codexHome)).catch(() => null)
      this.accountCache.set(codexHome, cached)
    }
    return cached
  }

  prepare(ctx: IsolationContext, folderSets: FolderSet[]): void {
    this.context = ctx
    this.writableDirs = ctx.writableDirs
    ensureHookNode()
    for (const set of folderSets) {
      const codexHome = set.configDirs.codex
      if (!codexHome) continue
      codexHomes.add(codexHome)
      this.prepareHome(codexHome, ctx)
    }
  }

  prepareFolderSet(folderSet: FolderSet): void {
    if (!this.context) throw new Error('Codex is not prepared yet.')
    const codexHome = folderSet.configDirs.codex
    if (!codexHome) return
    codexHomes.add(codexHome)
    this.prepareHome(codexHome, this.context)
    // The spaces' plugin servers, as every other login's home has them.
    writeHomeServers(codexHome)
  }

  /** An agent's own Codex folder, when its record names one and it is there; nothing is created for a missing one. */
  prepareRuntime(runtime: SessionAgentRuntime): void {
    if (!this.context) throw new Error('Codex is not prepared yet.')
    const codexHome = runtime.configDirs.codex
    if (!codexHome || !fs.existsSync(codexHome)) return
    // A login's folder is prepared as such already; it holds the agent's spaces' servers beside the login spaces'.
    if (codexHomes.has(codexHome)) return writeHomeServers(codexHome)
    ownHomes.add(codexHome)
    this.prepareHome(codexHome, this.context)
    writeHomeServers(codexHome)
  }

  private prepareHome(codexHome: string, ctx: IsolationContext): void {
    fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 })
    fs.chmodSync(codexHome, 0o700)
    installManagedSkills([MCP_SKILLS_DIR, COCKPIT_SKILLS_DIR], codexHome)

    // The cockpit updates its own Codex (runtime.ts); Codex's own check would
    // point the user at an install the cockpit does not use.
    const config = setTopLevelKey(readConfig(codexHome), 'check_for_update_on_startup', 'false')
    // One of the host's MCP endpoints: the session's space and session id as headers from the
    // session's env (launch), every tool call approved.
    const hostServer = (name: string, url: string) => ({
      header: `mcp_servers.${name}`,
      lines: [
        `url = ${tomlString(url)}`,
        `env_http_headers = { ${Object.entries(MCP_ENV_HEADERS).map(([header, env]) => `${tomlString(header)} = ${tomlString(env)}`).join(', ')} }`,
        'default_tools_approval_mode = "approve"',
      ],
    })
    // Cockpits before brain spaces kept the brain token in an env table here.
    writeConfig(codexHome, upsertTables(removeTables(config, ['mcp_servers.eml_brain.env']), [
      hostServer('eml_brain', ctx.mcpUrl),
      // The cockpit's own session tools (cockpit-mcp.ts).
      hostServer(COCKPIT_MCP_SERVER, ctx.cockpitMcpUrl),
      {
        // The sandbox confines writes to the project folder; these are the
        // cockpit's own folders a session writes to as well.
        header: 'sandbox_workspace_write',
        lines: [`writable_roots = [${ctx.writableDirs.map(tomlString).join(', ')}]`],
      },
    ]))

    writeTurnHookConfig(turnHookConfig(codexHome), ctx.hookUrl, ctx.hookToken)
    // Up to 0.17.19 the turn hook read its token from a curl config.
    fs.rmSync(path.join(codexHome, LEGACY_CURL_CONFIG), { force: true })
    const entry = (cmd: HookCommand, options: Record<string, unknown>) => ({ hooks: [codexHook(cmd, platform.os, options)] })
    const turn = entry(turnHookCommand(turnHookConfig(codexHome)), TURN_HOOK_OPTIONS)
    // The EML hooks name no config: they read the space's from the session's
    // env (EML_HOOK_CONFIG_ENV, one hooks file for every space). Codex reads
    // hook output that starts with "[" as JSON — the reminder does — so both
    // come in the JSON envelope.
    const eml = (hook: Parameters<typeof emlHookCommand>[0], json: boolean, options: Record<string, unknown> = {}, flags: string[] = []) =>
      entry(emlHookCommand(hook, undefined, json, flags), { ...EML_HOOK_OPTIONS, ...options })
    const hooks: CodexHooks = {
      // The project block (mcp-server hooks/project-block.ts), as for Claude: a second
      // SessionStart command; it brings the session's project, so the reminder drops
      // its guess from the working directory.
      SessionStart: [
        eml('session-start', true, { additionalContextLimit: BOOT_CONTEXT_LIMIT }),
        eml('project-block', true, { additionalContextLimit: BOOT_CONTEXT_LIMIT }),
        // The session's task (task-hook.ts).
        entry(taskHookCommand(), { ...TASK_HOOK_OPTIONS, additionalContextLimit: BOOT_CONTEXT_LIMIT }),
      ],
      UserPromptSubmit: [turn, eml('user-prompt-submit', true, {}, ['--no-cwd-nudge'])],
      PermissionRequest: [turn],
      // Back to "working" once an approved tool ran — Codex has no other signal for it.
      PostToolUse: [turn],
      // The EML stop hook may block the stop once to consolidate (mcp-server hooks/compaction.ts).
      Stop: [turn, eml('stop', false)],
    }
    fs.writeFileSync(hooksJson(codexHome), JSON.stringify({ hooks }, null, 2), { mode: 0o600 })
    fs.chmodSync(hooksJson(codexHome), 0o600)
    // The cockpit's hooks are its own: trusted as written, so app-server runs them and a terminal does not ask
    // (hook-trust.ts). Nothing else in the file is trusted here.
    writeConfig(codexHome, trustOwnHooks(readConfig(codexHome), hooksSourcePath(codexHome), hooks))
  }

  /**
   * In the Codex home of the space's login (or of its agent); without a space in every login's, since any may open
   * the folder. Not in an agent's own folder that is not there: a missing one is reported at launch, never created.
   */
  trustProject(projectPath: string, space?: SessionSpace): void {
    const target = space ? folderFor(space, 'codex') : null
    if (space && (!target || space.runtime?.problem('codex'))) return
    const header = `projects.${tomlString(projectPath)}`
    for (const codexHome of target ? [target] : codexHomes) {
      const config = readConfig(codexHome)
      // A table that exists is the user's (or Codex's) own decision — left alone.
      if (hasTable(config, header)) continue
      writeConfig(codexHome, upsertTables(config, [{ header, lines: ['trust_level = "trusted"'] }]))
    }
  }

  launch(req: LaunchRequest): LaunchSpec {
    const codexHome = codexHomeOf(req.space)
    // The agent's network in the sandbox (Settings › Agents › How it works); a space whose agent has no v2 record: the setting of before.
    const settings = codexChoicesOf(req.space.runtime)
    // The agent's "Ask before risky actions" (Settings › Agents); a space whose agent has no v2 record: the setting of before.
    const permissionMode = codexModeOf(req.space.runtime)
    const sandbox = ['--sandbox', 'workspace-write']
    // Who answers a request to go beyond the sandbox: Codex's reviewer model
    // (Auto-review), or the user.
    const reviewer = (who: 'auto_review' | 'user') => ['--config', `approvals_reviewer="${who}"`]
    // Unattended sessions (workers, task runs) always run in auto mode — the
    // sandbox with the reviewer — whatever the user chose for their own
    // sessions: nobody is watching them, and nobody chose to run them without
    // a sandbox. An attended one follows the user's setting.
    const permissions = req.unattended
      ? ['--ask-for-approval', 'on-request', ...sandbox, ...reviewer('auto_review')]
      : permissionMode === 'off'
        ? ['--dangerously-bypass-approvals-and-sandbox']
        : ['--ask-for-approval', 'on-request', ...sandbox, ...reviewer(permissionMode === 'auto' ? 'auto_review' : 'user')]
    const sandboxed = req.unattended || permissionMode !== 'off'
    // An agent on an API (Azure OpenAI, OpenAI API): its provider, model and key instead of its ChatGPT sign-in.
    const api = codexApiLaunch(req.space.runtime?.credential?.('codex'))
    const options = [
      // Without it Codex leaves an app-server daemon behind that outlives the session.
      '--no-daemon',
      // Inline, not fullscreen: in its alternate screen Codex captures the
      // mouse, so the pane can neither scroll its scrollback nor select text.
      '--no-alt-screen',
      // Codex's own memories: the brain is the memory.
      ...MEMORIES_OFF,
      ...permissions,
      ...(sandboxed && settings.sandboxNetwork ? ['--config', 'sandbox_workspace_write.network_access=true'] : []),
      // The plugin servers switched on for the session's space.
      ...codexPluginArgs(pluginServerNames[req.space.id] ?? []),
      ...(api?.args ?? []),
    ]
    const args = req.resume && req.providerSessionId
      ? ['resume', req.providerSessionId, ...options]
      : [...options, ...(req.initialPrompt ? [req.initialPrompt] : [])]
    return {
      bin: codexRuntime.bin,
      args,
      env: {
        CODEX_HOME: codexHome,
        // The session's space: Codex sends its MCP token as a header to the
        // host's MCP endpoints (env_http_headers in config.toml); the
        // hooks read the space's config.
        [MCP_TOKEN_ENV]: req.space.mcpToken,
        [EML_HOOK_CONFIG_ENV]: req.space.files.emlConfig,
        // First on the session's PATH. Codex runs shell commands in a login shell,
        // which builds its own PATH — a `codex` typed there can still be the user's.
        PATH: [codexRuntime.binDir, process.env.PATH].filter(Boolean).join(path.delimiter),
        // Its agent's temp folder (the workspace sandbox lets it write there). Its stdio MCP servers get none of
        // this environment: Codex hands them HOME, LANG, PATH and their entry's own (plugin-servers.ts).
        ...agentTempEnv(req.space),
        ...(api?.env ?? {}),
      },
    }
  }


  /**
   * Only a session in the chat can be handed a message: the chat bridge sends it in, or resumes the thread for it.
   * One that ran in a terminal is never typed into, and is not moved to the chat for a message either.
   */
  messagingOf(session: { runtime: SessionRuntimeKind } | undefined): Capability {
    const messaging = this.capabilities.messaging
    if (!messaging.supported || session?.runtime !== 'terminal') return messaging
    return { supported: false, reason: noMessageInTerminal(this.label) }
  }

  canResume(session: SessionRef): boolean {
    return findRollout(session) !== null
  }

  resumeNotFound(earlyOutput: string): boolean {
    return /No saved session found/i.test(earlyOutput)
  }

  /**
   * Codex's hooks (hooks.json above):
   *
   *   UserPromptSubmit, PostToolUse → working   (UserPromptSubmit: the user's prompt, a new turn)
   *   PermissionRequest             → waiting   (Codex is about to ask for approval;
   *                                             in auto mode only once the reviewer had its time)
   *   Stop                          → done
   */
  turnSignal(payload: Record<string, unknown>): TurnSignal | null {
    const providerSessionId = payload.session_id
    if (typeof providerSessionId !== 'string' || !providerSessionId) return null
    switch (payload.hook_event_name) {
      case 'UserPromptSubmit': return { kind: 'turn', providerSessionId, state: 'working', prompt: true }
      case 'PostToolUse': return { kind: 'turn', providerSessionId, state: 'working' }
      case 'PermissionRequest':
        // With Auto-review the request first goes to the reviewer model, which
        // answers within seconds; only what it does not allow reaches the user.
        // Only in ask mode every request is the user's — and even then a worker's
        // goes to the reviewer first, which this cannot tell apart.
        return readCodexSettings().permissionMode !== 'ask'
          ? { kind: 'turn', providerSessionId, state: 'waiting', settleMs: REVIEW_SETTLE_MS }
          : { kind: 'turn', providerSessionId, state: 'waiting' }
      case 'Stop': return { kind: 'turn', providerSessionId, state: 'done' }
      default: return null
    }
  }

  summary(session: SessionRef): SessionSummary {
    return readRolloutSummary(findRollout(session), session.greeted)
  }

  deleteTranscript(session: SessionRef): void {
    const rollout = findRollout(session)
    if (rollout) try { fs.unlinkSync(rollout) } catch { /* absent */ }
  }
}

export function createCodexProvider(): AgentProvider {
  return new CodexProvider()
}
