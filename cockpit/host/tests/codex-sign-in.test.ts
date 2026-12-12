import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { AppServerProcess } from '../src/infrastructure/providers/codex/app-server-client.js'
import { CodexSignIn, readCodexAccount, readCodexRateLimits } from '../src/infrastructure/providers/codex/account.js'
import type { SignInTarget } from '../src/domain/agent-provider.js'
import { fakeOwnRuntime } from './helpers/space-runtime.js'

/**
 * Codex's account and device-code sign-in over `codex app-server`, against a
 * process that is none: it answers each request the way the server does, from a
 * table per method. All codes and ids are made up.
 */

type Answer = { result?: unknown; error?: { code: number; message: string } } | typeof SILENT
/** A request the server never answers. */
const SILENT = 'silent'

class FakeServer extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  written: Array<Record<string, unknown>> = []
  closed = false
  stdin = Object.assign(new EventEmitter(), {
    write: (chunk: string) => {
      for (const line of chunk.split('\n').filter(Boolean)) {
        const message = JSON.parse(line) as { id?: number; method?: string }
        this.written.push(message)
        if (message.id === undefined || !message.method) continue
        const answer = this.answers[message.method] ?? { result: {} }
        if (answer === SILENT) continue
        queueMicrotask(() => this.say({ id: message.id, ...answer }))
      }
    },
    end: () => { this.closed = true; queueMicrotask(() => this.emit('exit', 0, null)) },
  })

  constructor(private answers: Record<string, Answer>) { super() }

  kill(): boolean {
    queueMicrotask(() => this.emit('exit', null, 'SIGKILL'))
    return true
  }

  say(message: unknown): void {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(message)}\n`))
  }

  methods(): string[] {
    return this.written.map((message) => message.method as string)
  }
}

const INIT = { result: { userAgent: 'x', codexHome: '/codex', platformFamily: 'unix', platformOs: 'linux' } }
const DEVICE = { result: { type: 'chatgptDeviceCode', loginId: 'login-1', verificationUrl: 'https://auth.example/codex/device', userCode: 'FAKE-0000' } }

function server(answers: Record<string, Answer>): { spawn: (codexHome?: string) => AppServerProcess; servers: FakeServer[]; homes: Array<string | undefined> } {
  const servers: FakeServer[] = []
  const homes: Array<string | undefined> = []
  return {
    servers,
    homes,
    spawn: (codexHome?: string) => {
      const fake = new FakeServer({ initialize: INIT, ...answers })
      servers.push(fake)
      homes.push(codexHome)
      return fake as unknown as AppServerProcess
    },
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5)) }
/** The outcome a log line names: `[sign-in] <id> <target> <outcome> …`. */
const outcome = (line: string) => line.split(' ')[3]

// The provider's own account servers (spawnAccountServer) start a process: here one that is none, answering as `answer` says.
const spawned = vi.hoisted(() => ({ calls: [] as Array<{ cwd: string; env: Record<string, string> }>, answer: null as null | ((codexHome: string) => unknown) }))
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  spawn: (_bin: string, _args: string[], options: { cwd: string; env: Record<string, string> }) => {
    spawned.calls.push({ cwd: options.cwd, env: options.env })
    return new FakeServer({ initialize: INIT, 'account/read': { result: spawned.answer?.(options.env.CODEX_HOME) } })
  },
}))

/** The folders of an agent's runtime, one per CLI. */
const folders = (id: string) => ({ configDirs: { claude: `/agents/${id}/claude`, codex: `/agents/${id}/codex`, qwen: `/agents/${id}/qwen` } })
/** A sign-in into the runtime of agent `id`. */
const agent = (id: string): SignInTarget => ({ runtime: fakeOwnRuntime({ id, ...folders(id) }) })
const home = agent('home')
const WORK = agent('work')
/** An agent's runtime without a Codex folder. */
const noCodex: SignInTarget = { runtime: { id: 'nova', configDirs: { claude: '/agents/nova' }, tempDir: '/tmp/nova', chrome: false, problem: () => null, setProblem: () => {} } }

describe('readCodexAccount', () => {
  it('reads the ChatGPT account and closes its process', async () => {
    const { spawn, servers } = server({ 'account/read': { result: { account: { type: 'chatgpt', email: 'user@example.com', planType: 'plus' }, userId: null, requiresOpenaiAuth: true } } })
    expect(await readCodexAccount(spawn)).toEqual({ signedIn: true, email: 'user@example.com', plan: 'plus' })
    expect(servers[0].methods()).toEqual(['initialize', 'initialized', 'account/read'])
    expect(servers[0].closed).toBe(true)
  })

  it('is signed out without an account, unless the model provider needs none', async () => {
    const none = server({ 'account/read': { result: { account: null, userId: null, requiresOpenaiAuth: true } } })
    expect((await readCodexAccount(none.spawn)).signedIn).toBe(false)
    const own = server({ 'account/read': { result: { account: null, userId: null, requiresOpenaiAuth: false } } })
    expect((await readCodexAccount(own.spawn)).signedIn).toBe(true)
  })
})

describe('readCodexRateLimits', () => {
  it('reads the plan limits of the ChatGPT sign-in and closes its process', async () => {
    const { spawn, servers } = server({ 'account/rateLimits/read': { result: {
      ordinaryUsageAllowed: true, rateLimits: { limitId: 'codex', primary: { usedPercent: 4, windowDurationMins: 43200, resetsAt: 1799054239 }, secondary: null, planType: 'go' },
    } } })
    expect(await readCodexRateLimits(spawn)).toEqual({ windows: [{ key: 'primary', minutes: 43200, model: null, usedPercent: 4, resetsAt: 1799054239_000 }] })
    expect(servers[0].methods()).toEqual(['initialize', 'initialized', 'account/rateLimits/read'])
    expect(servers[0].written.find((m) => m.method === 'account/rateLimits/read')?.params).toEqual({ excludeResetCreditDetails: true })
    expect(servers[0].closed).toBe(true)
  })

  it('is nothing for a folder without a ChatGPT sign-in (an API key)', async () => {
    const { spawn, servers } = server({ 'account/rateLimits/read': { error: { code: -32600, message: 'codex account authentication required to read rate limits' } } })
    expect(await readCodexRateLimits(spawn)).toBeNull()
    expect(servers[0].closed).toBe(true)
  })

  it('is nothing when Codex does not answer in time, and its process is closed', async () => {
    const { spawn, servers } = server({ 'account/rateLimits/read': SILENT })
    expect(await readCodexRateLimits(spawn, 20)).toBeNull()
    expect(servers[0].closed).toBe(true)
  })
})

describe('CodexSignIn', () => {
  it('starts the device-code sign-in and hands back the page and the code', async () => {
    const { spawn, servers } = server({ 'account/login/start': DEVICE })
    const signIn = new CodexSignIn({ signedIn: () => {}, spawn })
    const attempt = await signIn.start(home)
    expect(attempt).toMatchObject({ state: 'waiting', url: 'https://auth.example/codex/device', userCode: 'FAKE-0000', takesCode: false })
    expect(servers[0].written.find((m) => m.method === 'account/login/start')?.params).toEqual({ type: 'chatgptDeviceCode' })
    expect(servers[0].closed).toBe(false)
  })

  it('is done when the server says the login completed, and stops its process', async () => {
    const { spawn, servers } = server({ 'account/login/start': DEVICE })
    const signedIn = vi.fn()
    const signIn = new CodexSignIn({ signedIn, spawn })
    const { id } = await signIn.start(home)
    servers[0].say({ method: 'account/login/completed', params: { loginId: 'login-1', success: true, error: null } })
    await tick()
    expect(signIn.read(id, home)?.state).toBe('done')
    expect(signedIn).toHaveBeenCalledTimes(1)
    expect(signedIn).toHaveBeenCalledWith('/agents/home/codex')
    expect(servers[0].closed).toBe(true)
  })

  it('reports a failed login in the server\'s words, and ignores another login\'s completion', async () => {
    const { spawn, servers } = server({ 'account/login/start': DEVICE })
    const signIn = new CodexSignIn({ signedIn: () => {}, spawn })
    const { id } = await signIn.start(home)
    servers[0].say({ method: 'account/login/completed', params: { loginId: 'other', success: true, error: null } })
    await tick()
    expect(signIn.read(id, home)?.state).toBe('waiting')
    servers[0].say({ method: 'account/login/completed', params: { loginId: 'login-1', success: false, error: 'Device code expired' } })
    await tick()
    expect(signIn.read(id, home)).toMatchObject({ state: 'failed', error: 'Device code expired' })
  })

  it('cancel asks the server to cancel and stays cancelled', async () => {
    const { spawn, servers } = server({ 'account/login/start': DEVICE, 'account/login/cancel': { result: { status: 'canceled' } } })
    const signIn = new CodexSignIn({ signedIn: () => {}, spawn })
    const { id } = await signIn.start(home)
    const cancelled = signIn.cancel(id, home)
    servers[0].say({ method: 'account/login/completed', params: { loginId: 'login-1', success: false, error: 'Login was not completed' } })
    expect((await cancelled)?.state).toBe('cancelled')
    expect(servers[0].written.find((m) => m.method === 'account/login/cancel')?.params).toEqual({ loginId: 'login-1' })
    expect(servers[0].closed).toBe(true)
  })

  it('fails when the process ends while waiting', async () => {
    const { spawn, servers } = server({ 'account/login/start': DEVICE })
    const signIn = new CodexSignIn({ signedIn: () => {}, spawn })
    const { id } = await signIn.start(home)
    servers[0].emit('exit', 1, null)
    await tick()
    expect(signIn.read(id, home)?.state).toBe('failed')
  })

  it('rejects a refused start and takes no code', async () => {
    const refused = server({ 'account/login/start': { error: { code: -32600, message: 'device code login is disabled' } } })
    const lines: string[] = []
    await expect(new CodexSignIn({ signedIn: () => {}, spawn: refused.spawn, log: (line) => { lines.push(line) } }).start(home)).rejects.toThrow(/device code login is disabled/)
    expect(refused.servers[0].closed).toBe(true)
    expect(lines.map(outcome)).toEqual(['no-link'])
    const { spawn } = server({ 'account/login/start': DEVICE })
    const signIn = new CodexSignIn({ signedIn: () => {}, spawn })
    const { id } = await signIn.start(home)
    await expect(signIn.submitCode(id, '', home)).rejects.toThrow(/sign-in page/)
  })

  it('keeps one sign-in open per Codex home: another runtime\'s start leaves it waiting, a start in the same home replaces it', async () => {
    const { spawn, servers } = server({ 'account/login/start': DEVICE })
    const lines: string[] = []
    const signIn = new CodexSignIn({ signedIn: () => {}, spawn, log: (line) => { lines.push(line) } })
    const work = await signIn.start(agent('work'))
    const home2 = await signIn.start(home)
    expect(servers.map((s) => s.closed)).toEqual([false, false])
    expect(signIn.read(work.id, WORK)?.state).toBe('waiting')
    expect(signIn.read(home2.id, home)?.state).toBe('waiting')
    const again = await signIn.start(agent('work'))
    expect(servers[0].closed).toBe(true)
    expect(signIn.read(work.id, WORK)).toBeNull()
    expect(signIn.read(home2.id, home)?.state).toBe('waiting')
    expect(signIn.read(again.id, WORK)?.state).toBe('waiting')
    expect(lines.filter((line) => line.includes(work.id.slice(0, 8))).map(outcome)).toEqual(['started', 'replaced'])
  })

  it('knows an attempt only for its own target: another runtime can neither read, cancel nor finish it', async () => {
    const { spawn, servers } = server({ 'account/login/start': DEVICE })
    const signIn = new CodexSignIn({ signedIn: () => {}, spawn, log: () => {} })
    await signIn.start(home)
    const work = await signIn.start(WORK)
    expect(signIn.read(work.id, home)).toBeNull()
    expect(await signIn.cancel(work.id, home)).toBeNull()
    await expect(signIn.submitCode(work.id, '', home)).rejects.toThrow(/no longer open/)
    expect(servers[1].methods()).not.toContain('account/login/cancel')
    expect(servers[1].closed).toBe(false)
    expect(signIn.read(work.id, WORK)?.state).toBe('waiting')
    // An agent without a Codex folder knows none.
    expect(signIn.read(work.id, noCodex)).toBeNull()
    // Nor does a target without a runtime.
    expect(signIn.read(work.id, { runtime: null })).toBeNull()
  })

  it('ends a sign-in left open too long, and says why', async () => {
    const { spawn, servers } = server({ 'account/login/start': DEVICE })
    const lines: string[] = []
    const signIn = new CodexSignIn({ signedIn: () => {}, spawn, attemptTtlMs: 20, log: (line) => { lines.push(line) } })
    const { id } = await signIn.start(home)
    await until(() => signIn.read(id, home)?.state === 'cancelled')
    expect(signIn.read(id, home)).toMatchObject({ state: 'cancelled', error: 'This sign-in was open for more than 15 minutes.' })
    await until(() => servers[0].closed)
    expect(servers[0].closed).toBe(true)
    expect(lines.map(outcome)).toEqual(['started', 'expired'])
  })

  it('logs one line when a sign-in starts and one when it ends, never the page or its code', async () => {
    const { spawn, servers } = server({ 'account/login/start': DEVICE })
    const lines: string[] = []
    const signIn = new CodexSignIn({ signedIn: () => {}, spawn, log: (line) => { lines.push(line) } })
    const done = await signIn.start(agent('work'))
    servers[0].say({ method: 'account/login/completed', params: { loginId: 'login-1', success: true, error: null } })
    const failed = await signIn.start(agent('private'))
    servers[1].say({ method: 'account/login/completed', params: { loginId: 'login-1', success: false, error: 'Refused for someone@example.com' } })
    const cancelled = await signIn.start(home)
    await signIn.cancel(cancelled.id, home)
    await tick()
    const of = (id: string) => lines.filter((line) => line.includes(id.slice(0, 8)))
    expect(of(done.id).map(outcome)).toEqual(['started', 'done'])
    expect(of(failed.id).map(outcome)).toEqual(['started', 'failed'])
    expect(of(cancelled.id).map(outcome)).toEqual(['started', 'cancelled'])
    // Whose sign-in it is: the agent's id.
    expect(of(done.id)[0].split(' ')[2]).toBe('agent:work')
    expect(of(failed.id)[0].split(' ')[2]).toBe('agent:private')
    expect(of(failed.id)[1]).toContain('<email>')
    for (const line of lines) {
      expect(line.startsWith('[sign-in] ')).toBe(true)
      expect(line).not.toContain('FAKE-0000')
      expect(line).not.toContain('https://')
      expect(line).not.toContain('someone@example.com')
    }
  })

  it('signs in where the target\'s sessions run: its runtime\'s Codex home, or none for an agent without a Codex folder or a target without a runtime', async () => {
    const { spawn, homes } = server({ 'account/login/start': DEVICE })
    const signedIn = vi.fn()
    const signIn = new CodexSignIn({ signedIn, spawn })
    await signIn.start(agent('work'))
    expect(homes).toEqual(['/agents/work/codex'])
    await expect(signIn.start(noCodex)).rejects.toThrow(/no Codex folder/)
    await expect(signIn.start({ runtime: null })).rejects.toThrow('This space has no agent with its own runtime; bind one in Settings › Spaces.')
    expect(homes).toHaveLength(1)
  })
})

describe('the Codex provider\'s account, per folder set', () => {
  it('reads each set\'s account in its own Codex home, keeps it per home, and forgets one home without the others', async () => {
    const { createCodexProvider } = await import('../src/infrastructure/providers/codex/index.js')
    const { codexRuntime } = await import('../src/infrastructure/providers/codex/runtime.js')
    const runtime = codexRuntime as unknown as { currentVersion: () => string | null }
    const installed = runtime.currentVersion
    runtime.currentVersion = () => '0.172.0'
    spawned.calls.length = 0
    spawned.answer = (codexHome) => codexHome === '/agents/work/codex'
      ? { account: { type: 'chatgpt', email: 'work@example.com', planType: 'team' }, requiresOpenaiAuth: true }
      : { account: null, requiresOpenaiAuth: true }
    try {
      const provider = createCodexProvider()
      expect(await provider.auth.account(folders('work'))).toEqual({ email: 'work@example.com', plan: 'team' })
      expect(await provider.auth.signedIn(folders('work'))).toBe(true)
      expect(await provider.auth.account(folders('private'))).toBeNull()
      expect(await provider.auth.signedIn(folders('private'))).toBe(false)
      // A set without a Codex folder holds no account, and no process starts for it.
      expect(await provider.auth.account({ configDirs: { claude: '/agents/nova/claude' } })).toBeNull()
      expect(await provider.auth.signedIn({ configDirs: {} })).toBe(false)
      expect(spawned.calls.map((call) => [call.cwd, call.env.CODEX_HOME])).toEqual([['/agents/work/codex', '/agents/work/codex'], ['/agents/private/codex', '/agents/private/codex']])
      // A process of its own: none of the host's variables but what it needs.
      expect(Object.keys(spawned.calls[0].env).filter((key) => /^(COCKPIT_|CLAUDE|EML_)/.test(key))).toEqual([])
      provider.auth.invalidate(folders('private'))
      await provider.auth.signedIn(folders('work'))
      await provider.auth.signedIn(folders('private'))
      expect(spawned.calls.map((call) => call.cwd)).toEqual(['/agents/work/codex', '/agents/private/codex', '/agents/private/codex'])
      provider.auth.invalidate()
      await provider.auth.signedIn(folders('work'))
      expect(spawned.calls).toHaveLength(4)
    } finally {
      runtime.currentVersion = installed
      spawned.answer = null
    }
  })
})
