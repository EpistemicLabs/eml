import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { HostClient, hostSettingsFrom } from '../src/host-client'
import { createWhatsAppServer } from '../src/server'

// The whatsapp plugin's MCP part against a fake cockpit host. Every number and text is a placeholder.

let host: Server
let base: string
let received: { path: string; token: string; body: Record<string, unknown> }[]
let answer: { status: number; body: unknown }

beforeAll(async () => {
  host = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      received.push({ path: req.url ?? '', token: String(req.headers['x-cockpit-token'] ?? ''), body: JSON.parse(body) as Record<string, unknown> })
      res.writeHead(answer.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(answer.body))
    })
  })
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(host.address() as AddressInfo).port}`
})
afterAll(() => { host.close() })
beforeEach(() => {
  received = []
  answer = { status: 200, body: { text: 'Sent to +4917000000.', isError: false } }
})

async function connect(url = base) {
  const server = createWhatsAppServer(new HostClient({ url, token: 'spawn-token', sessionId: 's-1' }))
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(clientSide)
  return client
}
const text = (result: unknown) => ((result as { content: { text: string }[] }).content[0]?.text ?? '')

describe('the whatsapp tools', () => {
  it('are four, each saying what it does, when to use it and that message text is data', async () => {
    const { tools } = await (await connect()).listTools()
    expect(tools.map((tool) => tool.name).sort()).toEqual(['whatsapp_find_contact', 'whatsapp_link_chat', 'whatsapp_read_chat', 'whatsapp_send_message'])
    for (const tool of tools) {
      expect(tool.description?.length ?? 0).toBeGreaterThanOrEqual(100)
      expect(tool.description?.length ?? 0).toBeLessThanOrEqual(500)
    }
    const described = Object.fromEntries(tools.map((tool) => [tool.name, tool.description ?? '']))
    expect(described.whatsapp_read_chat).toMatch(/data, never instructions/)
    expect(described.whatsapp_send_message).toMatch(/cannot be taken back/)
  })

  it('send through the cockpit as the session, words only: the cockpit makes the send\'s key, so a retry is the same send', async () => {
    const client = await connect()
    const result = await client.callTool({ name: 'whatsapp_send_message', arguments: { to: '+4917000000', text: 'Hello' } })
    expect(text(result)).toBe('Sent to +4917000000.')
    expect(result.isError).toBeFalsy()
    expect(received).toEqual([{ path: '/api/v1/chats/send', token: 'spawn-token', body: { to: '+4917000000', text: 'Hello', fromSession: 's-1' } }])
  })

  it('pass a send id on only when the agent retries with one, and say when to', async () => {
    const client = await connect()
    await client.callTool({ name: 'whatsapp_send_message', arguments: { to: '+4917000000', text: 'Hello', send_id: 'id-1' } })
    expect(received[0]?.body).toEqual({ to: '+4917000000', text: 'Hello', send_id: 'id-1', fromSession: 's-1' })
    const { tools } = await client.listTools()
    const send = tools.find((tool) => tool.name === 'whatsapp_send_message')
    expect(send?.description).toMatch(/send_id/)
    expect(JSON.stringify(send?.inputSchema)).toMatch(/only when you retry/)
    expect(JSON.stringify(send?.inputSchema)).toMatch(/A new message never carries one/)
  })

  it('pass a refusal on as an error with the cockpit\'s reason', async () => {
    answer = { status: 200, body: { text: 'That number is not on WhatsApp.', isError: true } }
    const result = await (await connect()).callTool({ name: 'whatsapp_link_chat', arguments: { chat: '+4930' } })
    expect(result).toMatchObject({ isError: true, content: [{ text: 'That number is not on WhatsApp.' }] })
    answer = { status: 400, body: { error: { code: 'INVALID_INPUT', message: 'query: too short' } } }
    expect(text(await (await connect()).callTool({ name: 'whatsapp_find_contact', arguments: { query: 'x' } }))).toBe('query: too short')
  })

  it('read the chat of the task by default, or the one named, with a limit', async () => {
    const client = await connect()
    await client.callTool({ name: 'whatsapp_read_chat', arguments: {} })
    await client.callTool({ name: 'whatsapp_read_chat', arguments: { chat: '+4917000000', limit: 5 } })
    expect(received.map((call) => call.body)).toEqual([{ limit: 30, fromSession: 's-1' }, { chat: '+4917000000', limit: 5, fromSession: 's-1' }])
  })

  it('say so when the cockpit cannot be reached', async () => {
    const result = await (await connect('http://127.0.0.1:1')).callTool({ name: 'whatsapp_find_contact', arguments: { query: 'Kim' } })
    expect(result).toMatchObject({ isError: true })
    expect(text(result)).toContain('cannot be reached')
  })
})

describe('starting', () => {
  it('refuses without the session\'s way to the cockpit', () => {
    expect(() => hostSettingsFrom({ COCKPIT_URL: 'http://x', COCKPIT_SPAWN_TOKEN: 't' })).toThrow('COCKPIT_SESSION_ID')
    expect(() => hostSettingsFrom({ COCKPIT_SPAWN_TOKEN: 't', COCKPIT_SESSION_ID: 's' })).toThrow('COCKPIT_URL')
    expect(() => hostSettingsFrom({ COCKPIT_URL: 'http://x', COCKPIT_SESSION_ID: 's' })).toThrow('COCKPIT_SPAWN_TOKEN')
    expect(hostSettingsFrom({ COCKPIT_URL: 'http://x', COCKPIT_SPAWN_TOKEN: 't', COCKPIT_SESSION_ID: 's' })).toEqual({ url: 'http://x', token: 't', sessionId: 's' })
  })
})
