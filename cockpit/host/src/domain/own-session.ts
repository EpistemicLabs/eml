/**
 * A task's own session: the conversation a mode switch keeps (decision session-kind-follows-task-delegate).
 * A switch to autonomous gives it the task's start prompt instead of starting a new session; with you opens it.
 *
 * A session is the task's own when it works on that task, is not put away, and is not a helper: a session or a job
 * started it for part of someone's work (it has a parent session or a job). Of several, the newest counts. The
 * conversation that created a task works on its own task, not on the new one, so it never counts.
 *
 * Autonomous still starts a new session when there is no own session, when the own session runs in a terminal (typing
 * into a terminal is not safe, application/deliver-message.ts), when its context is very long, or when the owner
 * chose Start fresh.
 */

/**
 * From this many tokens of context on, a session counts as very long: a switch to autonomous, a worker and a schedule that
 * continues one session start a new one. It is about cost: every turn reads the whole context again. A model whose
 * window is 200k compacts before this.
 */
export const LONG_CONTEXT_TOKENS = 200_000

export interface SessionOnTaskFacts {
  sessionId: string
  taskId: string | null
  createdAt: string
  archived: boolean
  parentSessionId: string | null
  jobId: string | null
  runtime: 'terminal' | 'sdk'
  /** The context its conversation fills, from the provider's session summary; null when unknown. */
  contextTokens: number | null
}

/** The task's newest own open session, or null. */
export function ownSessionOf<S extends SessionOnTaskFacts>(sessions: readonly S[], taskId: string): S | null {
  const own = sessions.filter((s) => s.taskId === taskId && !s.archived && !s.parentSessionId && !s.jobId)
  return own.reduce<S | null>((newest, s) => (!newest || Date.parse(s.createdAt) > Date.parse(newest.createdAt) ? s : newest), null)
}

/** Why a switch to autonomous starts a new session instead of continuing the task's own one; null when it continues it. */
export type NewSessionReason = 'no_session' | 'terminal' | 'long_context' | 'fresh'

export function newSessionReason(own: SessionOnTaskFacts | null, fresh: boolean): NewSessionReason | null {
  if (fresh) return 'fresh'
  if (!own) return 'no_session'
  if (own.runtime !== 'sdk') return 'terminal'
  if (own.contextTokens !== null && own.contextTokens >= LONG_CONTEXT_TOKENS) return 'long_context'
  return null
}

/**
 * The session a main task's hand-backs go to: its newest one that is not put away, a helper's too. A session a job or
 * another session started works on the task all the same.
 */
export function newestSessionOf<S extends Pick<SessionOnTaskFacts, 'taskId' | 'archived' | 'createdAt'>>(sessions: readonly S[], taskId: string): S | null {
  return sessions.filter((s) => s.taskId === taskId && !s.archived)
    .reduce<S | null>((newest, s) => (!newest || Date.parse(s.createdAt) > Date.parse(newest.createdAt) ? s : newest), null)
}
