import type { ThreadMessage } from '@engramprotocol/channel-bridge-sdk'
import { routeAnswer } from '../domain/thread'
import type { Clock } from '../ports/clock'
import type { ThreadStore } from '../ports/thread-store'

export interface ReceiveAnswerDeps {
  threads: ThreadStore
  clock: Clock
}

/** A message of a thread no task is linked to is dropped: nothing of it is stored or logged. */
export type ReceiveAnswerResult = 'wake' | 'context' | 'inbox' | 'duplicate' | 'not_linked'

/** Takes a pushed or fetched message: kept only when its thread is linked, and only once. */
export async function receiveAnswer(deps: ReceiveAnswerDeps, accountId: string, message: ThreadMessage): Promise<ReceiveAnswerResult> {
  const link = await deps.threads.linkOf(accountId, message.thread)
  if (!link) return 'not_linked'
  const routing = routeAnswer(message.sender.kind, link)
  return (await deps.threads.saveAnswer(link, message, routing, deps.clock.now())) ? routing : 'duplicate'
}
