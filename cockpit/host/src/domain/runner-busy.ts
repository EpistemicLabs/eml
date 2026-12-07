/**
 * Whether a session on a task keeps the runner from starting its agent.
 *
 * A session someone started on the task blocks it: a worker, or the owner's own session that
 * opened after the switch to autonomous. The owner's own session that was already open when they chose
 * autonomous does not, while it is idle: the owner switched the task and their pane stays
 * (note task-state-model-as-built). A session that is in a turn still blocks it; the runner
 * starts once that turn ends.
 */

export interface SessionOnTask {
  createdAt: string
  archived: boolean
  /** In a turn right now. */
  working: boolean
}

/**
 * `autonomousAt`: when the task's latest switch to autonomous now was chosen; null when there was none on this cockpit.
 * `pending`: a request for the task still waits in the spawn queue (spawn-queue.ts pendingFor). It holds the task's
 * lease (domain/task-lease.ts) before it has a session, so the runner never queues a second one beside it.
 */
export function sessionsBlockRunner(sessions: SessionOnTask[], autonomousAt: string | null, pending: boolean): boolean {
  if (pending) return true
  const since = autonomousAt ? Date.parse(autonomousAt) : NaN
  return sessions.some((s) => {
    if (s.archived) return false
    if (s.working || !Number.isFinite(since)) return true
    return Date.parse(s.createdAt) >= since
  })
}
