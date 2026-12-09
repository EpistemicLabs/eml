import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentProvider, SessionSpace } from '../src/domain/agent-provider.js'
import type { SpawnRequest } from '../src/domain/spawn-request.js'
import { fakeOwnRuntime } from './helpers/space-runtime.js'

// paths.ts reads the home at import time — set it before loading the host modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-codex-workers-'))
process.env.EML_COCKPIT_HOME = home

/**
 * Where a Codex worker runs and whether it gets an address: in the chat, with an address; a worker with tool limits
 * never, since Codex cannot hold them.
 */

const space: SessionSpace = { id: 'main', mcpToken: 't', runtime: fakeOwnRuntime(), files: { mcpConfig: '/m.json', settings: '/s.json', emlConfig: '/e' } }
const request: SpawnRequest = { id: 'w1', projectId: 'bp-eml', prompt: 'do it', title: null, fromSessionId: 'requester', createdAt: '', provider: 'codex' }
const limited = { ...request, toolProfile: { deniedTools: ['Bash'], mcpServers: null } }

describe('Codex workers', () => {
  let codex: AgentProvider
  let mods: {
    workerInChat: typeof import('../src/application/start-worker.js')['workerInChat']
    StartWorker: typeof import('../src/application/start-worker.js')['StartWorker']
    MIN_FREE_MEMORY: number
    SessionLedger: typeof import('../src/session-ledger.js')['SessionLedger']
    SpawnQueue: typeof import('../src/spawn-queue.js')['SpawnQueue']
    sessionAddress: typeof import('../src/session-address.js')['sessionAddress']
  }
  beforeAll(async () => {
    codex = (await import('../src/infrastructure/providers/codex/index.js')).createCodexProvider()
    const startWorker = await import('../src/application/start-worker.js')
    mods = {
      workerInChat: startWorker.workerInChat,
      StartWorker: startWorker.StartWorker,
      MIN_FREE_MEMORY: startWorker.MIN_FREE_MEMORY,
      SessionLedger: (await import('../src/session-ledger.js')).SessionLedger,
      SpawnQueue: (await import('../src/spawn-queue.js')).SpawnQueue,
      sessionAddress: (await import('../src/session-address.js')).sessionAddress,
    }
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  /** StartWorker as the host wires it (index.ts): the request's provider decides through workerInChat. */
  const starter = () => {
    const started: string[] = []
    const worker = new mods.StartWorker({
      chat: { startWorker: () => { started.push('chat'); return null } },
      runsInChat: (asked) => mods.workerInChat(codex, asked),
      freeMemory: () => mods.MIN_FREE_MEMORY,
      log: () => {},
    })
    return { worker, started }
  }

  it('run in the chat', () => {
    expect(mods.workerInChat(codex, request)).toBe(true)
    const chat = starter()
    // A session's worker, a job's run, a task run: each starts on the host in the chat, a pane only joins.
    // The host's own requests too.
    for (const origin of [{}, { fromSessionId: null, origin: 'job' as const }, { fromSessionId: null, origin: 'runner' as const }, { fromSessionId: null }]) {
      expect(chat.worker.start({ ...request, ...origin })).toBeNull()
    }
    expect(chat.started).toEqual(['chat', 'chat', 'chat', 'chat'])
  })

  it('with tool limits stay refused: Codex cannot hold them', () => {
    expect(mods.workerInChat(codex, limited)).toBe(false)
    const { worker, started } = starter()
    expect(worker.start(limited)).toBe('a tool profile needs the chat runtime')
    expect(started).toEqual([])
  })
})
