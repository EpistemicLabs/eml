import { describe, expect, it } from 'vitest'
import { readClaudePlanUsage, USAGE_METHOD, type UsageQuery, type UsageQueryOptions } from '../src/infrastructure/providers/claude/plan-usage-reader.js'

/**
 * The idle read of a Claude Code sign-in's plan limits (infrastructure/providers/claude/plan-usage-reader.ts), against
 * a query that is none: what it asks for, what it makes of the answer, and that the query is always closed.
 */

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
    expect(await readClaudePlanUsage('/subs/sub-1/claude-config', 1000, open)).toEqual({ windows: [{ key: 'five_hour', minutes: 300, model: null, usedPercent: 2, resetsAt: null }] })
    expect(opened).toEqual([{ configDir: '/subs/sub-1/claude-config' }])
    expect(query.asked).toEqual([{ skipBehaviors: true }])
    expect(query.closed).toBe(true)
  })

  it('is nothing when Claude Code has no such read, and the query is closed', async () => {
    const query = new FakeQuery()
    expect(await readClaudePlanUsage('/c', 1000, opener(query).open)).toBeNull()
    expect(query.closed).toBe(true)
  })

  it('is nothing when the read fails, and the query is closed', async () => {
    const query = withUsage(async () => { throw new Error('not signed in') })
    expect(await readClaudePlanUsage('/c', 1000, opener(query).open)).toBeNull()
    expect(query.closed).toBe(true)
  })

  it('is nothing when the read does not answer in time, and the query is closed', async () => {
    const query = withUsage(() => new Promise(() => {}))
    expect(await readClaudePlanUsage('/c', 20, opener(query).open)).toBeNull()
    expect(query.closed).toBe(true)
  })

  it('is nothing for a plan without limits to read', async () => {
    const query = withUsage(async () => ({ rate_limits_available: false, rate_limits: null }))
    expect(await readClaudePlanUsage('/c', 1000, opener(query).open)).toBeNull()
    expect(query.closed).toBe(true)
  })
})
