import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleSubscriptionsApi } from '../src/subscriptions-api.js'
import { createSubscriptions } from '../src/application/subscriptions.js'
import { fileSubscriptionStore } from '../src/infrastructure/subscription-store.js'
import type { SetupTokenAttempt } from '../src/infrastructure/providers/claude/setup-token.js'
import type { SubscriptionUsage } from '../src/application/plan-usage.js'

// Settings › Subscriptions & APIs over HTTP: list, add, remove only when unused, a Claude Code subscription signed in
// once through `claude setup-token`; no answer carries a token or a key.

const TOKEN = `sk-ant-oat01-${'e'.repeat(40)}`
let host: http.Server
let base: string
const attempt: SetupTokenAttempt = { id: 'a1', state: 'waiting', url: 'https://claude.ai/oauth/authorize?x', userCode: null, takesCode: true, error: null, suggestedName: null }
const codes: string[] = []
let held: string | null = null
// The plan usage as the use case would show it, and how often an idle read was asked for.
const USAGE: SubscriptionUsage[] = [{ subscriptionId: 'sub-signin01', state: 'known', asOf: 1, windows: [{ key: 'five_hour', label: '5 hours', usedPercent: 2, resetsAt: null, long: false, level: 'ok' }] }]
let refreshes = 0
const planUsage = { view: () => USAGE, refreshIdle: async () => { refreshes += 1 } }

beforeAll(async () => {
  const store = fileSubscriptionStore(join(mkdtempSync(join(tmpdir(), 'cockpit-subs-api-')), 'subscriptions.json'))
  const subscriptions = createSubscriptions({ store, profile: async () => null })
  const setupToken = {
    start: async () => ({ ...attempt }),
    read: (id: string) => (id === 'a1' ? { ...attempt } : null),
    submitCode: async (id: string, code: string) => { codes.push(code); held = TOKEN; return { ...attempt, state: 'done' as const, suggestedName: 'Claude Max · a@example.com' } },
    heldToken: (id: string) => (id === 'a1' ? held : null),
    dropToken: (id: string) => { if (id === 'a1') held = null },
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
    void handleSubscriptionsApi(req, res, { subscriptions, setupToken, planUsage }, url.pathname, req.method ?? 'GET', json, readJson).then((handled) => {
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
    const claude = await send('POST', '/api/subscriptions', { cli: 'claude', token: TOKEN, name: 'Work Max' })
    expect(claude.status).toBe(201)
    expect(((await claude.json()) as { subscription: { name: string } }).subscription.name).toBe('Work Max')
    const qwen = await send('POST', '/api/subscriptions', { cli: 'qwen', baseUrl: 'https://h.example/v1', model: 'qwen3', apiKey: 'sk-secret-q', name: 'Qwen at h' })
    expect(qwen.status).toBe(201)
    const listed = await (await send('GET', '/api/subscriptions')).text()
    expect(listed).not.toContain(TOKEN)
    expect(listed).not.toContain('sk-secret-q')
    expect(JSON.parse(listed).subscriptions.map((s: { cli: string; kind: string }) => `${s.cli}:${s.kind}`)).toEqual(['claude:token', 'qwen:api'])
    expect((await send('POST', '/api/subscriptions', { cli: 'codex', token: 'at-x' })).status).toBe(400)
    expect((await send('POST', '/api/subscriptions', { cli: 'claude', token: 'nope', name: 'x' })).status).toBe(400)
    // Claude Code does not say whose a token is here: without a name it is refused.
    expect((await send('POST', '/api/subscriptions', { cli: 'claude', token: TOKEN })).status).toBe(400)
  })

  it('renames one, and refuses an empty name', async () => {
    const made = (await (await send('POST', '/api/subscriptions', { cli: 'claude', token: TOKEN, name: 'Old' })).json()) as { subscription: { id: string } }
    const renamed = await send('PATCH', `/api/subscriptions/${made.subscription.id}`, { name: 'New' })
    expect(renamed.status).toBe(200)
    expect(await renamed.json()).toMatchObject({ subscription: { id: made.subscription.id, name: 'New' } })
    expect((await send('PATCH', `/api/subscriptions/${made.subscription.id}`, { name: '' })).status).toBe(400)
    expect((await send('PATCH', '/api/subscriptions/sub-nothere0', { name: 'x' })).status).toBe(404)
    await send('DELETE', `/api/subscriptions/${made.subscription.id}`)
  })

  it('removes one no space runs on: an agent\'s record of 0.27 naming it holds nothing', async () => {
    const made = (await (await send('POST', '/api/subscriptions', { cli: 'claude', token: TOKEN, name: 'Max' })).json()) as { subscription: { id: string } }
    expect((await send('DELETE', `/api/subscriptions/${made.subscription.id}`)).status).toBe(204)
    expect((await send('DELETE', `/api/subscriptions/${made.subscription.id}`)).status).toBe(404)
  })

  it('drives the sign-in: start, read, the pasted code, cancel', async () => {
    expect(await (await send('POST', '/api/subscriptions/claude/sign-in')).json()).toMatchObject({ id: 'a1', state: 'waiting', takesCode: true })
    expect((await send('GET', '/api/subscriptions/claude/sign-in/a1')).status).toBe(200)
    expect((await send('GET', '/api/subscriptions/claude/sign-in/zz')).status).toBe(404)
    expect(await (await send('POST', '/api/subscriptions/claude/sign-in/a1/code', { code: 'abc' })).json()).toMatchObject({ state: 'done', suggestedName: 'Claude Max · a@example.com' })
    expect(codes).toEqual(['abc'])
    // The token waits in the host for its name; a name is asked first, so a refused one keeps the token.
    expect((await send('POST', '/api/subscriptions', { cli: 'claude', attempt: 'a1', name: ' ' })).status).toBe(400)
    const kept = await send('POST', '/api/subscriptions', { cli: 'claude', attempt: 'a1', name: 'Claude Max · a@example.com' })
    expect(kept.status).toBe(201)
    expect(await kept.text()).not.toContain(TOKEN)
    expect((await send('POST', '/api/subscriptions', { cli: 'claude', attempt: 'a1', name: 'Again' })).status).toBe(400)
    expect(await (await send('DELETE', '/api/subscriptions/claude/sign-in/a1')).json()).toMatchObject({ state: 'cancelled' })
  })

  it('answers a code for a sign-in the host does not know (any more) as not found', async () => {
    const before = codes.length
    const gone = await send('POST', '/api/subscriptions/claude/sign-in/zz/code', { code: 'abc' })
    expect(gone.status).toBe(404)
    expect(await gone.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'This sign-in is no longer open.' } })
    expect(codes).toHaveLength(before)
  })
})

describe('the plan usage of the subscriptions', () => {
  it('lists it without reading anything', async () => {
    const before = refreshes
    const res = await send('GET', '/api/subscriptions/usage')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ usage: USAGE })
    expect(refreshes).toBe(before)
  })

  it('reads what is not fresh on a refresh, and answers with it', async () => {
    const before = refreshes
    const res = await send('POST', '/api/subscriptions/usage/refresh')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ usage: USAGE })
    expect(refreshes).toBe(before + 1)
  })

  it('never takes "usage" for a subscription\'s id', async () => {
    const renamed = await send('PATCH', '/api/subscriptions/usage', { name: 'x' })
    expect(renamed.status).toBe(405)
    const removed = await send('DELETE', '/api/subscriptions/usage')
    expect(removed.status).toBe(405)
    expect((await send('GET', '/api/subscriptions/usage/refresh')).status).toBe(405)
  })
})
