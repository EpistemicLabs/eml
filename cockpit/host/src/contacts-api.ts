import type * as http from 'node:http'
import { contactBrief } from './application/contact-brief.js'
import { parseContactRef, type ContactEntry } from './domain/inbox.js'
import type { ChatBridge } from './application/chat-bridge.js'

/**
 * A new contact of the Inbox for the page (domain/inbox.ts contactItems): a chat no task holds. Page only: reads and
 * writes need the page's own origin (http.ts isOriginRead).
 *
 *   GET  /api/v1/contacts/<ref>?spaceId=          → { ref, address, name, earlierTaskId, handled, messages }
 *        the number, the name the sender gave themselves, the messages that wait for a person oldest first (at most
 *        200, text as written, files by
 *        id), and whether the contact was handled meanwhile; 503 while the bridge is off
 *   GET  /api/v1/contacts/<ref>/files/<fileId>?spaceId=  → an image of one of those messages
 *   POST /api/v1/contacts/<ref>/start  { spaceId, projectId }  → { sessionId }: a session of the space's agent with
 *        the cockpit's brief (application/contact-brief.ts); it links the chat to its task once the user agreed
 *   POST /api/v1/contacts/<ref>/add  { spaceId, taskId }  → { linked: true }: the chat goes to an open task of the
 *        space, which wakes for its messages
 *   POST /api/v1/contacts/<ref>/ignore  { spaceId, messageIds }  → { ignored }: the messages shown, until the next one;
 *        again, nothing
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

export type TaskState = 'open' | 'closed' | 'unknown' | 'unavailable'

export interface ContactsApiDeps {
  chats: Pick<ChatBridge, 'read' | 'link' | 'ignore' | 'file'>
  /** The Inbox's entry for the contact; null when no task-less chat of that ref waits (handled). */
  entry(ref: string): ContactEntry | null
  /** A space of this cockpit that takes chats: known and not shared. */
  localSpace(spaceId: string): boolean
  task(spaceId: string, taskId: string): Promise<TaskState>
  /** Queues a session of the space's agent in the project, with the prompt; why not, or its id. */
  start(spaceId: string, projectId: string, prompt: string): Promise<{ sessionId: string } | { error: string }>
  /** The Inbox reads the bridge anew. */
  changed(): void
}

/** How many of a contact's waiting messages the panel and the brief show, oldest first; Ignore takes as many. */
const SHOWN = 200
const MAX_ID = 200

const error = (json: Json, res: http.ServerResponse, status: number, code: string, message: string) => json(res, status, { error: { code, message } })

export async function handleContactsApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: ContactsApiDeps,
  url: URL,
  method: string,
  json: Json,
  readJson: ReadJson,
): Promise<boolean> {
  const route = url.pathname.match(/^\/api\/v1\/contacts\/([^/]+)(\/start|\/add|\/ignore|\/files\/([^/]+))?$/)
  if (!route?.[1]) return false
  const ref = safeDecode(route[1])
  const chat = ref ? parseContactRef(ref) : null
  const action = route[2] ?? ''
  if (!ref || !chat) {
    error(json, res, 404, 'UNKNOWN_CONTACT', 'No such contact')
    return true
  }
  const body = method === 'POST' ? await readJson(req) : {}
  const spaceId = method === 'POST' ? body.spaceId : url.searchParams.get('spaceId')
  if (typeof spaceId !== 'string' || !deps.localSpace(spaceId)) {
    error(json, res, 404, 'UNKNOWN_SPACE', 'This cockpit takes no chats in that space')
    return true
  }
  const entry = deps.entry(ref)
  const waiting = entry !== null && entry.spaces.includes(spaceId)
  // What waits for a person: the messages no task holds that nobody ignored, oldest first.
  const read = () => deps.chats.read({ space: spaceId, taskId: null, chat: chat.chatId, limit: SHOWN, waiting: true })

  if (method === 'GET' && action === '') {
    const answer = await read()
    if (answer.kind !== 'messages') return refused(json, res, answer)
    if (answer.accountId !== chat.accountId) return refused(json, res, { kind: 'refused', reason: 'unknown_chat' })
    const name = [...answer.messages].reverse().find((message) => message.sender.kind === 'contact')?.sender.name ?? ''
    json(res, 200, {
      ref, address: answer.address, name, earlierTaskId: entry?.earlierTaskId ?? null, handled: !waiting,
      messages: answer.messages.map((message) => ({
        id: message.id, from: message.sender.kind === 'self' ? 'you' : 'contact', text: message.text, receivedAt: message.receivedAt,
        files: message.files.map((file) => ({ id: file.id, mimeType: file.mimeType, bytes: file.bytes })),
      })),
    })
    return true
  }
  if (method === 'GET' && route[3]) {
    const fileId = safeDecode(route[3])
    // Only an image of a message the panel shows.
    const answer = await read()
    const ofChat = answer.kind === 'messages' && answer.accountId === chat.accountId && answer.messages.some((message) => message.files.some((file) => file.id === fileId))
    const file = ofChat && fileId ? await deps.chats.file(fileId) : null
    if (!file || !file.mimeType.startsWith('image/')) {
      error(json, res, 404, 'UNKNOWN_FILE', 'No such image in this chat')
      return true
    }
    res.writeHead(200, { 'content-type': file.mimeType, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=300' })
    res.end(file.data)
    return true
  }
  if (method !== 'POST') return false

  if (action === '/ignore') {
    const given: unknown[] = Array.isArray(body.messageIds) ? body.messageIds : []
    const ids = given.filter((one): one is string => typeof one === 'string' && one !== '' && one.length <= MAX_ID)
    if (ids.length === 0 || ids.length > SHOWN || ids.length !== given.length) {
      error(json, res, 400, 'INVALID_INPUT', 'messageIds lists the messages shown')
      return true
    }
    // Exactly what the page showed: a message that came after stays, and the contact comes back with it.
    const answer = await deps.chats.ignore({ space: spaceId, accountId: chat.accountId, chatId: chat.chatId, messageIds: ids })
    if (answer.kind !== 'ignored') return refused(json, res, answer)
    deps.changed()
    json(res, 200, { ignored: answer.count })
    return true
  }
  if (action === '/start') {
    const projectId = body.projectId
    if (typeof projectId !== 'string' || projectId === '' || projectId.length > MAX_ID) {
      error(json, res, 400, 'INVALID_INPUT', 'projectId is required')
      return true
    }
    const answer = await read()
    if (answer.kind !== 'messages') return refused(json, res, answer)
    if (answer.accountId !== chat.accountId) return refused(json, res, { kind: 'refused', reason: 'unknown_chat' })
    if (!waiting) {
      error(json, res, 409, 'HANDLED', 'Someone took this contact on or ignored it meanwhile')
      return true
    }
    const started = await deps.start(spaceId, projectId, contactBrief({ chatId: chat.chatId, address: answer.address, earlierTaskId: entry?.earlierTaskId ?? null, messages: answer.messages }))
    if ('error' in started) error(json, res, 409, 'NOT_STARTED', started.error)
    else json(res, 200, started)
    return true
  }
  if (action === '/add') {
    const taskId = body.taskId
    if (typeof taskId !== 'string' || taskId === '' || taskId.length > MAX_ID) {
      error(json, res, 400, 'INVALID_INPUT', 'taskId is required')
      return true
    }
    const state = await deps.task(spaceId, taskId)
    if (state !== 'open') {
      const [status, code, message] = state === 'closed' ? [409, 'TASK_CLOSED', 'The task is closed'] as const
        : state === 'unknown' ? [404, 'UNKNOWN_TASK', 'No such task in this space'] as const
          : [503, 'BRAIN_UNAVAILABLE', 'The space\'s brain does not answer'] as const
      error(json, res, status, code, message)
      return true
    }
    const answer = await deps.chats.link({ space: spaceId, taskId, sessionId: '', chat: chat.chatId, adopt: 'wake', accountId: chat.accountId })
    if (answer.kind !== 'linked') return refused(json, res, answer)
    deps.changed()
    json(res, 200, { linked: true })
    return true
  }
  return false
}

/** A bridge that is off or said no, as the page reads it. */
function refused(json: Json, res: http.ServerResponse, answer: { kind: string; reason?: string }): true {
  if (answer.kind === 'off' || answer.kind === 'unavailable') json(res, 503, { error: { code: 'BRIDGE_OFF', message: 'The channel bridge does not answer now; try again in a minute' } })
  else json(res, answer.reason?.startsWith('unknown') || answer.reason === 'no_account' ? 404 : 409, { error: { code: (answer.reason ?? 'refused').toUpperCase(), message: `The channel bridge said: ${answer.reason ?? 'no'}` } })
  return true
}

function safeDecode(text: string): string | null {
  try {
    return decodeURIComponent(text)
  } catch {
    return null
  }
}
