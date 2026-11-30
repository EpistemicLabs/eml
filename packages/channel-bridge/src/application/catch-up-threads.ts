import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import { receiveAnswer } from './receive-answer'
import type { ReceiveAnswerDeps } from './receive-answer'

export interface CatchUpSummary {
  threads: number
  found: number
  failed: number
  /** Threads that cannot be read now for a reason a new connection does not change. */
  skipped: number
  /** Threads that cannot be read any more: their links end. */
  ended: number
}

/** Fetches what was written in the account's linked threads while no connection was open. One thread that cannot be read stops no other. */
export async function catchUpThreads(deps: ReceiveAnswerDeps, account: ThreadAccount): Promise<CatchUpSummary> {
  const summary: CatchUpSummary = { threads: 0, found: 0, failed: 0, skipped: 0, ended: 0 }
  for (const link of await deps.threads.linksOfAccount(account.accountId)) {
    if (!account.spaces.includes(link.space)) continue
    summary.threads += 1
    const read = await account.readThread({ channelId: link.channelId, threadTs: link.threadTs }, link.lastSeenTs)
    if (read.kind === 'gone') {
      await deps.threads.end(link.accountId, link, deps.clock.now())
      summary.ended += 1
      continue
    }
    if (read.kind === 'unavailable') {
      if (read.reason === 'unreachable' || read.reason === 'rate_limited') summary.failed += 1
      else summary.skipped += 1
      continue
    }
    for (const message of read.messages) {
      const result = await receiveAnswer(deps, account, message)
      if (result !== 'duplicate' && result !== 'not_linked') summary.found += 1
    }
  }
  return summary
}
