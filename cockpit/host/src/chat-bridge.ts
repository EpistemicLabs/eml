import { randomBytes, randomUUID } from 'node:crypto'
import { WebSocket, type RawData } from 'ws'
import { confineEnv, sessionMessaging, type AgentProvider, type ProviderId, type TurnState } from './domain/agent-provider.js'
import type {
  EventStore, ModelOption, PermissionAnswer, RunningCommand, RuntimeEvent, SessionRuntime, SessionRuntimeFactory, SessionRuntimeStart, StoredEvent, WorkflowWait,
} from './domain/session-runtime.js'
import { COMMAND } from './domain/session-runtime.js'
import { historyFrames } from './domain/history-frames.js'
import type { ExtraUsage, UsageWindow } from './domain/plan-usage.js'
import type { FeedbackDraft, FeedbackOutcome, LinkFolderRequest, TaskHoldRequest } from './domain/session-tools.js'
import type { SessionHandoff } from './application/session-handoff.js'
import type { SessionTemp } from './application/session-temp.js'
import type { ProviderRegistry } from './infrastructure/providers/registry.js'
import { launchProblem, ownRuntimeOf, sessionSpaceOf, type BrainSpace, type BrainSpaces } from './brain-space.js'
import type { ProjectEntry } from './project-registry.js'
import type { SessionLedger } from './session-ledger.js'
import { brainIdFromProjectId } from './project-registry.js'
import { baseAgentEnv, type SessionState } from './pty-bridge.js'
import { sessionAddress } from './session-address.js'
import { readPastedImage } from './paste-images.js'
import { ChatFileError, type ChatFileStore } from './chat-files.js'
import { splitAttachmentLines, withAttachmentLines } from './domain/chat-attachments.js'
import { promptOrigin, unattended, type SpawnRequest } from './domain/spawn-request.js'
import { chatSessionShouldStop, IDLE_MS, sessionToStopForRoom } from './domain/session-lifecycle.js'
import { ceilingNotice, heapCapEnv, type SessionLimits, type SessionMemory } from './domain/session-memory.js'
import type { DeliveryOutcome } from './domain/session-delivery.js'
import type { StepsRead, TaskRead } from './application/task-reads.js'
import type { JournalNews } from './application/journal-news.js'
import type { StepsReadStore } from './steps-read-store.js'
import { attentionAfterTurn, missingReply, shouldAskForStatus, stillRunning, type WorkerStatus } from './domain/session-attention.js'
import { END_TURN_TOOL, reminder, type EndTurn, type EndTurnAccess, type Missing, type TurnContext, type WakeEdit } from './domain/turn-end.js'
import type { WakeSettled } from './application/turn-wake.js'
import { zoneLabel } from './domain/schedule.js'
import { turnContextOf, type SessionTurn } from './application/turn-context.js'
import { recordEndTurn, saidReason, type SaidTurn } from './application/record-end-turn.js'
import { CockpitMessageStore } from './cockpit-message-store.js'
import { listRewindPoints, previewRewindPoint, rewindSession, withdrawMessage, type RewindAnswer, type RewindDeps, type RewindRequest } from './application/rewind-session.js'
import { createRecentOperations, RECENT_OPERATIONS } from './application/recent-operations.js'
import { cutBefore, isAnswer, refusalMessage, type RewindPoint } from './domain/rewind.js'
import type { MessageOrigin } from './domain/message-origin.js'
import { greetingFor } from './session-greeting.js'
import { toolLabel } from './domain/tool-label.js'

/**
 * Chat view ↔ session runtime, beside pty-bridge.ts for the terminal: one running
 * runtime per session, the session's events numbered in an EventStore, and any
 * number of clients on a session: each catches up from its own number, then gets
 * every event. A conversation has one writer process, not one reader.
 *
 * Wire protocol:
 *   client → { type:'init', paneId, projectId, sessionId, spaceId?, epoch?, after?, batch?, whenIdle?, readOnly?, prompt?, model?, taskId? }
 *   client → { type:'start' }                        (a read-only view is about to be used)
 *   client → { type:'send', text, id?, images?, files? }  (`id`: the one the view already shows it under; `files`: upload ids)
 *   client → { type:'interrupt' }
 *   client → { type:'answer', requestId, answer }
 *   client → { type:'restart', unlimited?, forJob? } (a new process for the same conversation; `unlimited`: the user lifts its limits first)
 *   client → { type:'tool_servers' }
 *   client → { type:'tool_server', name, action:'enable'|'disable'|'reconnect'|'sign_in' }
 *   client → { type:'tool_server', name, action:'sign_in_code', code }  (the address a sign-in's page ended on, or its code)
 *   client → { type:'set_mode', mode }
 *   client → { type:'set_model', model }
 *   client → { type:'stop_agent', taskId }
 *   client → { type:'rewind_points', opId, before? }  (the messages to rewind to, a page after the message `before`; files only while a process runs)
 *   client → { type:'rewind_points', opId, preview }  (that one message, with what restoring its files changes: starts the session if it sleeps)
 *   client → { type:'rewind', opId, messageId, conversation, code, onlyUnanswered? }  (go back to before the message)
 *   client → { type:'withdraw', opId, messageId }     (take back a message the agent has not read yet)
 *   host   → { type:'terminal_busy', state }        (init with whenIdle refused: send it again later)
 *   host   → { type:'switching', reason }           (the handoff is under way)
 *   host   → { type:'limits', deniedTools, mcpServers, job, liftable }  (what the session may not use; after joined and on change)
 *   host   → { type:'joined' }                      (the session takes messages from this socket now)
 *   host   → { type:'reset', epoch, history? }      (drop the view, numbers start over; `history`: history frames follow, keep the view until the last)
 *   host   → { type:'history', epoch, events:[{ seq, event }], last }  (the log so far, to a client that sent `batch`: one batch in frames of ~1 MB, all in one tick)
 *   host   → { type:'event', seq, event }           (live; to a client without `batch` also the history, one per frame)
 *   host   → { type:'tool_servers', servers, error }  (a snapshot, not part of the event log)
 *   host   → { type:'tool_server_sign_in', name, url, takesCode? }  (to the client that asked for the sign-in)
 *   host   → { type:'error', message, refused?, code? }  (`refused`: the id of a send it did not take; its view takes the message back. `code` FILE_GONE: an attached file is gone)
 *   host   → { type:'rewind_points', opId, points:[{ id, text, time, code }], more }  (to the client that asked; `code`: domain/rewind.ts FileRestore, null: not looked at)
 *   host   → { type:'rewind_result', opId, ok:true, restored:{ text, files, images }, code? }  (to the client that asked a rewind or a withdrawal: what goes back into its box)
 *   host   → { type:'rewind_result', opId, ok:false, reason, retryable, message, codeRestored? }
 *
 * A rewind reaches every client on the session as a reset, the conversation read in again and a notice; a
 * withdrawn message as the event message_withdrawn. Only a client rewinds: no agent tool reaches it, and a message
 * sent while a rewind runs is refused.
 *
 * Attach handshake as for the terminal: POST /api/chat mints a one-time nonce, the
 * WS upgrade presents it (+ same-origin); the session identity travels in `init`.
 */

// How long the done of a session whose last subagent came back waits for the turn that wakes it.
export const HELPERS_BACK_SETTLE_MS = 5_000

/**
 * What a session waits on: its subagents and workflow runs, each wakes it when it ends. Background
 * shells do not hold its turn: they only show as running commands (onCommands).
 */
function helperCount(entry: Pick<ChatEntry, 'runningAgents' | 'runningWorkflows'>): number {
  return entry.runningAgents.size + entry.runningWorkflows.size
}

function workflowsOf(entry: Pick<ChatEntry, 'runningWorkflows'>): WorkflowWait[] {
  return [...entry.runningWorkflows.values()]
}

function commandsOf(entry: Pick<ChatEntry, 'runningCommands'>): RunningCommand[] {
  return [...entry.runningCommands.values()]
}
// How long a switch lets an interrupted turn finish on its own before closing it.
const INTERRUPT_WAIT_MS = 3_000
// How long a start at a rewind point waits for the agent CLI to refuse it (it does within about half a second of
// starting); after that the point holds. The CLI says nothing that would confirm it before the next message.
const REWIND_REFUSAL_MS = 2_000
// The one reason a closed turn counts as cut off: the next host start carries it on.
export const HOST_SHUTDOWN = 'host shutdown'
// Stopped to free memory, quiet for long or to make room: a client shows it asleep, and sending wakes it.
export const IDLE_STOP = 'stopped while idle'
// Socket buffer above which a client is too far behind to keep streaming to; it
// reconnects and asks for what it missed.
const WS_MAX_BUFFERED = 16 * 1024 * 1024

// About how many bytes of events one history frame holds.
const HISTORY_FRAME_BYTES = 1024 * 1024

const MAX_IMAGES = 10
const MAX_FILES = 10
const SAFE_ID = /^[a-zA-Z0-9_.\-:]+$/
// A model id may carry a variant: `opus[1m]`.
export const SAFE_MODEL = /^[a-zA-Z0-9_.\-:[\]]+$/

// The provider a new chat runs with when its view names none.
const DEFAULT_CHAT_PROVIDER: ProviderId = 'claude'
// The calls that say how a turn ends: the reply is what is written after them.
const END_OF_TURN_TOOLS = [END_TURN_TOOL]

// A session started by hand without the greeting (it is off, or the session predates it) names itself this way.
const NAME_YOURSELF = 'Once this exchange shows what the session is about, name it in a few words, in the background of your work and without mentioning it: node "$COCKPIT_TITLE_JS" \'<title>\'. The title goes in single quotes.'

/** What a turn's end carries besides its text. */
export interface TurnEndFacts {
  /** The end_turn call made in the turn; null when it made none. */
  call: EndTurn | null
  /** Whom that call was read against for its answer: its wait is derived from the same. */
  ctx: TurnContext | null
  /** The turn was sent back once already (onTurnEnding): it gets no second reminder. */
  reminded: boolean
  /** The turn was the cockpit's own message, which answers nothing: without a call or a handoff the task's wait stays. */
  keepAsk?: boolean
  /** The session said how it stands in this turn (end_turn); false: a flag on it is the cockpit's own (attentionAfterTurn). */
  said: boolean
}

/** A session's limits as its views get them. */
export interface SessionLimitsView {
  deniedTools: string[]
  /** The only MCP servers it gets besides the brain; null: all its space has. */
  mcpServers: string[] | null
  job: { id: string; name: string } | null
  /** The user can lift them from the chat view. */
  liftable: boolean
}

/** What the user lifting limits is told as: readable names for the conversation (`label`), the exact ones for the agent. */
export function liftNotice(limits: Pick<SessionLimitsView, 'deniedTools' | 'mcpServers'>, jobName: string | null, label: (tool: string) => string = (tool) => tool): string {
  const parts = [
    ...(limits.deniedTools.length ? [`the blocked tools (${limits.deniedTools.map(label).join(', ')})`] : []),
    ...(limits.mcpServers !== null ? ['the limit to some MCP servers'] : []),
  ]
  const forJob = jobName ? ` Future runs of the task "${jobName}" start without them too.` : ''
  return `The user lifted this session's limits: ${parts.join(' and ')}. From this restart it may use all tools its space has.${forJob}`
}

export const RESTART_NOTICE = 'Restarted. MCP servers, settings and skills were loaded fresh.'
const CARRY_OVER_NOTICE = 'This chat continues the terminal session. "Allow for this session" grants from there do not carry over.'

/** What a message makes of the turn it starts: the stop's reminder, the cockpit's own about a stop, one that answers nothing. */
interface TurnStart {
  reminder: boolean
  aboutStop: boolean
  keepAsk: boolean
}

interface ChatEntry {
  sessionId: string
  /** The provider its view opened it with: what a session the ledger does not know yet starts with. */
  provider: ProviderId
  /** The subscription its process started on (its space's choice then; a switch waits for the session to end); null: none. */
  subscription?: string | null
  spaceId: string
  projectId: string
  projectPath: string
  runtime: SessionRuntime | null
  clients: Set<WebSocket>
  active: boolean
  openRequests: Set<string>
  turnEnded: (() => void) | null
  /** Background shells, subagents and workflow runs still running: they end with the process. */
  backgroundTasks: Set<string>
  /** Of those, the subagents: a turn that ends while they run is not the session's stop (stillRunning). */
  runningAgents: Set<string>
  /** And the workflow runs, by task id: helpers like a subagent, each wakes it when it ends. */
  runningWorkflows: Map<string, WorkflowWait>
  /** And the background shells, by task id: shown while they run, they hold nothing. */
  runningCommands: Map<string, RunningCommand>
  /** A done signal came while its helpers ran and its turn state was kept at working: the bridge owes the done. */
  held: boolean
  /** Its own turn is over and it waits for its helpers: the turn they wake shows as working again. */
  parked: boolean
  lastActivity: number
  /** Being closed: a message now would go down with the process. */
  closing: boolean
  /** Resolves once a closing entry is gone. */
  closed: Promise<void> | null
  /** This turn the session said how it stands (end_turn). */
  declared: boolean
  /** How it stands as said this turn, and the end_turn call that said it. */
  status: WorkerStatus | null
  call: EndTurn | null
  callCtx: TurnContext | null
  /** The call asks the user something: the reply has to ask it too. */
  asks: boolean
  /** The reply: the visible text written after the call. */
  replyText: string
  /** The turn was sent back once: it is not sent back again. */
  reminded: boolean
  /** The session works on its own (domain/session-attention.ts worksAlone), as read when this turn was about to end; null: not read yet. */
  alone: boolean | null
  /** Everything the agent wrote this turn: the task router reads the handoff at its end. */
  turnText: string
  /** A turn finished since the session last handed off (or started): there is something to hand off. */
  worked: boolean
  /** It was asked for its handoff before an idle stop: it stops once that turn is over. */
  stopAfterTurn: boolean
  /** Its prompt is the cockpit's about a stop (a reminder, the handoff before an idle stop): no read of its steps goes with it. */
  aboutStop: boolean
  /** Its turn answers nothing the session asked (a hand-back): without a word of its own, what it asked stays as it was. */
  keepAsk: boolean
  /** A message sent while a turn ran: the turn it starts, once the runtime takes it up (startTurn). */
  nextTurn?: TurnStart
  /** The messages sent that the agent has not taken up yet, oldest first: a read names the one it goes with. */
  prompts: Array<{ id: string; text: string; reads: boolean }>
  /** The lines of the read the chat showed last. */
  shownSteps?: string
  /** The read that runs for a prompt: the prompt, when it is a message, and what else goes with it. */
  reading?: TakenPrompt | null
  /** The prompt the agent took up last. */
  taken?: TakenPrompt | null
  /** A hand-over in this turn was refused for the news of its task's journal: once a turn (application/record-end-turn.ts). */
  newsRefused?: boolean
  /** What was stopped before the agent read it, oldest first: it goes with its next prompt. */
  unread: Unread[]
  /** The memory ceiling its process started with, and the kills at it already reported; null: none. */
  ceiling: { limits: SessionLimits; kills: number } | null
  /** A ceiling notice the agent has not seen yet: it goes with its next prompt. */
  ceilingNote: string | null
  /** The agent's process; null until it started. */
  pid: number | null
  /** The brain task a new session from the page works on (the pane's taskId), recorded when its process starts. */
  taskId?: string
  /** Limits the user lifted that the agent has not been told of yet: it goes with its next prompt. */
  liftNote?: string | null
  /** Its runtime reports its turns (SessionRuntimeFactory.reportsTurns): the bridge says working and done, not its hooks. */
  ownTurns?: boolean
  /** What it read before may be gone from its conversation, unseen (SessionRuntimeFactory.forgetsUnseen). */
  forgetsUnseen?: boolean
  /** A rewind runs (application/rewind-session.ts): a message now is refused. */
  rewinding?: boolean
  /** How many replays are reading the stored history: each sends it to every client once it has it, a joined one too. */
  replaying?: number
  /** When each message sent here went out (epoch ms), by id: a rewind names the time. */
  sentAt?: Map<string, number>
  /** A start at a rewind point waits for a refusal: this takes it. */
  onRefusal?: (() => void) | null
  /** A message went out while the conversation goes on from a rewind point: the agent's answer to it ends the pending rewind. */
  answerEndsRewind?: boolean
  /** The messages the agent took up, by id: a rewind tells one that ran from one that never did. */
  takenIds?: Set<string>
  /** Messages the agent CLI took up as one (they waited together), each id to all of them, oldest first. */
  merged?: Map<string, string[]>
}

/** A message that was stopped before the agent read it (`id`: the message's, where known), or a note of the cockpit's that went with one. */
type Unread = { text: string; id?: string } | { text: null; added: string }

/** A prompt as the agent took it up: its message, what is told of it when it is stopped, and what went with it. */
interface TakenPrompt {
  prompt: string | null
  texts: string[]
  unread: Unread[]
  notes: string | null
  /** The entries of its task's journal that went with it as news: should it be dropped unread, they are news again. */
  news?: { taskId: string; ids: string[] }
}

export interface ChatContext {
  ledger: SessionLedger
  providers: ProviderRegistry
  spaces: BrainSpaces
  sessionEnv: Record<string, string>
  /** A session's own temp folder, as its process starts (application/session-temp.ts); absent: the system temp. */
  sessionTemp?: SessionTemp
  /** A session starts in a space: its projects' own .mcp.json servers are looked at again, so its files follow (application/space-plugins.ts rediscover). */
  rediscoverProjectServers?: (spaceId: string) => void
  events: EventStore
  /** Which messages the cockpit wrote: theirs show as system lines, also when the chat is read back. */
  cockpitMessages: CockpitMessageStore
  /** The files attached to the session's messages (chat-files.ts): the agent reads them in its own folder. */
  chatFiles: Pick<ChatFileStore, 'resolve' | 'describe' | 'sessionDir' | 'ensureDir' | 'markSent'>
  /** Report a session's turn state where hooks can't: a permission card brings no Notification hook. */
  onTurn: (sessionId: string, state: Exclude<TurnState, 'idle'>, settleMs?: number) => void
  /**
   * Its own turn ended and it waits for this many of its subagents and these workflow runs; 0 and
   * none: no longer. The turn state stays working.
   */
  onHelpers?: (sessionId: string, helpers: number, workflows: WorkflowWait[]) => void
  /** The background shells the session started that run now; none: no longer. Display only, its turn ends as usual. */
  onCommands?: (sessionId: string, commands: RunningCommand[]) => void
  /** The user's client says what it sees: a draft in its box, input in the pane; null when it is gone (application/hand-backs.ts). */
  presence?: (sessionId: string, client: object, seen: { draft: boolean; input: boolean } | null) => void
  /** The last step's close, which the session was given, is done with as its turn ends (application/hand-backs.ts). */
  handBacks?: {
    sessionTurnEnded(sessionId: string, how: 'success' | 'interrupted' | 'error'): void
  }
  /** Where the steps of the session's task stand and what is new in its journal, read for each prompt it is given (application/task-reads.ts). */
  taskReads: {
    forPrompt(sessionId: string, whole: boolean): Promise<TaskRead>
    forget(sessionId: string): void
    tree(sessionId: string): Promise<{ text: string; isError: boolean }>
  }
  /** Feedback to the makers of EML under the account, for the send_feedback tool; absent: no tool. */
  sendFeedback?: (sessionId: string, feedback: FeedbackDraft) => Promise<FeedbackOutcome>
  /** The task_hold tool for a session (index.ts holdFor); absent: no tool. */
  taskHold?: (sessionId: string, request: TaskHoldRequest) => Promise<string | null>
  /** The link_folder tool for a session (index.ts linkFolderFor); absent: no tool. */
  linkFolder?: (sessionId: string, request: LinkFolderRequest) => Promise<string | null>
  /** The add_mcp_server tool, as the calling session's add for its own space (index.ts addMcpFor); absent: no tool. */
  addMcp?: (sessionId: string, input: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>
  /** Keeps the line of each read, for a conversation that is read back. */
  stepsRead: Pick<StepsReadStore, 'add' | 'insert'>
  /**
   * What a session has seen of its task's journal (application/journal-news.ts): the news that went with a prompt is
   * seen, given back when the prompt is dropped unread, and a hand-over is checked against it. Absent: nothing is marked.
   */
  journalNews?: Pick<JournalNews, 'unseen' | 'seen' | 'takeBack'>
  /** A turn finished with this text: the task router reads its end_turn call, else its handoff (application/task-router.ts). */
  turnDone?: (sessionId: string, text: string, turn: TurnEndFacts) => void
  /** Whether the session works on its own, by its task as the brain has it now (domain/session-attention.ts worksAlone). */
  worksAlone?: (sessionId: string) => Promise<boolean>
  /** Whom an end_turn call is read against, and the session's task (application/turn-context.ts); absent: the space's agent and no task. */
  turnContext?: (sessionId: string) => Promise<SessionTurn>
  /** The moment a call is read and the zone its check.when is read in (the user's); absent: now, in this machine's zone. */
  callTime?: () => { now: number; zone: string }
  /**
   * What a call does to the wake-up of the session's task: its check sets it, check "none" removes it, a call without
   * one keeps it (application/turn-wake.ts). Answers why it could not be set, the schedule before and after, and
   * whether the task has a next run now.
   */
  turnWake?: (sessionId: string, wake: { edit: WakeEdit; call: EndTurn; turn: SessionTurn }) => Promise<WakeSettled>
  /**
   * Someone wrote to the session while it waited: the wait it set on its task is over (task router). `answer`: what the
   * user wrote, when it was the user: an answer to a go goes into the task's journal.
   */
  answered?: (sessionId: string, answer?: string) => void
  /** The user wrote to the session from a client: a closed task it works on reopens first (task-commands.ts). */
  userWrote?: (sessionId: string) => void
  /**
   * Before an idle stop: the prompt that asks this session for its handoff
   * (application/session-task.ts), or null when it needs none. Asked once per
   * stretch of work; the session stops when that turn is over.
   */
  handoffBeforeStop?: (sessionId: string) => string | null
  /** The session's process died on its own: whatever its turn state said no longer holds. */
  onExit?: (sessionId: string) => void
  /** Whether a terminal process holds this session: a read-only view can't take it from there. */
  terminalRuns?: (sessionId: string) => boolean
  /** What the session's terminal process is in the middle of, if anything: a takeover would cut it off. */
  terminalBusy?: (sessionId: string) => 'working' | 'waiting' | null
  /** Memory ceilings per session (session-memory.ts); absent: none. */
  memory?: SessionMemory
  /** The ceiling a session starts with, and how long a quiet one keeps its process (session-limits.ts). */
  limits?: () => { session: SessionLimits; idleMs: number }
  /** More sessions run than the cap allows (session-limits.ts). */
  overCap?: () => boolean
  /** The job a session works for; `limited`: a channel job the user limited, whose limits are its own. */
  jobOf?: (sessionId: string) => { id: string; name: string; limited: boolean } | null
  /** The user lifted a job's limits for its future runs too. */
  clearJobProfile?: (jobId: string) => void
  /** The schedule tool's actions, for the session that calls it (application/jobs.ts); absent: no tool. */
  jobs?: (sessionId: string, input: Record<string, unknown>) => Promise<string>
  /** The answers in the threads of the session's task (application/read-thread.ts); absent: no tool. */
  readThread?: (sessionId: string) => Promise<{ text: string; isError: boolean }>
  /** Every event of a running session as it comes, never of a stored conversation (application/capture-threads.ts). */
  onSessionEvent?: (sessionId: string, event: RuntimeEvent) => void
  /**
   * How the session has end_turn (application/turn-context.ts endTurnAccess), for the reminder that asks for the
   * call: one that gets it from an MCP server (Codex) is told its name there, and one without it (false) is not asked
   * for it. Absent: built in.
   */
  endTurnTool?: (sessionId: string) => EndTurnAccess
  /** A chat of this provider offered these models (its capabilities): the launchers' picker offers them before a session runs (reported-models.ts). */
  modelsOffered?: (provider: ProviderId, models: ModelOption[]) => void
  /** A session reported the plan limits of the subscription it started on (application/plan-usage.ts record). */
  onPlanUsage?: (subscriptionId: string | null, provider: ProviderId, windows: UsageWindow[], extra?: ExtraUsage) => void
  /** How long a start at a rewind point waits for the agent CLI's refusal; absent: REWIND_REFUSAL_MS. */
  rewindRefusalMs?: number
}

/** The most messages waiting to be taken up that a read is matched with. */
const MAX_PROMPTS = 50
const UNREAD_MAX = 4_000

/** The message is the prompt, or one of those an agent CLI joined in it. */
const isPart = (message: string, prompt: string): boolean => `\n${prompt.trim()}\n`.includes(`\n${message.trim()}\n`)

/** A message that was stopped before the agent read it, as it reads it with the next one. */
const stoppedUnread = (text: string): string =>
  `The cockpit: this message was sent to you and stopped, probably before you read it. Do not act on it by itself: when it answers something you asked, or asks for work, find out first whether it still holds.\n"${text.slice(0, UNREAD_MAX)}"`

/**
 * The message a prompt is, taken off with those before it (the agent took them up already); without its text, the oldest.
 * An agent CLI may trim a prompt, or join messages that waited together: then it is all of them. A prompt that is
 * none of them (a background task came back) takes nothing.
 */
export function takePrompts<P extends { text: string }>(prompts: P[], text?: string): P[] {
  if (text === undefined) return prompts.splice(0, 1)
  const wanted = text.trim()
  for (let first = 0; first < prompts.length; first++) {
    let joined = ''
    for (let last = first; last < prompts.length && joined.length <= wanted.length; last++) {
      joined = last === first ? prompts[last].text.trim() : `${joined}\n${prompts[last].text.trim()}`
      if (joined === wanted) return prompts.splice(0, last + 1).slice(first)
    }
  }
  return []
}

/** The message a prompt is; of joined ones the last. */
export const takePrompt = <P extends { text: string }>(prompts: P[], text?: string): P | null => takePrompts(prompts, text).at(-1) ?? null

type ClientMessage = {
  id?: unknown
  /** Settings › Preferences › Sessions: a plain new chat opens with the greeting (session-greeting.ts). */
  greet?: unknown
  /** A new chat started from the empty pane's launcher: its first message, sent once the session starts. */
  prompt?: unknown
  /** The page wrote the prompt, not the user. */
  promptByCockpit?: unknown
  readOnly?: unknown
  whenIdle?: unknown
  images?: unknown
  /** send: the upload ids of the files that go with the message. */
  files?: unknown
  type?: string
  paneId?: unknown
  projectId?: unknown
  sessionId?: unknown
  spaceId?: unknown
  /** A new chat for another provider than the default; a session the ledger knows keeps its own. */
  provider?: unknown
  epoch?: unknown
  after?: unknown
  /** init: this view takes the log so far as history frames. */
  batch?: unknown
  text?: unknown
  requestId?: unknown
  answer?: unknown
  mode?: unknown
  model?: unknown
  effort?: unknown
  taskId?: unknown
  name?: unknown
  action?: unknown
  /** tool_server sign_in_code: what the user pasted back from a sign-in's page. rewind: true when the files go back too. */
  code?: unknown
  /** restart: the user lifts the session's limits first; forJob: its job's future runs too. */
  unlimited?: unknown
  forJob?: unknown
  /** presence: the message box holds a draft; the pane had input since the last one. */
  draft?: unknown
  input?: unknown
  /** rewind_points, rewind, withdraw: the client's id for the answer; the message it is about; the page after `before`; the one point to `preview`. */
  opId?: unknown
  messageId?: unknown
  before?: unknown
  preview?: unknown
  /** rewind: what goes back (`code` true: the files too); onlyUnanswered: the message of a running turn, only while nothing came of it. */
  conversation?: unknown
  onlyUnanswered?: unknown
}

function send(ws: WebSocket | null, message: Record<string, unknown>): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return
  try { ws.send(JSON.stringify(message)) } catch { /* closing */ }
}

function parseMessage(raw: RawData, isBinary: boolean): ClientMessage | null {
  if (isBinary) return null
  try {
    const parsed: unknown = JSON.parse(raw.toString())
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as ClientMessage : null
  } catch {
    return null
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function parseImageNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((name): name is string => typeof name === 'string').slice(0, MAX_IMAGES)
}

/** A message the session did not take: it failed before the chat showed it. `fileGone`: an attached file is not there. */
class SendRefused extends Error {
  constructor(message: string, readonly fileGone: boolean) {
    super(message)
  }
}

function refusing<T>(step: () => T): T {
  try {
    return step()
  } catch (error) {
    throw new SendRefused(error instanceof Error ? error.message : String(error), error instanceof ChatFileError)
  }
}

function parseFileIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((id): id is string => typeof id === 'string').slice(0, MAX_FILES)
}

export function parseAnswer(value: unknown): PermissionAnswer | null {
  if (!value || typeof value !== 'object') return null
  const answer = value as { decision?: unknown; message?: unknown; interrupt?: unknown; answers?: unknown }
  if (answer.decision === 'allow') return { decision: 'allow' }
  if (answer.decision === 'always') return { decision: 'always' }
  if (answer.decision === 'deny') {
    const message = typeof answer.message === 'string' ? answer.message.trim() : ''
    return { decision: 'deny', ...(message ? { message } : {}), ...(answer.interrupt === true ? { interrupt: true } : {}) }
  }
  if (answer.decision === 'answer' && answer.answers && typeof answer.answers === 'object') {
    const answers: Record<string, string> = {}
    for (const [question, chosen] of Object.entries(answer.answers)) {
      if (typeof chosen === 'string') answers[question] = chosen
    }
    return { decision: 'answer', answers }
  }
  return null
}

export class ChatBridge {
  private nonces = new Set<string>()
  private entries = new Map<string, ChatEntry>()
  // The sockets that take history as batches (`init.batch`).
  private batching = new WeakSet<WebSocket>()
  private log = (s: string) => process.stderr.write(`[chat] ${s}\n`)
  // Rewinds and withdrawals by the client's opId: asked again after a reconnect, the answer is the first one's.
  private rewinds = createRecentOperations<{ status: number; answer: RewindAnswer }>({ ...RECENT_OPERATIONS, now: () => Date.now() })

  constructor(private ctx: ChatContext, private handoff: () => SessionHandoff) {}

  mintNonce(): { nonce: string } {
    const nonce = randomBytes(24).toString('hex')
    this.nonces.add(nonce)
    setTimeout(() => this.nonces.delete(nonce), 30_000).unref?.()
    return { nonce }
  }

  consumeNonce(nonce: string): boolean {
    return this.nonces.delete(nonce)
  }

  /** The running sessions' agent processes, pid → session id (the Worktrees plugin: who started a port). */
  processes(): Map<number, string> {
    return new Map([...this.entries.values()].flatMap((entry) => (entry.pid ? [[entry.pid, entry.sessionId] as const] : [])))
  }

  /** Whether a view has the session open here, also a new chat the ledger does not know yet. */
  has(sessionId: string): boolean {
    return this.entries.has(sessionId)
  }

  // ── The chat side of the handoff ─────────────────────────────────────
  isRunning(sessionId: string): boolean {
    return this.entries.get(sessionId)?.runtime != null
  }

  /** Background tasks (shell or agent) of its own still running: ending the process would kill them. */
  backgroundTasks(sessionId: string): number {
    return this.entries.get(sessionId)?.backgroundTasks.size ?? 0
  }

  /**
   * Its turn asks nobody anything and subagents or workflow runs it started still run (stillRunning):
   * they wake it again, so its run is not over. False for a session the bridge does not run.
   */
  waitsOnHelpers(sessionId: string): boolean {
    const entry = this.entries.get(sessionId)
    return entry !== undefined && !entry.closing && stillRunning({ agents: helperCount(entry), status: entry.status })
  }

  /**
   * A done signal came for the session (its Stop hook). True while it waits on its helpers: the
   * signal is then not to be applied, and the bridge ends the turn state itself once they are back
   * and no turn follows, or the session stops.
   */
  holdTurnOpen(sessionId: string): boolean {
    // Its turn state is the bridge's own (reportsTurns): a hook's done is not applied anyway.
    if (this.reportsTurns(sessionId)) return false
    const entry = this.entries.get(sessionId)
    if (!entry || !this.waitsOnHelpers(sessionId)) return false
    entry.held = true
    return true
  }

  /**
   * Whether the bridge reports this session's turn state itself (its runtime's reportsTurns): the hooks' working and
   * done are left out for it (application/apply-session-hook.ts). False for a session the bridge does not run.
   */
  reportsTurns(sessionId: string): boolean {
    return this.entries.get(sessionId)?.ownTurns === true
  }

  sessionState(sessionId: string): SessionState {
    const entry = this.entries.get(sessionId)
    if (!entry?.runtime) return 'ended'
    return [...entry.clients].some((ws) => ws.readyState === WebSocket.OPEN) ? 'running' : 'detached'
  }

  /** Close the session's runtime, and resolve once its process has exited. The client is told not to reconnect. */
  async end(sessionId: string, reason = 'superseded'): Promise<void> {
    const entry = this.entries.get(sessionId)
    if (!entry) return
    if (entry.closed) return entry.closed
    entry.closing = true
    entry.closed = this.close(entry, sessionId, reason)
    return entry.closed
  }

  private async close(entry: ChatEntry, sessionId: string, reason: string): Promise<void> {
    const runtime = entry.runtime
    if (runtime) {
      if (entry.active && entry.openRequests.size === 0) await this.interruptAndWait(entry, runtime)
      await runtime.close()
      entry.runtime = null
      // Its subagents went with the process (runtime_exit says so too; this holds for a runtime that does not).
      this.releaseHeld(entry)
    }
    this.clearCommands(entry)
    this.ctx.memory?.release(sessionId)
    // Stopped, archived, timed out, deleted or taken over: its turn is over, not cut off.
    if (reason !== HOST_SHUTDOWN) this.ctx.ledger.setTurnInFlight(sessionId, false)
    for (const ws of entry.clients) {
      try { ws.close(1000, reason) } catch { /* closing */ }
    }
    entry.clients.clear()
    this.entries.delete(sessionId)
    this.ctx.events.forget(sessionId)
    this.log(`session ${sessionId} left the chat runtime (${reason})`)
  }

  /** True once the turn ended; false when it had not within INTERRUPT_WAIT_MS. */
  private async interruptAndWait(entry: ChatEntry, runtime: SessionRuntime): Promise<boolean> {
    const turnEnded = new Promise<boolean>((resolve) => { entry.turnEnded = () => resolve(true) })
    const bound = new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), INTERRUPT_WAIT_MS).unref?.() })
    await runtime.interrupt().catch(() => { /* close() below ends it either way */ })
    const ended = await Promise.race([turnEnded, bound])
    entry.turnEnded = null
    return ended
  }

  /** Host shutdown. Sessions resume from the ledger when a client comes back. */
  async dispose(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.end(id, HOST_SHUTDOWN).catch(() => { /* best-effort */ })))
  }

  /** End the sessions the lifecycle rule says should stop. They stay resumable; returns how many ended. */
  sweepIdle(now = Date.now()): number {
    let ended = 0
    const idleMs = this.ctx.limits?.().idleMs ?? IDLE_MS
    for (const entry of [...this.entries.values()]) {
      this.reportCeilingKills(entry)
      if (!chatSessionShouldStop({ ...this.facts(entry, now), idleMs }) || entry.rewinding) continue
      if (entry.stopAfterTurn && entry.active) continue
      const prompt = entry.worked && !entry.stopAfterTurn && !entry.closing ? this.ctx.handoffBeforeStop?.(entry.sessionId) ?? null : null
      if (prompt) {
        this.sendMessage(entry, prompt, { origin: 'reminder', aboutStop: true })
        entry.worked = false
        entry.stopAfterTurn = true
        continue
      }
      void this.end(entry.sessionId, IDLE_STOP)
      ended += 1
    }
    return ended
  }

  private facts(entry: ChatEntry, now: number) {
    return {
      sessionId: entry.sessionId,
      clients: entry.clients.size,
      running: entry.runtime !== null,
      turnActive: entry.active,
      backgroundTasks: entry.backgroundTasks.size,
      openRequests: entry.openRequests.size,
      quietMs: now - entry.lastActivity,
    }
  }

  /** The session is in a turn, or a card of one is open. */
  inTurn(sessionId: string): boolean {
    const entry = this.entries.get(sessionId)
    return entry !== undefined && (entry.active || entry.openRequests.size > 0)
  }

  /** Sessions whose process runs now. */
  runningCount(): number {
    let running = 0
    for (const entry of this.entries.values()) if (entry.runtime && !entry.closing) running += 1
    return running
  }

  /** Whether stopOneForRoom would find one; stops nothing. */
  canStopOneForRoom(now = Date.now()): boolean {
    return this.quietest(null, now) !== null
  }

  private quietest(except: string | null, now: number): string | null {
    return sessionToStopForRoom([...this.entries.values()].filter((e) => !e.closing && e.sessionId !== except).map((e) => this.facts(e, now)))
  }

  /** Over the running cap: stop the quietest session at rest (sessionToStopForRoom). False: all are busy. */
  stopOneForRoom(except: string | null = null, now = Date.now()): boolean {
    const sessionId = this.quietest(except, now)
    if (!sessionId) return false
    this.log(`stopping ${sessionId} to make room for another session`)
    void this.end(sessionId, IDLE_STOP)
    return true
  }

  /** The kernel stopped processes of the session at its ceiling since the last look: say so in the session. */
  private reportCeilingKills(entry: ChatEntry, ended = false): void {
    const { ceiling } = entry
    if (!ceiling || !this.ctx.memory) return
    const kills = this.ctx.memory.oomKills(entry.sessionId)
    if (kills <= ceiling.kills) return
    const text = ceilingNotice(kills - ceiling.kills, ceiling.limits) + (ended ? ' The session stopped; sending a message resumes it.' : '')
    ceiling.kills = kills
    entry.ceilingNote = text
    this.log(`session ${entry.sessionId}: ${text}`)
    this.emit(entry, { kind: 'notice', text })
  }

  /** The session is being deleted. */
  kill(sessionId: string): Promise<void> {
    return this.end(sessionId, 'deleted')
  }

  killProjectSessions(projectId: string, spaceKey: string | null): void {
    for (const entry of this.entries.values()) {
      if (entry.projectId === projectId && this.ctx.spaces.resolve(entry.spaceId).ledgerKey === spaceKey) void this.kill(entry.sessionId)
    }
  }

  // ── Connection handling ──────────────────────────────────────────────
  attach(ws: WebSocket): void {
    let sessionId: string | null = null

    ws.on('message', (raw: RawData, isBinary: boolean) => {
      const data = parseMessage(raw, isBinary)
      if (!data?.type) return
      try {
        if (data.type === 'init') {
          if (sessionId) return // one init per socket
          sessionId = this.init(ws, data)
          return
        }
        if (!sessionId) return
        const entry = this.entries.get(sessionId)
        if (!entry?.clients.has(ws)) return
        if (data.type === 'start') this.ensureStarted(entry)
        else if (data.type === 'send') {
          this.sendMessage(entry, text(data.text), { origin: 'user', imageNames: parseImageNames(data.images), fileIds: parseFileIds(data.files), clientId: text(data.id) })
          this.ctx.userWrote?.(entry.sessionId)
        }
        else if (data.type === 'interrupt') void entry.runtime?.interrupt().catch((error: Error) => this.emit(entry, { kind: 'error', message: error.message }))
        else if (data.type === 'answer') {
          const answer = parseAnswer(data.answer)
          if (answer) entry.runtime?.answerPermission(text(data.requestId), answer)
        } else if (data.type === 'set_mode' && SAFE_ID.test(text(data.mode))) {
          this.control(entry, (runtime) => runtime.setMode(text(data.mode)))
        } else if (data.type === 'set_model' && SAFE_MODEL.test(text(data.model))) {
          const model = text(data.model)
          this.control(entry, async (runtime) => {
            await runtime.setModel(model)
            this.ctx.ledger.setChatSettings(entry.sessionId, { model })
          })
        } else if (data.type === 'set_effort' && SAFE_ID.test(text(data.effort))) {
          const effort = text(data.effort)
          this.control(entry, async (runtime) => {
            await runtime.setEffort(effort)
            this.ctx.ledger.setChatSettings(entry.sessionId, { effort })
          })
        } else if (data.type === 'stop_agent' && SAFE_ID.test(text(data.taskId))) {
          this.control(entry, (runtime) => runtime.stopAgent(text(data.taskId)))
        } else if (data.type === 'restart') {
          if (data.unlimited === true) this.lift(entry, data.forJob === true)
          void this.restart(entry).catch((error: Error) => this.emit(entry, { kind: 'error', message: error.message }))
        }
        else if (data.type === 'presence') this.ctx.presence?.(entry.sessionId, ws, { draft: data.draft === true, input: data.input === true })
        else if (data.type === 'tool_servers') void this.sendToolServers(entry, ws)
        else if (data.type === 'tool_server') void this.changeToolServer(entry, ws, text(data.name), text(data.action), text(data.code))
        else if (data.type === 'rewind_points' && SAFE_ID.test(text(data.opId)) && SAFE_ID.test(text(data.preview))) {
          void this.previewPoint(entry, ws, text(data.opId), text(data.preview))
        } else if (data.type === 'rewind_points' && SAFE_ID.test(text(data.opId))) {
          void this.rewindPoints(entry, ws, text(data.opId), SAFE_ID.test(text(data.before)) ? text(data.before) : null)
        } else if (data.type === 'rewind' && SAFE_ID.test(text(data.opId)) && SAFE_ID.test(text(data.messageId))) {
          const code = data.code === true
          void this.rewind(entry, ws, text(data.opId), {
            messageId: text(data.messageId), code, conversation: data.conversation === true || !code, onlyUnanswered: data.onlyUnanswered === true,
          })
        } else if (data.type === 'withdraw' && SAFE_ID.test(text(data.opId)) && SAFE_ID.test(text(data.messageId))) {
          const messageId = text(data.messageId)
          void this.answerRewind(entry, ws, text(data.opId), 'withdrawal', () => withdrawMessage(this.rewindDeps(entry), messageId))
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.log(`error: ${message}`)
        // A refused message: its view shows it under this id and takes it back.
        // `FILE_GONE`: the message says already that its file has to be attached again.
        const refused = error instanceof SendRefused && SAFE_ID.test(text(data.id))
          ? { refused: text(data.id), ...(error.fileGone ? { code: 'FILE_GONE' } : {}) }
          : {}
        send(ws, { type: 'error', message, ...refused })
      }
    })

    ws.on('close', () => {
      if (!sessionId) return
      this.ctx.presence?.(sessionId, ws, null)
      const entry = this.entries.get(sessionId)
      // No abort: a reload must not cost the running turn or an open card (sweepIdle).
      if (entry?.clients.delete(ws)) entry.lastActivity = Date.now()
    })

    ws.on('error', (error) => this.log(`ws error: ${error.message}`))
  }

  /** A change to the running session; what goes wrong shows in the conversation. */
  private control(entry: ChatEntry, action: (runtime: SessionRuntime) => Promise<void>): void {
    if (!entry.runtime) throw new Error('This session is not running. Send a message to resume it first.')
    void action(entry.runtime).catch((error: Error) => this.emit(entry, { kind: 'error', message: error.message }))
  }

  /** Validates the frame and starts the session's way in; returns its id, or null when refused. */
  private init(ws: WebSocket, data: ClientMessage): string | null {
    const sessionId = text(data.sessionId)
    const projectId = text(data.projectId)
    const paneId = text(data.paneId) || null
    const spaceId = text(data.spaceId) || null
    const space = spaceId ? this.ctx.spaces.get(spaceId) : this.ctx.spaces.main
    const refuse = (message: string) => { send(ws, { type: 'error', message }); return null }
    if (!space) return refuse('This desk belongs to a brain space this cockpit no longer has')
    if (!SAFE_ID.test(sessionId) || !SAFE_ID.test(projectId) || (paneId && !SAFE_ID.test(paneId))) return refuse('Invalid session')
    const moved = this.ctx.spaces.movedAway(this.ctx.ledger.get(sessionId)?.spaceId, space)
    if (moved) return refuse(moved)
    const project = this.projectFor(space, projectId)
    if (!project?.path) return refuse('Unknown project, or it has no folder')
    const named = text(data.provider)
    const provider = this.ctx.ledger.has(sessionId) ? this.ctx.providers.forSession(sessionId) : this.ctx.providers.get(named || DEFAULT_CHAT_PROVIDER)
    if (!provider) return refuse(named ? 'This cockpit has no such agent.' : 'This cockpit has no agent to run this session.')
    const chat = provider.capabilities.chat
    if (!chat.supported) return refuse(chat.reason)
    const problem = provider.runtime.problem()
    if (problem) return refuse(`${problem} ${provider.runtime.problemHint}`)
    // A space with its own agent never falls back to its login's folders, nor one whose login is gone to another login.
    const agentProblem = launchProblem(space, provider.id)
    if (agentProblem) return refuse(agentProblem)

    // Asked to wait: no session yet, so the same socket can send its init again.
    const busy = data.whenIdle === true ? this.ctx.terminalBusy?.(sessionId) ?? null : null
    if (busy) {
      send(ws, { type: 'terminal_busy', state: busy })
      return null
    }

    // Decided here: by the time the session enters this side, the terminal has let go.
    const readOnly = data.readOnly === true && !this.ctx.terminalRuns?.(sessionId)
    if (data.batch === true) this.batching.add(ws)
    const after = typeof data.after === 'number' ? data.after : 0
    const epoch = typeof data.epoch === 'number' ? data.epoch : null
    const path = project.path
    // As in the terminal: only a plain new session greets. One the ledger knows is a resume or a worker
    // (spawned work is recorded before its view opens), and a chat never brings a first prompt of its own.
    const isNew = !this.ctx.ledger.has(sessionId)
    // A new chat from the launcher brings its first message (and model); a known session never does.
    const prompt = isNew ? text(data.prompt).trim() || null : null
    const model = isNew && SAFE_MODEL.test(text(data.model)) ? text(data.model) : null
    // A new session opened on a task (with you in a desk, a task run with a desk) works on it, as the terminal's did.
    const taskId = isNew && SAFE_ID.test(text(data.taskId)) ? text(data.taskId) : null
    const greeting = greetingFor({ resume: !isNew, initialPrompt: prompt, greet: data.greet === true, worker: false })
    const handoff = this.handoff()
    if (handoff.switching(sessionId)) send(ws, { type: 'switching', reason: 'Waiting for the terminal session to end…' })
    const entered = handoff.enter('sdk', sessionId, () => this.open(ws, {
      sessionId, paneId, projectId, projectPath: path, space, provider, epoch, after,
      readOnly, greeting, firstPrompt: prompt, promptByCockpit: data.promptByCockpit === true, model, taskId,
      onSwitch: () => send(ws, { type: 'switching', reason: 'Loading the conversation…' }),
    }))
    entered.catch((error: Error) => {
      this.log(`could not open ${sessionId}: ${error.message}`)
      send(ws, { type: 'error', message: `Could not open this session: ${error.message}` })
    })
    return sessionId
  }

  private async open(ws: WebSocket, opts: {
    sessionId: string
    paneId: string | null
    projectId: string
    projectPath: string
    space: BrainSpace
    provider: AgentProvider
    epoch: number | null
    after: number
    /** Show the conversation and start no process until it is used. */
    readOnly: boolean
    /** A plain new chat's first prompt (session-greeting.ts): the session starts at once and sends it. */
    greeting: string | null
    /** A new chat's own first message (the launcher): sent like the greeting, which it replaces. */
    firstPrompt: string | null
    /** The page wrote that message (a task's prompt), not the user. */
    promptByCockpit: boolean
    /** The model a new chat starts with. */
    model: string | null
    /** The brain task a new chat works on. */
    taskId: string | null
    onSwitch: () => void
  }): Promise<void> {
    if (ws.readyState !== WebSocket.OPEN) return
    const { sessionId, paneId, projectId, projectPath, space, provider } = opts
    // Being closed: wait it out and start over. Joining would go down with it.
    const closing = this.entries.get(sessionId)
    if (closing?.closed) await closing.closed
    if (ws.readyState !== WebSocket.OPEN) return
    const existing = this.entries.get(sessionId)
    if (existing) {
      this.join(existing, ws, opts.epoch, opts.after)
      this.ctx.ledger.touch(sessionId, paneId)
      return
    }

    opts.onSwitch()
    const fromTerminal = this.ctx.ledger.get(sessionId)?.runtime === 'terminal'
    const resume = this.ctx.ledger.has(sessionId) && provider.canResume(this.ctx.ledger.ref(sessionId, null, ownRuntimeOf(space)))
    const entry: ChatEntry = {
      sessionId, provider: provider.id, spaceId: space.id, projectId, projectPath, runtime: null, clients: new Set([ws]), active: false,
      openRequests: new Set(), turnEnded: null, backgroundTasks: new Set(), runningAgents: new Set(), runningWorkflows: new Map(), runningCommands: new Map(), held: false, parked: false, lastActivity: Date.now(), closing: false, closed: null, declared: false, status: null, call: null, callCtx: null, asks: false, replyText: '', reminded: false, alone: null, turnText: '', worked: false, stopAfterTurn: false, aboutStop: false, keepAsk: false, prompts: [], unread: [], ceiling: null, ceilingNote: null, pid: null,
    }
    if (opts.taskId) entry.taskId = opts.taskId
    this.entries.set(sessionId, entry)
    // The view is rebuilt from the transcript, which holds what the terminal added
    // and was never streamed; from here on it renders from this one log.
    await this.replay(entry, provider, space, resume)
    if (resume && fromTerminal) this.emit(entry, { kind: 'notice', text: CARRY_OVER_NOTICE })
    const first = resume ? null : opts.firstPrompt ?? opts.greeting
    if (first) {
      if (opts.model) {
        this.ctx.ledger.recordSpawn(sessionId, paneId, projectId, provider.id, false, opts.taskId, space.ledgerKey, first === opts.greeting)
        this.ctx.ledger.setChatSettings(sessionId, { model: opts.model })
      }
      this.startEntry(entry, provider, space, paneId, false, first === opts.greeting)
      this.sendMessage(entry, first, { origin: !opts.firstPrompt ? 'notice' : opts.promptByCockpit ? 'brief' : 'user' })
    } else if (opts.readOnly) {
      if (!entry.runtime) this.emit(entry, { kind: 'process', state: 'stopped' })
    } else this.startEntry(entry, provider, space, paneId, resume)
    send(ws, { type: 'limits', ...this.limitsOf(entry.sessionId) })
    send(ws, { type: 'joined' })
  }

  /** The session gets its process here, once someone uses it. */
  private startEntry(entry: ChatEntry, provider: AgentProvider, space: BrainSpace, paneId: string | null, resume: boolean, greeted = false): void {
    // A message can arrive while the view still loads, and it starts the session first.
    if (entry.runtime) return
    const { sessionId, projectId, projectPath } = entry
    provider.trustProject(projectPath, sessionSpaceOf(space))
    this.ctx.rediscoverProjectServers?.(space.id)
    // greeted: the title and summary logic skip the greeting as a first prompt, as in the terminal.
    this.ctx.ledger.recordSpawn(sessionId, paneId, projectId, provider.id, false, entry.taskId ?? null, space.ledgerKey, greeted)
    this.ctx.ledger.setRuntime(sessionId, 'sdk')
    // A worker runs unattended in the terminal too, whatever Settings says for other sessions.
    const stored = this.ctx.ledger.get(sessionId)
    if (stored?.worker && !stored.chatMode) this.ctx.ledger.setChatSettings(sessionId, { mode: this.runtimeOf(provider).workerMode })
    // A greeting alone is nobody's work yet: it never stops another session to make room.
    this.startRuntime(entry, provider, space, resume, !greeted)
    this.log(`${resume ? 'resuming' : 'starting'} chat session ${sessionId} in ${projectPath}`)
  }

  /** What the session may not use, as its views show it: from the ledger, so what holds at its next start. */
  private limitsOf(sessionId: string): SessionLimitsView {
    const profile = this.ctx.ledger.get(sessionId)?.toolProfile ?? null
    const job = this.ctx.jobOf?.(sessionId) ?? null
    const deniedTools = profile?.deniedTools ?? []
    const mcpServers = profile?.mcpServers ?? null
    return {
      deniedTools, mcpServers,
      job: job ? { id: job.id, name: job.name } : null,
      // A limited channel job's limits are worked out at each start; the user lends it tools on the task.
      liftable: (deniedTools.length > 0 || mcpServers !== null) && !job?.limited,
    }
  }

  /**
   * The user lifts the session's limits, and with forJob those of its job's future runs. Only the
   * page asks for it, over this socket; no agent tool reaches it. The restart that follows applies it.
   */
  private lift(entry: ChatEntry, forJob: boolean): void {
    const limits = this.limitsOf(entry.sessionId)
    if (!limits.liftable) throw new Error('This session has no limits that can be lifted here.')
    this.ctx.ledger.clearToolProfile(entry.sessionId)
    const job = forJob && limits.job && this.ctx.clearJobProfile ? limits.job : null
    if (job) this.ctx.clearJobProfile!(job.id)
    entry.liftNote = liftNotice(limits, job?.name ?? null)
    this.emit(entry, { kind: 'notice', text: liftNotice(limits, job?.name ?? null, toolLabel) })
    this.log(`limits of ${entry.sessionId} lifted by the user${job ? `, and of job ${job.id}` : ''}`)
    const frame = { type: 'limits', ...this.limitsOf(entry.sessionId) }
    for (const ws of entry.clients) send(ws, frame)
  }

  /**
   * A new process for the same conversation, the views staying on it: a running turn is
   * stopped first, then it resumes under the same id and reads its MCP servers, settings and
   * skills fresh. What it may use stays as it started (the ledger's tool profile).
   */
  private async restart(entry: ChatEntry): Promise<void> {
    if (entry.closing) return
    const runtime = entry.runtime
    if (runtime) {
      // Closing for the moment: a message now is refused rather than lost with the old process.
      entry.closing = true
      try {
        if (entry.active && entry.openRequests.size === 0) await this.interruptAndWait(entry, runtime)
        await runtime.close()
      } finally {
        entry.runtime = null
        entry.closing = false
      }
      this.ctx.memory?.release(entry.sessionId)
      this.ctx.ledger.setTurnInFlight(entry.sessionId, false)
    }
    // Ended or deleted meanwhile: nothing to bring back.
    if (entry.closed || this.entries.get(entry.sessionId) !== entry) return
    this.emit(entry, { kind: 'notice', text: RESTART_NOTICE })
    this.ensureStarted(entry)
    this.log(`restarted chat session ${entry.sessionId}`)
  }

  /** A read-only view is being used, or a crash left the entry without a process: the conversation goes on. */
  private ensureStarted(entry: ChatEntry): void {
    if (entry.runtime || entry.closing) return
    const { sessionId } = entry
    if (this.ctx.terminalRuns?.(sessionId)) throw new Error('This session runs in the terminal now. Reopen it here to move it over.')
    const space = this.ctx.spaces.get(entry.spaceId)
    if (!space) throw new Error('This session\'s brain space is gone')
    const known = this.ctx.ledger.has(sessionId)
    const provider = known ? this.ctx.providers.forSession(sessionId) : this.ctx.providers.get(entry.provider)
    if (!provider) throw new Error('This session\'s agent is gone')
    // As at every start: a space switching, without its runtime, or not signed in to what it runs on starts nothing.
    const problem = launchProblem(space, provider.id)
    if (problem) throw new Error(problem)
    this.startEntry(entry, provider, space, this.ctx.ledger.get(sessionId)?.paneId ?? null, known && provider.canResume(this.ctx.ledger.ref(sessionId, null, ownRuntimeOf(space))))
  }

  /**
   * Start a worker a session asked for, with no client: under the request id (the
   * address the requester already has), its prompt as the first message. A pane
   * joins it like any client. Returns why it could not start, or null.
   */
  startWorker(request: SpawnRequest): string | null {
    const sessionId = request.id
    const space = this.ctx.spaces.resolve(request.spaceId ?? null)
    const project = this.projectFor(space, request.projectId)
    if (!project?.path) return `project ${request.projectId} has no folder`
    const provider = this.ctx.providers.get(request.provider ?? '') ?? this.ctx.providers.default(space.id)
    const problem = provider.runtime.problem() ?? launchProblem(space, provider.id)
    if (problem) return problem
    if (this.entries.has(sessionId)) return 'already running'
    const { projectId, path } = project
    let failure: string | null = null
    // A new id has no other side to wait for, so this runs right away.
    void this.handoff().enter('sdk', sessionId, () => {
      const entry: ChatEntry = {
        sessionId, provider: provider.id, spaceId: space.id, projectId, projectPath: path, runtime: null, clients: new Set(), active: false,
        openRequests: new Set(), turnEnded: null, backgroundTasks: new Set(), runningAgents: new Set(), runningWorkflows: new Map(), runningCommands: new Map(), held: false, parked: false, lastActivity: Date.now(), closing: false, closed: null, declared: false, status: null, call: null, callCtx: null, asks: false, replyText: '', reminded: false, alone: null, turnText: '', worked: false, stopAfterTurn: false, aboutStop: false, keepAsk: false, prompts: [], unread: [], ceiling: null, ceilingNote: null, pid: null,
      }
      this.entries.set(sessionId, entry)
      this.ctx.events.reset(sessionId)
      try {
        provider.trustProject(path, sessionSpaceOf(space))
        this.ctx.rediscoverProjectServers?.(space.id)
        // Started by hand it is the user's own session, in the mode they use: only a session's worker runs unattended.
        const worker = unattended(request)
        this.ctx.ledger.recordSpawn(sessionId, null, projectId, provider.id, worker, request.taskId ?? null, space.ledgerKey)
        this.ctx.ledger.setRuntime(sessionId, 'sdk')
        if (worker) this.ctx.ledger.setChatSettings(sessionId, { mode: this.runtimeOf(provider).workerMode })
        if (request.title) this.ctx.ledger.setAgentTitle(sessionId, request.title)
        if (request.wakeable) this.ctx.ledger.setWakeable(sessionId)
        if (request.toolProfile) this.ctx.ledger.setToolProfile(sessionId, request.toolProfile)
        if (request.jobId) this.ctx.ledger.setJobId(sessionId, request.jobId)
        if (request.model && SAFE_MODEL.test(request.model)) this.ctx.ledger.setChatSettings(sessionId, { model: request.model })
        this.startRuntime(entry, provider, space, false)
        // Working from here on: its first hook comes only once the agent CLI has booted. A runtime that reports its
        // turns says it with the message below.
        if (!entry.ownTurns) this.ctx.onTurn(sessionId, 'working')
        this.sendMessage(entry, request.prompt, { origin: promptOrigin(request) })
        this.log(`starting worker ${sessionId} in ${path}`)
      } catch (error) {
        this.entries.delete(sessionId)
        this.ctx.events.forget(sessionId)
        // This text reaches an HTTP response: the message only, never the raw value.
        failure = error instanceof Error ? error.message : 'the worker could not start'
        this.log(`worker ${sessionId} did not start: ${failure}`)
      }
    })
    return failure
  }

  /**
   * A message from outside any client: to the running session, or to a stopped one,
   * which resumes first. Only reports success once the session has it.
   * `reminder`: the text is the one reminder of a stop (application/next-step.ts), so the turn it starts is not sent back again.
   */
  async deliver(sessionId: string, text: string, opts: { origin: MessageOrigin; reminder?: boolean; keepAsk?: boolean }): Promise<DeliveryOutcome> {
    if (this.handoff().switching(sessionId)) return 'busy'
    const running = this.entries.get(sessionId)
    if (running) {
      if (running.closing || running.rewinding) return 'busy'
      this.sendMessage(running, text, opts)
      return 'delivered'
    }
    const stored = this.ctx.ledger.get(sessionId)
    if (!stored?.projectId) return 'unknown'
    const projectId = stored.projectId
    const space = this.ctx.spaces.resolve(stored.spaceId)
    const path = this.projectFor(space, projectId)?.path
    const provider = this.ctx.providers.forSession(sessionId)
    if (!path || provider.runtime.problem() || launchProblem(space, provider.id)) return 'refused'
    await this.handoff().enter('sdk', sessionId, async () => {
      const entry: ChatEntry = {
        sessionId, provider: provider.id, spaceId: space.id, projectId, projectPath: path, runtime: null, clients: new Set(), active: false,
        openRequests: new Set(), turnEnded: null, backgroundTasks: new Set(), runningAgents: new Set(), runningWorkflows: new Map(), runningCommands: new Map(), held: false, parked: false, lastActivity: Date.now(), closing: false, closed: null, declared: false, status: null, call: null, callCtx: null, asks: false, replyText: '', reminded: false, alone: null, turnText: '', worked: false, stopAfterTurn: false, aboutStop: false, keepAsk: false, prompts: [], unread: [], ceiling: null, ceilingNote: null, pid: null,
      }
      this.entries.set(sessionId, entry)
      const resume = provider.canResume(this.ctx.ledger.ref(sessionId, null, ownRuntimeOf(space)))
      await this.replay(entry, provider, space, resume)
      provider.trustProject(path, sessionSpaceOf(space))
      this.ctx.rediscoverProjectServers?.(space.id)
      this.ctx.ledger.recordSpawn(sessionId, stored.paneId, projectId, provider.id, false, null, space.ledgerKey)
      this.ctx.ledger.setRuntime(sessionId, 'sdk')
      if (stored.worker && !stored.chatMode) this.ctx.ledger.setChatSettings(sessionId, { mode: this.runtimeOf(provider).workerMode })
      this.startRuntime(entry, provider, space, resume)
      this.sendMessage(entry, text, opts)
      this.log(`resumed ${sessionId} for a message`)
    })
    return 'resumed'
  }

  /** The provider's chat runtime. init() refuses a provider without a chat, so a session that got here has one. */
  private runtimeOf(provider: AgentProvider): SessionRuntimeFactory {
    if (!provider.chatRuntime) throw new Error(`${provider.label} sessions do not run in the chat view.`)
    return provider.chatRuntime
  }

  /**
   * The session's log starts over: every client on it drops its view, and with `stored` the conversation its provider
   * stored is read in again. What happens next is live.
   */
  private async replay(entry: ChatEntry, provider: AgentProvider, space: BrainSpace, stored: boolean): Promise<void> {
    const epoch = this.ctx.events.reset(entry.sessionId)
    for (const ws of entry.clients) this.sendReset(ws, epoch, stored)
    if (!stored) return
    const read: StoredEvent[] = []
    entry.replaying = (entry.replaying ?? 0) + 1
    try {
      for (const event of await this.earlier(entry, provider, space)) read.push(this.ctx.events.append(entry.sessionId, event))
    } finally {
      entry.replaying -= 1
      // Also when the history could not be read: a view that was told it follows waits for the last frame.
      for (const ws of entry.clients) this.sendStored(ws, epoch, read)
    }
  }

  /** `history`: the log follows, which a view that takes batches waits for before it changes what it shows. */
  private sendReset(ws: WebSocket, epoch: number, history: boolean): void {
    send(ws, { type: 'reset', epoch, ...(history && this.batching.has(ws) ? { history: true } : {}) })
  }

  /** Part of the session's log: as one batch of history frames, or one event frame each for a view that takes none. */
  private sendStored(ws: WebSocket, epoch: number, stored: StoredEvent[]): void {
    if (this.batching.has(ws)) for (const frame of historyFrames(epoch, stored, HISTORY_FRAME_BYTES)) send(ws, frame)
    else this.sendEvents(ws, stored)
  }

  private sendEvents(ws: WebSocket, stored: StoredEvent[]): void {
    for (const { seq, event } of stored) send(ws, { type: 'event', seq, event })
  }

  /** The session's earlier conversation, as its provider stored it. */
  private async earlier(entry: ChatEntry, provider: AgentProvider, space: BrainSpace): Promise<RuntimeEvent[]> {
    const stored = await this.runtimeOf(provider).history(this.ctx.ledger.ref(entry.sessionId, entry.projectPath, ownRuntimeOf(space)))
    // Rewound, and no message landed since: the stored conversation still runs on past the rewind.
    const pending = this.ctx.ledger.get(entry.sessionId)?.pendingRewind
    const events = pending ? cutBefore(stored, pending.messageId) : stored
    const marked = this.ctx.cockpitMessages.mark(entry.sessionId, events)
    return this.withFiles(entry.sessionId, this.ctx.stepsRead.insert(entry.sessionId, marked))
  }

  /** A stored message names its files in lines of its text: they show beside the user's own words, as they are now. */
  private withFiles(sessionId: string, events: RuntimeEvent[]): RuntimeEvent[] {
    const dir = this.ctx.chatFiles.sessionDir(sessionId)
    return events.map((event) => {
      if (event.kind !== 'user_message') return event
      const { text, paths } = splitAttachmentLines(event.text, dir)
      return paths.length === 0 ? event : { ...event, text, files: paths.map((path) => this.ctx.chatFiles.describe(path)) }
    })
  }

  /** `makeRoom`: over the cap, stop the quietest session at rest for this one (false: a greeting-only start). */
  private startRuntime(entry: ChatEntry, provider: AgentProvider, space: BrainSpace, resume: boolean, makeRoom = true): void {
    const { sessionId, projectId, projectPath } = entry
    const runtimes = this.runtimeOf(provider)
    const address = sessionAddress(sessionId, projectId)
    const { providerSessionId } = this.ctx.ledger.ref(sessionId, null)
    const sessionSpace = sessionSpaceOf(space)
    // Never `unattended`, a worker neither: that picks a terminal's arguments (permission mode),
    // and a worker's mode here is its runtime's (workerMode).
    const launch = provider.launch({
      sessionId, address, providerSessionId, resume, initialPrompt: null, unattended: false,
      space: sessionSpace,
      toolProfile: this.ctx.ledger.get(sessionId)?.toolProfile ?? null,
    })
    const brainId = brainIdFromProjectId(projectId)
    // The same environment a terminal session gets: a runtime replaces the
    // environment rather than merging, and takes out what its harness must not carry.
    const merged: Record<string, string> = {
      ...baseAgentEnv(),
      ...launch.env,
      ...this.ctx.sessionEnv,
      // Its own temp folder wins over the system's and over a runtime's (application/session-temp.ts).
      ...this.ctx.sessionTemp?.envFor(sessionId),
    }
    // Only the names the launch allows, when it names them (LaunchSpec.envOnly: Qwen Code).
    const env = confineEnv({
      ...merged,
      ...(this.ctx.limits && this.ctx.memory?.unavailable === null ? heapCapEnv(this.ctx.limits().session, merged.NODE_OPTIONS) : {}),
      COCKPIT_SESSION_ID: sessionId,
      // A session another one can message knows its own address, to name it when it messages a session.
      // Claude Code's launch sets it too; a Codex session has it only here, in the chat.
      ...(sessionMessaging(provider, { runtime: 'sdk' }).supported ? { COCKPIT_SESSION_ADDRESS: address } : {}),
      ...(brainId ? { EML_MISSION_SCOPE: `mission.${brainId}` } : {}),
    }, launch)
    const stored = this.ctx.ledger.get(sessionId)
    entry.ownTurns = runtimes.reportsTurns === true
    entry.subscription = space.use?.[provider.id] ?? null
    entry.forgetsUnseen = runtimes.forgetsUnseen === true
    this.emit(entry, { kind: 'process', state: 'starting' })
    entry.runtime = runtimes.start({
      sessionId, resume, conversationId: providerSessionId, mode: stored?.chatMode ?? null, model: stored?.chatModel ?? null, effort: stored?.chatEffort ?? null,
      // Until the next message lands, every start goes on from the rewind point.
      ...(stored?.pendingRewind ? { rewind: stored.pendingRewind.point } : {}),
      cwd: projectPath, env, address,
      // Made before it starts: the agent reads the files attached to its messages there without asking.
      attachmentsDir: this.attachmentsDir(sessionId),
      // The provider decides what the session is limited to and whether it gets a browser; its runtime reads it from these.
      launch, space: sessionSpace,
      worker: this.reporting(entry),
      ...(this.ctx.jobs ? { jobs: (input: Record<string, unknown>) => this.ctx.jobs!(entry.sessionId, input) } : {}),
      readTree: () => this.ctx.taskReads.tree(entry.sessionId),
      ...(this.ctx.sendFeedback ? { sendFeedback: (draft: FeedbackDraft) => this.ctx.sendFeedback!(entry.sessionId, draft) } : {}),
      ...(this.ctx.taskHold ? { taskHold: (request: TaskHoldRequest) => this.ctx.taskHold!(entry.sessionId, request) } : {}),
      ...(this.ctx.linkFolder ? { linkFolder: (request: LinkFolderRequest) => this.ctx.linkFolder!(entry.sessionId, request) } : {}),
      ...(this.ctx.addMcp ? { addMcpServer: (input: Record<string, unknown>) => this.ctx.addMcp!(entry.sessionId, input) } : {}),
      ...(this.ctx.readThread ? { readThread: () => this.ctx.readThread!(entry.sessionId) } : {}),
      ...(this.ctx.callTime ? { timeZone: zoneLabel(this.ctx.callTime().zone) } : {}),
      onEvent: (event) => this.onRuntimeEvent(entry, event),
      onSpawn: (pid) => { entry.pid = pid; this.placeInCeiling(entry, pid) },
    })
    // Over the cap: a session someone opens starts anyway, and the quietest one at rest makes room.
    if (makeRoom && this.ctx.overCap?.()) this.stopOneForRoom(sessionId)
  }

  /** The session's folder of attached files; null when it cannot be made, and the session starts without it. */
  private attachmentsDir(sessionId: string): string | null {
    try {
      return this.ctx.chatFiles.ensureDir(sessionId)
    } catch (err) {
      this.log(`the attached files of ${sessionId} have no folder (${(err as { code?: unknown }).code ?? 'unknown error'}); the agent starts without it`)
      return null
    }
  }

  private placeInCeiling(entry: ChatEntry, pid: number): void {
    const { memory, limits } = this.ctx
    if (!memory || !limits) return
    const session = limits().session
    entry.ceiling = memory.place(entry.sessionId, pid, session) ? { limits: session, kills: memory.oomKills(entry.sessionId) } : null
  }

  /**
   * The news of the task's journal a hand-over in this turn has not read (application/record-end-turn.ts): seen once
   * the call is refused for it, and refused for once a turn. Both ways a call arrives ask it: the runtime's own
   * process, and the cockpit MCP endpoint (cockpit-mcp.ts). Null also for a session the bridge does not run.
   */
  unseenNews(sessionId: string, turn: SessionTurn): string[] | null {
    const entry = this.entries.get(sessionId)
    const journalNews = this.ctx.journalNews
    if (!entry || entry.newsRefused || !journalNews || !turn.task || !turn.journal) return null
    const news = journalNews.unseen(entry.sessionId, turn.task.id, turn.journal)
    if (!news) return null
    journalNews.seen(entry.sessionId, turn.task.id, news.ids)
    entry.newsRefused = true
    return news.lines
  }

  /** A message's turn starts: nothing said yet, and what the message makes of the turn. */
  private startTurn(entry: ChatEntry, turn: TurnStart): void {
    entry.nextTurn = undefined
    this.resetTurnStatus(entry)
    entry.keepAsk = turn.keepAsk
    entry.aboutStop = turn.aboutStop
    // The turn a reminder starts is the stop's second chance: it had its reminder.
    if (turn.reminder) entry.reminded = true
  }

  /** The turn of a message sent while the last one ran starts now, if one waits. */
  private takeNextTurn(entry: ChatEntry): void {
    if (entry.nextTurn) this.startTurn(entry, entry.nextTurn)
  }

  /** A new turn starts with nothing said yet: how it stands, and whether it was sent back. */
  private resetTurnStatus(entry: ChatEntry): void {
    entry.declared = false
    entry.status = null
    entry.call = null
    entry.callCtx = null
    entry.asks = false
    entry.replyText = ''
    entry.reminded = false
    entry.alone = null
    entry.newsRefused = false
  }

  /** Whom the session's call is read against. Without the host's word on it: the space's agent, and nobody else known. */
  private async turnOf(entry: ChatEntry): Promise<SessionTurn> {
    const known = await this.ctx.turnContext?.(entry.sessionId).catch((error: unknown) => {
      this.log(`turn context of ${entry.sessionId} not read: ${error instanceof Error ? error.message : 'unknown error'}`)
      return null
    })
    if (known) return known
    const agent = this.ctx.spaces.resolve(this.ctx.ledger.get(entry.sessionId)?.spaceId ?? null).agent
    return { ctx: turnContextOf({ owner: 'user', agent }), task: null }
  }

  private reporting(entry: ChatEntry): NonNullable<SessionRuntimeStart['worker']> {
    return {
      onPrompt: (text) => {
        // The runtime takes up a message: a turn that waited for the last one to end starts here.
        this.takeNextTurn(entry)
        const joined = takePrompts(entry.prompts, text)
        const prompt = joined.at(-1) ?? null
        for (const taken of joined) (entry.takenIds ??= new Set()).add(taken.id)
        if (joined.length > 1) for (const taken of joined) (entry.merged ??= new Map()).set(taken.id, joined.map(({ id }) => id))
        // Between two messages it may have looked at rest: a host that stops now takes this one up again.
        if (prompt) this.ctx.ledger.setTurnInFlight(entry.sessionId, true)
        const stored = this.ctx.ledger.get(entry.sessionId)
        // A greeted session was already told to name itself once the user's reply shows the topic; a session with a
        // task is called by its task, which its task context asks it to name.
        const name = stored && !stored.worker && !stored.greeted && !stored.taskId && !stored.title && !stored.agentTitle ? NAME_YOURSELF : null
        // The agent saw a tool die (exit 137) without a reason: this is the reason.
        const ceiling = entry.ceilingNote ? `The cockpit: ${entry.ceilingNote}` : null
        entry.ceilingNote = null
        const lifted = entry.liftNote ? `The cockpit: ${entry.liftNote}` : null
        entry.liftNote = null
        // A command goes as it is: what waits stays for the next message.
        const waits = text !== undefined && COMMAND.test(text) ? [] : entry.unread.splice(0)
        // One that the agent takes up after all (Claude Code runs a waiting message after a stop) is not told beside itself.
        const unread = waits.filter((u) => !(u.text !== null && text !== undefined && isPart(u.text, text)))
        const added = [...unread.map((u) => (u.text === null ? u.added : stoppedUnread(u.text))), ceiling, lifted, name].filter(Boolean).join('\n\n') || null
        const taken: TakenPrompt = { prompt: text ?? prompt?.text ?? null, texts: joined.filter((p) => p.reads).map((p) => p.text), unread, notes: [ceiling, lifted].filter((n) => n !== null).join('\n\n') || null }
        entry.taken = taken
        // Where the steps of its task stand goes with whatever it is asked, so it never answers from an old picture.
        if (!(prompt ? prompt.reads : !entry.aboutStop) || !this.ctx.ledger.get(entry.sessionId)?.taskId) return added
        const reading = taken
        entry.reading = reading
        return this.ctx.taskReads.forPrompt(entry.sessionId, entry.forgetsUnseen === true).then(({ steps: read, news }) => {
          // Stopped meanwhile: nothing of it reaches the agent, so the chat shows no read for it, and its news stays unseen.
          const stopped = entry.reading !== reading
          if (!stopped) entry.reading = null
          // Seen on the task it was read of: the session may have moved to another meanwhile.
          if (news && !stopped) {
            this.ctx.journalNews?.seen(entry.sessionId, news.taskId, news.ids)
            reading.news = { taskId: news.taskId, ids: news.ids }
          }
          if (read && prompt && !stopped) this.showRead(entry, prompt.id, read)
          if (!read && !news) return added
          // The news after where the steps stand: the steps say what the agent works on, the news what changed on it.
          return [added, read?.text, news?.text].filter(Boolean).join('\n\n')
        }, () => {
          if (entry.reading === reading) entry.reading = null
          return added
        })
      },
      onDropped: (text) => {
        // Read for, still waiting, or just switched: a runtime may stop it in each.
        const taken = entry.reading ?? (entry.taken?.prompt === text ? entry.taken : null)
        if (taken) return this.dropped(entry, taken)
        const prompt = takePrompt(entry.prompts, text)
        if (prompt?.reads) entry.unread.push({ text: prompt.text, id: prompt.id })
      },
      endTurn: (call) => recordEndTurn({
        turnOf: () => this.turnOf(entry),
        ...(this.ctx.callTime ? { callTime: () => this.ctx.callTime!() } : {}),
        keep: (sessionId, said) => { this.said(sessionId, said) },
        ...(this.ctx.turnWake ? { turnWake: this.ctx.turnWake } : {}),
        unseenNews: (sessionId, turn) => this.unseenNews(sessionId, turn),
      }, entry.sessionId, call),
      onTurnEnding: async () => {
        // Read now: its task may have been switched to autonomous or with you during the turn. The turn's end reads it from here.
        entry.alone = await this.worksAlone(entry.sessionId)
        // Its subagents or workflow runs still run: they wake it again, and that turn says how it stands.
        if (stillRunning({ agents: helperCount(entry), status: entry.status })) return null
        // Every session the same: one on a task is sent back for its call, watched or not, autonomous or with you. Not a
        // turn the cockpit started that answers nothing the user asked (keepAsk): without a call the task stays as it is.
        const stored = this.ctx.ledger.get(entry.sessionId)
        const tool = this.ctx.endTurnTool?.(entry.sessionId)
        const clients = entry.clients.size
        const ask = shouldAskForStatus({
          bound: Boolean(stored?.taskId) && !stored?.leadOf, alone: entry.alone, clients, declared: entry.declared,
          asked: entry.reminded || entry.aboutStop || entry.keepAsk, tool: tool !== false,
        })
        const missing: Missing[] = ask ? ['call'] : missingReply({ called: entry.status !== null, questions: entry.asks, reply: entry.replyText, clients })
        // One reminder per turn, naming everything it lacks: no call, unasked questions only while nobody has it open,
        // no reply always.
        if (entry.reminded || missing.length === 0) return null
        entry.reminded = true
        return reminder(missing, tool === undefined ? {} : { tool })
      },
    }
  }

  /**
   * A chat session said how its turn ends (end_turn): kept on its entry until the turn's end, and in the ledger.
   * Both ways a call arrives end here: from the runtime's own process (reporting), and over the cockpit MCP
   * endpoint for a session whose agent CLI gets the tool there (cockpit-mcp.ts). False: the bridge does not
   * run the session, and nothing was kept.
   */
  said(sessionId: string, { call, ctx, derived }: SaidTurn): boolean {
    const entry = this.entries.get(sessionId)
    if (!entry) return false
    entry.declared = true
    // The reply is what is written after the call.
    entry.replyText = ''
    entry.status = derived.status
    entry.call = call
    entry.callCtx = ctx
    entry.asks = (call.questions?.length ?? 0) > 0
    // The flag says what the user is asked; the turn still ends as done (decision desk-dot-until-seen).
    this.ctx.ledger.setAttention(sessionId, { kind: derived.status, reason: saidReason(call) })
    // Kept until the router wrote it into the task, so a host going down before the turn's end loses nothing.
    this.ctx.ledger.setUnrouted(sessionId, { call, ctx })
    return true
  }

  /**
   * A message was stopped before the agent read any of it. What it answered is answered for the cockpit, so it goes along
   * with the next prompt, with what the cockpit had added to it.
   */
  private dropped(entry: ChatEntry, taken: TakenPrompt): void {
    entry.reading = null
    entry.taken = null
    if (taken.news) this.ctx.journalNews?.takeBack(entry.sessionId, taken.news.taskId, taken.news.ids)
    entry.unread.unshift(...taken.unread, ...(taken.notes ? [{ text: null, added: taken.notes }] : []), ...taken.texts.map((text) => ({ text })))
  }

  /** The line of a read in the chat, after the message it went with; kept for a conversation that is read back. */
  private showRead(entry: ChatEntry, id: string, { at, count, same, lines }: StepsRead): void {
    // Nothing new: the lines are those of the line before it. A read without a line of its own may stand between the two.
    const shown = JSON.stringify(lines)
    const line = { at, count, same, lines: same && entry.shownSteps === shown ? [] : lines }
    entry.shownSteps = shown
    this.ctx.stepsRead.add(entry.sessionId, id, line)
    this.emit(entry, { kind: 'steps_read', id, ...line })
  }

  /** Whether the session works on its own now; without the reader (tests), by how it was started. */
  private async worksAlone(sessionId: string): Promise<boolean> {
    const started = () => this.ctx.ledger.get(sessionId)?.worker === true
    return this.ctx.worksAlone ? this.ctx.worksAlone(sessionId).catch(started) : started()
  }

  /** The turn its subagents woke has started: working again, which also takes back a done about to show. */
  private wake(entry: ChatEntry): void {
    if (!entry.parked) return
    entry.parked = false
    entry.held = false
    this.ctx.onTurn(entry.sessionId, 'working')
  }

  /** The done that was held back is due now: the session's run is over, or cut off. */
  private releaseHeld(entry: ChatEntry): void {
    entry.parked = false
    if (!entry.held) return
    entry.held = false
    this.ctx.onTurn(entry.sessionId, 'done')
  }

  /** A helper started, ended or moved on while the session waits on its helpers: say so, and the done once the last is back. */
  private helpersChanged(entry: ChatEntry): void {
    if (!entry.parked) return
    this.ctx.onHelpers?.(entry.sessionId, entry.runningAgents.size, workflowsOf(entry))
    // The last one is back: done, unless the turn it wakes starts within a moment (wake).
    if (helperCount(entry) === 0 && entry.held) {
      entry.held = false
      this.ctx.onTurn(entry.sessionId, 'done', HELPERS_BACK_SETTLE_MS)
    }
  }

  /** A background shell started or ended: its views are told what runs now. */
  private commandChanged(entry: ChatEntry, event: Extract<RuntimeEvent, { kind: 'shell_task' }>): void {
    if (event.status === 'running') {
      if (entry.runningCommands.has(event.taskId)) return
      entry.runningCommands.set(event.taskId, { description: event.description || 'A shell command', since: new Date().toISOString() })
    } else if (!event.status || !entry.runningCommands.delete(event.taskId)) return
    this.ctx.onCommands?.(entry.sessionId, commandsOf(entry))
  }

  /** The process is gone, and the commands it ran with it. */
  private clearCommands(entry: ChatEntry): void {
    if (entry.runningCommands.size === 0) return
    entry.runningCommands.clear()
    this.ctx.onCommands?.(entry.sessionId, [])
  }

  private onRuntimeEvent(entry: ChatEntry, event: RuntimeEvent): void {
    entry.lastActivity = Date.now()
    if (startsTurn(event)) this.wake(entry)
    this.ctx.onSessionEvent?.(entry.sessionId, event)
    // The agent answers the message sent after a rewind: the stored conversation goes on from there now.
    if (entry.answerEndsRewind && isAnswer(event)) {
      entry.answerEndsRewind = false
      this.ctx.ledger.setPendingRewind(entry.sessionId, null)
    }
    switch (event.kind) {
      case 'settings':
        if (event.mode) this.ctx.ledger.setChatSettings(entry.sessionId, { mode: event.mode })
        break
      case 'capabilities':
        this.ctx.modelsOffered?.(entry.provider, event.models)
        break
      case 'conversation':
        // The ledger's alone: resume and the stored conversation go by it, and no view reads it.
        this.ctx.ledger.bindProviderSession(entry.sessionId, event.conversationId)
        return
      case 'plan_usage':
        // The usage's alone (Settings, the banner): no view or stored conversation shows it.
        this.ctx.onPlanUsage?.(entry.subscription ?? null, entry.provider, event.windows, event.extra)
        return
      case 'rewind_refused':
        // For the rewind that waits for it; one that came later than that leaves the whole conversation. No view sees it.
        if (entry.onRefusal) entry.onRefusal()
        else void this.refusedLate(entry)
        return
      case 'conversation_reset':
        this.ctx.taskReads.forget(entry.sessionId)
        this.ctx.ledger.bindProviderSession(entry.sessionId, event.conversationId)
        break
      case 'activity': {
        const was = entry.active
        entry.active = event.state !== 'idle'
        // A turn started that no message of the bridge started: working, unless a card waits for the user.
        if (entry.ownTurns && !was && entry.active && entry.openRequests.size === 0) this.ctx.onTurn(entry.sessionId, 'working')
        break
      }
      case 'permission_request':
      case 'question':
        entry.openRequests.add(event.requestId)
        this.ctx.onTurn(entry.sessionId, 'waiting')
        break
      case 'request_settled':
        entry.openRequests.delete(event.requestId)
        if (event.outcome !== 'cancelled' && entry.openRequests.size === 0) this.ctx.onTurn(entry.sessionId, 'working')
        break
      case 'shell_task':
      case 'agent_task':
        if (event.status === 'running') entry.backgroundTasks.add(event.taskId)
        else if (event.status) entry.backgroundTasks.delete(event.taskId)
        if (event.kind === 'agent_task' && event.status === 'running') entry.runningAgents.add(event.taskId)
        else if (event.status) entry.runningAgents.delete(event.taskId)
        if (event.kind === 'agent_task' && event.status) this.helpersChanged(entry)
        if (event.kind === 'shell_task') this.commandChanged(entry, event)
        break
      case 'workflow_task': {
        const known = entry.runningWorkflows.get(event.taskId)
        if (event.status === 'running') {
          entry.backgroundTasks.add(event.taskId)
          entry.runningWorkflows.set(event.taskId, { name: event.name ?? known?.name ?? 'Workflow', running: event.running ?? known?.running ?? 0, done: event.done ?? known?.done ?? 0 })
        } else if (event.status) {
          entry.backgroundTasks.delete(event.taskId)
          entry.runningWorkflows.delete(event.taskId)
        } else if (known) {
          // How far its agents are: shown while the session waits on it.
          entry.runningWorkflows.set(event.taskId, { ...known, running: event.running ?? known.running, done: event.done ?? known.done })
        } else break
        this.helpersChanged(entry)
        break
      }
      case 'compaction':
        // What it read of its steps is no longer in its conversation: the next prompt brings all of it.
        this.ctx.taskReads.forget(entry.sessionId)
        break
      case 'tool_call':
        // The reply comes after the call: what was written before it is not it.
        if (END_OF_TURN_TOOLS.some((name) => event.name === name || event.name.endsWith(`__${name}`))) entry.replyText = ''
        break
      case 'text':
        entry.replyText += event.text
        entry.turnText += event.text
        break
      case 'turn_end': {
        entry.active = false
        // A runtime whose agent asks for the read itself (Claude Code) was stopped while it ran.
        if (event.reason === 'interrupted' && entry.reading) this.dropped(entry, entry.reading)
        // Its prompt is done with: one stopped later with the same words is another one.
        entry.taken = null
        entry.turnEnded?.()
        // A closing session's turn is settled by close(): cut off by a host going down, over otherwise.
        if (!entry.closing) this.ctx.ledger.setTurnInFlight(entry.sessionId, false)
        // Its subagents still run: no stop yet. No flag, no result, no handoff to route,
        // no next-step check, nothing archived; the turn they wake starts over.
        if (event.reason !== 'interrupted' && !entry.closing && stillRunning({ agents: helperCount(entry), status: entry.status })) {
          entry.turnText = ''
          this.resetTurnStatus(entry)
          this.takeNextTurn(entry)
          // Its turn state stays working (holdTurnOpen kept the Stop hook's done back), and says what it waits for.
          entry.held = true
          entry.parked = true
          this.ctx.onHelpers?.(entry.sessionId, entry.runningAgents.size, workflowsOf(entry))
          break
        }
        // The last subagent came back between the Stop hook and here, or the user stopped the turn: nothing follows.
        if (!entry.closing) {
          const held = entry.held
          this.releaseHeld(entry)
          // A stop brings no Stop hook: its turn state ends here. Done without a result, so nothing is new to look at.
          // A runtime that reports its turns ends every turn's state here, the one a follow-up was sent for never
          // (the runtime says no end for it), so no done shows in between.
          if ((event.reason === 'interrupted' || entry.ownTurns) && !held) this.ctx.onTurn(entry.sessionId, 'done')
        }
        const attention = attentionAfterTurn({
          // A turn that ended without its Stop hook (an error) goes by how the session was started.
          alone: entry.alone ?? this.ctx.ledger.get(entry.sessionId)?.worker === true, clients: entry.clients.size, declared: entry.declared, reason: event.reason,
        })
        if (attention && !(entry.keepAsk && !entry.declared)) {
          this.ctx.ledger.setAttention(entry.sessionId, { kind: attention, reason: null })
        }
        // A host going down: what the turn said stays unrouted in the ledger and is routed once the host is back.
        if (entry.closing && this.ctx.ledger.get(entry.sessionId)?.unrouted) this.log(`turn of ${entry.sessionId} ended while it closed: routed after the restart`)
        if (event.reason !== 'success') this.ctx.taskReads.forget(entry.sessionId)
        // What this turn was given is done with before the router runs.
        if (!entry.closing) this.ctx.handBacks?.sessionTurnEnded(entry.sessionId, event.reason === 'interrupted' ? 'interrupted' : event.reason === 'error' || entry.aboutStop ? 'error' : 'success')
        // An interrupted turn left nothing to look at, and a host going down is not its end.
        if (!entry.closing && event.reason !== 'interrupted') {
          this.ctx.ledger.setResult(entry.sessionId, true)
          this.ctx.turnDone?.(entry.sessionId, entry.turnText, { call: entry.call, ctx: entry.callCtx, reminded: entry.reminded, said: entry.declared, ...(entry.keepAsk ? { keepAsk: true } : {}) })
          if (!entry.stopAfterTurn) entry.worked = true
        }
        entry.turnText = ''
        // A message sent while it ran starts the next turn.
        this.takeNextTurn(entry)
        // Its handoff before an idle stop is written: now it stops.
        if (entry.stopAfterTurn && !entry.closing) {
          entry.stopAfterTurn = false
          void this.end(entry.sessionId, IDLE_STOP)
        }
        break
      }
      case 'runtime_exit':
        // Before the exit shows: the session may have been the process the kernel stopped.
        this.reportCeilingKills(entry, !event.expected)
        if (!event.expected) this.ctx.memory?.release(entry.sessionId)
        // The process went before the agent read it.
        if (entry.reading) this.dropped(entry, entry.reading)
        entry.runtime = null
        entry.active = false
        entry.prompts = []
        entry.nextTurn = undefined
        this.ctx.taskReads.forget(entry.sessionId)
        entry.openRequests.clear()
        entry.backgroundTasks.clear()
        entry.runningAgents.clear()
        entry.runningWorkflows.clear()
        this.clearCommands(entry)
        entry.turnEnded?.()
        // Its helpers went with the process: nothing wakes it any more. After a crash onExit clears the state.
        if (event.expected) this.releaseHeld(entry)
        else { entry.held = false; entry.parked = false }
        // No Stop hook comes after a crash, so nothing else would end its turn state.
        if (!event.expected) {
          // Its turn is over: nothing carries it on before the next message.
          if (!entry.closing) this.ctx.ledger.setTurnInFlight(entry.sessionId, false)
          this.ctx.onExit?.(entry.sessionId)
          this.log(`runtime of ${entry.sessionId} ended unexpectedly; the next message resumes it`)
        }
        break
      default:
    }
    this.emit(entry, event)
  }

  private emit(entry: ChatEntry, event: RuntimeEvent): void {
    const stored = this.ctx.events.append(entry.sessionId, event)
    for (const ws of entry.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue
      // Too far behind: drop the socket, its client asks for what it missed.
      if (ws.bufferedAmount > WS_MAX_BUFFERED) { try { ws.close(1013, 'behind') } catch { /* closing */ } continue }
      send(ws, { type: 'event', seq: stored.seq, event: stored.event })
    }
  }

  private sendMessage(entry: ChatEntry, message: string, opts: { origin: MessageOrigin; imageNames?: string[]; fileIds?: string[]; clientId?: string; reminder?: boolean; aboutStop?: boolean; keepAsk?: boolean }): void {
    const { origin: by, imageNames = [], fileIds = [], clientId = '' } = opts
    const reminder = opts.reminder === true
    if (!message.trim() && imageNames.length === 0 && fileIds.length === 0) return
    // Someone wrote to it: an idle stop it was about to make is off.
    entry.stopAfterTurn = false
    // First: an image that can't be read must not leave half a message behind. Until the chat shows it, a failure
    // refuses the message: its view takes it back.
    const { images, files } = refusing(() => {
      if (entry.closing) throw new Error('This session is closing. Send that again in a moment.')
      if (entry.rewinding) throw new Error('This chat is being rewound. Send that again once it is done.')
      return {
        images: imageNames.map(readPastedImage),
        files: fileIds.map((fileId) => this.ctx.chatFiles.resolve(entry.sessionId, fileId)),
      }
    })
    const turn: TurnStart = { reminder, aboutStop: reminder || opts.aboutStop === true, keepAsk: opts.keepAsk === true }
    refusing(() => this.ensureStarted(entry))
    // A client's id the cockpit used for a message of its own would make the user's text look like one.
    const taken = this.ctx.cockpitMessages.taken(entry.sessionId, clientId)
    const id = SAFE_ID.test(clientId) && !taken ? clientId : randomUUID()
    const origin = by === 'user' ? null : { kind: by, at: Date.now() }
    if (origin) this.ctx.cockpitMessages.add(entry.sessionId, id, origin)
    ;(entry.sentAt ??= new Map()).set(id, Date.now())
    if (this.ctx.ledger.get(entry.sessionId)?.pendingRewind) entry.answerEndsRewind = true
    this.emit(entry, {
      kind: 'user_message', id, text: message, queued: entry.active,
      ...(origin ? { origin } : {}),
      ...(SAFE_ID.test(clientId) && taken ? { replaces: clientId } : {}),
      ...(images.length > 0 ? { images: images.map(({ url }) => ({ url })) } : {}),
      ...(files.length > 0 ? { files } : {}),
    })
    entry.lastActivity = Date.now()
    // A new turn: whoever it waited for has answered. One sent while a turn runs waits for it: until the runtime takes
    // it up (or the running turn ends), that turn keeps what it said.
    if (entry.active) entry.nextTurn = turn
    else this.startTurn(entry, turn)
    this.wake(entry)
    const asked = this.ctx.ledger.get(entry.sessionId)
    if (!opts.keepAsk) {
      if (asked?.attention || asked?.taskId) this.ctx.answered?.(entry.sessionId, by === 'user' ? message : undefined)
      this.ctx.ledger.setAttention(entry.sessionId, null)
    }
    this.ctx.ledger.setResult(entry.sessionId, false)
    this.ctx.ledger.unarchive(entry.sessionId)
    this.ctx.ledger.setTurnInFlight(entry.sessionId, true)
    // What the agent CLI's UserPromptSubmit hook says for another runtime.
    if (entry.ownTurns && entry.openRequests.size === 0) this.ctx.onTurn(entry.sessionId, 'working')
    if (!entry.active) {
      entry.active = true
      this.emit(entry, { kind: 'activity', state: 'working' })
    }
    // The agent gets the files as lines with their paths; its prompt is found again by that text.
    const prompt = withAttachmentLines(message, files.map(({ path }) => path))
    // A command goes as it is: some agents take one only at the start of the text.
    entry.prompts = [...entry.prompts.slice(-MAX_PROMPTS), { id, text: prompt, reads: !turn.aboutStop && !COMMAND.test(message) }]
    // Handed over: its files stay with the session from here on (the boot sweep leaves a marked folder).
    if (files.length > 0) this.ctx.chatFiles.markSent(entry.sessionId)
    entry.runtime?.send(id, prompt, images.map(({ mediaType, data }) => ({ mediaType, data })), origin !== null)
  }

  // ── Rewind ───────────────────────────────────────────────────────────
  /** What a rewind of the session works with (application/rewind-session.ts). */
  private rewindDeps(entry: ChatEntry): RewindDeps {
    const { sessionId } = entry
    const provider = this.ctx.ledger.has(sessionId) ? this.ctx.providers.forSession(sessionId) : this.ctx.providers.get(entry.provider)
    const space = this.ctx.spaces.get(entry.spaceId)
    const runtimes = provider?.chatRuntime
    const zone = this.ctx.callTime?.().zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    const live = (): SessionRuntime => {
      this.ensureStarted(entry)
      if (!entry.runtime) throw new Error('This session is not running.')
      return entry.runtime
    }
    return {
      supported: !!(provider && space && runtimes?.rewindPoint),
      events: () => this.ctx.events.after(sessionId, 0).map(({ event }) => event),
      sentAt: (messageId) => entry.sentAt?.get(messageId) ?? null,
      timeLabel: (at) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at),
      begin: () => {
        if (entry.rewinding) return false
        entry.rewinding = true
        return true
      },
      end: () => { entry.rewinding = false },
      busy: () => entry.rewinding === true,
      running: () => entry.active && entry.runtime !== null,
      live: () => entry.runtime !== null && !entry.closing,
      interrupt: async () => (entry.runtime ? this.interruptAndWait(entry, entry.runtime) : true),
      previewFiles: async (messageId) => live().previewFileRestore(messageId),
      restoreFiles: async (messageId) => live().restoreFiles(messageId),
      rewindPoint: async (messageId) => (provider && space && runtimes?.rewindPoint
        ? runtimes.rewindPoint(this.ctx.ledger.ref(sessionId, entry.projectPath, ownRuntimeOf(space)), messageId)
        : null),
      setPending: (pending) => this.ctx.ledger.setPendingRewind(sessionId, pending),
      close: () => this.closeForRewind(entry),
      start: (point) => this.startAt(entry, point),
      replay: async () => {
        if (!provider || !space) return
        // What the session runs with stays: its new process says it again only once a message runs.
        const settings = settingsOf(this.ctx.events.after(sessionId, 0).map(({ event }) => event))
        await this.replay(entry, provider, space, true)
        if (settings) this.emit(entry, settings)
      },
      notice: (notice) => this.emit(entry, { kind: 'notice', text: notice }),
      tellAgent: (note) => { entry.liftNote = entry.liftNote ? `${entry.liftNote}\n\n${note}` : note },
      withdraw: async (messageId) => (entry.runtime ? entry.runtime.withdraw(messageId) : false),
      log: (line) => this.log(`${sessionId}: ${line}`),
      waiting: () => entry.prompts.map(({ id }) => id),
      taken: (messageId) => entry.takenIds?.has(messageId) === true,
      mergedWith: (messageId) => entry.merged?.get(messageId) ?? [messageId],
      withdrawn: (messageId) => {
        entry.prompts = entry.prompts.filter((prompt) => prompt.id !== messageId)
        entry.unread = entry.unread.filter((unread) => !(unread.text !== null && unread.id === messageId))
        this.emit(entry, { kind: 'message_withdrawn', id: messageId })
        // It was what the session was about to work on: no turn comes, so it is at rest.
        if (entry.active && !entry.taken && !entry.reading && entry.prompts.length === 0) {
          entry.active = false
          this.ctx.ledger.setTurnInFlight(sessionId, false)
          if (entry.ownTurns) this.ctx.onTurn(sessionId, 'done')
          this.emit(entry, { kind: 'activity', state: 'idle' })
        }
      },
    }
  }

  private async rewindPoints(entry: ChatEntry, ws: WebSocket, opId: string, before: string | null): Promise<void> {
    const { points, more } = await listRewindPoints(this.rewindDeps(entry), before)
    send(ws, { type: 'rewind_points', opId, points, more })
  }

  /** The point picked in the menu, with what restoring its files changes; none when the message is not a point. */
  private async previewPoint(entry: ChatEntry, ws: WebSocket, opId: string, messageId: string): Promise<void> {
    const point = await previewRewindPoint(this.rewindDeps(entry), messageId)
    send(ws, { type: 'rewind_points', opId, points: point ? [point] : [], more: false })
  }

  private rewind(entry: ChatEntry, ws: WebSocket, opId: string, request: RewindRequest): Promise<void> {
    return this.answerRewind(entry, ws, opId, 'rewind', () => rewindSession(this.rewindDeps(entry), request))
  }

  /**
   * Runs once per opId and session; the answer goes to the client that asked, also one that asks again under the same
   * id after a reconnect. What changed something is kept for that; a refusal that changed nothing runs again. The log
   * says how it went, never what the message or its files say.
   */
  private async answerRewind(entry: ChatEntry, ws: WebSocket, opId: string, what: string, run: () => Promise<RewindAnswer>): Promise<void> {
    const { answer } = await this.rewinds.once(`${entry.sessionId}:${opId}`, async () => {
      const answer = await run().catch((error: unknown): RewindAnswer => {
        this.log(`${what} of ${entry.sessionId} failed: ${error instanceof Error ? error.message : 'unknown error'}`)
        // Whatever it got to is not known here: the answer says to look before trying again.
        return { ok: false, reason: 'failed', retryable: false, message: refusalMessage('failed') }
      })
      const files = answer.ok ? answer.code?.files.length ?? 0 : answer.codeRestored?.files.length ?? 0
      this.log(`${what} of ${entry.sessionId}: ${answer.ok ? 'done' : answer.reason}${files > 0 ? `, ${files} files restored` : ''}`)
      const changed = answer.ok || !!answer.codeRestored || !!answer.restored || answer.reason === 'failed'
      return { status: changed ? 200 : 409, answer }
    })
    send(ws, { type: 'rewind_result', opId, ...answer })
  }

  /** The session's process closes for a rewind. What the agent was given and had not read goes with the conversation it was in. */
  private async closeForRewind(entry: ChatEntry): Promise<void> {
    const runtime = entry.runtime
    if (runtime) {
      // Closing for the moment: a message now is refused rather than lost with the old process.
      entry.closing = true
      try {
        await runtime.close()
      } finally {
        entry.runtime = null
        entry.closing = false
      }
      this.ctx.memory?.release(entry.sessionId)
      this.ctx.ledger.setTurnInFlight(entry.sessionId, false)
    }
    entry.prompts = []
    entry.unread = []
    entry.reading = null
    entry.taken = null
    entry.answerEndsRewind = false
    this.ctx.taskReads.forget(entry.sessionId)
  }

  /** The session's process starts at the rewind point (null: plainly). `refused`: the agent CLI refused the point. */
  private async startAt(entry: ChatEntry, point: RewindPoint | null): Promise<'started' | 'refused' | 'failed'> {
    if (entry.closed || this.entries.get(entry.sessionId) !== entry) return 'failed'
    const refused = point
      ? new Promise<boolean>((resolve) => {
        entry.onRefusal = () => resolve(true)
        setTimeout(() => resolve(false), this.ctx.rewindRefusalMs ?? REWIND_REFUSAL_MS).unref?.()
      })
      : null
    try {
      this.ensureStarted(entry)
    } catch (error) {
      entry.onRefusal = null
      this.log(`${entry.sessionId} did not start after a rewind: ${error instanceof Error ? error.message : 'unknown error'}`)
      return 'failed'
    }
    const answer = refused && await refused ? 'refused' : 'started'
    entry.onRefusal = null
    return answer
  }

  /** The agent CLI refused the rewind point at a later start: the whole conversation is back, and the user is told. */
  private async refusedLate(entry: ChatEntry): Promise<void> {
    this.ctx.ledger.setPendingRewind(entry.sessionId, null)
    this.log(`the rewind point of ${entry.sessionId} was refused at a later start; it goes on from its whole conversation`)
    const provider = this.ctx.providers.forSession(entry.sessionId)
    const space = this.ctx.spaces.get(entry.spaceId)
    if (provider && space) await this.replay(entry, provider, space, true)
    this.emit(entry, { kind: 'error', message: 'The rewind couldn\'t be kept: the agent took in another message during that turn. The whole conversation is back. Send your message again.' })
  }

  private async sendToolServers(entry: ChatEntry, ws: WebSocket, failure: string | null = null): Promise<void> {
    if (!entry.runtime) {
      send(ws, { type: 'tool_servers', servers: [], error: failure ?? 'The session is not running right now. It starts with the next message.' })
      return
    }
    try {
      send(ws, { type: 'tool_servers', servers: await entry.runtime.toolServers(), error: failure })
    } catch (error) {
      send(ws, { type: 'tool_servers', servers: [], error: failure ?? (error instanceof Error ? error.message : String(error)) })
    }
  }

  /** Whatever comes of it, the client gets the servers as they are now. */
  private async changeToolServer(entry: ChatEntry, ws: WebSocket, name: string, action: string, code = ''): Promise<void> {
    let failure: string | null = null
    try {
      if (action === 'enable' || action === 'disable') await entry.runtime?.setToolServerEnabled(name, action === 'enable')
      else if (action === 'reconnect') await entry.runtime?.reconnectToolServer(name)
      else if (action === 'sign_in' && entry.runtime) {
        // The page to open goes to the client that asked; the rest hear of it through the list.
        // Null: nothing to open, the list shows it connecting.
        const signIn = await entry.runtime.signInToolServer(name)
        if (signIn) send(ws, { type: 'tool_server_sign_in', name, url: signIn.url, ...(signIn.takesCode ? { takesCode: true } : {}) })
      } else if (action === 'sign_in_code' && entry.runtime) {
        // A secret: it goes to the runtime and nowhere else, not into a message either.
        await entry.runtime.finishToolServerSignIn(name, code)
      }
    } catch (error) {
      // A server that wants a sign-in throws here though it did what was asked; the
      // list says so and the panel says where to sign in. Anything else is a failure.
      const message = error instanceof Error ? error.message : String(error)
      if (!/needs-auth/.test(message)) failure = `${name}: ${message}`
    }
    await this.sendToolServers(entry, ws, failure)
  }

  /** A client on a running session: it joins the others and gets what it does not have. */
  private join(entry: ChatEntry, ws: WebSocket, epoch: number | null, after: number): void {
    entry.clients.add(ws)
    entry.lastActivity = Date.now()
    const current = this.ctx.events.epoch(entry.sessionId)
    const stale = epoch !== current
    const missed = this.ctx.events.after(entry.sessionId, stale ? 0 : after)
    if (stale) this.sendReset(ws, current, true)
    // While the history is still being read, a batch would pass for all of it: what is here goes as events, which a
    // view that waits for the batch holds, and the replay's batch reaches this socket too.
    if (entry.replaying) this.sendEvents(ws, missed)
    else if (stale || missed.length > 0) this.sendStored(ws, current, missed)
    send(ws, { type: 'limits', ...this.limitsOf(entry.sessionId) })
    send(ws, { type: 'joined' })
  }

  private projectFor(space: BrainSpace, projectId: string): ProjectEntry | null {
    let project = space.registry.get(projectId)
    if (!project) {
      const brainId = brainIdFromProjectId(projectId)
      if (brainId) {
        const brain = space.projects.cached()?.find((p) => p.id === brainId)
        project = space.registry.ensureBrain(brainId, brain?.name ?? brainId)
      }
    }
    if (!project) return null
    if (!project.path) project = space.registry.ensureCockpitFolder(project.projectId)
    return project
  }
}

/** The latest model, mode and effort a log's settings events name, as one event; null when it names none. */
function settingsOf(events: RuntimeEvent[]): Extract<RuntimeEvent, { kind: 'settings' }> | null {
  let merged: Extract<RuntimeEvent, { kind: 'settings' }> | null = null
  for (const event of events) if (event.kind === 'settings') merged = { ...(merged ?? {}), ...event, kind: 'settings' }
  return merged
}

/** What only a turn of the session's own agent sends: its subagents' events are of other kinds. */
function startsTurn(event: RuntimeEvent): boolean {
  switch (event.kind) {
    case 'activity': return event.state !== 'idle'
    case 'text_delta': case 'text': case 'thinking_delta': case 'thinking': case 'tool_call': return true
    default: return false
  }
}
