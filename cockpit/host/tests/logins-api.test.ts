import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionLogin } from '../src/domain/login.js'
import type { LoginTarget } from '../src/domain/agent-provider.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-logins-api-test-'))
process.env.EML_COCKPIT_HOME = home

const ORIGIN = 'http://cockpit.test'
const homeLogin: SessionLogin = { id: 'home', label: 'My login', configDirs: { claude: '/h/claude', codex: '/h/codex', qwen: '/h/qwen' } }

const fakeSpace = (id: string, opts: { main?: boolean; runtime?: unknown } = {}) => ({
  id, name: id, main: opts.main ?? false, agent: null, upgrade: null, shared: false, color: 'slate', token: `token-${id}`,
  ledgerKey: opts.main ? null : id, url: 'http://127.0.0.1:1', runtime: opts.runtime ?? null, login: homeLogin, loginProblem: null,
  files: { mcpConfig: '/m.json', settings: '/s.json', emlConfig: '/e' },
})

describe('the logins API', () => {
  let server: Server
  let base: string
  const signedIn = new Set<string>(['claude:home', 'codex:work'])
  const settingsWritten: Array<[string, string | undefined]> = []
  const signInTargets: LoginTarget[] = []

  const provider = (id: 'claude' | 'codex') => ({
    id,
    label: id === 'claude' ? 'Claude Code' : 'Codex',
    capabilities: { chat: { supported: true }, messaging: { supported: true } },
    runtime: { version: () => '1.0.0', problem: () => null, problemHint: '', state: () => ({}) },
    auth: {
      signedIn: async (login?: SessionLogin) => signedIn.has(`${id}:${login?.id}`),
      account: async (login: SessionLogin) => (signedIn.has(`${id}:${login.id}`) ? { email: null, plan: 'pro' } : null),
      invalidate: () => {},
    },
    settings: {
      read: (login?: SessionLogin) => ({ login: login?.id ?? 'none' }),
      write: (_patch: unknown, login?: SessionLogin) => { settingsWritten.push([id, login?.id]); return null },
    },
    signIn: {
      start: async (target: LoginTarget) => { signInTargets.push(target); return { id: 'attempt-1', state: 'waiting' } },
      read: (attemptId: string) => (attemptId === 'attempt-1' ? { id: 'attempt-1', state: 'waiting' } : null),
    },
    prepareLogin: () => {},
  })

  beforeAll(async () => {
    const config = await import('../src/config.js')
    const { BrainSpaces, brainSpaceLogins } = await import('../src/brain-space.js')
    const { createHostServer } = await import('../src/http.js')
    const { SessionLedger } = await import('../src/session-ledger.js')
    const { TurnTracker } = await import('../src/turn-state.js')
    const { createLogins } = await import('../src/application/logins.js')
    await config.writeCockpitConfig({ token: 'token-main', spaces: [{ token: 'token-shop' }, { token: 'token-agent' }] })
    const spaces = new BrainSpaces(fakeSpace('main', { main: true }) as never)
    spaces.add(fakeSpace('shop') as never)
    spaces.add(fakeSpace('agent', { runtime: { configDirs: { claude: '/agent' }, problem: () => null } }) as never)
    const providers = [provider('claude'), provider('codex')]
    const registry = { all: () => providers, get: (id: string) => providers.find((p) => p.id === id), default: () => providers[0], forSession: () => providers[0] }
    const logins = createLogins({ repository: (await import('../src/login-book.js')).configLoginRepository, folders: (await import('../src/infrastructure/login-folders.js')).diskLoginFolders, spaces: brainSpaceLogins(() => spaces), providers: () => providers as never })
    const deps = {
      spaces,
      logins,
      turns: new TurnTracker(),
      providers: registry,
      bridge: { ledger: new SessionLedger(), sessionState: () => 'ended', processes: () => [] },
      chat: { isRunning: () => false, processes: () => [] },
      spawns: { on: () => {}, off: () => {}, list: () => [] },
      spawnToken: 'spawn-token',
      hookToken: 'hook-token',
      turnHookConfig: '',
    }
    server = createHostServer(deps as never, [ORIGIN])
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve))
    rmSync(home, { recursive: true, force: true })
  })

  const call = async (method: string, route: string, body?: unknown, space?: string) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...(space ? { 'x-cockpit-space': space } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) as Record<string, any> : null }
  }

  it('lists the home login alone at first, with its sign-ins per agent CLI and the spaces on it', async () => {
    const { status, body } = await call('GET', '/api/logins')
    expect(status).toBe(200)
    expect(body).toEqual({
      defaultId: 'home',
      logins: [{
        id: 'home', label: 'My login', home: true, default: true, spaces: ['main', 'shop'],
        providers: { claude: { signedIn: true, account: { email: null, plan: 'pro' } }, codex: { signedIn: false, account: null } },
      }],
    })
  })

  it('adds a login with its folders (201) and refuses a name it cannot take (400)', async () => {
    const made = await call('POST', '/api/logins', { label: 'Work' })
    expect(made.status).toBe(201)
    expect(made.body?.login).toMatchObject({ id: 'work', label: 'Work', home: false, default: false, spaces: [] })
    expect(existsSync(join(home, 'logins', 'work', 'claude-config'))).toBe(true)
    expect((await call('POST', '/api/logins', { label: 'work' })).body?.error.code).toBe('INVALID_LABEL')
    expect((await call('POST', '/api/logins', {})).status).toBe(400)
    expect((await call('POST', '/api/logins', { label: 'Spare' })).status).toBe(201)
  })

  it('renames a login and makes it the default', async () => {
    expect((await call('PATCH', '/api/logins/spare', { label: 'Private' })).body?.login.label).toBe('Private')
    expect((await call('PATCH', '/api/logins/spare', {})).status).toBe(400)
    expect((await call('PATCH', '/api/logins/gone', { default: true })).status).toBe(400)
  })

  it("gives a space a login; not one that isn't there (400), not a space whose agent keeps its own (409)", async () => {
    const assigned = await call('PATCH', '/api/spaces/shop', { login: 'work' })
    expect(assigned.status).toBe(200)
    expect(assigned.body?.space.login).toEqual({ id: 'work', label: 'Work' })
    expect((await call('PATCH', '/api/spaces/shop', { login: 'gone' })).body?.error.code).toBe('NO_SUCH_LOGIN')
    const own = await call('PATCH', '/api/spaces/agent', { login: 'work' })
    expect([own.status, own.body?.error.code]).toEqual([409, 'OWN_RUNTIME'])
    const listed = (await call('GET', '/api/spaces')).body?.spaces as Array<{ id: string; login: unknown }>
    expect(listed.map((s) => [s.id, s.login])).toEqual([['main', { id: 'home', label: 'My login' }], ['shop', { id: 'work', label: 'Work' }], ['agent', null]])
  })

  it('refuses to remove the home login, the default and a login in use (409), and removes one no space uses (204)', async () => {
    expect((await call('DELETE', '/api/logins/home')).body).toEqual({ error: { code: 'HOME_LOGIN', message: "The home login can't be removed." } })
    expect((await call('DELETE', '/api/logins/work')).body?.error.code).toBe('LOGIN_IN_USE')
    await call('PATCH', '/api/logins/spare', { default: true })
    const isDefault = await call('DELETE', '/api/logins/spare')
    expect([isDefault.status, isDefault.body?.error.code]).toEqual([409, 'LOGIN_IS_DEFAULT'])
    await call('PATCH', '/api/logins/home', { default: true })
    const removed = await call('DELETE', '/api/logins/spare')
    expect(removed.status).toBe(204)
    expect(existsSync(join(home, 'logins', 'spare'))).toBe(false)
    expect((await call('GET', '/api/logins')).body?.logins.map((l: { id: string }) => l.id)).toEqual(['home', 'work'])
  })

  it('shows sign-ins and settings in the login ?login= names, else in the login of the space', async () => {
    const views = async (route: string, space?: string) => ((await call('GET', route, undefined, space)).body?.providers as Array<{ id: string; signedIn: boolean; settings: unknown }>)
      .map((p) => [p.id, p.signedIn, p.settings])
    expect(await views('/api/providers')).toEqual([['claude', true, { login: 'home' }], ['codex', false, { login: 'home' }]])
    expect(await views('/api/providers', 'shop')).toEqual([['claude', false, { login: 'work' }], ['codex', true, { login: 'work' }]])
    expect(await views('/api/providers?login=work')).toEqual([['claude', false, { login: 'work' }], ['codex', true, { login: 'work' }]])
    expect((await call('GET', '/api/providers?login=gone')).body?.error.code).toBe('NO_SUCH_LOGIN')
  })

  it('writes settings and starts a sign-in into the login ?login= names; a started sign-in goes by its attempt', async () => {
    await call('PATCH', '/api/providers/codex/settings?login=work', { model: 'x' })
    await call('PATCH', '/api/providers/codex/settings', { model: 'x' })
    expect(settingsWritten).toEqual([['codex', 'work'], ['codex', 'home']])
    expect((await call('POST', '/api/providers/codex/sign-in?login=work')).status).toBe(200)
    expect(signInTargets[0]).toEqual({ login: expect.objectContaining({ id: 'work' }) })
    await call('POST', '/api/providers/codex/sign-in', undefined, 'shop')
    expect(signInTargets[1].login.id).toBe('work')
    expect((await call('POST', '/api/providers/codex/sign-in?login=gone')).status).toBe(400)
    expect((await call('GET', '/api/providers/codex/sign-in/attempt-1?login=gone')).status).toBe(200)
  })

  it('offers a new chat only the agents signed in on the login of the space', async () => {
    const offered = async (space?: string) => ((await call('GET', '/api/providers/models', undefined, space)).body?.providers as Array<{ id: string }>).map((p) => p.id)
    expect(await offered()).toEqual(['claude'])
    expect(await offered('shop')).toEqual(['codex'])
    // An agent's own runtime keeps its sign-ins apart from the logins.
    expect(await offered('agent')).toEqual(['claude', 'codex'])
  })
})
