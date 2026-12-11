import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import { catchUpThreads } from '../application/catch-up-threads'
import { dispatchAnswers } from '../application/dispatch-answers'
import type { DispatchAnswersDeps } from '../application/dispatch-answers'
import { endClosedTasks } from '../application/end-closed-tasks'
import { linkFor, receiveAnswer } from '../application/receive-answer'
import type { ReceiveAnswerDeps } from '../application/receive-answer'
import { sweepMedia } from '../application/sweep-media'
import type { ChatStore } from '../ports/chat-store'
import type { Log } from './bridge-api'

export type ThreadLoopDeps = DispatchAnswersDeps & ReceiveAnswerDeps & { chats: ChatStore }

/** How often the bridge tries to store one message before it gives it up. */
const STORE_TRIES = 5
/** How long a failed try counts. */
const FAILURES_KEPT_MS = 10 * 60_000

/** How long the outcome of a chat send is kept, so a retry of it sends nothing twice. */
const SEND_KEYS_KEPT_MS = 24 * 60 * 60_000

/** How long text is kept once nothing needs it. */
export const TEXT_KEPT_MS = 30 * 24 * 60 * 60_000

export interface ThreadLoopOptions {
  accounts: readonly ThreadAccount[]
  collectMs: number
  log: Log
}

/** Listens on every account: what was missed is fetched when a connection opens, and pushed messages come after it. */
export function listenToThreads(deps: ThreadLoopDeps, options: ThreadLoopOptions): { stop(): void } {
  const handles = options.accounts.map((account) => {
    /** Failed tries per message, by its id, and when the last one was. */
    const failures = new Map<string, { tries: number; at: number }>()
    return account.listen({
      onConnected: async () => {
        const summary = await catchUpThreads(deps, account)
        options.log('threads.connected', { accountId: account.accountId, ...summary })
        if (summary.failed > 0) throw new Error('not every thread could be read')
      },
      wants: async (thread) => (await linkFor(deps, account, thread)) !== null,
      onMessage: async (message) => {
        const key = message.ts
        let result: Awaited<ReturnType<typeof receiveAnswer>>
        try {
          result = await receiveAnswer(deps, account, message)
          failures.delete(key)
        } catch (err) {
          const now = Date.parse(deps.clock.now())
          // Kept small: tries of a while ago count no more.
          for (const [held, failure] of failures) if (now - failure.at > FAILURES_KEPT_MS) failures.delete(held)
          const tries = (failures.get(key)?.tries ?? 0) + 1
          // Given up after a few tries, so the messages after it go on; the log names the account and the message's id.
          if (tries >= STORE_TRIES) {
            failures.delete(key)
            options.log('threads.store_dropped', { accountId: account.accountId, messageId: message.ts })
            return
          }
          failures.set(key, { tries, at: now })
          // Refused, so the channel keeps it and tries again; the log names the account only.
          options.log('threads.store_failed', { accountId: account.accountId })
          throw err
        }
        if (result !== 'not_linked') options.log('threads.answer', { accountId: account.accountId, outcome: result })
      },
    })
  })
  return { stop: () => { for (const handle of handles) handle.stop() } }
}

/**
 * One round: wake the tasks whose answers are due, end the links of closed tasks, delete the text of links that ended
 * long enough ago and the files no message holds, and forget old send keys.
 */
export async function runThreadTick(deps: ThreadLoopDeps, options: ThreadLoopOptions): Promise<void> {
  try {
    const summary = await dispatchAnswers(deps, { collectMs: options.collectMs })
    if (summary.delivered + summary.retrying + summary.dead > 0) options.log('answers.dispatched', { ...summary })
    const ended = await endClosedTasks(deps)
    if (ended > 0) options.log('threads.ended', { count: ended })
    const deleted = await deps.threads.deleteBefore(new Date(Date.parse(deps.clock.now()) - TEXT_KEPT_MS).toISOString())
    if (deleted > 0) options.log('threads.deleted', { count: deleted })
    const swept = await sweepMedia(deps)
    if (swept > 0) options.log('media.deleted', { count: swept })
    await deps.chats.forgetBefore(new Date(Date.parse(deps.clock.now()) - SEND_KEYS_KEPT_MS).toISOString())
  } catch {
    options.log('answers.failed', {})
  }
}
