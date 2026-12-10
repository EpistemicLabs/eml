import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAccountGate } from './helpers/account-gate.js'
import { withRuntime } from './helpers/space-runtime.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-sessions-all-test-'))
process.env.EML_COCKPIT_HOME = home

const MAIN = 'main-brain-id'
const OTHER = 'other-brain-id'
const PLAIN = 'plain-brain-id'
const SECRET = 'eml_testprefix_testsecret'

const fakeSpace = (id: string, name: string, fields: { main?: boolean; agentId?: string; projectPath: string }) => withRuntime({
  id,
  name,
  main: fields.main ?? false,
  agent: fields.agentId ?? null,
  login: { id: 'home', label: 'My login', configDirs: { claude: '/c', codex: '/x', qwen: '/q' } },
  loginProblem: null,
  ledgerKey: fields.main ? null : id,
  url: 'http://127.0.0.1:1',
  token: SECRET,
  registry: { get: (projectId: string) => ({ projectId, path: `${fields.projectPath}/${projectId}` }) },
  notes: { subscribe: () => () => {} },
})

describe('sessions across spaces', () => {
  let server: Server
  let base: string
  const deleteTranscript = vi.fn()
  let ledger: import('../src/session-ledger.js').SessionLedger

  beforeAll(async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const { BrainSpaces } = await import('../src/brain-space.js')
    const { TurnTracker } = await import('../src/turn-state.js')
    const { createHostServer } = await import('../src/http.js')
    ledger = new SessionLedger()
    ledger.recordSpawn('in-main', null, 'p1', 'claude')
    ledger.recordSpawn('in-other', null, 'p2', 'claude', false, null, OTHER)
    const turns = new TurnTracker()
    turns.apply({ sessionId: 'in-other', state: 'waiting' })
    const spaces = new BrainSpaces(fakeSpace(MAIN, 'Main', { main: true, projectPath: '/main' }) as never)
    spaces.add(fakeSpace(OTHER, 'Other', { agentId: 'second-agent', projectPath: '/other' }) as never)
    spaces.add(fakeSpace(PLAIN, 'Plain', { projectPath: '/plain' }) as never)
    const provider = {
      id: 'claude',
      summary: () => ({ messageCount: 1, lastMessageAt: null, lastActivity: null, summary: 'A session', aiTitle: null, lastReply: null, model: null, contextTokens: null }),
      deleteTranscript,
    }
    const deps = {
      spaces,
      turns,
      providers: { forSession: () => provider, all: () => [provider] },
      bridge: {
        ledger,
        sessionRef: (sessionId: string, projectPath: string | null) => ({ sessionId, projectPath }),
        sessionState: () => 'ended',
        killSession: () => {},
      },
      chat: { isRunning: () => false, backgroundTasks: () => 0, kill: async () => {} },
      spawns: { on: () => {}, off: () => {}, list: () => [] },
      spawnToken: 'spawn-token',
      hookToken: 'hook-token',
      turnHookConfig: '',
    }
    server = createHostServer(Object.assign(deps, { accountGate: openAccountGate }) as never, ['http://cockpit.test'])
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve))
    rmSync(home, { recursive: true, force: true })
  })

  it('the message endpoint takes tokens without an Origin; other session writes do not', async () => {
    const post = (path: string) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cockpit-token': 'wrong' }, body: '{}' })
    const message = await (await post('/api/sessions/in-main/message')).json() as { error: { message: string } }
    expect(message.error.message).not.toContain('Cross-origin')
    const other = await (await post('/api/sessions/in-main/read')).json() as { error: { message: string } }
    expect(other.error.message).toContain('Cross-origin')
  })

  const write = (method: string, path: string, body?: unknown, space?: string) => fetch(`${base}${path}`, {
    method,
    headers: { origin: 'http://cockpit.test', 'content-type': 'application/json', ...(space ? { 'x-cockpit-space': space } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

  it('lists the sessions of every space with the space they belong to', async () => {
    const res = await fetch(`${base}/api/sessions/all`)
    const { sessions } = await res.json() as { sessions: Array<{ id: string; spaceId: string; turnState: string }> }
    const byId = new Map(sessions.map((s) => [s.id, s]))
    expect(byId.get('in-main')?.spaceId).toBe(MAIN)
    expect(byId.get('in-other')?.spaceId).toBe(OTHER)
    expect(byId.get('in-other')?.turnState).toBe('waiting')
  })

  it('gives the same list whichever space the tab shows, and never a token', async () => {
    const res = await fetch(`${base}/api/sessions/all`, { headers: { 'x-cockpit-space': OTHER } })
    const text = await res.text()
    expect((JSON.parse(text) as { sessions: unknown[] }).sessions.length).toBeGreaterThanOrEqual(2)
    expect(text).not.toContain(SECRET)
  })

  it('names a session by the bound agent, never by the space or its brain', async () => {
    const res = await fetch(`${base}/api/spaces`)
    const text = await res.text()
    const { spaces } = JSON.parse(text) as { spaces: Array<{ id: string; name: string; agentName: string | null }> }
    expect(spaces.find((s) => s.id === MAIN)?.agentName).toBeNull()
    expect(spaces.find((s) => s.id === OTHER)?.agentName).toBe('Second-agent')
    expect(spaces.find((s) => s.id === PLAIN)).toMatchObject({ name: 'Plain', agentName: null })
    expect(text).not.toContain(SECRET)
  })

  it('renames a session of another space while the tab shows main', async () => {
    const res = await write('PATCH', '/api/sessions/in-other', { title: 'Renamed' })
    expect(res.status).toBe(200)
    const { session } = await res.json() as { session: { title: string } }
    expect(session.title).toBe('Renamed')
  })

  it('deletes the transcript in the session\'s own project, not the shown space\'s', async () => {
    const res = await write('DELETE', '/api/sessions/in-other')
    expect(res.status).toBe(200)
    expect(deleteTranscript).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'in-other', projectPath: '/other/p2' }))
  })

  it('undoes a mark read with the state the page saw, and refuses a body it cannot store', async () => {
    ledger.recordSpawn('answered', null, 'p1', 'claude')
    ledger.setResult('answered', true)
    const resultAt = ledger.get('answered')!.resultAt
    expect((await write('POST', '/api/sessions/answered/read')).status).toBe(200)
    expect(ledger.get('answered')!.resultAt).toBeNull()

    for (const bad of [undefined, {}, { readAt: null }, { readAt: 'soon', resultAt: null }, { readAt: 5, resultAt: null }]) {
      expect((await write('POST', '/api/sessions/answered/unread', bad)).status).toBe(400)
    }
    expect(ledger.get('answered')!.readAt).not.toBeNull()

    expect((await write('POST', '/api/sessions/answered/unread', { readAt: null, resultAt })).status).toBe(200)
    expect(ledger.get('answered')).toMatchObject({ readAt: null, resultAt })
    expect((await write('POST', '/api/sessions/nobody/unread', { readAt: null, resultAt: null })).status).toBe(404)
  })

  it('leaves a session that answered again after the read', async () => {
    ledger.recordSpawn('again', null, 'p1', 'claude')
    await write('POST', '/api/sessions/again/read')
    ledger.setResult('again', true)
    const res = await write('POST', '/api/sessions/again/unread', { readAt: null, resultAt: null })
    expect(res.status).toBe(409)
    expect(ledger.get('again')!.resultAt).not.toBeNull()
  })
})
