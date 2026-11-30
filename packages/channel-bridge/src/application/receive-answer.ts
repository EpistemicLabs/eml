import type { ThreadAccount, ThreadMessage, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import { routeAnswer } from '../domain/thread'
import type { ThreadLink } from '../domain/thread'
import type { Clock } from '../ports/clock'
import type { ThreadStore } from '../ports/thread-store'

export interface ReceiveAnswerDeps {
  threads: ThreadStore
  clock: Clock
}

/** A message of a thread no task is linked to is dropped: nothing of it is stored or logged. */
export type ReceiveAnswerResult = 'wake' | 'context' | 'inbox' | 'duplicate' | 'not_linked'

/** Takes a pushed or fetched message: kept only when its thread is linked, and only once. */
export async function receiveAnswer(deps: ReceiveAnswerDeps, account: Pick<ThreadAccount, 'accountId' | 'spaces'>, message: ThreadMessage): Promise<ReceiveAnswerResult> {
  const link = await linkFor(deps, account, message.thread)
  if (!link) return 'not_linked'
  const routing = routeAnswer(message.sender.kind, link)
  if (routing === null) return 'not_linked'
  return (await deps.threads.saveAnswer(link, message, routing, deps.clock.now())) ? routing : 'duplicate'
}

/** The thread's link, when the account is still on in the link's space. */
export async function linkFor(deps: Pick<ReceiveAnswerDeps, 'threads'>, account: Pick<ThreadAccount, 'accountId' | 'spaces'>, thread: ThreadRef): Promise<ThreadLink | null> {
  const link = await deps.threads.linkOf(account.accountId, thread)
  return link && account.spaces.includes(link.space) ? link : null
}
