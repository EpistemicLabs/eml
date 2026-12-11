import { readFeedback } from '../domain/feedback.js'
import { searchResult, searchSessions, SEARCH_LIMIT, type DirectoryEntry, type DirectoryQuery } from '../domain/session-directory.js'
import type { DeliveryOutcome } from '../domain/session-delivery.js'
import type { EndTurnRecorded } from '../domain/session-runtime.js'
import { type FeedbackDraft, type FeedbackOutcome, FEEDBACK_INCOMPLETE, FEEDBACK_SENT, feedbackMaybeSent, feedbackNotSent, LIST_SESSIONS_MAX, LIST_SESSIONS_WORDING, notReachable, scheduleFailed, SEND_FEEDBACK_KINDS, SEND_MESSAGE_INCOMPLETE, TASK_HOLD_ACTIONS, type TaskHoldRequest, type LinkFolderRequest, sendMessageAnswer, sendMessageFailed, wasDelivered } from '../domain/session-tools.js'
import { endTurnAnswer, notRecorded, readEndTurn, type EndTurn } from '../domain/turn-end.js'
import type { MessageRequest } from './deliver-message.js'

/**
 * What the cockpit's own session tools do (domain/session-tools.ts has their
 * names, descriptions and shapes), against ports: the same handler answers a
 * chat session's in-process tool and a terminal session's call over MCP, each
 * with its own way to record a call, reach the jobs or hand a message on.
 *
 * Every handler answers with the text the agent reads. `isError`: the tool
 * did not do what was asked, and the agent should not read it as done.
 */

export interface ToolAnswer {
  text: string
  isError: boolean
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : 'unknown error')

export interface EndTurnPorts {
  /** Records the call and says what its answer has to name. Rejects with the reason when nothing was recorded. */
  endTurn(call: EndTurn): Promise<EndTurnRecorded>
}

/**
 * Why a call was refused, or what was recorded and what it still lacks. An error means nothing was recorded:
 * the chat then shows a failed tool row and not the end of the turn (frontend turn-end-line.ts turnEndOfTool).
 */
export async function endTurn(ports: EndTurnPorts, input: unknown): Promise<ToolAnswer> {
  const read = readEndTurn(input)
  if (!read.ok) return { text: read.error, isError: true }
  try {
    const { derived, missing, checkProblem, checkFix, checkTime, nextRun, state, steps } = await ports.endTurn(read.call)
    return { text: endTurnAnswer(read.call, derived, { missing, checkProblem, checkFix, checkTime, nextRun, state, steps }), isError: false }
  } catch (error: unknown) {
    return { text: notRecorded(reasonOf(error)), isError: true }
  }
}

export interface SchedulePorts {
  /** The schedule tool's actions for this session (application/jobs.ts); the answer is what the agent reads. */
  jobs(input: Record<string, unknown>): Promise<string>
}

/** The jobs' own answer. Their refusals are answers too, so only the text says when the tool itself failed. */
export async function schedule(ports: SchedulePorts, input: Record<string, unknown>): Promise<ToolAnswer> {
  const text = await ports.jobs(input).catch((error: unknown) => scheduleFailed(reasonOf(error)))
  return { text, isError: false }
}

export interface SendMessagePorts {
  /** The sessions the caller may message (stopped and archived ones too), without itself. */
  directory(): DirectoryEntry[]
  /** The caller's own address, so the receiver reads who wrote; null: it is not said. */
  from: string | null
  /** The caller cannot be messaged back (it runs in a terminal): the receiver is told so instead of how to reply. */
  noReply?: boolean
  /** The one way to reach a session (application/deliver-message.ts). */
  deliver(request: MessageRequest): Promise<DeliveryOutcome>
}

/**
 * Hands another session a message, a stopped one after resuming it. Only a session of the caller's own
 * directory is asked for: any other address reads as one that cannot be messaged, whether it exists or not.
 */
export async function sendMessage(ports: SendMessagePorts, input: { to?: unknown; text?: unknown }): Promise<ToolAnswer> {
  const to = typeof input.to === 'string' ? input.to.trim() : ''
  const text = typeof input.text === 'string' ? input.text : ''
  if (!to || !text.trim()) return { text: SEND_MESSAGE_INCOMPLETE, isError: true }
  if (!ports.directory().some((entry) => entry.address === to)) return { text: notReachable(to), isError: true }
  try {
    const outcome = await ports.deliver({ target: to, text, origin: 'session', from: ports.from, caller: 'session', line: 'keep', ...(ports.noReply ? { noReply: true } : {}) })
    return { text: sendMessageAnswer(outcome, to), isError: !wasDelivered(outcome) }
  } catch (error: unknown) {
    return { text: sendMessageFailed(to, reasonOf(error)), isError: true }
  }
}

export interface ListSessionsPorts {
  /** The sessions the caller may message, as the search command reads them (GET /api/session-directory). */
  directory(): DirectoryEntry[]
}

/**
 * A search as it is asked for, read into the query: the one place its bounds are. The tool's input,
 * and GET /api/session-directory's parameters (http.ts directoryAnswer).
 */
export function directoryQueryOf(input: { words?: unknown; state?: unknown; project?: unknown; archived?: unknown; limit?: unknown }): DirectoryQuery {
  const words = Array.isArray(input.words) ? input.words.join(' ') : typeof input.words === 'string' ? input.words : ''
  const limit = Number(input.limit)
  return {
    words: words.split(/\s+/).filter(Boolean),
    ...(input.state === 'running' || input.state === 'stopped' ? { state: input.state } : {}),
    ...(typeof input.project === 'string' && input.project.trim() ? { project: input.project } : {}),
    archived: input.archived === true,
    limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, LIST_SESSIONS_MAX) : SEARCH_LIMIT,
  }
}

/**
 * The sessions that fit, as the search command prints them (domain/session-directory.ts searchResult);
 * where that names the command and ListAgents, the tool's answer names the tool.
 */
export function listSessions(ports: ListSessionsPorts, input: Parameters<typeof directoryQueryOf>[0]): ToolAnswer {
  const query = directoryQueryOf(input)
  return { text: searchResult(searchSessions(ports.directory(), query), query, LIST_SESSIONS_WORDING), isError: false }
}

export interface SendFeedbackPorts {
  /** Sends it under the account, as one send per draft (index.ts feedbackToMakers). */
  send(feedback: FeedbackDraft): Promise<FeedbackOutcome>
}

/** send_feedback: what the user approved goes to the makers of EML; the answer says whether it went. */
export async function sendFeedback(ports: SendFeedbackPorts, input: Record<string, unknown>): Promise<ToolAnswer> {
  const read = readFeedback(input, SEND_FEEDBACK_KINDS)
  if (!read.ok && read.code === 'TOO_LONG') return { text: feedbackNotSent(read.message), isError: true }
  if (!read.ok || !read.feedback.text) return { text: FEEDBACK_INCOMPLETE, isError: true }
  const { kind, text, diagnostics } = read.feedback
  let outcome: FeedbackOutcome
  try {
    outcome = await ports.send({ kind, text, ...(diagnostics ? { diagnostics } : {}) })
  } catch {
    outcome = { sent: false, why: 'the cockpit could not send it', unsure: true }
  }
  if (outcome.sent) return { text: FEEDBACK_SENT, isError: false }
  return { text: outcome.unsure ? feedbackMaybeSent(outcome.why) : feedbackNotSent(outcome.why), isError: true }
}


export interface LinkFolderPorts {
  /** Links it for the calling session's space: null when done, else why not (index.ts linkFolderFor). */
  link(request: LinkFolderRequest): Promise<string | null>
}

/** link_folder: a mission's working folder, at the user's word in the chat. */
export async function linkFolder(ports: LinkFolderPorts, input: Record<string, unknown>): Promise<ToolAnswer> {
  const mission = typeof input.mission === 'string' ? input.mission.trim().replace(/^(mission|project)\./, '') : ''
  const folder = typeof input.path === 'string' ? input.path.trim() : ''
  if (!mission || !folder) return { text: 'Not done: mission (its id, as in scope project.<id>) and path (the folder\'s absolute path) are both needed.', isError: true }
  const refused = await ports.link({ mission, path: folder }).catch((err: Error) => `the cockpit could not do it (${err.message})`)
  if (refused) return { text: `Not done: ${refused.replace(/[.\s]+$/, '')}.`, isError: true }
  return { text: `Linked: the mission's new sessions start in ${folder}.`, isError: false }
}

export interface TaskHoldPorts {
  /** Carries it out for the calling session: null when done, else why not (index.ts holdFor). */
  hold(request: TaskHoldRequest): Promise<string | null>
}

/** task_hold: parks a task, brings it back or removes a wait on someone outside, at the owner's word in the chat. */
export async function taskHold(ports: TaskHoldPorts, input: Record<string, unknown>): Promise<ToolAnswer> {
  const action = TASK_HOLD_ACTIONS.find((a) => a === input.action)
  const taskId = typeof input.task_id === 'string' ? input.task_id.trim() : ''
  if (!action || !taskId) return { text: `Not done: action (${TASK_HOLD_ACTIONS.join(', ')}) and task_id are both needed.`, isError: true }
  let request: TaskHoldRequest
  if (action === 'remove_wait') {
    const waitId = typeof input.wait_id === 'string' ? input.wait_id.trim() : ''
    if (!waitId) return { text: 'Not done: remove_wait needs wait_id, the id of the wait in the task\'s waits (eml_get).', isError: true }
    request = { kind: 'remove_wait', taskId, waitId }
  } else if (action === 'unpark') {
    request = { kind: 'park', taskId, until: 'now' }
  } else {
    const until = typeof input.until === 'string' ? input.until.trim() : ''
    if (until && !Number.isFinite(Date.parse(until))) return { text: 'Not done: until is a date (e.g. 2026-12-20) or left out for no date.', isError: true }
    request = { kind: 'park', taskId, until: until ? new Date(Date.parse(until)).toISOString() : 'open' }
  }
  const refused = await ports.hold(request).catch((err: Error) => `the cockpit could not do it (${err.message})`)
  if (refused) return { text: `Not done: ${refused.replace(/[.\s]+$/, '')}.`, isError: true }
  if (request.kind === 'remove_wait') return { text: 'The wait is removed.', isError: false }
  if (request.until === 'now') return { text: 'The task is back on the board.', isError: false }
  return { text: request.until === 'open' ? 'The task is parked with no date.' : `The task is parked until ${request.until}.`, isError: false }
}
