import { isChatAccount } from '@engramprotocol/channel-bridge-sdk'
import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import { describeAnswers } from '../domain/thread'
import type { AnswerCounts } from '../domain/thread'
import { retryAfter, wakeDueAt } from '../domain/wake'
import type { Clock } from '../ports/clock'
import type { TaskWaker } from '../ports/task-waker'
import type { PendingAnswers, ThreadStore } from '../ports/thread-store'
import type { DispatchSummary } from './dispatch-wakes'

export interface DispatchAnswersDeps {
  threads: ThreadStore
  tasks: TaskWaker
  clock: Clock
  threadAccounts: readonly ThreadAccount[]
}

/**
 * Wakes each task whose answers were collected for one window after the first. A wake is named by the answers it
 * is for, so a retry is recognised as the same wake. A task that cannot take it now (busy, no room, held) is asked
 * again for as long as it is open: waiting is no failure. A task that is closed ends its links; a chat's answers to
 * it go back to a person, the rest stays readable.
 */
export async function dispatchAnswers(deps: DispatchAnswersDeps, input: { collectMs: number }): Promise<DispatchSummary> {
  const summary: DispatchSummary = { delivered: 0, retrying: 0, dead: 0 }
  const now = deps.clock.now()
  for (const pending of await deps.threads.pending()) {
    if (Date.parse(wakeDueAt({ ...pending, draftAt: null }, input.collectMs)) > Date.parse(now)) continue
    const chats = chatAnswers(deps.threadAccounts, pending)
    const counts = countsOf(pending, chats)
    const outcome = await deps.tasks.wakeTask({
      taskId: pending.taskId,
      space: pending.space,
      sessionId: pending.sessionId,
      channel: counts.slack === 0 ? 'whatsapp' : 'slack',
      text: describeAnswers(counts),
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
    if (outcome === 'closed') {
      await deps.threads.endTask(pending.taskId, now)
      await deps.threads.release(chats)
    }
    await deps.threads.markWake(outcome === 'closed' ? pending.ids.filter((id) => !chats.includes(id)) : pending.ids, 'dead')
    summary.dead += 1
  }
  return summary
}

/** The ids of the answers that came in a chat. */
function chatAnswers(accounts: readonly ThreadAccount[], pending: PendingAnswers): string[] {
  return pending.ids.filter((_id, at) => {
    const account = accounts.find((candidate) => candidate.accountId === pending.accountIds[at])
    return account !== undefined && isChatAccount(account)
  })
}

function countsOf(pending: PendingAnswers, chats: readonly string[]): AnswerCounts {
  return { slack: pending.ids.length - chats.length, whatsapp: chats.length }
}
