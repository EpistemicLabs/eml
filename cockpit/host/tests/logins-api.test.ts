import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionLogin } from '../src/domain/login.js'
import type { LoginTarget } from '../src/domain/agent-provider.js'
import { openAccountGate } from './helpers/account-gate.js'
import { withRuntime } from './helpers/space-runtime.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-logins-api-test-'))
process.env.EML_COCKPIT_HOME = home

// A new space's brain is made by the core; here it is only counted.
const provisioned: string[] = []
vi.mock('../src/provision.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/provision.js')>()),
  homeHuman: () => ({ id: 'human-1', name: 'Me' }),
  provisionSpace: async (name: string) => { provisioned.push(name); return { brainId: `brain-${provisioned.length}`, token: `token-new-${provisioned.length}` } },
}))
vi.mock('../src/brain-info.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/brain-info.js')>()),
  readBrainInfo: () => ({ agents: [{ id: 'agent-1', name: 'Agent' }] }),
}))

const ORIGIN = 'http://cockpit.test'
const homeLogin: SessionLogin = { id: 'home', label: 'My login', configDirs: { claude: '/h/claude', codex: '/h/codex', qwen: '/h/qwen' } }

const fakeSpace = (id: string, opts: { main?: boolean; runtime?: object } = {}) => withRuntime({
  id, name: id, main: opts.main ?? false, agent: opts.main ? 'agent-1' : null, upgrade: null, shared: false, color: 'slate', token: `token-${id}`,
  ledgerKey: opts.main ? null : id, url: 'http://127.0.0.1:1', login: homeLogin, loginProblem: null,
  files: { mcpConfig: '/m.json', settings: '/s.json', emlConfig: '/e' },
}, opts.runtime)

describe('the logins API', () => {
  let server: Server
  let base: string
  const signedIn = new Set<string>(['claude:home', 'codex:work'])
  const settingsWritten: Array<[string, string | undefined]> = []
  const signInTargets: LoginTarget[] = []
  const started: Array<Record<string, unknown>> = []
  const attemptOwners = new Map<string, string>([['attempt-1', 'home'], ['attempt-b', 'work']])
  const ownerOf = (target: LoginTarget) => target.runtime?.id ?? target.login.id
  /** What reached an attempt: a code or a cancel, and for whose target. */
  const touched: string[] = []
  /** The providers a sign-in from the page ended signed in for (HostDeps.signedIn). */
  const signedInAfter: string[] = []
  /** Whether the agent of the next new space runs in a runtime of its own. */
  let ownRuntimeNext = false
  let spaces: InstanceType<typeof import('../src/brain-space.js')['BrainSpaces']>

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
    // Each attempt is known only to the target it was started for (by its agent, else its login).
    signIn: {
      start: async (target: LoginTarget) => { signInTargets.push(target); return { id: 'attempt-1', state: 'waiting' } },
      read: (attemptId: string, target: LoginTarget) => (attemptOwners.get(attemptId) === ownerOf(target) ? { id: attemptId, state: 'waiting' } : null),
      submitCode: async (attemptId: string, code: string, target: LoginTarget) => { touched.push(`code ${attemptId} for ${ownerOf(target)}`); return { id: attemptId, state: code === 'good-code' ? 'done' : 'checking' } },
      cancel: async (attemptId: string, target: LoginTarget) => {
        if (attemptOwners.get(attemptId) !== ownerOf(target)) return null
        touched.push(`cancel ${attemptId} for ${ownerOf(target)}`)
        return { id: attemptId, state: 'cancelled' }
      },
    },
    prepareFolderSet: () => {},
  })

  beforeAll(async () => {
    const config = await import('../src/config.js')
    const { BrainSpaces, brainSpaceLogins } = await import('../src/brain-space.js')
    const { createHostServer } = await import('../src/http.js')
    const { SessionLedger } = await import('../src/session-ledger.js')
    const { TurnTracker } = await import('../src/turn-state.js')
    const { createLogins } = await import('../src/application/logins.js')
    await config.writeCockpitConfig({ token: 'token-main', spaces: [{ token: 'token-shop' }, { token: 'token-agent' }] })
    spaces = new BrainSpaces(fakeSpace('main', { main: true }) as never)
    spaces.add(fakeSpace('shop') as never)
    spaces.add(fakeSpace('agent', { runtime: { configDirs: { claude: '/agent', codex: '/agent-codex' }, problem: () => null } }) as never)
    const providers = [provider('claude'), provider('codex')]
    const registry = { all: () => providers, get: (id: string) => providers.find((p) => p.id === id), default: () => providers[0], forSession: () => providers[0] }
    const logins = createLogins({ repository: (await import('../src/login-book.js')).configLoginRepository, folders: (await import('../src/infrastructure/login-folders.js')).diskLoginFolders, spaces: brainSpaceLogins(() => spaces), agents: { list: async () => [], assign: async () => {}, accounts: async () => ({}) }, providers: () => providers as never })
    const deps = {
      spaces,
      logins,
      turns: new TurnTracker(),
      providers: registry,
      bridge: { ledger: new SessionLedger(), sessionState: () => 'ended', processes: () => [] },
      chat: { isRunning: () => false, processes: () => [], startWorker: (request: Record<string, unknown>) => { started.push(request); return null } },
      agents: { get: (id: string | null) => (id ? { id, name: 'Agent', token: 'agent-token' } : undefined), expectsRuntime: () => ownRuntimeNext },
      mcpUrl: 'http://127.0.0.1:1/mcp',
      hooksUrl: 'http://127.0.0.1:1/hooks',
      spawns: { on: () => {}, off: () => {}, list: () => [] },
      spawnToken: 'spawn-token',
      hookToken: 'hook-token',
      turnHookConfig: '',
      signedIn: (provider: string) => { signedInAfter.push(provider) },
    }
    server = createHostServer(Object.assign(deps, { accountGate: openAccountGate }) as never, [ORIGIN])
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
        id: 'home', label: 'My login', home: true, default: true, spaces: ['main', 'shop'], agents: [], removalProblem: "The home login can't be removed.",
        providers: { claude: { signedIn: true, account: { email: null, plan: 'pro' }, agents: [], accountsAgree: true }, codex: { signedIn: false, account: null, agents: [], accountsAgree: true } },
      }],
    })
  })

  it('adds a login with its folders (201) and refuses a name it cannot take (400)', async () => {
    const made = await call('POST', '/api/logins', { label: 'Work' })
    expect(made.status).toBe(201)
    expect(made.body?.login).toMatchObject({ id: 'work', label: 'Work', home: false, default: false, spaces: [], removalProblem: null })
    expect(existsSync(join(home, 'logins', 'work', 'claude-config'))).toBe(true)
    expect((await call('POST', '/api/logins', { label: 'work' })).body?.error.code).toBe('INVALID_LABEL')
    expect((await call('POST', '/api/logins', {})).status).toBe(400)
    expect((await call('POST', '/api/logins', { label: 'Spare' })).status).toBe(201)
  })

  it('renames a login and makes it the default', async () => {
    expect((await call('PATCH', '/api/logins/spare', { label: 'Private' })).body?.login).toMatchObject({ label: 'Private', removalProblem: null })
    const made = await call('PATCH', '/api/logins/spare', { default: true })
    expect(made.body?.login).toMatchObject({ default: true, removalProblem: expect.stringMatching(/default login can't be removed/) })
    await call('PATCH', '/api/logins/home', { default: true })
    expect((await call('PATCH', '/api/logins/spare', {})).status).toBe(400)
  })

  it('answers 404 for a login the path names that is not there, and 400 for one the body or query names', async () => {
    expect((await call('PATCH', '/api/logins/gone', { default: true }))).toEqual({ status: 404, body: { error: { code: 'NO_SUCH_LOGIN', message: 'There is no such login.' } } })
    expect((await call('PATCH', '/api/logins/gone', { label: 'Other' })).status).toBe(404)
    expect((await call('DELETE', '/api/logins/gone')).status).toBe(404)
    expect((await call('PATCH', '/api/spaces/shop', { login: 'gone' })).status).toBe(400)
    expect((await call('GET', '/api/providers?login=gone')).status).toBe(400)
  })

  it("gives a space a login; not one that isn't there (400), not a space whose agent keeps its own (409)", async () => {
    const assigned = await call('PATCH', '/api/spaces/shop', { login: 'work' })
    expect(assigned.status).toBe(200)
    expect(assigned.body?.space.login).toEqual({ id: 'work', label: 'Work' })
    expect((await call('PATCH', '/api/spaces/shop', { login: 'gone' })).body?.error.code).toBe('NO_SUCH_LOGIN')
    const own = await call('PATCH', '/api/spaces/agent', { login: 'work' })
    expect([own.status, own.body?.error.code]).toEqual([409, 'OWN_RUNTIME'])
    const work = ((await call('GET', '/api/logins')).body?.logins as Array<{ id: string; removalProblem: string | null }>).find((l) => l.id === 'work')
    expect(work?.removalProblem).toBe('The login is used by shop; give those spaces another login first.')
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

  it('writes settings and starts a sign-in into the login ?login= names; a step of a started sign-in goes to the target it names', async () => {
    await call('PATCH', '/api/providers/codex/settings?login=work', { model: 'x' })
    await call('PATCH', '/api/providers/codex/settings', { model: 'x' })
    expect(settingsWritten).toEqual([['codex', 'work'], ['codex', 'home']])
    expect((await call('POST', '/api/providers/codex/sign-in?login=work')).status).toBe(200)
    expect(signInTargets[0]).toEqual({ login: expect.objectContaining({ id: 'work' }) })
    await call('POST', '/api/providers/codex/sign-in', undefined, 'shop')
    expect(signInTargets[1].login.id).toBe('work')
    expect((await call('POST', '/api/providers/codex/sign-in?login=gone')).status).toBe(400)
    // A step of a sign-in goes to the target it names: one for a login that is gone is no longer open.
    expect((await call('GET', '/api/providers/codex/sign-in/attempt-b?login=work')).status).toBe(200)
    expect((await call('GET', '/api/providers/codex/sign-in/attempt-b?login=gone')).status).toBe(404)
  })

  it('answers a step of another target\'s sign-in as not found, and leaves that sign-in as it is', async () => {
    touched.length = 0
    const notFound = { error: { code: 'NOT_FOUND', message: 'This sign-in is no longer open.' } }
    // attempt-b is the work login's; these go to the home login of the request's space.
    expect(await call('GET', '/api/providers/codex/sign-in/attempt-b')).toEqual({ status: 404, body: notFound })
    expect(await call('DELETE', '/api/providers/codex/sign-in/attempt-b')).toEqual({ status: 404, body: notFound })
    expect(await call('POST', '/api/providers/codex/sign-in/attempt-b/code', { code: 'fake-code' })).toEqual({ status: 404, body: notFound })
    expect((await call('GET', '/api/providers/codex/sign-in/attempt-1?login=work')).status).toBe(404)
    expect(touched).toEqual([])
    expect((await call('GET', '/api/providers/codex/sign-in/attempt-b?login=work')).body).toEqual({ id: 'attempt-b', state: 'waiting' })
  })

  it('answers a code for a sign-in the host does not know (any more) as not found', async () => {
    const gone = await call('POST', '/api/providers/claude/sign-in/attempt-gone/code', { code: 'fake-code' })
    expect(gone).toEqual({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'This sign-in is no longer open.' } } })
    expect((await call('POST', '/api/providers/claude/sign-in/attempt-1/code', { code: 'fake-code' })).status).toBe(200)
  })

  it('tells the host when a code ends a sign-in signed in, and only then', async () => {
    signedInAfter.length = 0
    expect((await call('POST', '/api/providers/claude/sign-in/attempt-1/code', { code: 'fake-code' })).body).toEqual({ id: 'attempt-1', state: 'checking' })
    expect(signedInAfter).toEqual([])
    expect((await call('POST', '/api/providers/claude/sign-in/attempt-1/code', { code: 'good-code' })).body).toEqual({ id: 'attempt-1', state: 'done' })
    expect(signedInAfter).toEqual(['claude'])
  })

  it('starts a sign-in into the folders of the agent ?agent= names, on the login its record names', async () => {
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { diskAgentRecords } = await import('../src/infrastructure/agent-records.js')
    diskAgentRecords.create(newAgentRecord({ agentId: 'kira', login: 'work', folder: join(home, 'agents', 'kira'), skills: 'all' }))
    ownRuntimeNext = true
    try {
      signInTargets.length = 0
      expect((await call('POST', '/api/providers/claude/sign-in?agent=kira')).status).toBe(200)
      expect(signInTargets[0].login.id).toBe('work')
      expect(signInTargets[0].runtime?.configDirs.claude).toBe(join(home, 'agents', 'kira', 'claude-config'))
      expect(signInTargets[0].runtime?.problem('claude')).toBeNull()
      ownRuntimeNext = false
      const refused = await call('POST', '/api/providers/claude/sign-in?agent=kira')
      expect([refused.status, refused.body?.error.code]).toEqual([400, 'NO_SUCH_AGENT'])
      // A step of a sign-in for an agent without a runtime of its own (any more) is no longer open.
      const notFound = { error: { code: 'NOT_FOUND', message: 'This sign-in is no longer open.' } }
      expect(await call('GET', '/api/providers/claude/sign-in/attempt-1?agent=kira')).toEqual({ status: 404, body: notFound })
      expect(await call('POST', '/api/providers/claude/sign-in/attempt-1/code?agent=kira', { code: 'fake-code' })).toEqual({ status: 404, body: notFound })
    } finally {
      ownRuntimeNext = false
    }
  })

  it('the first-run sign-in (no ?login=, no ?agent=) goes into the own folders of the space\'s agent', async () => {
    signInTargets.length = 0
    expect((await call('POST', '/api/providers/claude/sign-in', undefined, 'agent')).status).toBe(200)
    expect(signInTargets[0].runtime?.configDirs.claude).toBe('/agent')
  })

  it('offers a new chat only the agents signed in on the login of the space', async () => {
    const offered = async (space?: string) => ((await call('GET', '/api/providers/models', undefined, space)).body?.providers as Array<{ id: string }>).map((p) => p.id)
    expect(await offered()).toEqual(['claude'])
    expect(await offered('shop')).toEqual(['codex'])
    // An agent's own runtime keeps its sign-ins apart from the logins.
    expect(await offered('agent')).toEqual(['claude', 'codex'])
  })

  it('offers an agent with a runtime of its own only the CLIs its record has a folder for, and says why not the others', async () => {
    const runtime = spaces.get('agent')!.runtime as unknown as { configDirs: Record<string, string>; problem: (cli: string) => string | null }
    const kept = { configDirs: runtime.configDirs, problem: runtime.problem }
    const why = 'Agent "agent-1": it has no config folder for codex. The session did not start; it never falls back to the shared config.'
    runtime.configDirs = { claude: '/agent' }
    runtime.problem = (cli) => (cli === 'codex' ? why : null)
    try {
      const offered = ((await call('GET', '/api/providers/models', undefined, 'agent')).body?.providers as Array<{ id: string }>).map((p) => p.id)
      expect(offered).toEqual(['claude'])
      started.length = 0
      expect(await call('POST', '/api/sessions/start', { prompt: 'go', projectId: 'p1', provider: 'codex', spaceId: 'agent' }))
        .toEqual({ status: 409, body: { error: { code: 'NOT_OFFERED', message: why } } })
      expect(started).toEqual([])
    } finally {
      Object.assign(runtime, kept)
    }
  })

  const start = (body: Record<string, unknown>) => call('POST', '/api/sessions/start', { prompt: 'go', projectId: 'p1', ...body })

  it('starts a session only with an agent signed in on the login of its space; an own runtime keeps its sign-ins', async () => {
    started.length = 0
    // main runs on the home login, where Codex is not signed in.
    const refused = await start({ provider: 'codex', spaceId: 'main' })
    expect(refused).toEqual({ status: 409, body: { error: { code: 'NOT_SIGNED_IN', message: 'Codex is not signed in for this space. Sign it in under Settings › Agents.' } } })
    expect(started).toEqual([])
    expect((await start({ provider: 'claude', spaceId: 'main' })).status).toBe(200)
    expect((await start({ provider: 'codex', spaceId: 'agent' })).status).toBe(200)
    expect(started.map((r) => [r.provider, r.spaceId])).toEqual([['claude', 'main'], ['codex', 'agent']])
  })

  it('refuses a session in a space whose login is gone with that problem, before asking for a sign-in', async () => {
    started.length = 0
    const main = spaces.get('main')!
    main.loginProblem = 'This space\'s login "gone" is gone; pick one in Settings › Spaces.'
    try {
      for (const provider of ['claude', 'codex']) {
        expect(await start({ provider, spaceId: 'main' })).toEqual({ status: 409, body: { error: { code: 'LOGIN_GONE', message: main.loginProblem } } })
      }
      expect(started).toEqual([])
    } finally {
      main.loginProblem = null
    }
  })

  it('keeps the setup token with the home login: another login may neither set nor clear it, one not there is refused', async () => {
    const tokenFile = join(home, 'claude-login')
    writeFileSync(tokenFile, 'sk-ant-oat01-kept', { mode: 0o600 })
    const token = `sk-ant-oat01-${'a'.repeat(80)}`
    for (const method of ['PUT', 'DELETE']) {
      const refused = await call(method, '/api/agents/login?login=work', method === 'PUT' ? { token } : undefined)
      expect([refused.status, refused.body?.error.code]).toEqual([409, 'HOME_LOGIN_ONLY'])
      expect(readFileSync(tokenFile, 'utf8')).toBe('sk-ant-oat01-kept')
      const gone = await call(method, '/api/agents/login?login=gone', method === 'PUT' ? { token } : undefined)
      expect([gone.status, gone.body?.error.code]).toEqual([400, 'NO_SUCH_LOGIN'])
    }
    expect((await call('GET', '/api/agents/login?login=gone')).status).toBe(400)
    // The status is of the folder the login names: the home login's own, or another one.
    expect((await call('GET', '/api/agents/login?login=work')).body?.ownLogin).toBe(true)
    expect((await call('GET', '/api/agents/login')).body?.ownLogin).toBe(false)
  })

  it('makes a space on the login picked with it; refuses one that is not there before the brain is made', async () => {
    provisioned.length = 0
    expect((await call('POST', '/api/spaces', { name: 'Lost', login: 'gone' }))).toEqual({ status: 400, body: { error: { code: 'NO_SUCH_LOGIN', message: 'There is no such login.' } } })
    expect(provisioned).toEqual([])
    const made = await call('POST', '/api/spaces', { name: 'Office', login: 'work' })
    expect(made.status).toBe(201)
    expect(made.body?.space.login).toEqual({ id: 'work', label: 'Work' })
    expect(spaces.get(made.body?.space.id)?.login.id).toBe('work')
    // An agent with a runtime of its own keeps that runtime's sign-ins and takes no login.
    ownRuntimeNext = true
    try {
      const own = await call('POST', '/api/spaces', { name: 'Own', login: 'work' })
      expect(own.status).toBe(201)
      expect(own.body?.space.login).toBeNull()
    } finally {
      ownRuntimeNext = false
    }
    expect(provisioned).toEqual(['Office', 'Own'])
  })
})
