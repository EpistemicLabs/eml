import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  AgentProvider, IsolationContext, LaunchRequest, LaunchSpec, ProviderCapabilities, SessionAgentRuntime, SessionRef, SessionSpace, SessionSummary, TurnSignal,
} from '../../../domain/agent-provider.js'
import { folderFor, type FolderSet } from '../../../domain/folder-set.js'
import { makeTempDir } from '../../agent-folders.js'
import { chromeWorksOn } from '../../../domain/subscription.js'
import { readClaudeJson } from './chrome-default.js'
import { targetFolder } from './folders.js'
import { claudeApiEnv, invalidateAccountCache, loginAccountOf, permissionModeOf, readClaudeAccount } from './login.js'
import { ensureApiKeyApproved, ensureProjectTrusted, writeIsolationFiles, writeLimitedMcpConfig, writeLimitedSettings, writeLoginFiles } from './isolation.js'
import { CLAUDE_BIN, CLAUDE_BIN_DIR, claudeRuntime } from './runtime.js'
import { asAgentRuntime } from '../managed-runtime.js'
import { deleteTranscript, readSessionSummary } from './session-summary.js'
import { createClaudeSdkRuntimes } from './sdk-runtime.js'
import { ClaudeSignIn } from './sign-in.js'

/**
 * Claude Code as an agent provider: the cockpit's own `claude` (runtime.ts,
 * never the user's install) in a CLAUDE_CONFIG_DIR of the app's (isolation.ts):
 * the folder of its space's agent's own runtime (folders.ts), signed in there
 * (sign-in.ts, or /login in a session), or on the token or API of the
 * subscription the space runs on.
 */

// Notification types that mean "Claude stopped and needs the human".
// idle_prompt (60s of inactivity after a turn) adds nothing over `done`.
const WAITING_TYPES = new Set([
  'permission_prompt',
  'worker_permission_prompt',
  'agent_needs_input',
  'elicitation_dialog',
  'elicitation_url_dialog',
])

/** The id Claude Code files the conversation under. */
const transcriptId = (session: SessionRef) => session.providerSessionId ?? session.sessionId

/**
 * The temp folder a session runs with, made owner-only: its agent's (SessionSpace.tempDir: an own runtime's, else
 * <home>/agents/<agent id>/tmp), else, in a space without an agent, one beside the space's session files
 * (<folder>/spaces/<space id>/tmp). A session's own temp folder, when the switch gives it one
 * (application/session-temp.ts), wins over it.
 */
function sessionTempDir(space: SessionSpace, runtime: SessionAgentRuntime | null): string {
  const dir = runtime?.tempDir || space.tempDir || path.join(path.dirname(space.files.settings), 'tmp')
  makeTempDir(dir)
  return dir
}

/**
 * What every session runs with, whatever its space: MCP servers get only the environment their
 * definition names, no second memory beside the brain, the agent's own temp folder.
 */
function agentEnv(tempDir: string): Record<string, string> {
  return {
    CLAUDE_CODE_MCP_ALLOWLIST_ENV: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_TMPDIR: tempDir,
    TMPDIR: tempDir,
  }
}

class ClaudeProvider implements AgentProvider {
  readonly id = 'claude' as const
  readonly label = 'Claude Code'
  readonly adoptsSessionId = true
  /** Its chat runtime registers the end_turn tool (sdk-runtime.ts workerOptions). */
  readonly capabilities: ProviderCapabilities = {
    chat: { supported: true },
    endTurnTool: { supported: true },
    messaging: { supported: true },
    terminalTools: { supported: false, reason: 'Claude Code sessions have the cockpit\'s tools built in in the chat; in the terminal fallback they have none.' },
    // Its launch writes the profile's denied tools and MCP servers, which the Agent SDK takes as they are.
    toolLimits: { supported: true },
  }
  /** Claude Code through the Agent SDK (sdk-runtime.ts). */
  readonly chatRuntime = createClaudeSdkRuntimes()

  readonly runtime = asAgentRuntime(claudeRuntime, 'Settings › About › Claude Code › "Check now" sets it up; then reopen this pane.')

  /** What `claude auth status` reports in the set's Claude Code folder; not signed in without one. */
  readonly auth = {
    signedIn: async (folders: FolderSet) => {
      const dir = folders.configDirs.claude
      return dir ? (await readClaudeAccount(dir))?.loggedIn === true : false
    },
    // readClaudeAccount is null when `claude auth status` could not say.
    signInState: async (folders: FolderSet) => {
      const dir = folders.configDirs.claude
      if (!dir) return false
      return (await readClaudeAccount(dir))?.loggedIn ?? null
    },
    account: async (folders: FolderSet) => {
      const dir = folders.configDirs.claude
      return dir ? loginAccountOf(await readClaudeAccount(dir)) : null
    },
    invalidate: (folders?: FolderSet) => {
      if (!folders) invalidateAccountCache()
      else if (folders.configDirs.claude) invalidateAccountCache(folders.configDirs.claude)
    },
  }

  /** `claude auth login` driven from the page (sign-in.ts), into the folder the target's sessions use. */
  readonly signIn = new ClaudeSignIn({
    configDirFor: targetFolder,
    signedIn: (configDir) => invalidateAccountCache(configDir),
  })

  /** The files of every set's Claude Code folder; a space's mcp.json and settings.json are written by brain-space.ts (writeSpaceFiles). */
  prepare(ctx: IsolationContext, folderSets: FolderSet[]): void {
    const dirs = folderSets.flatMap((set) => set.configDirs.claude ?? [])
    writeIsolationFiles(ctx.hookUrl, ctx.hookToken, dirs)
    for (const dir of dirs) this.markSeeded(dir)
  }

  /** The folders prepared since the boot: each once, as sessions of other spaces may run in it meanwhile. */
  private readonly prepared = new Set<string>()

  /**
   * The Claude Code folder a space runs in, as it opens (a subscription's made since the boot, an agent's main folder):
   * the managed skills and the first-run state, as prepare writes them, once per folder and boot. Nothing is created
   * for a missing folder.
   */
  prepareRuntime(runtime: SessionAgentRuntime): void {
    const configDir = runtime.configDirs.claude
    if (!configDir || this.prepared.has(configDir) || !fs.existsSync(configDir)) return
    writeLoginFiles(configDir)
    this.markSeeded(configDir)
  }

  /** Counted as prepared once its .claude.json could be read (and so seeded); one that can't is tried at the next open. */
  private markSeeded(configDir: string): void {
    if (readClaudeJson(configDir) !== null) this.prepared.add(configDir)
  }

  trustProject(projectPath: string, space?: SessionSpace): void {
    // A missing folder is reported at launch and must not be created here.
    if (space?.runtime?.problem('claude')) return
    const configDir = space ? folderFor(space, 'claude') : null
    // The project's trust flag lives in the APP's .claude.json — never the user's.
    if (configDir) ensureProjectTrusted(projectPath, configDir)
  }

  launch(req: LaunchRequest): LaunchSpec {
    const runtime = req.space.runtime ?? null
    const configDir = targetFolder(req.space)
    const profile = req.toolProfile ?? null
    // A session's own mcp.json: when its profile limits the servers, or it is given extra ones.
    const extra = req.extraMcpServers && Object.keys(req.extraMcpServers).length > 0 ? req.extraMcpServers : null
    const limitedMcp = profile?.mcpServers || extra
      ? writeLimitedMcpConfig(req.space.files.mcpConfig, req.sessionId, profile?.mcpServers ?? null, extra ?? {})
      : null
    // The space's allowlist holds in a limited session too: servers it is given beside the space's are allowed in its own copy.
    const settings = extra ? writeLimitedSettings(req.space.files.settings, req.sessionId, extra) : req.space.files.settings
    // Browser control: a limited session's only when lent; else as its agent's record says. Never on a setup-token or an
    // API, lent or not: Chrome works on the folder's sign-in only.
    const credential = runtime?.credential?.('claude') ?? null
    const signedInHere = !credential || chromeWorksOn(credential.kind)
    const chrome = signedInHere && (req.chrome === true || (!limitedMcp && runtime !== null && runtime.chrome))
    const args = [
      // Every kind of space alike: the space's mcp.json (its brain and plugin servers), and its settings.json, whose
      // allowedMcpServers names the only servers that load — those, and the claude.ai connectors and Claude Code
      // plugin servers switched on in the space. The user's own ~/.claude.json never reaches a session:
      // CLAUDE_CONFIG_DIR isolates it.
      '--mcp-config', limitedMcp ?? req.space.files.mcpConfig,
      // A tool profile: exactly its own mcp.json, no connector, whatever else is configured or allowed.
      ...(limitedMcp ? ['--strict-mcp-config'] : []),
      ...(chrome ? ['--chrome'] : []),
      ...(profile?.deniedTools.length ? ['--disallowedTools', profile.deniedTools.join(',')] : []),
      '--settings', settings, '--setting-sources', 'user,project,local',
      // Permission mode: the agent's "Ask before risky actions" (Settings › Agents, default on: auto);
      // unattended sessions always auto.
      '--permission-mode', req.unattended ? 'auto' : permissionModeOf(runtime),
      // The address other sessions reach this one by (ListAgents / SendMessage) — not the sidebar title.
      '--name', req.address,
      // Claude Code adopts the cockpit's id (--session-id), so both ids are the same.
      ...(req.resume ? ['--resume', req.providerSessionId ?? req.sessionId] : ['--session-id', req.sessionId]),
    ]
    if (req.initialPrompt) args.push(req.initialPrompt)
    // The token or the API of the subscription the space runs on (Settings › Subscriptions & APIs), or, on a browser
    // sign-in, none: Claude Code uses the sign-in stored in its folder.
    const oauthToken = credential?.kind === 'token' ? credential.token : null
    const api = credential?.kind === 'api' ? credential : null
    // An Anthropic API key in the environment opens with Claude Code's "use this API key?" question unless approved.
    if (api?.apiKey && api.service !== 'foundry') ensureApiKeyApproved(api.apiKey, configDir)
    return {
      bin: CLAUDE_BIN,
      args,
      ...(chrome ? { chrome } : {}),
      ...(extra ? { settings } : {}),
      ...(profile || limitedMcp ? { limits: { mcpConfig: limitedMcp, deniedTools: profile?.deniedTools ?? [] } } : {}),
      env: {
        CLAUDE_CONFIG_DIR: configDir,
        // The cockpit updates its own Claude Code (runtime.ts). Claude's own
        // updater would install a native copy into the user's ~/.local.
        DISABLE_AUTOUPDATER: '1',
        // The terminal fallback: Claude Code's fullscreen renderer keeps the input
        // pinned at the bottom of the pane (a launch setting, /tui cannot switch it).
        CLAUDE_CODE_NO_FLICKER: '1',
        // `claude` typed inside a session is the cockpit's as well.
        PATH: [CLAUDE_BIN_DIR, process.env.PATH].filter(Boolean).join(path.delimiter),
        ...(oauthToken ? { CLAUDE_CODE_OAUTH_TOKEN: oauthToken } : {}),
        ...(api ? claudeApiEnv(api) : {}),
        // The session knows its own address, to name it when it messages a session.
        COCKPIT_SESSION_ADDRESS: req.address,
        ...agentEnv(sessionTempDir(req.space, runtime)),
        ...(limitedMcp ? { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } : {}),
      },
    }
  }

  /**
   * Whether claude wrote a transcript for this session. Claude Code stores it as
   * `<configDir>/projects/<cwd-slug>/<id>.jsonl` and only after the first turn.
   * Scans every project dir instead of re-deriving the slug — the id is unique
   * and the slug rule (truncation + hash for long paths) is Claude Code's.
   */
  canResume(session: SessionRef): boolean {
    const configDir = folderFor(session, 'claude')
    if (!configDir) return false
    const projectsDir = path.join(configDir, 'projects')
    try {
      return fs.readdirSync(projectsDir).some((dir) =>
        fs.existsSync(path.join(projectsDir, dir, `${transcriptId(session)}.jsonl`)))
    } catch {
      return false
    }
  }

  resumeNotFound(earlyOutput: string): boolean {
    return /No conversation found/.test(earlyOutput)
  }

  /**
   * Claude Code's hooks (written into the isolated settings.json by isolation.ts):
   *
   *   UserPromptSubmit → working   (the user sent a prompt, Claude is on it)
   *   Stop             → done      (the assistant turn finished)
   *   Notification     → waiting   (permission / elicitation / agent input)
   */
  turnSignal(payload: Record<string, unknown>): TurnSignal | null {
    const providerSessionId = payload.session_id
    if (typeof providerSessionId !== 'string' || !providerSessionId) return null
    switch (payload.hook_event_name) {
      case 'UserPromptSubmit': return { kind: 'turn', providerSessionId, state: 'working', prompt: true }
      case 'Stop': return { kind: 'turn', providerSessionId, state: 'done' }
      case 'Notification': {
        const type = payload.notification_type
        return typeof type === 'string' && WAITING_TYPES.has(type)
          ? { kind: 'turn', providerSessionId, state: 'waiting' }
          : { kind: 'unclassified', label: String(type) }
      }
      default: return null
    }
  }

  summary(session: SessionRef): SessionSummary {
    const configDir = folderFor(session, 'claude')
    // Without a folder of its runtime there is nothing to read: no project path, no file.
    return configDir ? readSessionSummary(session.projectPath, transcriptId(session), session.greeted, configDir) : readSessionSummary(null, transcriptId(session), session.greeted, '')
  }

  deleteTranscript(session: SessionRef): void {
    const configDir = folderFor(session, 'claude')
    if (configDir) deleteTranscript(session.projectPath, transcriptId(session), configDir)
  }
}

export function createClaudeProvider(): AgentProvider {
  return new ClaudeProvider()
}
