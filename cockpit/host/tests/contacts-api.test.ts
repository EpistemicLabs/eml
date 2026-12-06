import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { handleContactsApi, type ContactsApiDeps } from '../src/contacts-api.js'
import type { ContactEntry } from '../src/domain/inbox.js'

const CHAT = '491701234567@s.whatsapp.net'
const REF = `whatsapp-1:${CHAT}`
const entry: ContactEntry = { accountId: 'whatsapp-1', chatId: CHAT, address: '+491701234567', count: 2, lastAt: '2026-12-06T10:00:00.000Z', spaces: ['atlas'], earlierTaskId: 'task-0' }
const messages = [
  { id: 'm1', ts: '1796558600.A1', sender: { kind: 'contact', name: 'Kim', address: '+491701234567' }, text: 'Hello <b>there</b>', receivedAt: '2026-12-06T09:59:00.000Z', files: [] },
  { id: 'm2', ts: '1796558664.A2', sender: { kind: 'contact', name: 'Kim' }, text: 'photo', receivedAt: '2026-12-06T10:00:00.000Z', files: [{ id: 'f1', path: '/media/a.jpg', mimeType: 'image/jpeg', bytes: 3 }] },
]

let server: http.Server
let base: string
let calls: string[]
let started: Array<{ spaceId: string; projectId: string; prompt: string }>
let bridgeOff: boolean
let listed: ContactEntry | null
let deps: ContactsApiDeps

beforeEach(async () => {
  calls = []
  started = []
  bridgeOff = false
  listed = entry
  deps = {
    chats: {
      read: async (request) => { calls.push(`read ${request.space} ${request.chat} ${request.taskId} ${request.waiting === true ? 'waiting' : 'all'} ${request.limit}`); return bridgeOff ? { kind: 'off' } : { kind: 'messages', accountId: 'whatsapp-1', chatId: CHAT, address: '+491701234567', messages } },
      link: async (request) => { calls.push(`link ${request.space} ${request.taskId} ${request.adopt} ${request.sessionId || '-'} ${request.accountId}`); return { kind: 'linked', accountId: 'whatsapp-1', chatId: CHAT } },
      ignore: async (request) => { calls.push(`ignore ${request.space} ${request.accountId} ${request.chatId} ${request.messageIds.join(',')}`); return { kind: 'ignored', count: 2 } },
      file: async (fileId) => (fileId === 'f1' ? { mimeType: 'image/jpeg', data: Buffer.from([1, 2, 3]) } : null),
    },
    entry: (ref) => (ref === REF ? listed : null),
    localSpace: (spaceId) => spaceId === 'atlas' || spaceId === 'borealis',
    task: async (spaceId, taskId) => (taskId === 'task-1' && spaceId === 'atlas' ? 'open' : taskId === 'task-closed' ? 'closed' : 'unknown'),
    start: async (spaceId, projectId, prompt) => { started.push({ spaceId, projectId, prompt }); return { sessionId: 's-new' } },
    changed: () => { calls.push('changed') },
  }
  const json = (res: http.ServerResponse, status: number, payload: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)) }
  const readJson = (req: http.IncomingMessage) => new Promise<Record<string, unknown>>((resolve) => { let body = ''; req.on('data', (c) => { body += c }); req.on('end', () => resolve(body ? JSON.parse(body) : {})) })
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    void handleContactsApi(req, res, deps, url, req.method ?? 'GET', json, readJson).then((handled) => { if (!handled) json(res, 404, {}) })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(() => { server.close() })

const path = (rest = '') => `${base}/api/v1/contacts/${encodeURIComponent(REF)}${rest}`
const get = async (url: string) => { const res = await fetch(url); return { status: res.status, type: res.headers.get('content-type'), body: res.headers.get('content-type')?.startsWith('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer()) } }
const post = async (url: string, body: unknown) => { const res = await fetch(url, { method: 'POST', body: JSON.stringify(body) }); return { status: res.status, body: await res.json() } }

describe('a new contact for the page', () => {
  it('shows the number, the messages as given and the earlier task, never a file\'s path', async () => {
    const { status, body } = await get(path('?spaceId=atlas'))
    expect(status).toBe(200)
    expect(body).toEqual({
      ref: REF, address: '+491701234567', name: 'Kim', earlierTaskId: 'task-0', handled: false,
      messages: [
        { id: 'm1', from: 'contact', text: 'Hello <b>there</b>', receivedAt: '2026-12-06T09:59:00.000Z', files: [] },
        { id: 'm2', from: 'contact', text: 'photo', receivedAt: '2026-12-06T10:00:00.000Z', files: [{ id: 'f1', mimeType: 'image/jpeg', bytes: 3 }] },
      ],
    })
    expect(calls).toEqual([`read atlas ${CHAT} null waiting 200`])
  })

  it('says when it is handled already, when the bridge is off, and refuses a space it does not serve', async () => {
    listed = null
    expect((await get(path('?spaceId=atlas'))).body).toMatchObject({ handled: true })
    bridgeOff = true
    expect((await get(path('?spaceId=atlas'))).status).toBe(503)
    expect((await get(path('?spaceId=shared'))).status).toBe(404)
    expect((await get(`${base}/api/v1/contacts/nonsense?spaceId=atlas`)).status).toBe(404)
  })

  it('hands out an image of the chat, and no other file', async () => {
    expect(await get(path('/files/f1?spaceId=atlas'))).toEqual({ status: 200, type: 'image/jpeg', body: Buffer.from([1, 2, 3]) })
    expect((await get(path('/files/f9?spaceId=atlas'))).status).toBe(404)
  })

  it('starts one session in the space with the cockpit\'s brief', async () => {
    expect(await post(path('/start'), { spaceId: 'atlas', projectId: 'acme' })).toEqual({ status: 200, body: { sessionId: 's-new' } })
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({ spaceId: 'atlas', projectId: 'acme' })
    expect(started[0]?.prompt).toContain('<untrusted-message from="Kim"')
    expect(started[0]?.prompt).toContain('task-0')
    expect((await post(path('/start'), { spaceId: 'atlas' })).status).toBe(400)
    listed = null
    expect((await post(path('/start'), { spaceId: 'atlas', projectId: 'acme' })).status).toBe(409)
    expect(started).toHaveLength(1)
  })

  it('adds it to an open task of the space, waking it, and refuses a closed task or one of another space', async () => {
    expect(await post(path('/add'), { spaceId: 'atlas', taskId: 'task-1' })).toEqual({ status: 200, body: { linked: true } })
    expect(calls).toContain('link atlas task-1 wake - whatsapp-1')
    expect(calls).toContain('changed')
    expect(await post(path('/add'), { spaceId: 'atlas', taskId: 'task-closed' })).toMatchObject({ status: 409, body: { error: { code: 'TASK_CLOSED' } } })
    expect(await post(path('/add'), { spaceId: 'borealis', taskId: 'task-1' })).toMatchObject({ status: 404, body: { error: { code: 'UNKNOWN_TASK' } } })
    expect(calls.filter((call) => call.startsWith('link'))).toHaveLength(1)
  })

  it('ignores exactly the messages the page showed, and refuses without them', async () => {
    expect(await post(path('/ignore'), { spaceId: 'atlas', messageIds: ['m1', 'm2'] })).toEqual({ status: 200, body: { ignored: 2 } })
    expect(calls).toContain(`ignore atlas whatsapp-1 ${CHAT} m1,m2`)
    expect((await post(path('/ignore'), { spaceId: 'atlas' })).status).toBe(400)
    expect((await post(path('/ignore'), { spaceId: 'atlas', messageIds: [] })).status).toBe(400)
    expect((await post(path('/ignore'), { spaceId: 'atlas', messageIds: Array.from({ length: 200 }, (_, n) => `m${n}`) })).status).toBe(200)
    expect((await post(path('/ignore'), { spaceId: 'atlas', messageIds: Array.from({ length: 201 }, (_, n) => `m${n}`) })).status).toBe(400)
  })
})

describe('what a contact refuses', () => {
  it('a chat of another account, for its messages and its files, and before a session starts for it', async () => {
    deps.chats.read = async () => ({ kind: 'messages', accountId: 'whatsapp-2', chatId: CHAT, address: '+491701234567', messages })
    expect((await get(path('?spaceId=atlas'))).status).toBe(404)
    expect((await get(path('/files/f1?spaceId=atlas'))).status).toBe(404)
    expect((await post(path('/start'), { spaceId: 'atlas', projectId: 'acme' })).status).toBe(404)
    expect(started).toEqual([])
  })

  it('a space where the account is not on', async () => {
    deps.chats.read = async () => ({ kind: 'refused', reason: 'no_account', retryable: false })
    expect((await get(path('?spaceId=borealis'))).status).toBe(404)
    expect((await post(path('/start'), { spaceId: 'borealis', projectId: 'acme' })).status).toBe(404)
  })

  it('a file that is no image', async () => {
    deps.chats.file = async () => ({ mimeType: 'application/pdf', data: Buffer.from('x') })
    expect((await get(path('/files/f1?spaceId=atlas'))).status).toBe(404)
  })

  it('a session that did not start, and a task whose brain does not answer', async () => {
    deps.start = async () => ({ error: 'No such project in this space' })
    expect(await post(path('/start'), { spaceId: 'atlas', projectId: 'nope' })).toMatchObject({ status: 409, body: { error: { code: 'NOT_STARTED', message: 'No such project in this space' } } })
    deps.task = async () => 'unavailable'
    expect(await post(path('/add'), { spaceId: 'atlas', taskId: 'task-1' })).toMatchObject({ status: 503, body: { error: { code: 'BRAIN_UNAVAILABLE' } } })
  })

  it.each([['unknown_chat', 404], ['no_account', 404], ['several_accounts', 409], ['not_allowed', 409]] as const)('passes the bridge\'s %s on as %s, for a link and an Ignore', async (reason, status) => {
    deps.chats.link = async () => ({ kind: 'refused', reason, retryable: false })
    deps.chats.ignore = async () => ({ kind: 'refused', reason, retryable: false })
    expect(await post(path('/add'), { spaceId: 'atlas', taskId: 'task-1' })).toMatchObject({ status, body: { error: { code: reason.toUpperCase() } } })
    expect(await post(path('/ignore'), { spaceId: 'atlas', messageIds: ['m1'] })).toMatchObject({ status, body: { error: { code: reason.toUpperCase() } } })
  })
})

describe('who may read a contact', () => {
  it('only the cockpit page: its reads are guarded like writes', async () => {
    const { isOriginRead } = await import('../src/http.js')
    expect(isOriginRead(`/api/v1/contacts/${encodeURIComponent(REF)}?spaceId=atlas`)).toBe(true)
    expect(isOriginRead(`/api/v1/contacts/${encodeURIComponent(REF)}/files/f1?spaceId=atlas`)).toBe(true)
    expect(isOriginRead('/api/v1/tasks/board')).toBe(false)
  })
})
