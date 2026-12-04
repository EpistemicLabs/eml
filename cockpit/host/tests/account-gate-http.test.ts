import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'

// paths.ts reads the home at import time — set it before loading the module.
const home = mkdtempSync(join(tmpdir(), 'cockpit-account-gate-http-test-'))
process.env.EML_COCKPIT_HOME = home

// A cockpit locked without an EML account login answers /health and refuses
// every other API route, the channel bridge's /v1 routes and the session
// sockets. That the account routes pass is domain/account-gate.ts
// accountRequired (account-gate.test.ts); what they answer, account.test.ts.
const ORIGIN = 'http://cockpit.test'
let host: http.Server
let base: string
const gate = { locked: () => true, check: async () => true, signedIn: () => {}, signedOut: () => {} }

beforeAll(async () => {
  const { createHostServer } = await import('../src/http.js')
  const deps = { accountGate: gate, spaces: { fromHeader: () => null }, jobContract: {} }
  host = createHostServer(deps as never, [ORIGIN])
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(host.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise((r) => host.close(r))
  rmSync(home, { recursive: true, force: true })
})

const get = (path: string) => fetch(base + path, { headers: { Origin: ORIGIN } })

describe('a locked cockpit', () => {
  it('refuses the other API routes and the /v1 routes with ACCOUNT_REQUIRED', async () => {
    for (const path of ['/api/sessions', '/api/brain/engrams', '/api/app-update', '/v1/jobs']) {
      const res = await get(path)
      expect(res.status, path).toBe(401)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('ACCOUNT_REQUIRED')
    }
  })

  it('answers /health', async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200)
  })

  it('refuses a session socket', async () => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/chat?nonce=x`, { headers: { Origin: ORIGIN } })
    const outcome = await new Promise<string>((resolve) => {
      ws.on('open', () => resolve('open'))
      ws.on('error', () => resolve('refused'))
    })
    expect(outcome).toBe('refused')
  })
})
