import { z } from 'zod'
import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import type { Clock } from '../ports/clock'
import type { ThreadStore } from '../ports/thread-store'
import { linkThread } from '../application/link-thread'
import type { Log } from './bridge-api'

export interface ThreadRouteDeps {
  threads: ThreadStore
  threadAccounts: readonly ThreadAccount[]
  clock: Clock
}

const id = z.string().min(1).max(200)
const channelId = z.string().regex(/^[A-Z0-9]{2,40}$/)
const ts = z.string().regex(/^\d{10}\.\d{6}$/)
const linkSchema = z.object({ space: id, taskId: id, sessionId: id, channelId, threadTs: ts, ts })
const unlinkSchema = z.object({ accountId: id, channelId, threadTs: ts })
const readSchema = z.object({ ack: z.array(id).max(1_000).default([]) })

type Refused = { kind: 'refused'; reason: string; retryable: false }
type ThreadRouteResult = Refused | { kind: string; reason?: string; retryable?: boolean }

const refused = (reason: string): Refused => ({ kind: 'refused', reason, retryable: false })

/** The cockpit's side of the threads: link one, read a task's answers, list, unlink, and say that a task closed. */
export async function handleThreadRoute(deps: ThreadRouteDeps, log: Log, method: string, path: string, body: unknown): Promise<ThreadRouteResult> {
  if (method === 'POST' && path === '/v1/threads/link') {
    const parsed = linkSchema.safeParse(body)
    if (!parsed.success) return refused('invalid_request')
    const result = await linkThread(deps, parsed.data)
    log('thread.link', { taskId: parsed.data.taskId, outcome: result.kind })
    return result
  }
  const route = path.match(/^\/v1\/tasks\/([^/]+)\/(threads|threads\/unlink|answers\/read|end)$/)
  if (!route?.[1]) return refused('unknown_route')
  const taskId = decodeURIComponent(route[1])
  switch (`${method} ${route[2]}`) {
    case 'GET threads':
      return { kind: 'threads', threads: await deps.threads.linksOfTask(taskId) } as ThreadRouteResult
    case 'POST threads/unlink': {
      const parsed = unlinkSchema.safeParse(body)
      if (!parsed.success) return refused('invalid_request')
      const gone = await deps.threads.unlink(taskId, parsed.data.accountId, parsed.data)
      log('thread.unlink', { taskId, outcome: gone })
      return gone ? { kind: 'unlinked' } : refused('unknown_thread')
    }
    case 'POST answers/read': {
      const parsed = readSchema.safeParse(body)
      if (!parsed.success) return refused('invalid_request')
      await deps.threads.confirm(taskId, parsed.data.ack)
      const answers = await deps.threads.unread(taskId)
      log('thread.read', { taskId, count: answers.length })
      return { kind: 'answers', answers } as ThreadRouteResult
    }
    case 'POST end':
      await deps.threads.endTask(taskId, deps.clock.now())
      return { kind: 'ended' }
    default:
      return refused('unknown_route')
  }
}
