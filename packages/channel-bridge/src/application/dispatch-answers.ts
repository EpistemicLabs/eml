import { describeAnswers } from '../domain/thread'
import { retryAfter, wakeDueAt } from '../domain/wake'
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
 * is for, so a retry is recognised as the same wake. A task that cannot take it now (busy, no room, held) is asked
 * again for as long as it is open: waiting is no failure. A task that is closed ends its links. An answer that wakes
 * nobody stays readable.
 */
export async function dispatchAnswers(deps: DispatchAnswersDeps, input: { collectMs: number }): Promise<DispatchSummary> {
  const summary: DispatchSummary = { delivered: 0, retrying: 0, dead: 0 }
  const now = deps.clock.now()
  for (const pending of await deps.threads.pending()) {
    if (Date.parse(wakeDueAt({ ...pending, draftAt: null }, input.collectMs)) > Date.parse(now)) continue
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
    if (outcome === 'retry') {
      await deps.threads.retryLater(pending.ids, pending.attempts + 1, retryAfter(pending.attempts + 1, now))
      summary.retrying += 1
      continue
    }
    if (outcome === 'closed') await deps.threads.endTask(pending.taskId, now)
    await deps.threads.markWake(pending.ids, 'dead')
    summary.dead += 1
  }
  return summary
}
