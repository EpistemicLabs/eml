
/**
 * A task the cockpit creates for a spawned worker is autonomous with a request (decision
 * session-kind-follows-task-delegate), so it shows as autonomous and its session works on its own. The runner
 * must not start a second session next to the worker: between the task's write and the worker's session in the ledger
 * (which then holds the runner, domain/runner-busy.ts) nothing else would.
 *
 * So the hold is taken before the task is written, keyed on the request's time the cockpit writes into it, and bound
 * to the task's id once the brain answers. A worker still in the spawn queue holds its task however long it waits;
 * after that the hold covers the gap until its session is in the ledger, for WORKER_START_GRACE_MS from the write. Its
 * run, which started after the request, then closes it. A worker that never started leaves the task to the runner
 * after that time, which then starts it as any autonomous task.
 */

export const WORKER_START_GRACE_MS = 10 * 60 * 1000

export interface WorkerTaskHolds {
  /** Hold the task about to be written with this request time; bind it to the task's id once it is written. */
  start(requestedAt: string): { bind(taskId: string): void }
  /** The runner must leave the task alone: a worker is about to start on it. */
  holds(taskId: string, requestedAt?: string | null): boolean
}

/** `queued`: the spawn requests not claimed yet (spawn-queue.ts list): a worker waiting there holds its task. */
export function createWorkerTaskHolds(now: () => number = Date.now, queued: () => ReadonlyArray<{ taskId?: string | null }> = () => []): WorkerTaskHolds {
  const held: Array<{ requestedAt: string; taskId: string | null; at: number }> = []
  const prune = () => {
    for (let i = held.length - 1; i >= 0; i--) if (now() - held[i].at >= WORKER_START_GRACE_MS) held.splice(i, 1)
  }
  return {
    start(requestedAt) {
      prune()
      const hold = { requestedAt, taskId: null as string | null, at: now() }
      held.push(hold)
      return { bind: (taskId) => { hold.taskId = taskId } }
    },
    holds(taskId, requestedAt) {
      prune()
      return queued().some((r) => r.taskId === taskId) || held.some((h) => h.taskId === taskId || (Boolean(requestedAt) && h.requestedAt === requestedAt))
    },
  }
}

/** The goal of a spawned worker's task: it works for the session that started it (core refuses autonomous without one). */
export const WORKER_GOAL = 'The work the starting session asked for is done and reported back to it.'

/**
 * A spawned worker's task is autonomous: its agent, checkpoint none (the worker closes the task itself and reports to
 * the session that started it), a goal and a request. The request time is no later than the worker's run starts (its
 * run's started_at is its session's creation), so that run closes it; the hold is taken here, before the task is
 * written, and bound to its id once the brain answers.
 */
export function workerMode(holds: Pick<WorkerTaskHolds, 'start'> | undefined, agent: string, requestedAt: string): {
  fields: { agent: string; mode: 'autonomous'; checkpoint: 'none'; requested_at: string; goal: string }
  bind(taskId: string): void
} {
  const hold = holds?.start(requestedAt)
  return { fields: { agent, mode: 'autonomous', checkpoint: 'none', requested_at: requestedAt, goal: WORKER_GOAL }, bind: (taskId) => hold?.bind(taskId) }
}
