import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import { catchUpThreads } from '../application/catch-up-threads'
import { dispatchAnswers } from '../application/dispatch-answers'
import type { DispatchAnswersDeps } from '../application/dispatch-answers'
import { endClosedTasks } from '../application/end-closed-tasks'
import { linkFor, receiveAnswer } from '../application/receive-answer'
import type { Log } from './bridge-api'

/** How long text is kept once nothing needs it. */
export const TEXT_KEPT_MS = 30 * 24 * 60 * 60_000

export interface ThreadLoopOptions {
  accounts: readonly ThreadAccount[]
  collectMs: number
  log: Log
}

/** Listens on every account: what was missed is fetched when a connection opens, and pushed messages come after it. */
export function listenToThreads(deps: DispatchAnswersDeps, options: ThreadLoopOptions): { stop(): void } {
  const handles = options.accounts.map((account) =>
    account.listen({
      onConnected: async () => {
        const summary = await catchUpThreads(deps, account)
        options.log('threads.connected', { accountId: account.accountId, ...summary })
        if (summary.failed > 0) throw new Error('not every thread could be read')
      },
      wants: async (thread) => (await linkFor(deps, account, thread)) !== null,
      onMessage: async (message) => {
        const result = await receiveAnswer(deps, account, message)
        if (result !== 'not_linked') options.log('threads.answer', { accountId: account.accountId, outcome: result })
      },
    }),
  )
  return { stop: () => { for (const handle of handles) handle.stop() } }
}

/** One round: wake the tasks whose answers are due, end the links of closed tasks, and delete the text of links that ended long enough ago. */
export async function runThreadTick(deps: DispatchAnswersDeps, options: ThreadLoopOptions): Promise<void> {
  try {
    const summary = await dispatchAnswers(deps, { collectMs: options.collectMs })
    if (summary.delivered + summary.retrying + summary.dead > 0) options.log('answers.dispatched', { ...summary })
    const ended = await endClosedTasks(deps)
    if (ended > 0) options.log('threads.ended', { count: ended })
    const deleted = await deps.threads.deleteBefore(new Date(Date.parse(deps.clock.now()) - TEXT_KEPT_MS).toISOString())
    if (deleted > 0) options.log('threads.deleted', { count: deleted })
  } catch {
    options.log('answers.failed', {})
  }
}
