import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the module.
const home = mkdtempSync(join(tmpdir(), 'cockpit-account-gate-test-'))
process.env.EML_COCKPIT_HOME = home

import { OFFLINE_GRACE_MS, accountRequired, lockedAfter } from '../src/domain/account-gate.js'

const T0 = Date.parse('2026-12-04T00:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000

// An installed cockpit runs only with an EML account login: the rule, then the
// host's gate against a fake account service and a fake clock.
describe('the lock rule', () => {
  it('locks without a login, and when the service refuses it', () => {
    expect(lockedAfter({ signedIn: false, check: 'valid', verifiedAt: T0, now: T0 })).toBe(true)
    expect(lockedAfter({ signedIn: true, check: 'refused', verifiedAt: T0, now: T0 })).toBe(true)
  })

  it('opens when the service confirms the login', () => {
    expect(lockedAfter({ signedIn: true, check: 'valid', verifiedAt: null, now: T0 })).toBe(false)
  })

  it('keeps an unreachable service from locking for 30 days after the last confirmation', () => {
    expect(OFFLINE_GRACE_MS).toBe(30 * DAY)
    expect(lockedAfter({ signedIn: true, check: 'unreachable', verifiedAt: T0, now: T0 + 30 * DAY })).toBe(false)
    expect(lockedAfter({ signedIn: true, check: 'unreachable', verifiedAt: T0, now: T0 + 30 * DAY + 1 })).toBe(true)
    expect(lockedAfter({ signedIn: true, check: 'unreachable', verifiedAt: null, now: T0 })).toBe(true)
  })

  it('refuses every API route but the account routes and the version while locked', () => {
    for (const url of ['/api/sessions', '/api/brain/x', '/api/app-update', '/api/accounts', '/api/hook', '/api/aboutx']) expect(accountRequired(url), url).toBe(true)
    for (const url of ['/api/account', '/api/account/signin', '/api/account/code', '/api/account?x=1', '/', '/assets/app.js', '/health']) expect(accountRequired(url), url).toBe(false)
    // the page of the version before an update polls /api/about for the new version
    for (const url of ['/api/about', '/api/about?x=1']) expect(accountRequired(url), url).toBe(false)
  })
})

describe('the host gate', () => {
  let gate: typeof import('../src/account-gate.js')
  const file = join(home, 'account')
  let clock = T0
  let answer: number | 'down' = 200
  const signIn = (extra: Record<string, unknown> = {}) =>
    writeFileSync(file, JSON.stringify({ url: 'http://account.test', email: 'a@example.com', session: 'emla_test', ...extra }), { mode: 0o600 })

  beforeAll(async () => { gate = await import('../src/account-gate.js') })
  beforeEach(() => {
    clock = T0
    answer = 200
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (answer === 'down') throw new TypeError('fetch failed')
      expect(url).toBe('http://account.test/v1/session')
      return new Response(JSON.stringify(answer === 200 ? { account: 'a', email: 'a@example.com' } : { error: 'x' }), { status: answer })
    }))
  })
  afterEach(() => { vi.unstubAllGlobals(); rmSync(file, { force: true }) })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  const create = (managed = true) => gate.createAccountGate({ managed, now: () => clock })

  it('is locked without a login, and opens once the service confirms one, noting when', async () => {
    const g = create()
    expect(await g.check()).toBe(true)
    signIn()
    expect(await g.check()).toBe(false)
    expect(g.locked()).toBe(false)
    expect(JSON.parse(readFileSync(file, 'utf8')).verifiedAt).toBe(new Date(T0).toISOString())
  })

  it('locks when the service refuses the login, and drops it', async () => {
    signIn({ verifiedAt: new Date(T0).toISOString() })
    answer = 401
    expect(await create().check()).toBe(true)
    expect(existsSync(file)).toBe(false)
  })

  it('stays open while the service is down, for 30 days after the last confirmation', async () => {
    signIn({ verifiedAt: new Date(T0).toISOString() })
    answer = 'down'
    const g = create()
    clock = T0 + 29 * DAY
    expect(await g.check()).toBe(false)
    clock = T0 + 31 * DAY
    expect(await g.check()).toBe(true)
  })

  it('counts another answer than 200 or 401 as unreachable', async () => {
    signIn({ verifiedAt: new Date(T0).toISOString() })
    answer = 404
    expect(await create().check()).toBe(false)
  })

  it('starts from the file without a call: locked without a recent confirmation', () => {
    expect(create().locked()).toBe(true)
    signIn({ verifiedAt: new Date(T0 - DAY).toISOString() })
    expect(create().locked()).toBe(false)
  })

  it('opens at a sign-in and locks at a sign-out without asking the service', () => {
    const g = create()
    g.signedIn()
    expect(g.locked()).toBe(false)
    g.signedOut()
    expect(g.locked()).toBe(true)
  })

  it('never locks a cockpit run from source', async () => {
    const g = create(false)
    expect(g.locked()).toBe(false)
    expect(await g.check()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })
})
