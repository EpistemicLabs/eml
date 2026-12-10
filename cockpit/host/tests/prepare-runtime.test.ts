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

// An agent's own folders are old folders: the layout run reads their chats once; nothing links or writes them.
describe("an agent's own folders", () => {
  it('are left alone when a space opens on the agent', async () => {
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
    spaces.onRebind((s) => prepareSpaceRuntime(s, [], () => {}))
    spaces.rebindSpace(space, 'oren', true)
    expect(fs.lstatSync(join(claude, 'projects')).isDirectory()).toBe(true)
    expect(fs.readdirSync(claude).sort()).toEqual(['projects'])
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
