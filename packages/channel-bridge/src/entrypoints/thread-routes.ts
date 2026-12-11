import { z } from 'zod'
import { isChatAccount } from '@engramprotocol/channel-bridge-sdk'
import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import type { ThreadLink } from '../domain/thread'
import type { StoredAnswer } from '../ports/thread-store'
import { linkThread } from '../application/link-thread'
import type { LinkThreadDeps, LinkThreadResult } from '../application/link-thread'
import type { Log } from './bridge-api'

export type ThreadRouteDeps = LinkThreadDeps

const id = z.string().min(1).max(200)
const channelId = z.string().regex(/^[A-Z0-9]{2,40}$/)
const ts = z.string().regex(/^\d{10}\.\d{6}$/)
const linkSchema = z.object({ space: id, taskId: id, sessionId: id, channelId, threadTs: ts, ts, url: z.string().regex(/^https:\/\//).max(500).nullable().default(null) })
/** A thread to unlink is named as the bridge keeps it: a chat's id is the channel's own, and it has no thread. */
const unlinkSchema = z.object({ accountId: id, channelId: id, threadTs: z.union([ts, z.literal('')]) })
const confirmSchema = z.object({ ids: z.array(id).min(1).max(1_000) })

type Refused = { kind: 'refused'; reason: string; retryable: false }
type ThreadRouteResult =
  | Refused
  | LinkThreadResult
  | { kind: 'threads'; threads: ListedThread[] }
  | { kind: 'unlinked' }
  | { kind: 'confirmed' }
  | { kind: 'answers'; answers: StoredAnswer[] }

const refused = (reason: string): Refused => ({ kind: 'refused', reason, retryable: false })

/**
 * A task's linked conversation as the cockpit lists it: the channel it is on and, for a chat, the number it is with,
 * so the task can name it. Both are null for an account the bridge no longer has.
 */
type ListedThread = ThreadLink & { waiting: number; channel: ThreadAccount['channel'] | null; address: string | null }

function listed(link: ThreadLink, waiting: number, accounts: readonly ThreadAccount[]): ListedThread {
  const account = accounts.find((candidate) => candidate.accountId === link.accountId)
  const address = account && isChatAccount(account) ? account.addressOf({ channelId: link.channelId, threadTs: link.threadTs }) : null
  return { ...link, waiting, channel: account?.channel ?? null, address }
}

/** The cockpit's side of the threads: link one, read a task's answers, list and unlink. */
export async function handleThreadRoute(deps: ThreadRouteDeps, log: Log, method: string, path: string, body: unknown): Promise<ThreadRouteResult> {
  if (method === 'POST' && path === '/v1/threads/link') {
    const parsed = linkSchema.safeParse(body)
    if (!parsed.success) return refused('invalid_request')
    const result = await linkThread(deps, parsed.data)
    log('thread.link', { taskId: parsed.data.taskId, outcome: result.kind })
    return result
  }
  const route = path.match(/^\/v1\/tasks\/([^/]+)\/(threads|threads\/unlink|answers\/read|answers\/confirm)$/)
  if (!route?.[1]) return refused('unknown_route')
  const taskId = decodeURIComponent(route[1])
  switch (`${method} ${route[2]}`) {
    case 'GET threads':
      return { kind: 'threads', threads: await Promise.all((await deps.threads.linksOfTask(taskId)).map(async (link) => listed(link, await deps.threads.waiting(link), deps.threadAccounts))) }
    case 'POST threads/unlink': {
      const parsed = unlinkSchema.safeParse(body)
      if (!parsed.success) return refused('invalid_request')
      const gone = await deps.threads.unlink(taskId, parsed.data.accountId, parsed.data)
      log('thread.unlink', { taskId, outcome: gone })
      return gone ? { kind: 'unlinked' } : refused('unknown_thread')
    }
    case 'POST answers/confirm': {
      const parsed = confirmSchema.safeParse(body)
      if (!parsed.success) return refused('invalid_request')
      await deps.threads.confirm(taskId, parsed.data.ids)
      log('thread.confirm', { taskId, count: parsed.data.ids.length })
      return { kind: 'confirmed' }
    }
    case 'POST answers/read': {
      // A chat's messages are read with its own tool, which confirms them.
      const answers = await deps.threads.unread(taskId, deps.threadAccounts.filter(isChatAccount).map((account) => account.accountId))
      log('thread.read', { taskId, count: answers.length })
      return { kind: 'answers', answers }
    }
    default:
      return refused('unknown_route')
  }
}
