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
    record = newAgentRecord({ agentId: 'kira', login: 'home', folder: join(home, 'agents', 'kira'), skills: 'all' })
    diskAgentRecords.create(record)
  })

  it("runs on a new agent's live open, in its own folders", async () => {
    const { hostAgentPorts } = await import('../src/host-agents.js')
    const { AgentBrains } = await import('../src/agents.js')
    const ports = hostAgentPorts({
      agents: new AgentBrains(),
      spaces: () => { throw new Error('no spaces') },
      providers: () => [provider],
      ledger: { list: () => [], setLoginId: () => {} },
      isRunning: () => false,
      plugins: async () => undefined,
      brainUrl: 'http://127.0.0.1:1',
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
    // a space opened on a login's runtime has no own folders to prepare
    prepared.length = 0
    spaces.rebindSpace(space, 'old', false)
    expect(prepared).toEqual([])
  })

  it('reads the Qwen Code endpoint of the login an agent\'s record names, for Settings › Agents', async () => {
    const { hostAgentPorts } = await import('../src/host-agents.js')
    const { AgentBrains } = await import('../src/agents.js')
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { qwenSettings } = await import('../src/infrastructure/providers/qwen/settings.js')
    const { loginById } = await import('../src/paths.js')
    const ports = hostAgentPorts({
      agents: new AgentBrains(),
      spaces: () => { throw new Error('no spaces') },
      providers: () => [provider],
      ledger: { list: () => [], setLoginId: () => {} },
      isRunning: () => false,
      plugins: async () => undefined,
      brainUrl: 'http://127.0.0.1:1',
    })
    const onWork = newAgentRecord({ agentId: 'vela', login: 'work', folder: join(home, 'agents', 'vela'), skills: 'all' })
    expect(ports.live.qwenEndpoint(onWork)).toBeNull()
    expect(qwenSettings.write({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3.8:9b' }, loginById('work'))).toBeNull()
    expect(ports.live.qwenEndpoint(onWork)).toEqual({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3.8:9b' })
    // The home login has none: an agent there has none either.
    expect(ports.live.qwenEndpoint({ ...onWork, login: 'home' })).toBeNull()
    // An agent without a Qwen Code folder has no endpoint to show.
    const { qwen: _qwen, ...others } = onWork.harnesses
    expect(ports.live.qwenEndpoint({ ...onWork, harnesses: others })).toBeNull()
  })
})
