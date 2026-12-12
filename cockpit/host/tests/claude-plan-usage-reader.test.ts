import { describe, expect, it } from 'vitest'
import { readClaudePlanUsage, USAGE_METHOD, type UsageQuery, type UsageQueryOptions } from '../src/infrastructure/providers/claude/plan-usage-reader.js'

/**
 * The idle read of a Claude Code sign-in's plan limits (infrastructure/providers/claude/plan-usage-reader.ts), against
 * a query that is none: what it asks for, what it makes of the answer, and that the query is always closed.
 */

// The environment a session starts from (pty-bridge.ts baseAgentEnv): what the host passes in.
const BASE = { PATH: '/usr/bin', HOME: '/home/someone', LANG: 'C.UTF-8' }

class FakeQuery {
  closed = false
  asked: unknown[] = []
  close(): void { this.closed = true }
}

/** A query factory handing out `query`, and what it was opened with. */
function opener(query: UsageQuery & FakeQuery) {
  const opened: UsageQueryOptions[] = []
  return { opened, open: (options: UsageQueryOptions) => { opened.push(options); return query } }
}

const withUsage = (answer: (opts: unknown) => Promise<unknown>) => {
  const query = new FakeQuery()
  return Object.assign(query, { [USAGE_METHOD]: (opts: unknown) => { query.asked.push(opts); return answer(opts) } })
}

describe('the idle read of a Claude Code sign-in', () => {
  it('reads the plan limits in the folder, without the transcripts, and closes the query', async () => {
    const query = withUsage(async () => ({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 2, resets_at: null } } }))
    const { open, opened } = opener(query)
    expect(await readClaudePlanUsage('/subs/sub-1/claude-config', BASE, 1000, open)).toEqual({ windows: [{ key: 'five_hour', minutes: 300, model: null, usedPercent: 2, resetsAt: null }] })
    expect(opened).toEqual([{ configDir: '/subs/sub-1/claude-config', env: { ...BASE, CLAUDE_CONFIG_DIR: '/subs/sub-1/claude-config' } }])
    expect(query.asked).toEqual([{ skipBehaviors: true }])
    expect(query.closed).toBe(true)
  })

  it('never hands on the host\'s own key, token or endpoint: only the environment a session starts from', async () => {
    const secrets = { ANTHROPIC_API_KEY: 'sk-ant-api03-host', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-host', ANTHROPIC_BASE_URL: 'https://gateway.example' }
    const saved = Object.fromEntries(Object.keys(secrets).map((key) => [key, process.env[key]]))
    Object.assign(process.env, secrets)
    try {
      const { open, opened } = opener(withUsage(async () => ({ rate_limits_available: false })))
      await readClaudePlanUsage('/c', BASE, 1000, open)
      expect(opened[0].env).toEqual({ ...BASE, CLAUDE_CONFIG_DIR: '/c' })
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('is nothing when Claude Code has no such read, and the query is closed', async () => {
    const query = new FakeQuery()
    expect(await readClaudePlanUsage('/c', BASE, 1000, opener(query).open)).toBeNull()
    expect(query.closed).toBe(true)
  })

  it('is nothing when the read fails, and the query is closed', async () => {
    const query = withUsage(async () => { throw new Error('not signed in') })
    expect(await readClaudePlanUsage('/c', BASE, 1000, opener(query).open)).toBeNull()
    expect(query.closed).toBe(true)
  })

  it('is nothing when the read does not answer in time, and the query is closed', async () => {
    const query = withUsage(() => new Promise(() => {}))
    expect(await readClaudePlanUsage('/c', BASE, 20, opener(query).open)).toBeNull()
    expect(query.closed).toBe(true)
  })

  it('is nothing for a plan without limits to read', async () => {
    const query = withUsage(async () => ({ rate_limits_available: false, rate_limits: null }))
    expect(await readClaudePlanUsage('/c', BASE, 1000, opener(query).open)).toBeNull()
    expect(query.closed).toBe(true)
  })
})
