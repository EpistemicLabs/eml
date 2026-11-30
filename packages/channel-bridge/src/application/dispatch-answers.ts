import { describeAnswers } from '../domain/thread'
import { afterFailedDelivery } from '../domain/wake'
import type { Clock } from '../ports/clock'
import type { TaskWaker } from '../ports/task-waker'
import type { ThreadStore } from '../ports/thread-store'
import type { DispatchSummary } from './dispatch-wakes'

export interface DispatchAnswersDeps {
  threads: ThreadStore
  tasks: TaskWaker
  clock: Clock
}

/**
 * Wakes each task whose answers were collected for one window after the first. A wake is named by the answers it
 * is for, so a retry is recognised as the same wake. A task that is closed ends its links, and its answers
 * stay for a person.
 */
export async function dispatchAnswers(deps: DispatchAnswersDeps, input: { collectMs: number }): Promise<DispatchSummary> {
  const summary: DispatchSummary = { delivered: 0, retrying: 0, dead: 0 }
  const now = deps.clock.now()
  for (const pending of await deps.threads.pending()) {
    const dueAt = pending.retryAt ?? new Date(Date.parse(pending.firstAt) + input.collectMs).toISOString()
    if (Date.parse(dueAt) > Date.parse(now)) continue
    const outcome = await deps.tasks.wakeTask({
      taskId: pending.taskId,
      space: pending.space,
      sessionId: pending.sessionId,
      text: describeAnswers(pending.ids.length),
      idempotencyKey: `answers:${pending.ids[pending.ids.length - 1]}`,
    })
    if (outcome === 'delivered') {
      await deps.threads.markWake(pending.ids, 'delivered')
      summary.delivered += 1
      continue
    }
    if (outcome === 'closed') await deps.threads.endTask(pending.taskId, now)
    const failed = outcome === 'retry' ? afterFailedDelivery({ jobId: pending.taskId, space: pending.space, entries: [], firstAt: pending.firstAt, draftAt: null, attempts: pending.attempts, retryAt: pending.retryAt }, now) : null
    if (failed?.kind === 'retry') {
      await deps.threads.retryLater(pending.ids, failed.wake.attempts, failed.wake.retryAt ?? now)
      summary.retrying += 1
    } else {
      await deps.threads.markWake(pending.ids, 'dead')
      summary.dead += 1
    }
  }
  return summary
}
