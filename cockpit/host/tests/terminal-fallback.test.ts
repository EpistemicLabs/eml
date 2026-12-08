import { describe, it, expect, vi, afterEach, afterAll } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { withRuntime } from './helpers/space-runtime.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-terminal-fallback-test-'))
process.env.EML_COCKPIT_HOME = home

const { readTerminalFallback, writeTerminalFallback, TERMINAL_FALLBACK_OFF } = await import('../src/terminal-fallback.js')
const { PtyBridge } = await import('../src/pty-bridge.js')
const { platform } = await import('../src/infrastructure/platform/index.js')
type SpawnContext = import('../src/pty-bridge.js').SpawnContext

class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  sent: string[] = []
  send(data: string | Buffer) { this.sent.push(typeof data === 'string' ? data : data.subarray(1).toString('utf8')) }
  close() { this.readyState = WebSocket.CLOSED }
  frame(message: Record<string, unknown>) { this.emit('message', Buffer.from(JSON.stringify(message)), false) }
  text() { return this.sent.join('') }
  json() { return this.sent.flatMap((line) => { try { return [JSON.parse(line) as Record<string, unknown>] } catch { return [] } }) }
}

const bridges: InstanceType<typeof PtyBridge>[] = []
const bridge = (ctx: Partial<SpawnContext>) => {
  const b = new PtyBridge(ctx as SpawnContext)
  bridges.push(b)
  return b
}
const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50))
  expect(check()).toBe(true)
}

afterEach(() => {
  for (const b of bridges.splice(0)) b.dispose()
  vi.restoreAllMocks()
})
afterAll(() => rmSync(home, { recursive: true, force: true }))

describe('the terminal fallback setting', () => {
  it('is off by default, and kept in agents.json once switched', () => {
    expect(readTerminalFallback()).toEqual({ enabled: false })
    expect(writeTerminalFallback({ enabled: true })).toEqual({ enabled: true })
    expect(readTerminalFallback()).toEqual({ enabled: true })
    expect(JSON.parse(readFileSync(join(home, 'agents.json'), 'utf8')).terminalFallback).toBe(true)
    expect(writeTerminalFallback({ enabled: false })).toEqual({ enabled: false })
    expect(readTerminalFallback()).toEqual({ enabled: false })
  })

  it('refuses what is not a boolean, and changes nothing then', () => {
    for (const body of [{ enabled: 'yes' }, { enabled: 1 }, {}, null, 'true']) {
      expect(writeTerminalFallback(body)).toBe('enabled must be true or false')
    }
    expect(readTerminalFallback()).toEqual({ enabled: false })
  })
})

describe('the PTY bridge with the fallback off', () => {
  it('refuses an agent session\'s terminal with TERMINAL_FALLBACK_OFF and where to turn it on', () => {
    const ws = new FakeSocket()
    bridge({ terminalFallback: () => false }).attach(ws as unknown as WebSocket, true)
    ws.frame({ type: 'init', sessionId: 'session-1', paneId: 'pane-1', projectId: 'bp-eml', cols: 80, rows: 24 })
    expect(ws.json()).toEqual([{
      type: 'error', code: TERMINAL_FALLBACK_OFF,
      message: 'Sessions run in the chat. To open one in a terminal, turn on Settings › Advanced › Terminal fallback.',
    }])
  })

  it('lets an agent session through once it is on (the next check is the space)', () => {
    const ws = new FakeSocket()
    bridge({ terminalFallback: () => true, spaces: { get: () => undefined, main: undefined } as never }).attach(ws as unknown as WebSocket, true)
    ws.frame({ type: 'init', sessionId: 'session-1', paneId: 'pane-1', projectId: 'bp-eml', spaceId: 'gone', cols: 80, rows: 24 })
    expect(ws.json()).toEqual([{ type: 'error', message: 'This desk belongs to a brain space this cockpit no longer has' }])
  })

  it('still opens the Shell plugin\'s terminal: the user\'s own shell is not an agent session', async () => {
    vi.spyOn(platform, 'userShell').mockReturnValue({ bin: process.execPath, args: ['-e', "console.log('hello from the shell'); setTimeout(() => {}, 10000)"] })
    const ws = new FakeSocket()
    bridge({ terminalFallback: () => false }).attach(ws as unknown as WebSocket, true)
    ws.frame({ type: 'init', kind: 'shell', sessionId: 'shell-1', paneId: 'pane-1', cols: 80, rows: 24 })
    await until(() => ws.text().includes('hello from the shell'))
    expect(ws.text()).not.toContain(TERMINAL_FALLBACK_OFF)
  })
})

describe('the PTY bridge and the space\'s runtime', () => {
  const homeLogin = { id: 'home', label: 'My login', configDirs: { claude: '/h/claude', codex: '/h/codex', qwen: '/h/qwen' } }
  const UNBOUND = 'Bind an agent with its own runtime in Settings › Spaces.'
  /** `own`: the space's agent runs in its own runtime, with that problem; absent: the space has none (the home login's). */
  const harness = (opts: { loginId?: string; loginProblem?: string | null; own?: { problem: string | null } }) => {
    const launches: string[] = []
    const provider = {
      id: 'claude', label: 'Claude Code',
      runtime: { problem: () => null, problemHint: '' },
      canResume: () => false,
      trustProject: () => {},
      launch: (req: { sessionId: string }) => { launches.push(req.sessionId); throw new Error('no spawn in this test') },
      auth: { invalidate: () => {} },
    }
    const own = opts.own ? { id: 'nova', configDirs: { claude: '/a/claude' }, tempDir: '/a/tmp', chrome: false, record: null, problem: () => opts.own?.problem ?? null } : null
    const space = withRuntime({
      id: 'main', ledgerKey: null, agent: own ? 'nova' : null, login: homeLogin, loginProblem: opts.loginProblem ?? null,
      files: { mcpConfig: '/m.json', settings: '/s.json', emlConfig: '/e' },
      registry: { get: () => ({ projectId: 'p1', path: home }) },
      projects: { cached: () => [] },
    }, own)
    const entry = opts.loginId === undefined ? undefined : { provider: 'claude', spaceId: null, loginId: opts.loginId, runtime: 'terminal' }
    const ledger = {
      has: (id: string) => id === 'session-1' && entry !== undefined,
      get: (id: string) => (id === 'session-1' ? entry : undefined),
      ref: (sessionId: string) => ({ sessionId, providerSessionId: null, projectPath: null, greeted: null, login: homeLogin }),
      touch: () => {},
      recordSpawn: () => {},
      expectsOwn: () => false,
    }
    const ctx = {
      terminalFallback: () => true,
      ledger,
      providers: { get: () => provider, forSession: () => provider, default: () => provider },
      spaces: { get: () => space, main: space, resolve: () => space, movedAway: () => null },
    }
    const ws = new FakeSocket()
    bridge(ctx as never).attach(ws as unknown as WebSocket, true)
    ws.frame({ type: 'init', sessionId: 'session-1', paneId: 'pane-1', projectId: 'p1', cols: 80, rows: 24 })
    return { ws, launches, said: () => ws.json().map((frame) => frame.data).join('') }
  }

  // Decided (subscription per space, question 10): a space without an agent of its own no longer starts sessions.
  it.each<[string, { loginId?: string; loginProblem?: string | null }]>([
    ['a new session', {}],
    ['a session that started on another login', { loginId: 'work' }],
    ['a space whose login is gone', { loginProblem: 'This space\'s login "gone" is gone; pick one in Settings › Spaces.' }],
  ])('starts nothing in a space without an agent of its own (%s), and says what to do', (_name, opts) => {
    const { said, launches } = harness(opts)
    expect(said()).toContain(UNBOUND)
    expect(launches).toEqual([])
  })

  it('starts nothing when the agent\'s own runtime has a problem, and says it', () => {
    const { said, launches } = harness({ own: { problem: 'Agent "nova": its config folder /a/claude is missing.' } })
    expect(said()).toContain('its config folder /a/claude is missing')
    expect(launches).toEqual([])
  })

  it('launches in the agent\'s own runtime, whatever login the session started on', () => {
    const { said, launches } = harness({ loginId: 'work', own: { problem: null } })
    expect(launches).toEqual(['session-1'])
    expect(said()).not.toContain('another login')
  })
})
