import { describe, it, expect, beforeAll } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentProvider } from '../src/domain/agent-provider.js'

// Each agent CLI writes its files into an agent's own folders (prepareRuntime) when the agent opens live (a new agent,
// application/agents.ts createAgent) and when a space opens on its runtime (a space moved to it, its record changed).

const home = mkdtempSync(join(tmpdir(), 'cockpit-prepare-runtime-test-'))
process.env.EML_COCKPIT_HOME = home

const prepared: Array<{ id: string; codex?: string }> = []
const provider = {
  id: 'codex',
  label: 'Codex',
  prepareRuntime: (runtime: { id: string; configDirs: Record<string, string> }) => { prepared.push({ id: runtime.id, codex: runtime.configDirs.codex }) },
} as unknown as AgentProvider

describe('prepareRuntime', () => {
  let record: import('../src/domain/agent-runtime.js').AgentRecordV2
  beforeAll(async () => {
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { diskAgentRecords } = await import('../src/infrastructure/agent-records.js')
    record = newAgentRecord({ agentId: 'kira', folder: join(home, 'agents', 'kira'), skills: 'all' })
    diskAgentRecords.create(record)
  })

  it("runs on a new agent's live open, in its own folders", async () => {
    const { hostAgentPorts } = await import('../src/host-agents.js')
    const { AgentBrains } = await import('../src/agents.js')
    const ports = hostAgentPorts({
      agents: new AgentBrains(),
      spaces: () => { throw new Error('no spaces') },
      providers: () => [provider],
      ledger: { list: () => [] },
      isRunning: () => false,
      plugins: async () => undefined,
      brainUrl: 'http://127.0.0.1:1',
      log: () => {},
    })
    prepared.length = 0
    ports.live.open('kira', { brainId: 'b-kira', token: 't-kira' }, record)
    expect(prepared).toEqual([{ id: 'kira', codex: join(home, 'agents', 'kira', 'codex-config') }])
  })

  it('runs when a space is opened on an agent\'s own runtime', async () => {
    const { BrainSpaces, openBrainSpace } = await import('../src/brain-space.js')
    const { prepareSpaceRuntime } = await import('../src/host-agents.js')
    const open = (id: string, main: boolean) => openBrainSpace({
      id, name: id, agent: 'old', main, url: 'http://127.0.0.1:1', token: `t-${id}`, turnHookConfig: join(home, 'turn-hook.json'), mcpUrl: 'http://127.0.0.1:1/mcp', hooksUrl: 'http://127.0.0.1:1/hooks',
    })
    const spaces = new BrainSpaces(open('main', true))
    const space = open('life', false)
    spaces.add(space)
    spaces.onRebind((s) => prepareSpaceRuntime(s, [provider], () => {}))
    prepared.length = 0
    spaces.rebindSpace(space, 'kira', true)
    expect(prepared).toEqual([{ id: 'kira', codex: join(home, 'agents', 'kira', 'codex-config') }])
    // A space whose agent has no runtime of its own is unbound: it has no folders to prepare.
    prepared.length = 0
    spaces.rebindSpace(space, 'old', false)
    expect(prepared).toEqual([])
  })

  it('prepares the folders of the agent\'s record once each, never alpha.1\'s account folders: no session runs there', async () => {
    const { BrainSpaces, openBrainSpace } = await import('../src/brain-space.js')
    const { prepareSpaceRuntime } = await import('../src/host-agents.js')
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { diskAgentRecords } = await import('../src/infrastructure/agent-records.js')
    const folder = join(home, 'agents', 'vela')
    const account = join(folder, 'accounts', 'sub-codex1', 'codex-config')
    diskAgentRecords.create({ ...newAgentRecord({ agentId: 'vela', folder, skills: 'all' }), accounts: { codex: { 'sub-codex1': { configDir: account } } } })
    const open = (id: string, main: boolean) => openBrainSpace({
      id, name: id, agent: 'old', main, url: 'http://127.0.0.1:1', token: `t-${id}`, turnHookConfig: join(home, 'turn-hook.json'), mcpUrl: 'http://127.0.0.1:1/mcp', hooksUrl: 'http://127.0.0.1:1/hooks',
    })
    const spaces = new BrainSpaces(open('main', true))
    const space = open('work', false)
    spaces.add(space)
    spaces.onRebind((s) => prepareSpaceRuntime(s, [provider], () => {}))
    prepared.length = 0
    spaces.rebindSpace(space, 'vela', true)
    expect(prepared).toEqual([{ id: 'vela', codex: join(folder, 'codex-config') }])
  })
})

// Every folder a space can run in for a CLI links its chat folders to the shared ones (infrastructure/subscription-
// folders.ts): an agent's record folder too, where a CLI the space names no subscription for runs, so a switch between
// it and a subscription keeps the chats; but an old folder only while a layout run is in force, a fresh agent's at its
// creation.
describe('the chat links of the folders a space runs in', () => {
  it('leaves an old record folder alone without a layout run in force', async () => {
    const fs = await import('node:fs')
    const { BrainSpaces, openBrainSpace } = await import('../src/brain-space.js')
    const { prepareSpaceRuntime } = await import('../src/host-agents.js')
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { diskAgentRecords } = await import('../src/infrastructure/agent-records.js')
    const record = newAgentRecord({ agentId: 'oren', folder: join(home, 'agents', 'oren'), skills: 'all' })
    diskAgentRecords.create(record)
    const claude = record.harnesses.claude!.configDir
    fs.mkdirSync(join(claude, 'projects', 'p'), { recursive: true })
    fs.writeFileSync(join(claude, 'projects', 'p', 'o1.jsonl'), 'o1')
    const open = (id: string, main: boolean) => openBrainSpace({
      id, name: id, agent: 'old', main, url: 'http://127.0.0.1:1', token: `t-${id}`, turnHookConfig: join(home, 'turn-hook.json'), mcpUrl: 'http://127.0.0.1:1/mcp', hooksUrl: 'http://127.0.0.1:1/hooks',
    })
    const spaces = new BrainSpaces(open('main-o', true))
    const space = open('oren-space', false)
    spaces.add(space)
    spaces.onRebind((s) => prepareSpaceRuntime(s, [], () => {}, { linkOldFolders: false }))
    spaces.rebindSpace(space, 'oren', true)
    expect(fs.lstatSync(join(claude, 'projects')).isDirectory()).toBe(true)
    expect(fs.readdirSync(claude).sort()).toEqual(['projects'])
  })

  it("links a new agent's fresh folders as it opens live, and logs a link that fails", async () => {
    const fs = await import('node:fs')
    const { hostAgentPorts } = await import('../src/host-agents.js')
    const { AgentBrains } = await import('../src/agents.js')
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { diskAgentRecords } = await import('../src/infrastructure/agent-records.js')
    const fresh = newAgentRecord({ agentId: 'pia', folder: join(home, 'agents', 'pia'), skills: 'all' })
    diskAgentRecords.create(fresh)
    for (const h of Object.values(fresh.harnesses)) fs.mkdirSync(h.configDir, { recursive: true })
    // A Qwen folder whose chat folder can't be set aside: a file in its place, in a folder that is read-only.
    const logged: string[] = []
    const ports = hostAgentPorts({
      agents: new AgentBrains(), spaces: () => { throw new Error('no spaces') }, providers: () => [], ledger: { list: () => [] },
      isRunning: () => false, plugins: async () => undefined, brainUrl: 'http://127.0.0.1:1', log: (line) => logged.push(line),
    })
    const qwen = fresh.harnesses.qwen!.configDir
    fs.writeFileSync(join(qwen, 'projects'), 'x')
    fs.chmodSync(qwen, 0o500)
    try {
      ports.live.open('pia', { brainId: 'b-pia', token: 't-pia' }, fresh)
    } finally {
      fs.chmodSync(qwen, 0o700)
    }
    expect(fs.lstatSync(join(fresh.harnesses.claude!.configDir, 'projects')).isSymbolicLink()).toBe(true)
    if (process.platform !== 'win32' && process.getuid?.() !== 0) expect(logged.join('\n')).toMatch(/^qwen folder .*: chats not linked — /)
  })

  it("links an agent's record folders when a space opens on it while a layout run is in force: its chats go into the shared folder", async () => {
    const fs = await import('node:fs')
    const { BrainSpaces, openBrainSpace } = await import('../src/brain-space.js')
    const { prepareSpaceRuntime } = await import('../src/host-agents.js')
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { diskAgentRecords } = await import('../src/infrastructure/agent-records.js')
    const folder = join(home, 'agents', 'lyra')
    const record = newAgentRecord({ agentId: 'lyra', folder, skills: 'all' })
    diskAgentRecords.create(record)
    const claude = record.harnesses.claude!.configDir
    fs.mkdirSync(join(claude, 'projects', 'p'), { recursive: true })
    fs.writeFileSync(join(claude, 'projects', 'p', 'c1.jsonl'), 'c1')
    const open = (id: string, main: boolean) => openBrainSpace({
      id, name: id, agent: 'old', main, url: 'http://127.0.0.1:1', token: `t-${id}`, turnHookConfig: join(home, 'turn-hook.json'), mcpUrl: 'http://127.0.0.1:1/mcp', hooksUrl: 'http://127.0.0.1:1/hooks',
    })
    const spaces = new BrainSpaces(open('main-l', true))
    const space = open('lyra-space', false)
    spaces.add(space)
    spaces.onRebind((s) => prepareSpaceRuntime(s, [], () => {}, { linkOldFolders: true }))
    spaces.rebindSpace(space, 'lyra', true)
    expect(fs.lstatSync(join(claude, 'projects')).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(join(home, 'chats', 'claude', 'projects', 'p', 'c1.jsonl'), 'utf8')).toBe('c1')
    expect(fs.realpathSync(join(record.harnesses.codex!.configDir, 'sessions'))).toBe(fs.realpathSync(join(home, 'chats', 'codex', 'sessions')))
    // Again: nothing changes.
    spaces.rebindSpace(space, 'lyra', true)
    expect(fs.readdirSync(claude).sort()).toEqual(['file-history', 'projects', 'projects.before-link'])
  })
})

// A space moved to another agent (application/agents.ts moveSpaceToAgent): on a subscription of any kind it runs in
// the subscription's folder before and after, so no chat moves; a CLI it names nothing for moves to the agent's folder.
describe('the folders of a space moved to another agent', () => {
  it('are the subscription folders for every kind it names, its new agent\'s record folder for the rest', async () => {
    const { destinationFolders } = await import('../src/host-agents.js')
    const kinds: Record<string, { cli: 'claude' | 'codex' | 'qwen'; kind: 'signin' | 'token' | 'api' }> = {
      'sub-signin000001': { cli: 'claude', kind: 'signin' }, 'sub-api000000001': { cli: 'codex', kind: 'api' },
    }
    const store = { get: (id: string) => kinds[id] }
    const to = destinationFolders({ claude: join(home, 'agents', 'b', 'claude-config'), codex: join(home, 'agents', 'b', 'codex-config'), qwen: join(home, 'agents', 'b', 'qwen-config') },
      { claude: 'sub-signin000001', codex: 'sub-api000000001', qwen: null }, store)
    expect(to).toEqual({
      claude: join(home, 'subscriptions', 'sub-signin000001', 'claude-config'),
      codex: join(home, 'subscriptions', 'sub-api000000001', 'codex-config'),
      qwen: join(home, 'agents', 'b', 'qwen-config'),
    })
  })
})

// A space opened on another runtime (a switch of its subscriptions, another agent) has its plugin servers written into
// the Codex and Qwen Code homes it runs in now, at once (index.ts writes them with followRebinds).
describe('the plugin servers after a rebind', () => {
  it('are written again for every rebind, a failure logged', async () => {
    const { followRebinds } = await import('../src/host-agents.js')
    const listeners: Array<(space: unknown) => void> = []
    const spaces = { onRebind: (listener: (space: never) => void) => { listeners.push(listener as (space: unknown) => void); return () => {} } }
    let writes = 0
    const logged: string[] = []
    followRebinds(spaces, async () => { writes += 1; if (writes === 2) throw new Error('disk full') }, (line) => logged.push(line))
    listeners[0]({})
    listeners[0]({})
    await new Promise((resolve) => setImmediate(resolve))
    expect(writes).toBe(2)
    expect(logged).toEqual(['plugins: Codex and Qwen config — disk full'])
  })
})
