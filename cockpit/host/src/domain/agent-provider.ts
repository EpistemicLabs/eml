import type { ModelOption, SessionRuntimeFactory, SessionRuntimeKind } from './session-runtime.js'
import type { ToolProfile, McpServerSpec } from './tool-profile.js'
import type { FolderSet } from './folder-set.js'
import type { CodexChoices } from './agent-runtime.js'
import type { ApiService, SignedInAccount } from './subscription.js'
import type { SkillOffLists } from './space-skills.js'

/**
 * The agent CLI a cockpit session runs, as the host sees it (ARCHITECTURE.md,
 * "First step: agent providers"). The host owns panes, the ledger, turn state
 * and the brain; everything that differs per CLI — binary, sign-in, isolated
 * config, command line, hooks, transcripts — sits behind this port.
 *
 * Domain layer: types and constants, no I/O. Adapters live in infrastructure/providers/.
 */

export const PROVIDER_IDS = ['claude', 'codex', 'qwen'] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]

/** Header a session hook sends next to its payload: the cockpit's id of the session it runs in. */
export const HOOK_SESSION_HEADER = 'x-cockpit-session'

export type TurnState = 'idle' | 'working' | 'done' | 'waiting'

/** Header that carries the per-boot hook token to the host's POST /api/hook. */
export const HOOK_TOKEN_HEADER = 'x-cockpit-hook'

/**
 * What the host knows when it writes a provider's isolated config (once per
 * boot). The brain is not part of it: a session's brain is its space's
 * (SessionSpace), and a cockpit has several.
 */
export interface IsolationContext {
  /** POST target for the provider's session hooks, and the per-boot token they send as HOOK_TOKEN_HEADER. */
  hookUrl: string
  hookToken: string
  /** The host's brain MCP endpoint (brain-mcp.ts), for a provider whose MCP config is shared by every space. */
  mcpUrl: string
  /**
   * The host's endpoint for the cockpit's own session tools (cockpit-mcp.ts): end_turn, schedule, send_message,
   * list_sessions for a session that runs in a terminal. For a provider whose terminal sessions get them over MCP;
   * the same token and session headers as the brain endpoint guard it.
   */
  cockpitMcpUrl: string
  /**
   * Folders outside a session's project that it must be able to write to
   * (worker requests, task files) — for providers that confine writes.
   */
  writableDirs: string[]
}

/**
 * The brain space a session runs in (brain-space.ts): the files the host wrote
 * for the space and its per-boot MCP token, which picks the space on the
 * host's brain MCP endpoint and hook routes (brain-mcp.ts). A session only
 * ever gets its own space, and never a brain token — the MCP token reaches the
 * agent CLI through the space's config files or the session's environment,
 * never argv.
 */
export interface SessionSpace {
  id: string
  mcpToken: string
  /** The bound agent's runtime (agent-runtime.ts): its sessions run in its folders. Null for a space without one, which starts nothing. */
  runtime: SessionAgentRuntime | null
  /**
   * The bound agent's temp folder, for a provider that points its sessions at it: its own runtime's, else the one
   * under the home's folder of the agent (brain-space.ts sessionSpaceOf); absent for a space without an agent.
   */
  tempDir?: string
  files: {
    /** The brain MCP server for this space, as Claude Code's --mcp-config takes it. */
    mcpConfig: string
    /** The session hooks for this space, as Claude Code's --settings takes them. */
    settings: string
    /** The EML client config (the host's hook routes + the MCP token) the EML hooks of this space read. */
    emlConfig: string
    /** Qwen Code's system settings for this space (QWEN_CODE_SYSTEM_SETTINGS_PATH): the skills off in it. */
    qwenSettings?: string
  }
  /** The skills off in the space, per agent CLI (domain/space-skills.ts offListFor); absent: none. */
  skillsOff?: SkillOffLists
}

/**
 * An agent's runtime as a session sees it: everything the session keeps goes
 * into this runtime's folders (a folder set, domain/folder-set.ts), never into the shared config.
 */
export interface SessionAgentRuntime extends FolderSet {
  id: string
  /** The agent's config folder per agent CLI, as stored in its record. A CLI not named here cannot run this agent. */
  configDirs: Partial<Record<ProviderId, string>>
  /** The agent's own temp folder. */
  tempDir: string
  /** Its sessions get browser control (Claude in Chrome). */
  chrome: boolean
  /**
   * Its sessions ask before risky actions (each CLI's ask/auto mode), or act without asking (its full-access mode).
   * Absent: the cockpit-wide setting of before (a runtime without a v2 record). Unattended sessions always run in auto.
   */
  ask?: boolean
  /** The agent CLI its new sessions start with; absent: the cockpit's default. */
  start?: ProviderId
  /** How its Codex sessions run (network, reasoning effort); absent: the cockpit-wide settings of before. */
  codex?: CodexChoices
  /**
   * What a session of this CLI signs in with, read when it launches (domain/subscription.ts): its own folder's
   * sign-in, a shared subscription's token, or an API. Null when it names none or the subscription is gone (then
   * `problem` says why). Absent: its own folder's sign-in.
   */
  credential?(provider: ProviderId): AgentCredential | null
  /** Why a session of this CLI must not start right now, or null. Looks at the files on every call. */
  problem(provider: ProviderId): string | null
  /** Record what the boot found wrong; from then on `problem` answers with it. */
  setProblem(why: string): void
}

/** What a session signs in with (SessionAgentRuntime.credential). The token and the key are secrets: never logged, never sent to the page. */
export type AgentCredential =
  | { kind: 'own' }
  | { kind: 'token'; token: string }
  /** An endpoint with its key (none: a local server, or Foundry's Azure sign-in); `service` for Claude Code and Codex. */
  | { kind: 'api'; baseUrl: string; model: string; apiKey: string | null; service?: ApiService }

export interface LaunchRequest {
  /** The cockpit's id of the session; a provider that takes its ids from the caller starts under it. */
  sessionId: string
  /** The session's address for cross-session messaging (session-address.ts); a provider without such messaging ignores it. */
  address: string
  /** The brain space the session runs in. */
  space: SessionSpace
  /** The provider's own id of the conversation, once known (see SessionRef). */
  providerSessionId: string | null
  /** Continue the provider's stored conversation instead of starting a new one. */
  resume: boolean
  /** First message of a new session (worker spawns, onboarding); null for an empty prompt. */
  initialPrompt: string | null
  /** Nobody is watching this session (a worker): it must not stop to ask for permission. */
  unattended: boolean
  /** What the session may use. */
  toolProfile?: ToolProfile | null
  /** Browser control lent for now (a limited job's Chrome grant), whatever its space or limits say; a provider without it ignores it. */
  chrome?: boolean
  /** MCP servers it gets beside its space's, by name; a provider without MCP ignores them. */
  extraMcpServers?: Record<string, McpServerSpec>
}

/** Binary, arguments and the provider's own environment for one session process. */
export interface LaunchSpec {
  bin: string
  args: string[]
  env: Record<string, string>
  /** It gets browser control (Claude in Chrome), for a runtime that doesn't use `args`. */
  chrome?: boolean
  /** The settings file it starts with, for a runtime that doesn't use `args` (a limited session's own copy); absent: its space's. */
  settings?: string
  /** The session's limits from its tool profile, for a runtime that doesn't use `args`. */
  limits?: { mcpConfig: string | null; deniedTools: string[] }
  /**
   * The only variables the session's process may get, for a CLI that hands its whole environment on (Qwen Code to its
   * stdio MCP servers): whatever else the host adds is left out (confineEnv). Absent: all of it.
   */
  envOnly?: readonly string[]
}

/** The environment a session's process starts with: `env` as the host built it, narrowed to the launch's envOnly. */
export function confineEnv(env: Record<string, string>, launch: Pick<LaunchSpec, 'envOnly'>): Record<string, string> {
  const only = launch.envOnly
  if (!only) return env
  return Object.fromEntries(Object.entries(env).filter(([name]) => only.includes(name)))
}

export interface SessionRef {
  /** The cockpit's id: panes, ledger, turn state and the API use this one. */
  sessionId: string
  /**
   * The id the provider itself knows the conversation by, learned from its
   * first hook; null until then. A provider that starts under the cockpit's
   * id reports that same id.
   */
  providerSessionId: string | null
  /** The session's project folder; null for a project without one. */
  projectPath: string | null
  /**
   * The first prompt is the cockpit's greeting, not the user's (session-greeting.ts);
   * null when the ledger does not know (an entry from before it recorded this).
   */
  greeted: boolean | null
  /** The runtime of the session's space, whose folders keep its conversation; null: none, so nothing is read. */
  runtime: SessionAgentRuntime | null
}

/** Best-effort display data for the sidebar, read from the provider's transcript. */
export interface SessionSummary {
  /** The first user prompt, shortened; the cockpit's greeting does not count. */
  summary: string | null
  /**
   * The title the provider generates for the session itself; null when it has
   * none, or when it was made from the greeting.
   */
  aiTitle: string | null
  lastActivity: string | null
  messageCount: number
  /** Timestamp of the last user/assistant message (null before the first turn). */
  lastMessageAt: string | null
  /** What the last assistant reply is about, one line (domain/reply-line.ts); null before the first reply. */
  lastReply: string | null
  /** Model id of the last assistant message. */
  model: string | null
  /** What the model had in context at the last assistant turn, in tokens. */
  contextTokens: number | null
}

/** A session hook, read by the provider that sent it. */
export type TurnSignal =
  /**
   * The session changed turn state; the id is the provider's own. `settleMs`:
   * the state often resolves by itself within moments — apply it only if the
   * session sends nothing else for that long.
   * `prompt`, with `working`: the user sent a prompt, a new turn starts — not a tool that ran in the turn.
   */
  | { kind: 'turn'; providerSessionId: string; state: Exclude<TurnState, 'idle'>; settleMs?: number; prompt?: true }
  /** A hook the host has no state for — logged so new ones can be classified. */
  | { kind: 'unclassified'; label: string }

export interface RuntimeResult {
  at: string
  outcome: 'installed' | 'updated' | 'up_to_date' | 'rolled_back' | 'failed'
  from?: string | null
  to?: string | null
  error?: string
}

/** A cockpit-owned CLI: which version runs, what the last check did. */
export interface RuntimeState {
  channel: string
  autoUpdate: boolean
  current: string | null
  previous: string | null
  /** A version the user rolled back from — the updater won't install it (or older) again. */
  skipVersion: string | null
  lastCheckAt: string | null
  lastResult: RuntimeResult | null
}

/** The provider's CLI, owned by the cockpit: installed into the app home, verified, kept up to date. */
export interface AgentRuntime {
  /** The usable version, or null when sessions cannot start. */
  version(): string | null
  /** Why sessions can't start right now, or null when the runtime is ready. */
  problem(): string | null
  /** What the user does about a problem — shown under it in the pane. */
  readonly problemHint: string
  /** Host start: make the runtime usable if it is not and installs unasked. Never rejects — see lastError(). */
  install(): Promise<void>
  /** The error of the last failed install or update, if that is the current state. */
  lastError(): string | null
  scheduleUpdates(): void
  state(): RuntimeState
  /** Install it, or look for a newer version (Settings › About › "Check now" / "Set up now"). */
  check(): Promise<RuntimeState>
  /** Back to the previous version; rejects when there is none. */
  rollback(): Promise<RuntimeState>
  setAutoUpdate(autoUpdate: boolean): RuntimeState
}

/** A provider's own user settings (Settings › Agents), the whole cockpit's, as a flat record. */
export interface AgentSettings {
  read(): Record<string, boolean | string>
  /** Returns an error message for the UI, or null on success. */
  write(patch: Record<string, unknown>): string | null
}

export interface AgentAuth {
  /**
   * Whether sessions of this provider can talk to their model right now with the sign-in in this folder set's folder
   * for it (false without one). May answer from a cache: the UI asks often, the answer changes when a sign-in ends
   * (signIn below, or one inside a session) — see invalidate.
   */
  signedIn(folders: FolderSet): Promise<boolean>
  /**
   * The same, as a definite answer only: true or false when the CLI said so, null when it could not be asked (a
   * timeout, the CLI missing or updating, output it does not understand). Absent: signedIn's answer is definite.
   */
  signInState?(folders: FolderSet): Promise<boolean | null>
  /** Who the sign-in in the set's folder belongs to, for the account line; null when not signed in or the CLI can't say. Never rejects. */
  account(folders: FolderSet): Promise<SignedInAccount | null>
  /** Forget the cached answers (absent: of every folder): a sign-in ended, a session ended, or the user asked for a fresh look. */
  invalidate(folders?: FolderSet): void
}

/**
 * What the CLI definitely says about the sign-in in the set's folder: true or false, or null when it could not say. A
 * CLI without signInState answers definitely with signedIn; a check that fails could not say either.
 */
export function signInStateOf(auth: Pick<AgentAuth, 'signedIn' | 'signInState'>, folders: FolderSet): Promise<boolean | null> {
  return (auth.signInState ? auth.signInState(folders) : auth.signedIn(folders)).catch(() => null)
}

/**
 * What a sign-in is for: a runtime, whose folder for the CLI it lands in. `subscription` names the browser subscription
 * whose folder it is (agent-runtime.ts subscriptionSignInTarget); absent: a space's runtime.
 */
export type SignInTarget = Pick<SessionSpace, 'runtime'> & { subscription?: string }

/**
 * A sign-in the host runs with the provider's CLI on the user's behalf, so the
 * user never needs a terminal for it (Settings › About, the first-run card).
 * The page shows `url`; the user signs in there, and either types `userCode`
 * on that page (a device code) or brings back the code the page shows and
 * pastes it here (`takesCode`), which the host hands to the CLI.
 */
export interface SignInAttempt {
  id: string
  /**
   * waiting: on the user; checking: the CLI has the pasted code; done, failed,
   * cancelled: over.
   */
  state: 'waiting' | 'checking' | 'done' | 'failed' | 'cancelled'
  /** The page the user signs in on. */
  url: string
  /** A code the user enters on that page; null when the flow has none. */
  userCode: string | null
  /** The page ends with a code the user pastes back (submitCode). */
  takesCode: boolean
  /** Why it failed or ended by itself (open too long); null otherwise. */
  error: string | null
}

export interface AgentSignIn {
  /**
   * Starts a sign-in into the folder the target's sessions use (domain/folder-set.ts
   * folderFor), and ends one still open for the same target; another target's stays
   * open. Rejects with a message for the UI when the CLI cannot start it.
   */
  start(target: SignInTarget): Promise<SignInAttempt>
  /**
   * The attempt as it stands; null when the host does not know the id (any more) for this target: an attempt is
   * known only to the target it was started for. So are submitCode and cancel.
   */
  read(id: string, target: SignInTarget): SignInAttempt | null
  /** Hands the code the user pasted to the CLI and resolves once the CLI has taken or refused it. */
  submitCode(id: string, code: string, target: SignInTarget): Promise<SignInAttempt>
  cancel(id: string, target: SignInTarget): Promise<SignInAttempt | null>
}

/** Whether a provider has a feature; one without it says why, for the UI and for a refusal. */
export type Capability = { supported: true } | { supported: false; reason: string }

/**
 * The features that differ per provider:
 *   chat           its sessions can run in the chat view (a SessionRuntime, domain/session-runtime.ts),
 *                  which also reads their earlier conversation
 *   endTurnTool    its sessions have the end_turn tool (domain/turn-end.ts): in the chat, or in a terminal
 *                  with terminalTools; a session without it says how its turn ends in the text of its reply
 *   messaging      another session can send to its sessions by their address (LaunchRequest.address); one
 *                  session may be narrower (AgentProvider.messagingOf, sessionMessaging)
 *   terminalTools  its terminal sessions get the cockpit's tools from the host's MCP endpoint (cockpit-mcp.ts)
 *   toolLimits     its chat sessions hold a tool profile's limits (LaunchRequest.toolProfile): a worker given one
 *                  starts only where it holds
 */
export const CAPABILITY_IDS = ['chat', 'endTurnTool', 'messaging', 'terminalTools', 'toolLimits'] as const
export type CapabilityId = (typeof CAPABILITY_IDS)[number]
export type ProviderCapabilities = Record<CapabilityId, Capability>

export interface AgentProvider {
  readonly id: ProviderId
  /** Product name for logs and messages, e.g. "Claude Code". */
  readonly label: string
  /**
   * Whether a new session starts under the cockpit's session id (true), or the
   * provider assigns its own and reports it with the session's first hook (false).
   */
  readonly adoptsSessionId: boolean
  /** What this provider's sessions can do; the host and the UI read it instead of asking which provider it is. */
  readonly capabilities: ProviderCapabilities
  /** The provider's sessions in the chat, where every session runs; a terminal is only the fallback (terminal-fallback.ts). */
  readonly chatRuntime: SessionRuntimeFactory
  /**
   * The models a new chat of this provider can start with in `space`, asked without a session (the launchers' agent
   * picker, GET /api/providers/models). Resolves, never rejects: empty when it cannot say. Absent: the provider lists
   * its models only from a running chat, and the host offers the ones its last chat reported (application/chat-models.ts).
   */
  chatModels?(space?: SessionSpace): Promise<ModelOption[]>
  readonly runtime: AgentRuntime
  readonly auth: AgentAuth
  /** A sign-in without a terminal; absent for a provider that signs in some other way (Qwen: an endpoint). */
  readonly signIn?: AgentSignIn
  /** Settings of this provider the generic settings UI can show; absent when it has none there. */
  readonly settings?: AgentSettings
  /**
   * Write the files the provider's sessions share, and the isolated config into its folder of each folder set
   * (domain/folder-set.ts): brain MCP, session hooks, EML hooks, skills. Once per boot, before any launch. A set
   * without a folder for this provider is left alone.
   */
  prepare(ctx: IsolationContext, folderSets: FolderSet[]): void
  /**
   * The same into the folder a space's runtime runs in for this provider (its subscription's, else its agent's
   * record's), when it is there (a missing folder stays missing; the runtime's problem says so), with the plugin
   * servers of the spaces that run in it only. After prepare, for each space's runtime as it opens.
   */
  prepareRuntime?(runtime: SessionAgentRuntime): void
  /** Let sessions open this folder without the provider's trust prompt. Idempotent. */
  trustProject(projectPath: string, space?: SessionSpace): void
  /**
   * Whether this one session can be handed a message, by where it ran last (the ledger's runtime; undefined: a
   * session not started yet). Absent: as `capabilities.messaging` says for every session of the provider.
   */
  messagingOf?(session: { runtime: SessionRuntimeKind } | undefined): Capability
  launch(req: LaunchRequest): LaunchSpec
  /** Whether the provider has a stored conversation for this session. */
  canResume(session: SessionRef): boolean
  /** Whether a resumed process that exited at once said it has no such conversation (the host then starts it fresh). */
  resumeNotFound(earlyOutput: string): boolean
  /** Read a hook payload the provider's sessions posted; null when it means nothing to the host. */
  turnSignal(payload: Record<string, unknown>): TurnSignal | null
  summary(session: SessionRef): SessionSummary
  /** Delete the stored conversation (best-effort). */
  deleteTranscript(session: SessionRef): void
}

/**
 * Whether a session can be handed a message: what its provider says of that session (messagingOf), else of all its
 * sessions (capability messaging). What the directory lists, what a spawn answers with an address and what a delivery
 * to a stopped session goes by.
 */
export function sessionMessaging(provider: Pick<AgentProvider, 'capabilities' | 'messagingOf'>, session: { runtime: SessionRuntimeKind } | undefined): Capability {
  return provider.messagingOf ? provider.messagingOf(session) : provider.capabilities.messaging
}
