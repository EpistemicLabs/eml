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

const ended = (pid: number) => { try { process.kill(pid, 0); return false } catch { return true } }
// The sessions run in the home: on Windows a folder stays in use until the processes in it have ended, so each
// test waits for its killed sessions to be gone before the next starts and the home is removed.
afterEach(async () => {
  const done = bridges.splice(0)
  const pids = done.flatMap((b) => [...b.processes().keys()])
  for (const b of done) b.dispose()
  await until(() => pids.every(ended))
})
afterAll(() => rmSync(home, { recursive: true, force: true, maxRetries: 10 }))

const VARS = ['TMPDIR', 'TMP', 'TEMP', 'CLAUDE_CODE_TMPDIR', 'NODE_OPTIONS']
// The agent's process as the terminal starts it: prints the variables it got, one a line, and the names of all of them.
const PRINT_ENV = `for (const k of ${JSON.stringify(VARS)}) console.log(k + '=[' + (process.env[k] ?? '-') + ']'); console.log('NAMES=[' + Object.keys(process.env).join(',') + ']'); setTimeout(() => {}, 10000)`

/**
 * A new terminal session whose agent is node printing its temp variables; `launchEnv` is what its provider's launch
 * sets, `envOnly` the names it allows, `sessionEnv` what the host adds to every session.
 */
const start = (opts: { launchEnv: Record<string, string>; sessionTemp?: SpawnContext['sessionTemp']; envOnly?: readonly string[]; sessionEnv?: Record<string, string>; rediscoverProjectServers?: SpawnContext['rediscoverProjectServers'] }) => {
  const provider = {
    id: 'claude', label: 'Claude Code',
    runtime: { problem: () => null, problemHint: '' },
    canResume: () => false,
    trustProject: () => {},
    launch: () => ({ bin: process.execPath, args: ['-e', PRINT_ENV], env: opts.launchEnv, ...(opts.envOnly ? { envOnly: opts.envOnly } : {}) }),
  }
  // Sessions start only in an agent's own runtime (a space without one is refused).
  const own = { id: 'nova', configDirs: { claude: '/a/claude', codex: '/a/codex', qwen: '/a/qwen' }, tempDir: '/a/tmp', chrome: false, record: null, problem: () => null }
  const space = withRuntime({
    id: 'main', ledgerKey: null, agent: 'nova',
    files: { mcpConfig: '/m.json', settings: '/s.json', emlConfig: '/e' },
    registry: { get: () => ({ projectId: 'p1', path: home }) },
    projects: { cached: () => [] },
  }, own)
  const ledger = {
    has: () => false,
    get: () => undefined,
    ref: (sessionId: string, _projectPath: string | null, runtime: object | null = null) => ({ sessionId, providerSessionId: null, projectPath: null, greeted: null, runtime }),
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
    sessionEnv: opts.sessionEnv ?? { COCKPIT_URL: 'http://host' },
    ...(opts.sessionTemp ? { sessionTemp: opts.sessionTemp } : {}),
    ...(opts.rediscoverProjectServers ? { rediscoverProjectServers: opts.rediscoverProjectServers } : {}),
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

describe('the PTY bridge and a launch that names the environment it allows', () => {
  it('starts Qwen Code with only the names its launch allows: nothing of the host, nothing else the session gets', async () => {
    // What Qwen Code's launch allows on this OS: on Windows also SystemRoot and the rest node needs to start.
    const { qwenEnv } = await import('../src/infrastructure/providers/qwen/env.js')
    const allowed = qwenEnv()
    process.env.RANDOM_PARENT_VAR = 'parent'
    process.env.OPENAI_API_KEY_FAKE = 'parent-key'
    try {
      const ws = start({
        launchEnv: { QWEN_HOME: '/agents/nova/qwen-config', OPENAI_API_KEY: 'endpoint-key', OPENAI_API_KEY_FAKE: 'launch-key', TMPDIR: '/agents/nova/tmp' },
        sessionEnv: { COCKPIT_URL: 'http://host', COCKPIT_SPAWN_TOKEN: 'spawn-token', RANDOM_PARENT_VAR: 'session' },
        envOnly: allowed,
      })
      await until(() => printed(ws, 'NAMES') !== null)
      const names = (printed(ws, 'NAMES') ?? '').split(',')
      // PWD is the terminal's own: node-pty sets it to the session's folder. macOS sets __CF_USER_TEXT_ENCODING in every process.
      for (const name of names.filter((n) => n !== 'PWD' && n !== '__CF_USER_TEXT_ENCODING')) expect(allowed).toContain(name)
      expect(names).toEqual(expect.arrayContaining(['QWEN_HOME', 'OPENAI_API_KEY', 'COCKPIT_URL', 'COCKPIT_SPAWN_TOKEN', 'COCKPIT_SESSION_ID', 'PATH', 'TMPDIR']))
      expect(names).not.toContain('RANDOM_PARENT_VAR')
      expect(names).not.toContain('OPENAI_API_KEY_FAKE')
      expect(printed(ws, 'TMPDIR')).toBe('/agents/nova/tmp')
    } finally {
      delete process.env.RANDOM_PARENT_VAR
      delete process.env.OPENAI_API_KEY_FAKE
    }
  })
})

describe('the PTY bridge and the servers of its space\'s projects', () => {
  it('looks at them again as a terminal session starts, in the space the session runs in', async () => {
    const asked: string[] = []
    const ws = start({ launchEnv: {}, rediscoverProjectServers: (spaceId) => { asked.push(spaceId) } })
    await until(() => printed(ws, 'NODE_OPTIONS') !== null)
    expect(asked).toEqual(['main'])
  })
})
