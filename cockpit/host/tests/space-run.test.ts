import { describe, it, expect } from 'vitest'
import { DEFAULT_RUN, changeSpaceRun, parseSpaceRun, runOfRecord } from '../src/domain/space-run.js'
import { newAgentRecord } from '../src/domain/agent-runtime.js'

// What a space's sessions may do and start with (domain/space-run.ts), kept per space next to its subscriptions:
// read from the config leniently, changed from Settings strictly.

describe('a space\'s session settings', () => {
  it('reads a stored one, and nothing from what is not one', () => {
    const run = { start: 'codex', ask: false, chrome: false, codex: { sandboxNetwork: true, reasoningEffort: 'high' } }
    expect(parseSpaceRun(run)).toEqual(run)
    expect(parseSpaceRun(undefined)).toBeUndefined()
    expect(parseSpaceRun('x')).toBeUndefined()
    // A part missing or wrong takes the default for that part only.
    expect(parseSpaceRun({ start: 'nope', ask: 'yes', codex: { reasoningEffort: 'low' } })).toEqual({ ...DEFAULT_RUN, codex: { sandboxNetwork: false, reasoningEffort: 'low' } })
  })

  it('defaults to asking, Chrome on, Codex without network at its default effort, starting with Claude Code', () => {
    expect(DEFAULT_RUN).toEqual({ start: 'claude', ask: true, chrome: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' } })
  })

  it('changes a part of it, refusing what is not a setting', () => {
    expect(changeSpaceRun(DEFAULT_RUN, { ask: false })).toEqual({ run: { ...DEFAULT_RUN, ask: false } })
    expect(changeSpaceRun(DEFAULT_RUN, { codex: { reasoningEffort: 'high' }, start: 'qwen' })).toEqual({ run: { ...DEFAULT_RUN, start: 'qwen', codex: { sandboxNetwork: false, reasoningEffort: 'high' } } })
    expect(changeSpaceRun(DEFAULT_RUN, { start: 'gpt' })).toEqual({ problem: 'start must be one of claude, codex, qwen' })
    expect(changeSpaceRun(DEFAULT_RUN, { ask: 'yes' })).toEqual({ problem: 'ask must be true or false' })
    expect(changeSpaceRun(DEFAULT_RUN, { chrome: 1 })).toEqual({ problem: 'chrome must be true or false' })
    expect(changeSpaceRun(DEFAULT_RUN, { codex: { network: true } })).toEqual({ problem: 'codex.network is not a Codex setting' })
    expect(changeSpaceRun(DEFAULT_RUN, { skills: 'all' })).toEqual({ problem: 'skills is not a session setting of a space' })
    expect(changeSpaceRun(DEFAULT_RUN, null)).toEqual({ problem: 'run must be an object' })
  })

  it('takes an agent\'s values as they were for a space that has none yet', () => {
    const record = { ...newAgentRecord({ agentId: 'ada', folder: '/a/ada', skills: 'all', start: 'codex', ask: false }), chrome: false }
    expect(runOfRecord(record)).toEqual({ start: 'codex', ask: false, chrome: false, codex: { sandboxNetwork: false, reasoningEffort: 'default' } })
    expect(runOfRecord(null)).toEqual(DEFAULT_RUN)
  })
})

describe('the one-time carry of the agents\' settings to their spaces', () => {
  it('gives each space without its own its agent\'s values, once; a space with its own keeps it', async () => {
    const { carriedRuns } = await import('../src/domain/space-run.js')
    const ada = { ...newAgentRecord({ agentId: 'ada', folder: '/a/ada', skills: 'all', start: 'codex', ask: false }), chrome: false }
    const recordOf = (id: string) => (id === 'ada' ? ada : null)
    const own = { start: 'qwen' as const, ask: true, chrome: true, codex: { sandboxNetwork: true, reasoningEffort: 'low' } }
    const config = { token: 't', agent: 'ada', spaces: [{ token: 'u', agent: 'ada' }, { token: 'v', agent: 'ghost' }, { token: 'w', agent: 'ada', run: own }, { token: 'x' }] }
    const next = carriedRuns(config, recordOf)
    expect(next).toEqual({
      ...config,
      mainRun: runOfRecord(ada),
      spaces: [{ token: 'u', agent: 'ada', run: runOfRecord(ada) }, { token: 'v', agent: 'ghost', run: DEFAULT_RUN }, { token: 'w', agent: 'ada', run: own }, { token: 'x', run: DEFAULT_RUN }],
    })
    // Done: nothing more to carry.
    expect(carriedRuns(next!, recordOf)).toBeNull()
  })
})
