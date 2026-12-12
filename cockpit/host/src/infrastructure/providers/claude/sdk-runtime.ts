import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createSdkMcpServer, query, getSessionMessages, tool, type CanUseTool, type HookInput, type PermissionMode, type PermissionResult, type Query, type RewindFilesResult, type SDKMessage, type SDKUserMessage, type SessionMessage, type SlashCommand } from '@anthropic-ai/claude-agent-sdk'
import type {
  ImageInput, CommandInfo, ModeOption, PermissionAnswer, Question, RuntimeEvent, SessionRuntime, SessionRuntimeFactory, SessionRuntimeStart, RuntimeFeature, ToolKind, ToolServer, ToolServerSignIn,
} from '../../../domain/session-runtime.js'
import { folderFor } from '../../../domain/folder-set.js'
import { NO_FILE_RESTORE, type FileRestore } from '../../../domain/rewind.js'
import { permissionModeOf } from './login.js'
import { claudeEventWindows } from './plan-usage.js'
import { readSessionUsage } from './session-usage.js'
import { CLAUDE_BIN } from './runtime.js'
import { readRewindPoint } from './rewind-point.js'
import { transcriptPathFor } from './session-summary.js'
import { SESSION_TOOLS } from '../../../domain/session-tools.js'
import { endTurn, linkFolder, schedule, sendFeedback, taskHold, type ToolAnswer } from '../../../application/session-tools.js'
import { newestRunDir, watchWorkflowJournal, workflowsDir, type JournalWatch, type JournalWatcher } from './workflow-journal.js'

// Where these were first; their definitions are domain/session-tools.ts.
export { OFFER_SPLIT_ANSWER, OFFER_SPLIT_TOOL, PROPOSE_SORT_ANSWER, PROPOSE_SORT_TOOL, scheduleToolDescription } from '../../../domain/session-tools.js'

/**
 * Claude Code through the Agent SDK as a SessionRuntime: the same binary, config
 * dir, hooks and brain MCP as a terminal session, and the same transcript. The
 * only file that imports the SDK.
 */

// close() lets the CLI finish on stdin EOF (about 2 s), then ends it; this is the
// bound for a process that ignores all of that.
const EXIT_TIMEOUT_MS = 8_000
const MAX_TOOL_OUTPUT = 20_000
const STDERR_TAIL = 2_000
// A run's folder may be made a moment before its task_started arrives.
const WORKFLOW_DIR_SLACK_MS = 5_000

const TOOL_KINDS: Record<string, ToolKind> = {
  Read: 'read', NotebookRead: 'read',
  Edit: 'edit', Write: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit',
  Bash: 'execute', BashOutput: 'execute', KillShell: 'execute',
  Grep: 'search', Glob: 'search', LS: 'search', ToolSearch: 'search',
  WebFetch: 'fetch', WebSearch: 'fetch',
  Task: 'agent', Agent: 'agent',
}

// The mode a worker runs in, as in the terminal (index.ts launch, unattended).
const WORKER_MODE = 'auto'

/** What Claude Code offers in the chat beyond the basics (domain RuntimeFeature). */
const FEATURES: RuntimeFeature[] = ['commands', 'stopAgent', 'toolServerToggle', 'toolServerReconnect', 'toolServerSignIn', 'rewind']

// How often a sign-in under way looks whether the server is connected, and for how long. A claude.ai
// connector signs in on claude.ai, which tells the CLI nothing: it is connected again each time, less often.
const SIGN_IN_POLL_MS = 2_000
const CONNECTOR_SIGN_IN_POLL_MS = 10_000
const SIGN_IN_WATCH_MS = 10 * 60_000

/**
 * The CLI's sign-in to an MCP server, as /mcp runs it: control requests the SDK's Query sends
 * (mcp_authenticate, mcp_oauth_callback_url) but leaves out of its typings.
 *
 * mcpAuthenticate answers with the page to open. For a server with its own OAuth service
 * (`callbackExpected`), the CLI waits for the browser on a callback address on this machine
 * (`http://localhost:<callbackPort>/callback`), trades the code and connects the server again by itself.
 * mcpSubmitOAuthCallbackUrl hands it that address instead, from a browser elsewhere; then the CLI
 * leaves connecting again to the caller. A claude.ai connector (`callbackExpected` false) signs in on
 * claude.ai. Without `authUrl` the server's sign-in was still good.
 */
interface McpAuthAnswer {
  authUrl?: string
  requiresUserAction?: boolean
  callbackExpected?: boolean
  state?: string
  callbackPort?: number
}
interface McpSignIn {
  mcpAuthenticate(serverName: string): Promise<McpAuthAnswer | undefined>
  mcpSubmitOAuthCallbackUrl(serverName: string, callbackUrl: string): Promise<unknown>
}

function mcpSignIn(query: Query): McpSignIn {
  const calls = query as unknown as Partial<McpSignIn>
  if (typeof calls.mcpAuthenticate !== 'function' || typeof calls.mcpSubmitOAuthCallbackUrl !== 'function') {
    throw new Error('This Claude Code cannot sign in to a tool server from the chat yet. Update it (Settings › About › Claude Code › Check now), then sign in again from the chat\'s tool servers.')
  }
  return calls as McpSignIn
}

/**
 * Taking back a message that waits for the CLI: a control request (cancel_async_message) the SDK's Query sends but
 * leaves out of its typings. True: it was still waiting and is gone; false: the CLI has taken it.
 */
interface AsyncMessages {
  cancelAsyncMessage(messageUuid: string): Promise<boolean>
}

function asyncMessages(query: Query): AsyncMessages {
  const calls = query as unknown as Partial<AsyncMessages>
  if (typeof calls.cancelAsyncMessage !== 'function') {
    throw new Error('This Claude Code cannot take back a queued message yet. Update it (Settings › About › Claude Code › Check now), then try again.')
  }
  return calls as AsyncMessages
}

// What the CLI answers a restore of the files that has nothing to go back to: rewinding was off, or no checkpoint.
const NO_CHECKPOINT = /^(No file checkpoint found|File rewinding is not enabled)/

// How the CLI's result starts when it refuses a truncating resume (resumeDropsTurn).
const REFUSAL_PREFIX = 'Resume rejected by --resume-drops-turn:'

/** The CLI refused a truncating resume (the first error of its result): why, in its words; null for any other error. */
export function refusalOf(resultText: string | undefined): string | null {
  if (!resultText?.startsWith(REFUSAL_PREFIX)) return null
  return resultText.slice(REFUSAL_PREFIX.length).trim()
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The CLI names the turn a resume drops by a UUID only. */
export const isUuid = (id: string): boolean => UUID.test(id)

/** rewindFiles' answer as the port has it. A real restore names no files; its preview does. */
export function fileRestoreOf(result: RewindFilesResult): FileRestore {
  if (!result.canRewind) {
    if (NO_CHECKPOINT.test(result.error ?? '')) return NO_FILE_RESTORE
    throw new Error(result.error || 'The files could not be restored.')
  }
  const files = result.filesChanged ?? []
  return { state: files.length > 0 ? 'changes' : 'none', files, insertions: result.insertions ?? 0, deletions: result.deletions ?? 0 }
}

/** A sign-in under way: where its callback waits (secret, in memory only) and what looks for its end. */
interface PendingSignIn {
  port: number | null
  state: string | null
  timer: ReturnType<typeof setInterval>
  finishing: boolean
}

/**
 * What the user pasted back, as the address the CLI's callback waits for: the address the sign-in page
 * ended on as it is, or a code alone, put into that address. Null when it is neither.
 */
export function callbackAddress(pasted: string, pending: { port: number | null; state: string | null } | undefined): string | null {
  const value = pasted.trim()
  if (/^https?:\/\//i.test(value)) return value
  if (!value || /\s/.test(value) || !pending?.port || !pending.state) return null
  const address = new URL(`http://localhost:${pending.port}/callback`)
  address.searchParams.set('code', value)
  address.searchParams.set('state', pending.state)
  return address.toString()
}

const MODES: ModeOption[] = [
  { id: 'default', label: 'Ask first', description: 'Asks before edits and commands' },
  { id: 'acceptEdits', label: 'Accept edits', description: 'Edits go through, commands still ask' },
  { id: 'plan', label: 'Plan', description: 'Reads and plans, changes nothing' },
  { id: 'auto', label: 'Auto', description: 'A classifier approves or stops each action' },
]

/** What a start request means for the CLI. */
export interface ClaudeStartOptions {
  /** The session's environment, with the setup-token in token mode (index.ts launch). */
  env: Record<string, string>
  /** The session's brain space, as the CLI takes it: its own MCP file when its tool profile limits the servers. */
  files: { mcpConfig: string; settings: string }
  /** Exactly the servers of `files.mcpConfig`, no connector: a limited session only; every other is held to its settings' allowlist. */
  strictMcp: boolean
  /** Browser control (Claude in Chrome): index.ts launch decides, for a chat as for a terminal. */
  chrome: boolean
  /** Built-in tools this session may not use (its tool profile). */
  deniedTools: string[]
}

/** Reads a start request as Claude Code takes it: from the provider's launch and the session's space. */
export function claudeStartOptions({ env, launch, space }: Pick<SessionRuntimeStart, 'env' | 'launch' | 'space'>): ClaudeStartOptions {
  // In token mode the launch carries the setup-token (CLAUDE_CODE_OAUTH_TOKEN), as for a
  // terminal: the CLI under the SDK reads it from its own environment, this session's only.
  return {
    env,
    // The same files and limits as the terminal's arguments (index.ts launch).
    files: { mcpConfig: launch.limits?.mcpConfig ?? space.files.mcpConfig, settings: launch.settings ?? space.files.settings },
    strictMcp: !!launch.limits?.mcpConfig,
    chrome: launch.chrome === true,
    deniedTools: launch.limits?.deniedTools ?? [],
  }
}

// A subagent's own bookkeeping, nothing it did.
const HIDDEN_AGENT_TOOLS = new Set(['SubagentHandback'])

// The text the CLI writes as the assistant when a turn has nothing to say.
const NO_RESPONSE = 'No response requested.'

const VERBS: Record<ToolKind, string> = {
  read: 'Read', edit: 'Edit', execute: 'Run', search: 'Search', fetch: 'Fetch', agent: 'Agent', other: '',
}

function stringField(input: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string' && value) return value
  }
  return null
}

function toolKind(name: string): ToolKind {
  return TOOL_KINDS[name] ?? 'other'
}

/** One line for a tool row: verb and target. */
export function toolTitle(name: string, input: Record<string, unknown>): string {
  const kind = toolKind(name)
  const target = stringField(input, 'file_path', 'notebook_path', 'command', 'pattern', 'query', 'url', 'description', 'path')
  const firstLine = target?.split('\n')[0] ?? ''
  if (kind === 'other') return firstLine ? `${name} ${firstLine}` : name
  return firstLine ? `${VERBS[kind]} ${firstLine}` : VERBS[kind]
}

function resultText(content: unknown): string {
  let text = ''
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    text = content.map((block: { type?: string; text?: string }) => (block.type === 'text' ? block.text ?? '' : `[${block.type ?? 'content'}]`)).join('\n')
  }
  return text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}\n… (cut off)` : text
}

/** The user's own words in a stored message; null for what the CLI itself wrote into the user role. */
function userWords(content: unknown): string | null {
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter((block: { type?: string }) => block.type === 'text').map((block: { text?: string }) => block.text ?? '').join('\n')
      : ''
  const trimmed = text.trim()
  if (!trimmed || /^(<(command-|local-command|system-reminder|task-notification)|\[Request interrupted)/.test(trimmed)) return null
  return text
}

/**
 * What the CLI itself wrote as the assistant and nobody should read: its placeholder
 * for an empty turn. A local command's answer (`/context`) comes the same way and stays.
 */
function isPlaceholder(message: unknown): boolean {
  const { model, content } = (message ?? {}) as { model?: string; content?: unknown }
  if (model !== '<synthetic>') return false
  return Array.isArray(content) && content.every((block: { text?: string }) => block.text === NO_RESPONSE)
}

function transportOf(type: string | undefined): ToolServer['transport'] {
  if (!type) return null
  return type === 'stdio' || type === 'sdk' ? 'process' : 'web'
}

interface ContentBlock {
  type: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  text?: string
  thinking?: string
  tool_use_id?: string
  content?: unknown
  is_error?: boolean
}

function toolResultEvent(block: ContentBlock, toolUseResult: unknown): RuntimeEvent {
  const result = toolUseResult as { status?: string; handbackReport?: { text?: string } } | null | undefined
  const launched = result?.status === 'async_launched'
  return {
    kind: 'tool_result',
    toolId: block.tool_use_id ?? '',
    status: block.is_error ? 'failed' : launched ? 'launched' : 'completed',
    // A subagent's report: the result block only says it was delivered.
    output: result?.handbackReport?.text ?? resultText(block.content),
  }
}

function toolCallEvent(block: ContentBlock): RuntimeEvent {
  const name = block.name ?? 'Tool'
  const input = block.input ?? {}
  return { kind: 'tool_call', toolId: block.id ?? '', name, toolKind: toolKind(name), title: toolTitle(name, input), input }
}

/**
 * Maps the SDK's stream onto RuntimeEvents. A message arrives once per block with
 * a shared id, after its deltas: the complete block takes over the id its deltas
 * ran under. Of a subagent, its task state and tool calls come through; its text does not.
 */
export class ClaudeEventMapper {
  private messageId: string | null = null
  private open: Array<{ blockId: string; type: string; messageId: string }> = []
  private blockCounter = 0
  private sawSessionState = false
  private interrupted = false
  private agentTasks = new Set<string>()
  // Workflow runs that have started and not ended yet.
  private workflowTasks = new Set<string>()
  // Every shell task; only one running in the background is shown (`shown`).
  private shellTasks = new Map<string, { toolId: string | null; description: string; shown: boolean }>()
  private conversationId: string | null = null

  noteInterrupt(): void {
    this.interrupted = true
  }

  map(message: SDKMessage): RuntimeEvent[] {
    switch (message.type) {
      case 'system': return this.system(message)
      case 'stream_event': return this.stream(message)
      case 'assistant': return this.assistant(message)
      case 'user': return this.user(message)
      case 'result': return this.result(message)
      case 'rate_limit_event': return this.rateLimits(message)
      default: return []
    }
  }

  /** The plan limits of the subscription the session runs on, in the domain's shape; nothing when the event names none. */
  private rateLimits(message: Extract<SDKMessage, { type: 'rate_limit_event' }>): RuntimeEvent[] {
    const windows = claudeEventWindows(message.rate_limit_info)
    return windows.length > 0 ? [{ kind: 'plan_usage', windows }] : []
  }

  private system(message: Extract<SDKMessage, { type: 'system' }>): RuntimeEvent[] {
    if (message.subtype === 'init') {
      // `/clear` goes on under a new session id, and only init names it: the
      // conversation_reset message's new_conversation_id is not the transcript's.
      const reset = this.conversationId !== null && this.conversationId !== message.session_id
      this.conversationId = message.session_id
      return [
        ...(reset ? [{ kind: 'conversation_reset', conversationId: message.session_id } as const] : []),
        { kind: 'settings', model: message.model ?? null, mode: message.permissionMode },
      ]
    }
    if (message.subtype === 'status' && message.permissionMode) return [{ kind: 'settings', mode: message.permissionMode }]
    if (message.subtype === 'task_started' && message.task_type === 'local_bash') {
      const shell = { toolId: message.tool_use_id ?? null, description: message.description, shown: message.is_backgrounded === true }
      this.shellTasks.set(message.task_id, shell)
      return shell.shown ? [{ kind: 'shell_task', taskId: message.task_id, toolId: shell.toolId, description: shell.description, status: 'running' }] : []
    }
    const shell = 'task_id' in message ? this.shellTasks.get(message.task_id as string) : undefined
    if (shell && (message.subtype === 'task_updated' || message.subtype === 'task_notification')) {
      const status = message.subtype === 'task_notification' ? message.status : message.patch.status
      const ended = status === 'completed' || status === 'failed' ? status : status === 'killed' || status === 'stopped' ? 'stopped' : undefined
      const start = !shell.shown && message.subtype === 'task_updated' && message.patch.is_backgrounded === true
      if (start) shell.shown = true
      if (ended) this.shellTasks.delete(message.task_id)
      if (!shell.shown) return []
      if (start) return [{ kind: 'shell_task', taskId: message.task_id, toolId: shell.toolId, description: shell.description, status: ended ?? 'running' }]
      return ended ? [{ kind: 'shell_task', taskId: message.task_id, status: ended }] : []
    }
    if (message.subtype === 'task_started' && message.task_type === 'local_workflow') {
      if (message.skip_transcript || message.ambient) return []
      const name = message.workflow_name || message.description || 'Workflow'
      this.workflowTasks.add(message.task_id)
      return [{ kind: 'workflow_task', taskId: message.task_id, toolId: message.tool_use_id ?? null, name, status: 'running' }]
    }
    if ((message.subtype === 'task_updated' || message.subtype === 'task_notification') && this.workflowTasks.has(message.task_id)) {
      const status = message.subtype === 'task_notification' ? message.status : message.patch.status
      const ended = status === 'completed' || status === 'failed' ? status : status === 'killed' || status === 'stopped' ? 'stopped' : undefined
      if (!ended) return []
      // Its end comes as an update and again as a notification: said once.
      this.workflowTasks.delete(message.task_id)
      return [{ kind: 'workflow_task', taskId: message.task_id, status: ended }]
    }
    if (message.subtype === 'task_started') {
      if (message.task_type !== 'local_agent' || message.skip_transcript || message.ambient) return []
      this.agentTasks.add(message.task_id)
      return [{
        kind: 'agent_task', taskId: message.task_id, toolId: message.tool_use_id ?? null, description: message.description,
        agentType: message.subagent_type ?? null, status: 'running', background: message.is_backgrounded === true,
      }]
    }
    if (message.subtype === 'task_progress') {
      if (!this.agentTasks.has(message.task_id)) return []
      return [{
        kind: 'agent_task', taskId: message.task_id, activity: message.summary ?? message.description,
        tokens: message.usage.total_tokens, toolUses: message.usage.tool_uses, durationMs: message.usage.duration_ms,
      }]
    }
    if (message.subtype === 'task_updated') {
      if (!this.agentTasks.has(message.task_id)) return []
      const { status, is_backgrounded: background } = message.patch
      const ended = status === 'completed' || status === 'failed' ? status : status === 'killed' ? 'stopped' : undefined
      if (!ended && background === undefined) return []
      return [{ kind: 'agent_task', taskId: message.task_id, ...(ended ? { status: ended } : {}), ...(background !== undefined ? { background } : {}) }]
    }
    if (message.subtype === 'task_notification') {
      if (!this.agentTasks.has(message.task_id)) return []
      return [{
        kind: 'agent_task', taskId: message.task_id, status: message.status,
        ...(message.usage ? { tokens: message.usage.total_tokens, toolUses: message.usage.tool_uses, durationMs: message.usage.duration_ms } : {}),
      }]
    }
    if (message.subtype === 'compact_boundary') return [{ kind: 'compaction' }]
    if (message.subtype === 'session_state_changed') {
      this.sawSessionState = true
      const state = message.state === 'idle' ? 'idle' : message.state === 'requires_action' ? 'waiting' : 'working'
      return [{ kind: 'activity', state }]
    }
    return []
  }

  private stream(message: Extract<SDKMessage, { type: 'stream_event' }>): RuntimeEvent[] {
    if (message.parent_tool_use_id) return []
    const event = message.event as {
      type: string
      index?: number
      message?: { id?: string }
      content_block?: { type?: string }
      delta?: { type?: string; text?: string; thinking?: string }
    }
    if (event.type === 'message_start') {
      this.messageId = event.message?.id ?? `m${++this.blockCounter}`
      return []
    }
    if (event.type === 'content_block_start') {
      const type = event.content_block?.type
      if ((type === 'text' || type === 'thinking') && this.messageId) {
        this.open.push({ blockId: `${this.messageId}:${event.index ?? this.open.length}`, type, messageId: this.messageId })
      }
      return []
    }
    if (event.type === 'content_block_delta' && this.messageId) {
      const blockId = `${this.messageId}:${event.index ?? 0}`
      if (event.delta?.type === 'text_delta' && event.delta.text) return [{ kind: 'text_delta', blockId, delta: event.delta.text }]
      if (event.delta?.type === 'thinking_delta' && event.delta.thinking) return [{ kind: 'thinking_delta', blockId, delta: event.delta.thinking }]
    }
    return []
  }

  /** The id a complete block takes: the oldest streamed block of its type, else a new one (no deltas came). */
  private claim(messageId: string, type: string): string {
    const index = this.open.findIndex((block) => block.messageId === messageId && block.type === type)
    if (index < 0) return `${messageId}:final:${++this.blockCounter}`
    const [block] = this.open.splice(index, 1)
    return block.blockId
  }

  private assistant(message: Extract<SDKMessage, { type: 'assistant' }>): RuntimeEvent[] {
    if (message.parent_tool_use_id) return this.agentCalls(message.parent_tool_use_id, message.message.content as ContentBlock[])
    if (isPlaceholder(message.message)) return []
    const events: RuntimeEvent[] = []
    const messageId = (message.message as { id?: string }).id ?? message.uuid
    for (const block of message.message.content as ContentBlock[]) {
      if (block.type === 'text' && block.text) events.push({ kind: 'text', blockId: this.claim(messageId, 'text'), text: block.text })
      else if (block.type === 'thinking') events.push({ kind: 'thinking', blockId: this.claim(messageId, 'thinking'), text: block.thinking ?? '' })
      else if (block.type === 'tool_use') events.push(toolCallEvent(block))
    }
    // Without session-state messages this is how a queued message's turn shows up.
    if (!this.sawSessionState) events.unshift({ kind: 'activity', state: 'working' })
    if (message.error) events.push({ kind: 'error', message: `The model call failed: ${message.error}` })
    return events
  }

  private agentCalls(parentToolId: string, content: ContentBlock[]): RuntimeEvent[] {
    return content
      .filter((block) => block.type === 'tool_use' && !HIDDEN_AGENT_TOOLS.has(block.name ?? ''))
      .map((block) => {
        const name = block.name ?? 'Tool'
        return { kind: 'agent_tool', parentToolId, toolId: block.id ?? '', toolKind: toolKind(name), title: toolTitle(name, block.input ?? {}), status: 'running' }
      })
  }

  private user(message: Extract<SDKMessage, { type: 'user' }>): RuntimeEvent[] {
    const content = message.message.content
    if (!Array.isArray(content)) return []
    const parentToolId = message.parent_tool_use_id
    if (parentToolId) {
      return (content as ContentBlock[])
        .filter((block) => block.type === 'tool_result')
        .map((block) => ({ kind: 'agent_tool', parentToolId, toolId: block.tool_use_id ?? '', status: block.is_error ? 'failed' : 'completed' }))
    }
    return (content as ContentBlock[])
      .filter((block) => block.type === 'tool_result')
      .map((block) => toolResultEvent(block, message.tool_use_result))
  }

  private result(message: Extract<SDKMessage, { type: 'result' }>): RuntimeEvent[] {
    const interrupted = this.interrupted
    this.interrupted = false
    this.open = []
    // A start at a rewind point the CLI refused: no turn ran, and the process ends.
    const refusal = message.subtype !== 'success' && message.is_error ? refusalOf(message.errors?.[0]) : null
    if (refusal !== null) return [{ kind: 'rewind_refused', detail: refusal }]
    const events: RuntimeEvent[] = [
      { kind: 'usage', inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens },
    ]
    if (interrupted) events.push({ kind: 'turn_end', reason: 'interrupted' })
    else if (message.subtype === 'success' && !message.is_error) events.push({ kind: 'turn_end', reason: 'success' })
    else {
      const detail = message.subtype === 'success' ? message.result : message.errors?.join('; ')
      events.push({ kind: 'error', message: detail || `The turn failed (${message.subtype})` })
      events.push({ kind: 'turn_end', reason: 'error' })
    }
    if (!this.sawSessionState) events.push({ kind: 'activity', state: 'idle' })
    return events
  }
}

/** Where a Workflow call's run writes its journal, from the call's result (WorkflowOutput in sdk-tools.d.ts). */
export interface WorkflowLaunch {
  taskId: string
  runId: string | null
  /** The run's folder; null from a CLI that does not name it. */
  dir: string | null
  /** The conversation it ran in; null when the message does not say. */
  sessionId: string | null
}

/** A Workflow call's result: the run it launched in the background; null for any other message. */
export function workflowLaunch(message: SDKMessage): WorkflowLaunch | null {
  if (message.type !== 'user' || message.parent_tool_use_id) return null
  const result = message.tool_use_result as { taskId?: unknown; taskType?: unknown; runId?: unknown; transcriptDir?: unknown } | null | undefined
  if (!result || typeof result !== 'object' || typeof result.taskId !== 'string') return null
  const runId = typeof result.runId === 'string' && result.runId ? result.runId : null
  // An older CLI names no task type; a run id only a workflow has.
  if (result.taskType !== 'local_workflow' && !(result.taskType === undefined && runId)) return null
  const dir = typeof result.transcriptDir === 'string' && result.transcriptDir ? result.transcriptDir : null
  return { taskId: result.taskId, runId, dir, sessionId: message.session_id || null }
}

/** A stored conversation as events. Rendered from this alone, never merged with live data. */
export function historyEvents(messages: Array<Pick<SessionMessage, 'type' | 'uuid' | 'message' | 'parent_tool_use_id'>>): RuntimeEvent[] {
  const events: RuntimeEvent[] = []
  let counter = 0
  for (const stored of messages) {
    if (stored.parent_tool_use_id) continue
    const content = (stored.message as { content?: unknown } | null)?.content
    if (stored.type === 'user') {
      const words = userWords(content)
      const images = Array.isArray(content) ? (content as ContentBlock[]).filter((block) => block.type === 'image').map(() => ({ url: null })) : []
      if (words !== null || images.length > 0) {
        events.push({ kind: 'user_message', id: stored.uuid, text: words ?? '', queued: false, ...(images.length > 0 ? { images } : {}) })
      }
      if (Array.isArray(content)) {
        for (const block of content as ContentBlock[]) {
          if (block.type === 'tool_result') events.push(toolResultEvent(block, null))
        }
      }
    } else if (stored.type === 'assistant' && Array.isArray(content) && !isPlaceholder(stored.message)) {
      for (const block of content as ContentBlock[]) {
        if (block.type === 'text' && block.text) events.push({ kind: 'text', blockId: `${stored.uuid}:${counter++}`, text: block.text })
        else if (block.type === 'tool_use') events.push(toolCallEvent(block))
      }
    }
  }
  events.push({ kind: 'history_end' })
  return events
}

/** Input for one streaming query: messages wait here until the CLI takes them. */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = []
  private wake: (() => void) | null = null
  private ended = false

  push(item: SDKUserMessage): void {
    this.items.push(item)
    this.wake?.()
    this.wake = null
  }

  end(): void {
    this.ended = true
    this.wake?.()
    this.wake = null
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    for (;;) {
      while (this.items.length > 0) yield this.items.shift() as SDKUserMessage
      if (this.ended) return
      await new Promise<void>((resolve) => { this.wake = resolve })
    }
  }
}

function questionsOf(input: Record<string, unknown>): Question[] {
  const raw = Array.isArray(input.questions) ? input.questions as Array<Record<string, unknown>> : []
  return raw.map((q) => ({
    question: String(q.question ?? ''),
    header: String(q.header ?? ''),
    multiSelect: q.multiSelect === true,
    options: (Array.isArray(q.options) ? q.options as Array<Record<string, unknown>> : [])
      .map((option) => ({ label: String(option.label ?? ''), description: String(option.description ?? '') })),
  }))
}

interface OpenRequest {
  resolve: (result: PermissionResult) => void
  input: Record<string, unknown>
  suggestions: Parameters<CanUseTool>[2]['suggestions']
}

/** The mode a run starts in: the session's own choice, else what terminal sessions start in (Settings › Agents). */
export function startingMode(chosen: string | null, setting: string): string {
  return chosen ?? setting
}

/**
 * What an end_turn call is answered with: why it was refused, or what was recorded and what it still lacks.
 * `refused`: nothing was recorded. The tool then answers as an error, so the chat shows a failed tool row
 * and not the end of the turn (frontend turn-end-line.ts turnEndOfTool).
 */
export async function endTurnReply(worker: Pick<NonNullable<SessionRuntimeStart['worker']>, 'endTurn'>, input: unknown): Promise<{ text: string; refused: boolean }> {
  const { text, isError } = await endTurn(worker, input)
  return { text, refused: isError }
}

/** end_turn, the schedule tool and the check before a turn ends, in this process: no extra server per session. */
function workerOptions(worker: NonNullable<SessionRuntimeStart['worker']>, jobs: SessionRuntimeStart['jobs'], zone?: string, readThread?: SessionRuntimeStart['readThread'], readTree?: SessionRuntimeStart['readTree'], send?: SessionRuntimeStart['sendFeedback'], hold?: SessionRuntimeStart['taskHold'], link?: SessionRuntimeStart['linkFolder'], addMcp?: SessionRuntimeStart['addMcpServer']) {
  const said = (text: string) => ({ content: [{ type: 'text' as const, text }] })
  const answered = ({ text, isError }: ToolAnswer) => (isError ? { ...said(text), isError: true } : said(text))
  const T = SESSION_TOOLS
  // In the tool list from the start: a worker that has to search for it only finds it once it is sent back.
  const endTurnTool = tool(T.endTurn.name, T.endTurn.description(zone), T.endTurn.input, async (input) => answered(await endTurn(worker, input)), { alwaysLoad: true })
  const scheduleTool = jobs && tool(T.schedule.name, T.schedule.description(zone), T.schedule.input, async (input) => answered(await schedule({ jobs }, input)))
  // Changes nothing: the chat renders the call as a card, and the user's choice comes back as a message.
  const offerSplit = tool(T.offerSplit.name, T.offerSplit.description(), T.offerSplit.input, async () => said(T.offerSplit.answer))
  const proposeSort = tool(T.proposeSort.name, T.proposeSort.description(), T.proposeSort.input, async () => said(T.proposeSort.answer))
  const threadRead = readThread && tool(T.threadRead.name, T.threadRead.description(), T.threadRead.input, async () => answered(await readThread()))
  const treeRead = readTree && tool(T.readTree.name, T.readTree.description(), T.readTree.input, async () => answered(await readTree()))
  const feedbackTool = send && tool(T.sendFeedback.name, T.sendFeedback.description(), T.sendFeedback.input, async (input) => answered(await sendFeedback({ send }, input)))
  const holdTool = hold && tool(T.taskHold.name, T.taskHold.description(), T.taskHold.input, async (input) => answered(await taskHold({ hold }, input)))
  const linkTool = link && tool(T.linkFolder.name, T.linkFolder.description(), T.linkFolder.input, async (input) => answered(await linkFolder({ link }, input)))
  const addMcpTool = addMcp && tool(T.addMcpServer.name, T.addMcpServer.description(), T.addMcpServer.input, async (input) => answered(await addMcp(input)))
  const tools = [endTurnTool, offerSplit, proposeSort, ...(scheduleTool ? [scheduleTool] : []), ...(threadRead ? [threadRead] : []), ...(treeRead ? [treeRead] : []), ...(feedbackTool ? [feedbackTool] : []), ...(holdTool ? [holdTool] : []), ...(linkTool ? [linkTool] : []), ...(addMcpTool ? [addMcpTool] : [])]
  const server = createSdkMcpServer({ name: 'cockpit', tools })
  return {
    mcpServers: { cockpit: server },
    // Nobody may be there to answer a card about these tools.
    allowedTools: tools.map((t) => `mcp__cockpit__${t.name}`),
    hooks: {
      UserPromptSubmit: [{
        hooks: [async (input: HookInput) => {
          const additionalContext = await worker.onPrompt?.('prompt' in input && typeof input.prompt === 'string' ? input.prompt : undefined)
          return additionalContext ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit' as const, additionalContext } } : {}
        }],
      }],
      Stop: [{
        hooks: [async () => {
          const reason = await worker.onTurnEnding()
          return reason ? { decision: 'block' as const, reason } : {}
        }],
      }],
    },
  }
}

class ClaudeSdkRuntime implements SessionRuntime {
  private input = new InputQueue()
  private mapper = new ClaudeEventMapper()
  private requests = new Map<string, OpenRequest>()
  private query: Query
  private child: ChildProcess | null = null
  private exited: Promise<void>
  private markExited: () => void = () => {}
  private closing = false
  private exitReported = false
  private requestCounter = 0
  private stderrTail = ''
  private commands: SlashCommand[] = []
  private terminalCommands = new Set<string>()
  private models: Array<{ value: string; resolvedModel?: string }> = []
  // The journals of running workflow runs, by task id, and when each run started (for finding its folder).
  private journals = new Map<string, JournalWatch>()
  private workflowStarts = new Map<string, number>()
  // Sign-ins to tool servers under way, by server name.
  private signIns = new Map<string, PendingSignIn>()
  // The new conversation a rewind to before the first message starts, under an id of its own; null: none.
  private fresh: string | null = null
  // The CLI said which conversation it runs (its first init).
  private initialized = false
  // The CLI refused the rewind it was started at: its process ends, and that is no crash.
  private refused = false

  constructor(private request: SessionRuntimeStart, private watchJournal: JournalWatcher = watchWorkflowJournal) {
    this.exited = new Promise((resolve) => { this.markExited = resolve })
    const start = claudeStartOptions(request)
    if (request.rewind?.at === null) this.fresh = randomUUID()
    this.query = query({
      prompt: this.input,
      options: {
        cwd: request.cwd,
        // The files attached to its messages: read without a card in every mode, as files in its own folder are.
        ...(request.attachmentsDir ? { additionalDirectories: [request.attachmentsDir] } : {}),
        // Artifact is off by default in the SDK. A value already set wins, so 0 turns it off.
        env: { CLAUDE_CODE_ARTIFACT: '1', ...start.env },
        pathToClaudeCodeExecutable: CLAUDE_BIN,
        // Always named: left out, the CLI picks one itself.
        permissionMode: startingMode(request.mode, permissionModeOf(request.space.runtime)) as PermissionMode,
        ...(request.model ? { model: request.model } : {}),
        agentProgressSummaries: true,
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        includePartialMessages: true,
        settings: start.files.settings,
        // Paths, not the servers themselves: the brain token stays in the file.
        extraArgs: {
          'mcp-config': start.files.mcpConfig,
          // A flag without a value.
          ...(start.strictMcp ? { 'strict-mcp-config': null } : {}),
          ...(start.chrome ? { chrome: null } : {}),
          name: request.address,
        },
        ...this.conversationOptions(),
        // Every change of a file can go back (rewindFiles), from any start on.
        enableFileCheckpointing: true,
        canUseTool: (toolName, input, options) => this.canUseTool(toolName, input, options),
        ...(request.worker ? workerOptions(request.worker, request.jobs, request.timeZone, request.readThread, request.readTree, request.sendFeedback, request.taskHold, request.linkFolder, request.addMcpServer) : {}),
        ...(start.deniedTools.length ? { disallowedTools: start.deniedTools } : {}),
        // Our own spawn: the only way to know when the process has really exited.
        spawnClaudeCodeProcess: (options) => {
          const child = spawn(options.command, options.args, {
            cwd: options.cwd, env: options.env, signal: options.signal, stdio: ['pipe', 'pipe', 'pipe'],
          })
          this.child = child
          // At once, before the CLI starts its MCP servers: they and every tool inherit the group.
          if (child.pid !== undefined) request.onSpawn?.(child.pid)
          child.stderr?.on('data', (chunk: Buffer) => { this.stderrTail = (this.stderrTail + chunk.toString()).slice(-STDERR_TAIL) })
          child.on('error', () => { /* reported through the query */ })
          child.once('exit', () => this.markExited())
          return child as unknown as ReturnType<NonNullable<Parameters<typeof query>[0]['options']>['spawnClaudeCodeProcess'] & object>
        },
      },
    })
    void this.pump()
    void this.announce()
    void this.readUsage()
  }

  /**
   * The plan limits of the sign-in the session runs on, read once as it starts, on its own Query and beside its work:
   * nothing waits for it, and a failure is no one's concern. Only on a sign-in (`own`): a setup-token or an API has
   * no plan limits to read. Its rate_limit_events keep them up to date after that.
   */
  private async readUsage(): Promise<void> {
    if (this.request.space.runtime?.credential?.('claude')?.kind !== 'own') return
    try {
      await this.query.initializationResult()
    } catch {
      return
    }
    const reading = await readSessionUsage(this.query)
    if (!reading || this.closing || (reading.windows.length === 0 && !reading.extra)) return
    this.emit({ kind: 'plan_usage', windows: reading.windows, ...(reading.extra ? { extra: reading.extra } : {}) })
  }

  /** Which conversation the CLI runs: a new one, the stored one at its end, or the stored one at a rewind point. */
  private conversationOptions(): { sessionId: string } | { resume: string; resumeSessionAt?: string; resumeDropsTurn?: string } {
    const { rewind, resume, conversationId, sessionId } = this.request
    if (this.fresh) return { sessionId: this.fresh }
    const stored = conversationId ?? sessionId
    if (rewind?.at) {
      // The CLI takes the turn it drops by a UUID only; an older message's id goes without the check.
      return { resume: stored, resumeSessionAt: rewind.at, ...(rewind.dropsTurn && isUuid(rewind.dropsTurn) ? { resumeDropsTurn: rewind.dropsTurn } : {}) }
    }
    return resume ? { resume: stored } : { sessionId }
  }

  /** What the session offers, without waiting for a first message. */
  private async announce(): Promise<void> {
    try {
      const init = await this.query.initializationResult()
      this.models = init.models
      this.commands = init.commands
      this.emit({
        kind: 'capabilities',
        modes: MODES,
        features: FEATURES,
        models: init.models.map((model) => ({
          id: model.value, label: model.displayName, description: model.description, resolved: model.resolvedModel ?? null,
        })),
      })
      this.emitCommands()
      this.emit({ kind: 'settings', mode: startingMode(this.request.mode, permissionModeOf(this.request.space.runtime)) })
      await this.refreshContext()
    } catch { /* the session works without them; a closing one has no answers */ }
  }

  /** The list without what only a terminal can do, or the CLI keeps to itself. */
  private emitCommands(): void {
    const commands: CommandInfo[] = this.commands
      .filter((command) => !this.terminalCommands.has(command.name) && !command.name.startsWith('__'))
      .map((command) => ({
        name: command.name, description: command.description, argumentHint: command.argumentHint, aliases: command.aliases ?? [],
      }))
    this.emit({ kind: 'commands', commands })
  }

  private async refreshContext(): Promise<void> {
    if (this.closing) return
    try {
      const usage = await this.query.getContextUsage({ detail: 'summary' })
      this.emit({ kind: 'context', usedTokens: usage.totalTokens, maxTokens: usage.maxTokens })
    } catch { /* the status bar keeps its last number */ }
  }

  /** What the view needs from a message beyond its mapping. */
  private observe(message: SDKMessage): void {
    if (message.type === 'result') void this.refreshContext()
    const launch = workflowLaunch(message)
    if (launch) this.followWorkflow(launch)
    if (message.type !== 'system') return
    if (message.subtype === 'compact_boundary') void this.refreshContext()
    else if (message.subtype === 'init') {
      // The conversation it runs is not the one the ledger has (a rewind to before the first message): the ledger's from now.
      if (!this.initialized && message.session_id !== (this.request.conversationId ?? this.request.sessionId)) {
        this.emit({ kind: 'conversation', conversationId: message.session_id })
      }
      this.initialized = true
      this.terminalCommands = new Set(message.terminal_slash_commands ?? [])
      if (this.commands.length > 0) this.emitCommands()
    } else if (message.subtype === 'commands_changed') {
      this.commands = message.commands
      this.emitCommands()
    }
  }

  private emit(event: RuntimeEvent): void {
    if (event.kind === 'workflow_task') this.trackWorkflow(event)
    if (event.kind === 'rewind_refused') this.refused = true
    this.request.onEvent(event)
  }

  /** A workflow run started or ended: an end stops following its journal. */
  private trackWorkflow(event: Extract<RuntimeEvent, { kind: 'workflow_task' }>): void {
    if (event.status === 'running' && !this.workflowStarts.has(event.taskId)) this.workflowStarts.set(event.taskId, Date.now())
    else if (event.status && event.status !== 'running') {
      this.journals.get(event.taskId)?.stop()
      this.journals.delete(event.taskId)
      // Kept with its time unset: a launch read after the end starts nothing.
      this.workflowStarts.set(event.taskId, -1)
    }
  }

  /**
   * Follows a launched run's journal: in the folder the call's result names, else the
   * run's folder by its id, else the newest run folder made since the run started.
   */
  private followWorkflow(launch: WorkflowLaunch): void {
    if (this.journals.has(launch.taskId) || this.workflowStarts.get(launch.taskId) === -1) return
    const since = (this.workflowStarts.get(launch.taskId) ?? Date.now()) - WORKFLOW_DIR_SLACK_MS
    const conversation = launch.sessionId ?? this.fresh ?? this.request.conversationId ?? this.request.sessionId
    const configDir = this.request.env.CLAUDE_CONFIG_DIR
    // Every launch names its folder; without one there is no journal to follow.
    if (!configDir) return
    const runs = workflowsDir(configDir, this.request.cwd, conversation)
    const locate = launch.dir ? () => launch.dir : launch.runId ? () => join(runs, launch.runId as string) : () => newestRunDir(runs, since)
    this.journals.set(launch.taskId, this.watchJournal({
      taskId: launch.taskId,
      locate,
      onProgress: (progress) => this.emit({ kind: 'workflow_task', taskId: launch.taskId, ...progress }),
    }))
  }

  private stopJournals(): void {
    for (const watch of this.journals.values()) watch.stop()
    this.journals.clear()
  }

  private async pump(): Promise<void> {
    try {
      for await (const message of this.query) {
        this.observe(message)
        for (const event of this.mapper.map(message)) this.emit(event)
      }
    } catch (error) {
      // The generator's errors surface as a misleading abort; a close is no failure at all, and a refused rewind was said.
      if (!this.closing && !this.refused) {
        const detail = this.stderrTail.trim().split('\n').pop()
        this.emit({ kind: 'error', message: detail || (error instanceof Error ? error.message : String(error)) })
      }
    }
    this.cancelOpenRequests()
    // The runs and sign-ins went with the process.
    this.stopJournals()
    this.endSignIns()
    if (!this.exitReported) {
      this.exitReported = true
      this.emit({ kind: 'runtime_exit', expected: this.closing || this.refused })
    }
  }

  private cancelOpenRequests(): void {
    for (const [requestId, open] of this.requests) {
      this.requests.delete(requestId)
      open.resolve({ behavior: 'deny', message: 'The session closed before this was answered.' })
      this.emit({ kind: 'request_settled', requestId, outcome: 'cancelled' })
    }
  }

  // No timeout on purpose: it may stay pending until the user comes back, and a
  // reconnecting browser gets the card again from the event log.
  private canUseTool: CanUseTool = (toolName, input, options) => new Promise((resolve) => {
    const requestId = `req-${++this.requestCounter}-${options.toolUseID}`
    this.requests.set(requestId, { resolve, input, suggestions: options.suggestions })
    options.signal.addEventListener('abort', () => {
      if (!this.requests.delete(requestId)) return
      resolve({ behavior: 'deny', message: 'Cancelled.' })
      this.emit({ kind: 'request_settled', requestId, outcome: 'cancelled' })
    }, { once: true })
    if (toolName === 'AskUserQuestion') {
      this.emit({ kind: 'question', requestId, questions: questionsOf(input) })
      return
    }
    const hasAlways = (options.suggestions?.length ?? 0) > 0
    this.emit({
      kind: 'permission_request',
      requestId,
      toolId: options.toolUseID,
      toolName,
      title: options.title ?? toolTitle(toolName, input),
      input,
      reason: options.decisionReason ?? null,
      alwaysScope: hasAlways ? `${options.displayName ?? toolName} for this project or session, as Claude Code suggests it` : null,
    })
  })

  send(id: string, text: string, images: ImageInput[] = [], marked = false): void {
    const content = images.length === 0 ? text : [
      ...images.map(({ mediaType, data }) => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } })),
      ...(text.trim() ? [{ type: 'text', text }] : []),
    ]
    this.input.push({
      type: 'user',
      uuid: id as SDKUserMessage['uuid'],
      // Messages that wait together are made one, stored under the last one's id, unless their origins differ
      // (Claude Code 2.1.326): the user's words and the cockpit's must not become one message.
      ...(marked ? {} : { origin: { kind: 'human' as const } }),
      message: { role: 'user', content: content as SDKUserMessage['message']['content'] },
      parent_tool_use_id: null,
      session_id: this.request.sessionId,
    })
  }

  async interrupt(): Promise<void> {
    this.mapper.noteInterrupt()
    await this.query.interrupt()
  }

  async setMode(mode: string): Promise<void> {
    await this.query.setPermissionMode(mode as PermissionMode)
    this.emit({ kind: 'settings', mode })
  }

  async setModel(model: string): Promise<void> {
    await this.query.setModel(model)
    this.emit({ kind: 'settings', model: this.models.find((known) => known.value === model)?.resolvedModel ?? model })
    await this.refreshContext()
  }

  async setEffort(): Promise<void> {
    throw new Error('Claude Code sessions in the chat take no reasoning effort.')
  }

  async signInToolServer(name: string): Promise<ToolServerSignIn | null> {
    const answer = await mcpSignIn(this.query).mcpAuthenticate(name)
    if (answer?.authUrl && !/^https?:\/\//.test(answer.authUrl)) throw new Error('Claude Code gave no page to sign in on.')
    this.watchSignIn(name, answer ?? {})
    if (!answer?.authUrl) return null
    return { url: answer.authUrl, ...(answer.callbackExpected ? { takesCode: true } : {}) }
  }

  async finishToolServerSignIn(name: string, code: string): Promise<void> {
    const pending = this.signIns.get(name)
    const address = callbackAddress(code, pending)
    if (!address) throw new Error(pending ? 'Paste the whole address the sign-in page ended on.' : 'No sign-in is under way for this server. Start it again.')
    if (pending) pending.finishing = true
    try {
      await mcpSignIn(this.query).mcpSubmitOAuthCallbackUrl(name, address)
    } catch (error) {
      // The sign-in still waits, for another try.
      if (pending) pending.finishing = false
      throw error
    }
    this.endSignIn(name)
    await this.query.reconnectMcpServer(name)
    this.emit({ kind: 'notice', text: `Signed in to the tool server "${name}".` })
  }

  /** Until the server is connected, or the time is up: then a notice, and the panel's list shows it. */
  private watchSignIn(name: string, answer: McpAuthAnswer): void {
    this.endSignIn(name)
    // A connector's sign-in happens on claude.ai: only connecting again finds out.
    const connector = !!answer.authUrl && !answer.callbackExpected
    const since = Date.now()
    let looking = false
    const timer = setInterval(() => {
      const pending = this.signIns.get(name)
      if (pending?.timer !== timer) return clearInterval(timer)
      if (Date.now() - since > SIGN_IN_WATCH_MS) return this.endSignIn(name)
      if (looking || pending.finishing) return
      looking = true
      void this.connected(name, connector).then((done) => {
        if (!done || this.signIns.get(name)?.timer !== timer || this.signIns.get(name)?.finishing) return
        this.endSignIn(name)
        this.emit({ kind: 'notice', text: `Signed in to the tool server "${name}".` })
      }).finally(() => { looking = false })
    }, connector ? CONNECTOR_SIGN_IN_POLL_MS : SIGN_IN_POLL_MS)
    timer.unref?.()
    this.signIns.set(name, { port: answer.callbackPort ?? null, state: answer.state ?? null, timer, finishing: false })
  }

  private async connected(name: string, reconnect: boolean): Promise<boolean> {
    if (this.closing) return false
    try {
      if (reconnect) await this.query.reconnectMcpServer(name).catch(() => { /* still not signed in */ })
      return (await this.query.mcpServerStatus()).some((server) => server.name === name && server.status === 'connected')
    } catch {
      return false
    }
  }

  private endSignIns(): void {
    for (const name of [...this.signIns.keys()]) this.endSignIn(name)
  }

  private endSignIn(name: string): void {
    const pending = this.signIns.get(name)
    if (!pending) return
    clearInterval(pending.timer)
    this.signIns.delete(name)
  }

  async stopAgent(taskId: string): Promise<void> {
    await this.query.stopTask(taskId)
  }

  async previewFileRestore(messageId: string): Promise<FileRestore> {
    return fileRestoreOf(await this.query.rewindFiles(messageId, { dryRun: true }))
  }

  async restoreFiles(messageId: string): Promise<FileRestore> {
    return fileRestoreOf(await this.query.rewindFiles(messageId))
  }

  async withdraw(messageId: string): Promise<boolean> {
    return (await asyncMessages(this.query).cancelAsyncMessage(messageId)) === true
  }

  answerPermission(requestId: string, answer: PermissionAnswer): void {
    const open = this.requests.get(requestId)
    if (!open) return
    this.requests.delete(requestId)
    if (answer.decision === 'deny') {
      open.resolve({ behavior: 'deny', message: answer.message ?? 'The user declined this.', ...(answer.interrupt ? { interrupt: true } : {}) })
      this.emit({ kind: 'request_settled', requestId, outcome: 'denied' })
    } else if (answer.decision === 'answer') {
      open.resolve({ behavior: 'allow', updatedInput: { questions: open.input.questions, answers: answer.answers } })
      this.emit({ kind: 'request_settled', requestId, outcome: 'answered' })
    } else if (answer.decision === 'always') {
      open.resolve({ behavior: 'allow', updatedInput: open.input, updatedPermissions: open.suggestions ?? [] })
      this.emit({ kind: 'request_settled', requestId, outcome: 'always' })
    } else {
      open.resolve({ behavior: 'allow', updatedInput: open.input })
      this.emit({ kind: 'request_settled', requestId, outcome: 'allowed' })
    }
  }

  async toolServers(): Promise<ToolServer[]> {
    // Not the server's config: it can carry URLs and headers, and the view needs neither.
    return (await this.query.mcpServerStatus()).map((server) => ({
      name: server.name,
      status: server.status,
      error: server.error ?? null,
      scope: server.scope ?? null,
      transport: transportOf(server.config?.type),
      toolCount: server.tools?.length ?? 0,
    }))
  }

  setToolServerEnabled(name: string, enabled: boolean): Promise<void> {
    return this.query.toggleMcpServer(name, enabled)
  }

  reconnectToolServer(name: string): Promise<void> {
    return this.query.reconnectMcpServer(name)
  }

  async close(): Promise<void> {
    this.closing = true
    this.input.end()
    this.query.close()
    this.cancelOpenRequests()
    this.stopJournals()
    this.endSignIns()
    if (!this.child) return
    const timer = setTimeout(() => { try { this.child?.kill('SIGKILL') } catch { /* gone */ } }, EXIT_TIMEOUT_MS)
    await this.exited
    clearTimeout(timer)
  }
}

export function createClaudeSdkRuntimes(watchJournal: JournalWatcher = watchWorkflowJournal): SessionRuntimeFactory {
  // getSessionMessages takes the config dir only from this process's environment,
  // and logins and agents have folders of their own: one read at a time, each
  // under its own folder, set for the read only. No session inherits the variable (baseAgentEnv).
  let reads: Promise<unknown> = Promise.resolve()
  return {
    workerMode: WORKER_MODE,
    start: (request) => new ClaudeSdkRuntime(request, watchJournal),
    // The transcript in the runtime's folder, as for the history; none without a runtime.
    async rewindPoint(session, messageId) {
      const configDir = folderFor(session, 'claude')
      if (!configDir || !session.projectPath) return null
      return readRewindPoint(transcriptPathFor(session.projectPath, session.providerSessionId ?? session.sessionId, configDir), messageId)
    },
    // The conversation is in the runtime's folder; none without a runtime.
    history(session) {
      const { sessionId, providerSessionId, projectPath, runtime } = session
      const configDir = folderFor(session, 'claude')
      if (!configDir) return Promise.reject(new Error(runtime ? `Agent "${runtime.id}" has no config folder for Claude Code.` : 'This space has no agent with its own runtime; bind one in Settings › Spaces.'))
      const read = reads.then(async () => {
        const before = process.env.CLAUDE_CONFIG_DIR
        process.env.CLAUDE_CONFIG_DIR = configDir
        try {
          return historyEvents(await getSessionMessages(providerSessionId ?? sessionId, projectPath ? { dir: projectPath } : {}))
        } finally {
          if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
          else process.env.CLAUDE_CONFIG_DIR = before
        }
      })
      reads = read.catch(() => { /* the caller gets it */ })
      return read
    },
  }
}
