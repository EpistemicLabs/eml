import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home and the account URL at import time — set them before loading the module.
const home = mkdtempSync(join(tmpdir(), 'cockpit-referral-http-test-'))
process.env.EML_COCKPIT_HOME = home
process.env.EML_ACCOUNT_URL = 'http://127.0.0.1:9'

// The referral lists the emails of the people who joined through the user's link: unlike every other read, it
// needs the cockpit page (http.ts isOriginRead, fromPage). Signed out, a request the gate lets through gets the
// account's own 401; one it refuses gets 403 before the account is asked.
const ORIGIN = 'http://cockpit.test'
let host: http.Server
let base: string
const gate = { locked: () => false, check: async () => false, signedIn: () => {}, signedOut: () => {} }

beforeAll(async () => {
  const { createHostServer } = await import('../src/http.js')
  // Only what the routes before the account's read.
  const deps = { accountGate: gate, spaces: { fromHeader: () => null }, bridge: { ledger: {} } }
  host = createHostServer(deps as never, [ORIGIN])
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(host.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise((r) => host.close(r))
  rmSync(home, { recursive: true, force: true })
})

const codeOf = async (res: Response) => ((await res.json()) as { error?: { code?: string } }).error?.code

describe('GET /api/account/referral', () => {
  it('is refused without the page: no Origin, another Origin, or a fetch from another site', async () => {
    const refused: Array<Record<string, string>> = [{}, { Origin: 'http://evil.test' }, { 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'http://evil.test', 'Sec-Fetch-Site': 'same-origin' }]
    for (const headers of refused) {
      const res = await fetch(`${base}/api/account/referral`, { headers })
      expect([res.status, await codeOf(res)], JSON.stringify(headers)).toEqual([403, 'FORBIDDEN'])
    }
    const query = await fetch(`${base}/api/account/referral?x=1`)
    expect(query.status).toBe(403)
  })

  it('passes with the allowlisted Origin, or as the page\'s own same-origin read, which carries no Origin', async () => {
    const passing: Array<Record<string, string>> = [{ Origin: ORIGIN }, { 'Sec-Fetch-Site': 'same-origin' }]
    for (const headers of passing) {
      const res = await fetch(`${base}/api/account/referral`, { headers })
      expect([res.status, await codeOf(res)], JSON.stringify(headers)).toEqual([401, 'NOT_SIGNED_IN'])
    }
  })

  it('leaves the other reads open, and the writes as they were', async () => {
    const status = await fetch(`${base}/api/account`)
    expect(status.status).toBe(200)
    await status.text()
    // A write needs the Origin itself: Sec-Fetch-Site does not stand in for it.
    for (const path of ['/api/account/referral/send', '/api/account/feedback']) {
      const res = await fetch(base + path, { method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin', 'content-type': 'application/json' }, body: '{}' })
      expect(res.status, path).toBe(403)
      await res.text()
    }
  })
})
