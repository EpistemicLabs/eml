import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
      signedIn: async (login?: SessionLogin) => signedIn.has(`${id}:${login?.id}`) || (id === 'codex' && login?.configDirs.codex === '/agent-codex'),
      account: async (login: SessionLogin) => (signedIn.has(`${id}:${login.id}`) ? { email: login.configDirs.claude?.includes('kira') ? 'kira@example.com' : null, plan: 'pro' } : null),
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

  it('retires the legacy login API and login-specific sign-in URLs', async () => {
    expect((await call('GET', '/api/logins')).status).toBe(404)
    expect((await call('POST', '/api/logins', { label: 'Work' })).status).toBe(404)
    expect((await call('POST', '/api/providers/codex/sign-in?login=work')).status).toBe(400)
    expect((await call('GET', '/api/providers/codex/sign-in/attempt-b?login=work')).status).toBe(404)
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

  it('starts browser sign-ins in distinct folders for the same agent', async () => {
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { diskAgentRecords } = await import('../src/infrastructure/agent-records.js')
    const { subscriptionStore } = await import('../src/infrastructure/subscription-store.js')
    diskAgentRecords.create(newAgentRecord({ agentId: 'kira', login: 'home', folder: join(home, 'agents', 'kira'), skills: 'all' }))
    const first = subscriptionStore.add({ cli: 'claude', kind: 'signin', name: 'First', who: null, label: null }, {})
    const second = subscriptionStore.add({ cli: 'claude', kind: 'signin', name: 'Second', who: 'work@example.com', label: null }, {})
    ownRuntimeNext = true
    try {
      signInTargets.length = 0
      for (const sub of [first, second]) {
        const path = `/api/providers/claude/sign-in?agent=kira&subscription=${sub.id}`
        // Who is signed in, and who the subscription says: a sign-in to another account is shown (Settings › Spaces).
        expect(await call('GET', path)).toEqual({ status: 200, body: { signedIn: false, account: null, expected: sub.who } })
        expect((await call('POST', path)).status).toBe(200)
        expect(await call('GET', path)).toEqual({ status: 200, body: { signedIn: true, account: 'kira@example.com', expected: sub.who } })
      }
      expect(signInTargets.map((target) => target.runtime?.configDirs.claude))
        .toEqual([first, second].map((sub) => join(home, 'agents', 'kira', 'accounts', sub.id, 'claude-config')))
      expect((await call('POST', '/api/providers/claude/sign-in?agent=kira')).status).toBe(400)
      expect((await call('POST', `/api/providers/codex/sign-in?agent=kira&subscription=${first.id}`)).status).toBe(404)
    } finally {
      ownRuntimeNext = false
    }
  })

  it('the first-run sign-in (no ?login=, no ?agent=) goes into the own folders of the space\'s agent', async () => {
    signInTargets.length = 0
    expect((await call('POST', '/api/providers/claude/sign-in', undefined, 'agent')).status).toBe(200)
    expect(signInTargets[0].runtime?.configDirs.claude).toBe('/agent')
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

  it('requires an agent runtime before starting a session', async () => {
    started.length = 0
    const refused = await start({ provider: 'claude', spaceId: 'main' })
    expect(refused.status).toBe(409)
    expect(refused.body?.error.code).toBe('NOT_OFFERED')
    expect(started).toEqual([])
    expect((await start({ provider: 'codex', spaceId: 'agent' })).status).toBe(200)
    expect(started.map((request) => [request.provider, request.spaceId])).toEqual([['codex', 'agent']])
  })
})
