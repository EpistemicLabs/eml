import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleSubscriptionsApi } from '../src/subscriptions-api.js'
import { createSubscriptions, type SubscriptionAgentView } from '../src/application/subscriptions.js'
import { fileSubscriptionStore } from '../src/infrastructure/subscription-store.js'
import type { SetupTokenAttempt } from '../src/infrastructure/providers/claude/setup-token.js'

// Settings › Subscriptions & APIs over HTTP: list, add, remove only when unused, a Claude Code subscription signed in
// once through `claude setup-token`; no answer carries a token or a key.

const TOKEN = `sk-ant-oat01-${'e'.repeat(40)}`
let host: http.Server
let base: string
const agents: SubscriptionAgentView[] = [{ id: 'atlas', name: 'atlas', use: { claude: null, codex: 'own', qwen: null }, start: 'claude' }]
const attempt: SetupTokenAttempt = { id: 'a1', state: 'waiting', url: 'https://claude.ai/oauth/authorize?x', userCode: null, takesCode: true, error: null, subscriptionId: null }
const codes: string[] = []

beforeAll(async () => {
  const store = fileSubscriptionStore(join(mkdtempSync(join(tmpdir(), 'cockpit-subs-api-')), 'subscriptions.json'))
  const subscriptions = createSubscriptions({ store, agents: { list: async () => agents, accounts: async () => ({}) }, profile: async () => null })
  const setupToken = {
    start: async () => ({ ...attempt }),
    read: (id: string) => (id === 'a1' ? { ...attempt } : null),
    submitCode: async (id: string, code: string) => { codes.push(code); return { ...attempt, state: 'done' as const, subscriptionId: 'sub-made00' } },
    cancel: async (id: string) => (id === 'a1' ? { ...attempt, state: 'cancelled' as const } : null),
  }
  host = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const json = (r: http.ServerResponse, status: number, payload: unknown) => { r.writeHead(status, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(payload)) }
    const readJson = async (r: http.IncomingMessage) => {
      let raw = ''
      for await (const c of r) raw += c
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    }
    void handleSubscriptionsApi(req, res, { subscriptions, setupToken }, url.pathname, req.method ?? 'GET', json, readJson).then((handled) => {
      if (!handled) { res.writeHead(404); res.end() }
    })
  })
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', () => resolve()))
  base = `http://127.0.0.1:${(host.address() as AddressInfo).port}`
})

afterAll(() => { host.close() })

const send = (method: string, path: string, body?: unknown) => fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

describe('the subscriptions API', () => {
  it('adds a Claude Code subscription and an API, lists them without a token or key, and refuses Codex', async () => {
    const claude = await send('POST', '/api/subscriptions', { cli: 'claude', token: TOKEN })
    expect(claude.status).toBe(201)
    const qwen = await send('POST', '/api/subscriptions', { cli: 'qwen', baseUrl: 'https://h.example/v1', model: 'qwen3', apiKey: 'sk-secret-q' })
    expect(qwen.status).toBe(201)
    const listed = await (await send('GET', '/api/subscriptions')).text()
    expect(listed).not.toContain(TOKEN)
    expect(listed).not.toContain('sk-secret-q')
    expect(JSON.parse(listed).subscriptions.map((s: { cli: string; kind: string }) => `${s.cli}:${s.kind}`)).toEqual(['claude:token', 'qwen:api'])
    expect((await send('POST', '/api/subscriptions', { cli: 'codex', token: 'at-x' })).status).toBe(400)
    expect((await send('POST', '/api/subscriptions', { cli: 'claude', token: 'nope' })).status).toBe(400)
  })

  it('removes one only when no agent runs on it', async () => {
    const made = (await (await send('POST', '/api/subscriptions', { cli: 'claude', token: TOKEN })).json()) as { subscription: { id: string } }
    agents[0].use = { claude: made.subscription.id, codex: 'own', qwen: null }
    expect((await send('DELETE', `/api/subscriptions/${made.subscription.id}`)).status).toBe(409)
    agents[0].use = { claude: null, codex: 'own', qwen: null }
    expect((await send('DELETE', `/api/subscriptions/${made.subscription.id}`)).status).toBe(204)
    expect((await send('DELETE', `/api/subscriptions/${made.subscription.id}`)).status).toBe(404)
  })

  it('drives the sign-in: start, read, the pasted code, cancel', async () => {
    expect(await (await send('POST', '/api/subscriptions/claude/sign-in')).json()).toMatchObject({ id: 'a1', state: 'waiting', takesCode: true })
    expect((await send('GET', '/api/subscriptions/claude/sign-in/a1')).status).toBe(200)
    expect((await send('GET', '/api/subscriptions/claude/sign-in/zz')).status).toBe(404)
    expect(await (await send('POST', '/api/subscriptions/claude/sign-in/a1/code', { code: 'abc' })).json()).toMatchObject({ state: 'done', subscriptionId: 'sub-made00' })
    expect(codes).toEqual(['abc'])
    expect(await (await send('DELETE', '/api/subscriptions/claude/sign-in/a1')).json()).toMatchObject({ state: 'cancelled' })
  })
})
