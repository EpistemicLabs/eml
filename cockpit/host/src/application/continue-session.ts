import type { DeliveryOutcome } from '../domain/session-delivery.js'
import { newSessionReason, ownSessionOf, type SessionOnTaskFacts } from '../domain/own-session.js'
import type { SessionLedger } from '../session-ledger.js'
import { continuedBrief } from '../domain/mode-switch.js'
import { stepPrompt, type RunnerStep } from './task-runner.js'

/**
 * Handovers keep the task's own session (decision session-kind-follows-task-delegate, domain/own-session.ts):
 * which session that is, whether a switch to autonomous continues it, and giving it the start prompt.
 *
 * Continuing a session starts a new run of it (application/run-records.ts): the ledger records when, from just before
 * the prompt went out, so the run's start is after the task's start request and closes it.
 */

export interface ContinueSessionDeps {
  ledger: Pick<SessionLedger, 'list' | 'get' | 'startRun'>
  /** How full the session's context is, from its provider's summary; null when unknown. */
  contextTokensOf(sessionId: string): number | null
  /** The owner chose Start fresh in the task's latest switch to autonomous (application/task-commands.ts startFresh). */
  startFresh(taskId: string): boolean
  /** Give the session a message, resuming it when stopped (application/deliver-message.ts). */
  deliver(sessionId: string, text: string): Promise<DeliveryOutcome>
  /** A run started: the run records write it soon. */
  runStarted(): void
  now(): number
}

/** The task's own session as the board shows it (`why`: what makes a switch to autonomous start a new session instead). */
export type OwnSessionView = { sessionId: string; continues: true } | { sessionId: string; continues: false; why: 'terminal' | 'long_context' }

export interface ContinueSession {
  /** The task's own open session, with its context read for that one session only; null when it has none. */
  ownSession(taskId: string): SessionOnTaskFacts | null
  /** The session a switch of the task to autonomous continues, or null to start a new one. */
  toContinue(taskId: string): string | null
  /**
   * A session of the task was continued for this request already (its run started at or after `requestedAt`, as the
   * ledger keeps it): the request counts as started, also when its run is not in the brain yet or was refused.
   */
  continuedFor(taskId: string, requestedAt: string): boolean
  /** For the board: the task's own session, whether a switch to autonomous would continue it, and if not, why. */
  boardView(taskId: string): OwnSessionView | null
  /** Give the session the step's start prompt and start its new run (ResumeOutcome says what came of it). */
  resume(sessionId: string, step: RunnerStep): Promise<ResumeOutcome>
}

/**
 * What giving the own session its start prompt came to: it took it (continued); it is busy right now (a terminal in
 * use, a turn running), so the runner tries again next tick and starts nothing beside it (retry); or it cannot be
 * reached (refused, unknown), so a new session starts instead (fallback).
 */
export type ResumeOutcome = { kind: 'continued' } | { kind: 'retry' | 'fallback'; why: string }

export function createContinueSession(deps: ContinueSessionDeps): ContinueSession {
  const ownSession = (taskId: string): SessionOnTaskFacts | null => {
    const own = ownSessionOf(deps.ledger.list().map((e) => ({
      sessionId: e.sessionId, taskId: e.taskId, createdAt: e.createdAt, archived: Boolean(e.archivedAt),
      parentSessionId: e.parentSessionId, jobId: e.jobId, runtime: e.runtime, contextTokens: null,
    })), taskId)
    return own ? { ...own, contextTokens: deps.contextTokensOf(own.sessionId) } : null
  }
  return {
    ownSession,
    toContinue(taskId) {
      const own = ownSession(taskId)
      return own && newSessionReason(own, deps.startFresh(taskId)) === null ? own.sessionId : null
    },
    continuedFor(taskId, requestedAt) {
      const requested = Date.parse(requestedAt)
      return deps.ledger.list().some((e) => e.taskId === taskId && e.runStartedAt !== null && Date.parse(e.runStartedAt) >= requested)
    },
    boardView(taskId) {
      const own = ownSession(taskId)
      if (!own) return null
      const why = newSessionReason(own, false)
      return why === 'terminal' || why === 'long_context' ? { sessionId: own.sessionId, continues: false, why } : { sessionId: own.sessionId, continues: true }
    },
    async resume(sessionId, step) {
      const at = new Date(deps.now()).toISOString()
      // It asked the carried question itself: its brief says to settle it, not that the owner had asked it.
      const { brief: _brief, ...rest } = step
      const outcome = await deps.deliver(sessionId, stepPrompt({ ...rest, continued: true, ...(step.question ? { brief: continuedBrief(step.question) } : {}) }, step.checkpoint))
      if (outcome === 'refused' || outcome === 'unknown') return { kind: 'fallback', why: `the session cannot be reached (${outcome})` }
      if (outcome !== 'delivered' && outcome !== 'resumed') return { kind: 'retry', why: `the session is busy (${outcome})` }
      deps.ledger.startRun(sessionId, at)
      deps.runStarted()
      return { kind: 'continued' }
    },
  }
}
