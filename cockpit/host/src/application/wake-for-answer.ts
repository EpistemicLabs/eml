import type { DeliveryOutcome } from '../domain/session-delivery.js'
import type { Place } from './start-line.js'

export type AnswerWakeOutcome = 'delivered' | 'retry' | 'closed' | 'refused'

export interface AnswerWakeDeps<Task> {
  /** The task, null when there is none. Rejects when its brain does not answer. */
  task(space: string, taskId: string): Promise<Task | null>
  isOpen(task: Task): boolean
  /** It must not run now: it waits for the user's OK, or its schedule is paused. */
  held(task: Task): boolean
  /** The task's sessions here that may get outside text and are not put away, newest first. */
  sessionsOf(taskId: string): string[]
  /** Its question to the user stays open: an answer from a colleague is none of the user's. */
  deliver(sessionId: string, text: string, channel: AnswerChannel): Promise<DeliveryOutcome>
  running(sessionId: string): boolean
  /** A place for a session that does not run, or null: the answer waits (application/waiting-answers.ts). */
  place(): Place | null
  /** A session of the task is about to start: it reads the answer too, so none is started beside it. */
  starting(taskId: string): boolean
  /** Why no session of the task can ever start here; null when one can. */
  cannotStart(space: string, task: Task, wake: AnswerWake): string | null
  /** Starts a session of the task now, in place of the one that wrote; why it could not, or null when it runs. */
  start(space: string, task: Task, wake: AnswerWake): string | null
  seen(taskId: string, key: string): boolean
  remember(taskId: string, key: string): void
  /** The tasks an answer is being handed to: the bridge may ask again before a slow start is through. */
  busy: Set<string>
  log(line: string): void
}

/** Where an answer came from: a Slack thread, or a WhatsApp chat. */
export const ANSWER_CHANNELS = ['slack', 'whatsapp'] as const
export type AnswerChannel = (typeof ANSWER_CHANNELS)[number]

export interface AnswerWake {
  space: string
  taskId: string
  /** The session that wrote last for the task; null when none did (a person added the chat to it). */
  sessionId: string | null
  channel: AnswerChannel
  text: string
  key: string
}

/**
 * Someone answered in a thread or a chat of the task: the session that wrote there gets it, else another session of the task,
 * newest first, else a new one starts. A busy session is waited for, so that two never work on the same answer.
 * The key is remembered once a session has the text, so the same wake again wakes nobody.
 */
export async function wakeForAnswer<Task>(deps: AnswerWakeDeps<Task>, wake: AnswerWake): Promise<AnswerWakeOutcome> {
  if (deps.seen(wake.taskId, wake.key)) return 'delivered'
  if (deps.busy.has(wake.taskId)) return 'retry'
  deps.busy.add(wake.taskId)
  try {
    return await handOver(deps, wake)
  } finally {
    deps.busy.delete(wake.taskId)
  }
}

async function handOver<Task>(deps: AnswerWakeDeps<Task>, wake: AnswerWake): Promise<AnswerWakeOutcome> {
  let task: Task | null
  try {
    task = await deps.task(wake.space, wake.taskId)
  } catch {
    return 'retry'
  }
  if (!task) return 'refused'
  if (!deps.isOpen(task)) return 'closed'
  if (deps.held(task)) return 'retry'
  const own = deps.sessionsOf(wake.taskId)
  const first = wake.sessionId
  const order = first !== null && own.includes(first) ? [first, ...own.filter((id) => id !== first)] : own
  for (const sessionId of order) {
    const place = deps.running(sessionId) ? null : deps.place()
    if (!place && !deps.running(sessionId)) return 'retry'
    let outcome: DeliveryOutcome = 'busy'
    try {
      outcome = await deps.deliver(sessionId, wake.text, wake.channel)
    } finally {
      place?.done(outcome === 'resumed')
    }
    if (outcome === 'delivered' || outcome === 'resumed') {
      deps.remember(wake.taskId, wake.key)
      deps.log(`[threads] ${wake.taskId.slice(0, 8)}: answer ${outcome} to ${sessionId}`)
      return 'delivered'
    }
    if (outcome === 'busy' || outcome === 'running' || deps.running(sessionId)) return 'retry'
  }
  const never = deps.cannotStart(wake.space, task, wake)
  if (never) {
    deps.log(`[threads] ${wake.taskId.slice(0, 8)}: no session can start: ${never}`)
    return 'refused'
  }
  if (deps.starting(wake.taskId)) return 'retry'
  const place = deps.place()
  if (!place) return 'retry'
  let problem: string | null = 'it did not start'
  try {
    problem = deps.start(wake.space, task, wake)
  } finally {
    place.done(problem === null)
  }
  if (problem) {
    deps.log(`[threads] ${wake.taskId.slice(0, 8)}: no session could start: ${problem}`)
    return 'retry'
  }
  deps.remember(wake.taskId, wake.key)
  return 'delivered'
}
