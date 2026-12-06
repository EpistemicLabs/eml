import type { ThreadAccount, ThreadMessage, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import { routeAnswer } from '../domain/thread'
import type { ThreadLink } from '../domain/thread'
import type { Clock } from '../ports/clock'
import type { MediaFiles } from '../ports/media-files'
import type { NewFile, ThreadStore } from '../ports/thread-store'

export interface ReceiveAnswerDeps {
  threads: ThreadStore
  clock: Clock
  media: MediaFiles
}

/**
 * A message of a thread no task is linked to is dropped: nothing of it is stored or logged. A chat account keeps a
 * person's message of a chat no task holds (`unlinked`), for a person to take on.
 */
export type ReceiveAnswerResult = 'wake' | 'context' | 'inbox' | 'duplicate' | 'not_linked' | 'unlinked'

type Receiving = Pick<ThreadAccount, 'accountId' | 'spaces'> & { readonly keepsUnlinked?: true }

/** Takes a pushed or fetched message: kept only when its thread is linked, or its account keeps chats no task holds; and only once. */
export async function receiveAnswer(deps: ReceiveAnswerDeps, account: Receiving, message: ThreadMessage): Promise<ReceiveAnswerResult> {
  if (account.keepsUnlinked === true) return receiveChatMessage(deps, account, message)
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

/**
 * A chat's message goes to the open task that holds the chat. Without one, a person's message waits for a person,
 * naming the task that held the chat before; the account's own is dropped. An account on in no space keeps nothing.
 */
async function receiveChatMessage(deps: ReceiveAnswerDeps, account: Receiving, message: ThreadMessage): Promise<ReceiveAnswerResult> {
  if (account.spaces.length === 0) return 'not_linked'
  const link = await linkFor(deps, account, message.thread)
  if (link && link.endedAt === null) {
    const routing = routeAnswer(message.sender.kind, link)
    if (routing === null) return 'not_linked'
    const files = await saveFiles(deps, account.accountId, message)
    const saved = await deps.threads.saveAnswer(link, message, routing, deps.clock.now(), files)
    if (!saved) await removeFiles(deps, files)
    return saved ? routing : 'duplicate'
  }
  if (message.sender.kind !== 'contact') return 'not_linked'
  const files = await saveFiles(deps, account.accountId, message)
  const saved = await deps.threads.saveUnlinked(account.accountId, message, deps.clock.now(), files)
  if (!saved) await removeFiles(deps, files)
  return saved ? 'unlinked' : 'duplicate'
}

async function saveFiles(deps: ReceiveAnswerDeps, accountId: string, message: ThreadMessage): Promise<NewFile[]> {
  const saved: NewFile[] = []
  for (const file of message.files ?? []) saved.push(await deps.media.save(accountId, file))
  return saved
}

async function removeFiles(deps: ReceiveAnswerDeps, files: readonly NewFile[]): Promise<void> {
  for (const file of files) await deps.media.remove(file.path)
}
