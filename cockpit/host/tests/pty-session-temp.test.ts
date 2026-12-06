import { describe, it, expect, afterEach, afterAll } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { withRuntime } from './helpers/space-runtime.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-pty-session-temp-test-'))
process.env.EML_COCKPIT_HOME = home

const { PtyBridge } = await import('../src/pty-bridge.js')
type SpawnContext = import('../src/pty-bridge.js').SpawnContext

class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  sent: string[] = []
  send(data: string | Buffer) { this.sent.push(typeof data === 'string' ? data : data.subarray(1).toString('utf8')) }
  close() { this.readyState = WebSocket.CLOSED }
  frame(message: Record<string, unknown>) { this.emit('message', Buffer.from(JSON.stringify(message)), false) }
  text() { return this.sent.join('') }
}

const bridges: InstanceType<typeof PtyBridge>[] = []
const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50))
  expect(check()).toBe(true)
}

afterEach(() => { for (const b of bridges.splice(0)) b.dispose() })
afterAll(() => rmSync(home, { recursive: true, force: true }))

const VARS = ['TMPDIR', 'TMP', 'TEMP', 'CLAUDE_CODE_TMPDIR', 'NODE_OPTIONS']
// The agent's process as the terminal starts it: prints the variables it got, one a line.
const PRINT_ENV = `for (const k of ${JSON.stringify(VARS)}) console.log(k + '=[' + (process.env[k] ?? '-') + ']'); setTimeout(() => {}, 10000)`

/** A new terminal session whose agent is node printing its temp variables; `launchEnv` is what its provider's launch sets. */
const start = (opts: { launchEnv: Record<string, string>; sessionTemp?: SpawnContext['sessionTemp'] }) => {
  const login = { id: 'home', label: 'My login', configDirs: { claude: '/h/claude', codex: '/h/codex', qwen: '/h/qwen' } }
  const provider = {
    id: 'claude', label: 'Claude Code',
    runtime: { problem: () => null, problemHint: '' },
    canResume: () => false,
    trustProject: () => {},
    launch: () => ({ bin: process.execPath, args: ['-e', PRINT_ENV], env: opts.launchEnv }),
  }
  const space = withRuntime({
    id: 'main', ledgerKey: null, login, loginProblem: null,
    files: { mcpConfig: '/m.json', settings: '/s.json', emlConfig: '/e' },
    registry: { get: () => ({ projectId: 'p1', path: home }) },
    projects: { cached: () => [] },
  })
  const ledger = {
    has: () => false,
    get: () => undefined,
    ref: (sessionId: string) => ({ sessionId, providerSessionId: null, projectPath: null, greeted: null, login }),
    expectsOwn: () => false,
    touch: () => {},
    recordSpawn: () => {},
    setRuntime: () => {},
  }
  const ctx = {
    terminalFallback: () => true,
    ledger,
    providers: { get: () => provider, forSession: () => provider, default: () => provider },
    spaces: { get: () => space, main: space, resolve: () => space, movedAway: () => null },
    sessionEnv: { COCKPIT_URL: 'http://host' },
    ...(opts.sessionTemp ? { sessionTemp: opts.sessionTemp } : {}),
  }
  const bridge = new PtyBridge(ctx as unknown as SpawnContext)
  bridges.push(bridge)
  const ws = new FakeSocket()
  bridge.attach(ws as unknown as WebSocket, true)
  ws.frame({ type: 'init', sessionId: 'session-1', paneId: 'pane-1', projectId: 'p1', cols: 200, rows: 24 })
  return ws
}

const printed = (ws: FakeSocket, key: string): string | null => new RegExp(`${key}=\\[([^\\]]*)\\]`).exec(ws.text())?.[1] ?? null

describe('the PTY bridge and a session\'s own temp folder', () => {
  it('points the agent\'s temp variables at the session\'s folder, over what its launch sets', async () => {
    const own = { TMPDIR: '/own/s1', TMP: '/own/s1', TEMP: '/own/s1', CLAUDE_CODE_TMPDIR: '/own/s1' }
    const asked: string[] = []
    const ws = start({
      launchEnv: { TMPDIR: '/runtime/tmp', CLAUDE_CODE_TMPDIR: '/runtime/tmp' },
      sessionTemp: { envFor: (id) => { asked.push(id); return own } },
    })
    await until(() => printed(ws, 'NODE_OPTIONS') !== null)
    for (const key of ['TMPDIR', 'TMP', 'TEMP', 'CLAUDE_CODE_TMPDIR']) expect(printed(ws, key)).toBe('/own/s1')
    expect(asked).toEqual(['session-1'])
  })

  it('without its own folder the agent keeps the temp its launch gives it', async () => {
    const ws = start({ launchEnv: { TMPDIR: '/runtime/tmp', CLAUDE_CODE_TMPDIR: '/runtime/tmp' } })
    await until(() => printed(ws, 'NODE_OPTIONS') !== null)
    expect(printed(ws, 'TMPDIR')).toBe('/runtime/tmp')
    expect(printed(ws, 'CLAUDE_CODE_TMPDIR')).toBe('/runtime/tmp')
  })
})
