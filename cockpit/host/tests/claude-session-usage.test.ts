import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AgentCredential } from '../src/domain/agent-provider.js'
import type { RuntimeEvent, SessionRuntime } from '../src/domain/session-runtime.js'
import { readSessionUsage, USAGE_METHOD, type UsageSource } from '../src/infrastructure/providers/claude/session-usage.js'
import { fakeOwnRuntime } from './helpers/space-runtime.js'

/**
 * The plan limits a Claude chat session reads once as it starts (infrastructure/providers/claude/session-usage.ts), on
 * its own Query: the adapter against a source that is none, and the session against a fake of the SDK's Query.
 */

// paths.ts reads the home at import time — set it before loading the modules.
process.env.EML_COCKPIT_HOME = mkdtempSync(join(tmpdir(), 'cockpit-claude-session-usage-test-'))

const READ = {
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 2, resets_at: null },
    seven_day: { utilization: 41, resets_at: null },
    extra_usage: { is_enabled: false, monthly_limit: 14000, used_credits: 0, currency: 'EUR', decimal_places: 2 },
  },
}
const WINDOWS = [
  { key: 'five_hour', minutes: 300, model: null, usedPercent: 2, resetsAt: null },
  { key: 'seven_day', minutes: 10080, model: null, usedPercent: 41, resetsAt: null },
]
const EXTRA = { used: 0, limit: 14000, currency: 'EUR', decimals: 2 }

const source = (answer: (opts: unknown) => Promise<unknown>) => {
  const asked: unknown[] = []
  return { asked, source: { [USAGE_METHOD]: (opts: { skipBehaviors: boolean }) => { asked.push(opts); return answer(opts) } } as UsageSource }
}

describe('the usage read of a session', () => {
  it('asks the session for its plan limits without the transcripts, and maps windows and extra usage', async () => {
    const { asked, source: from } = source(async () => READ)
    expect(await readSessionUsage(from, 1000)).toEqual({ windows: WINDOWS, extra: EXTRA })
    expect(asked).toEqual([{ skipBehaviors: true }])
  })

  it('is nothing when Claude Code has no such read, it fails, or it does not answer in time', async () => {
    expect(await readSessionUsage({}, 1000)).toBeNull()
    expect(await readSessionUsage(source(async () => { throw new Error('not signed in') }).source, 1000)).toBeNull()
    expect(await readSessionUsage(source(() => new Promise(() => {})).source, 20)).toBeNull()
    expect(await readSessionUsage(source(async () => ({ rate_limits_available: false, rate_limits: null })).source, 1000)).toBeNull()
  })
})

const sdk = vi.hoisted(() => ({ reads: 0, answer: null as null | (() => Promise<unknown>) }))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: () => {
    const never = new Promise<never>(() => {})
    return {
      [Symbol.asyncIterator]: async function* () { await never },
      initializationResult: async () => ({ models: [], commands: [] }),
      getContextUsage: async () => ({ totalTokens: 0, maxTokens: 1 }),
      close: () => {},
      interrupt: async () => {},
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => {
        sdk.reads += 1
        return sdk.answer ? sdk.answer() : Promise.resolve(READ)
      },
    }
  },
  getSessionMessages: async () => [],
  createSdkMcpServer: () => ({}),
  tool: () => ({}),
}))

let createClaudeSdkRuntimes: typeof import('../src/infrastructure/providers/claude/sdk-runtime.js')['createClaudeSdkRuntimes']

beforeAll(async () => {
  ;({ createClaudeSdkRuntimes } = await import('../src/infrastructure/providers/claude/sdk-runtime.js'))
})

const runtimes: SessionRuntime[] = []
const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve)) }

function start(credential: AgentCredential | null): RuntimeEvent[] {
  const events: RuntimeEvent[] = []
  runtimes.push(createClaudeSdkRuntimes().start({
    sessionId: 's1', resume: false, conversationId: null, mode: null, model: null, cwd: '/work', env: {}, address: 'test', attachmentsDir: '/chat-files/s',
    launch: { bin: 'claude', args: [], env: {} },
    space: { id: 'space', mcpToken: 't', runtime: fakeOwnRuntime({ credential: () => credential }), files: { mcpConfig: '/m', settings: '/s', emlConfig: '/e' } },
    onEvent: (event) => events.push(event),
  }))
  return events
}
const usage = (events: RuntimeEvent[]) => events.filter((event) => event.kind === 'plan_usage')

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()))
  Object.assign(sdk, { reads: 0, answer: null })
})

describe('a Claude chat session as it starts', () => {
  it('reads the plan limits of its sign-in once, and reports them with the extra usage', async () => {
    const events = start({ kind: 'own' })
    await flush()
    expect(sdk.reads).toBe(1)
    expect(usage(events)).toEqual([{ kind: 'plan_usage', windows: WINDOWS, extra: EXTRA }])
  })

  it('reads nothing on a setup-token or an API', async () => {
    start({ kind: 'token', token: 'sk-ant-oat01-fake' })
    start({ kind: 'api', baseUrl: 'https://api.anthropic.com', model: '', apiKey: 'sk-ant-api03-fake', service: 'anthropic' })
    await flush()
    expect(sdk.reads).toBe(0)
  })

  it('goes on as usual when the read fails', async () => {
    sdk.answer = async () => { throw new Error('the read is gone') }
    const events = start({ kind: 'own' })
    await flush()
    expect(sdk.reads).toBe(1)
    expect(usage(events)).toEqual([])
    expect(events.some((event) => event.kind === 'error')).toBe(false)
    expect(events.some((event) => event.kind === 'capabilities')).toBe(true)
  })
})
