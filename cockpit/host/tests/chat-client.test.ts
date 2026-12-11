import { describe, it, expect } from 'vitest'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { ChatClient } from '../src/infrastructure/channel-bridge/chat-client.js'

// The cockpit's calls to the bridge's chat routes (infrastructure/channel-bridge/chat-client.ts), against a local
// fake of the bridge. Every number and text is a placeholder.

async function world(answer: (path: string) => { status: number; body: unknown; type?: string }) {
  const seen: { path: string; auth: string; body: unknown }[] = []
  const server = http.createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += String(chunk)
    seen.push({ path: `${req.method} ${req.url}`, auth: req.headers.authorization ?? '', body: text ? JSON.parse(text) : undefined })
    const { status, body, type } = answer(req.url ?? '')
    res.writeHead(status, { 'content-type': type ?? 'application/json' })
    res.end(body instanceof Buffer ? body : JSON.stringify(body))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const client = new ChatClient({ url: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`, cockpitToken: () => 'secret' })
  return { seen, client, stop: () => new Promise((resolve) => server.close(resolve)) }
}

const entry = { accountId: 'wa-1', channel: 'whatsapp', chatId: '491@s.whatsapp.net', address: '+491', name: 'Kim', count: 1, firstAt: 'a', lastAt: 'b', lastTs: '1.A', spaces: ['atlas'], earlierTaskId: null }

describe('ChatClient', () => {
  it('lists the chats no task holds without the name the sender gave, with the cockpit token', async () => {
    const { client, seen, stop } = await world(() => ({ status: 200, body: { kind: 'unlinked_chats', chats: [entry] } }))
    expect(await client.unlinked()).toEqual([{ accountId: 'wa-1', chatId: '491@s.whatsapp.net', address: '+491', count: 1, lastAt: 'b', spaces: ['atlas'], earlierTaskId: null }])
    expect(seen[0]).toMatchObject({ path: 'GET /v1/chats/unlinked', auth: 'Bearer secret' })
    await stop()
  })

  it.each([['refused', 403], ['failed', 422], ['unavailable', 503]] as const)('passes a %s answer on with its reason', async (kind, status) => {
    const { client, stop } = await world(() => ({ status, body: { kind, reason: 'not_on_channel', retryable: kind === 'unavailable' } }))
    expect(await client.send({ space: 'atlas', taskId: null, sessionId: 's', to: '+491', text: 'x', idempotencyKey: 'k' })).toEqual({ kind, reason: 'not_on_channel', retryable: kind === 'unavailable' })
    await stop()
  })

  it.each([{}, { kind: 'sent' }, [], null])('counts an answer that fits no shape (%j) as a bridge that is off', async (body) => {
    const { client, stop } = await world(() => ({ status: 200, body }))
    expect(await client.send({ space: 'atlas', taskId: null, sessionId: 's', to: '+491', text: 'x', idempotencyKey: 'k' })).toEqual({ kind: 'off' })
    expect(await client.unlinked()).toBeNull()
    await stop()
  })

  it('is off without an address or a token, asking nothing', async () => {
    const off = new ChatClient({ url: () => null, cockpitToken: () => 'secret' })
    expect(await off.read({ space: 'atlas', taskId: null, chat: null, limit: 30 })).toEqual({ kind: 'off' })
    expect(await new ChatClient({ url: () => 'http://127.0.0.1:1', cockpitToken: () => null }).accounts()).toBeNull()
    expect(await off.file('f-1')).toBeNull()
  })

  it('sends the phone number only for a pairing code', async () => {
    const { client, seen, stop } = await world(() => ({ status: 200, body: { kind: 'link', status: { state: 'linking' } } }))
    await client.startLink('wa-1', 'qr', '+491')
    await client.startLink('wa-1', 'code', '+491')
    await client.startLink('wa-1', 'qr')
    expect(seen.map((one) => one.body)).toEqual([{ method: 'qr' }, { method: 'code', phoneNumber: '+491' }, { method: 'qr' }])
    await stop()
  })

  it('hands out a file\'s bytes and type, and nothing for one the bridge does not have', async () => {
    const { client, stop } = await world((path) => (path.endsWith('/f-1') ? { status: 200, body: Buffer.from([1, 2, 3]), type: 'image/png' } : { status: 404, body: { kind: 'refused', reason: 'unknown_file' } }))
    expect(await client.file('f-1')).toEqual({ mimeType: 'image/png', data: Buffer.from([1, 2, 3]) })
    expect(await client.file('f-2')).toBeNull()
    await stop()
  })
})
