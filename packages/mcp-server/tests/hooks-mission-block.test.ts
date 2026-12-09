import { describe, it, expect } from 'vitest'
import { missionBlockHook, trimSummary, MISSION_BLOCK_BUDGET_CHARS } from '../src/hooks/mission-block'

const CFG = { EML_URL: 'http://brain.test', EML_API_TOKEN: 't' }
const ENV = { EML_MISSION_SCOPE: 'mission.demo' }
const BUDGET = {
  limit: 10_000, chars: 40, tasks_title_only: 0, tasks_left_out: 0, log_left_out: false,
  situational_title_only: 0, always_title_only: 0, rules_left_out: 0, fits: true,
}

function fakeBrain(status = 200, seen: Array<{ url: string; body: unknown }> = []): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    seen.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) })
    if (status !== 200) return new Response(JSON.stringify({ error: 'x' }), { status })
    return new Response(JSON.stringify({ markdown: '# Mission — mission.demo (Demo)', open_tasks: 3, pending_reviews: 1, legacy: 0, budget: BUDGET }), { status: 200 })
  }) as typeof fetch
}

describe('hook mission-block', () => {
  it('delivers the block for EML_MISSION_SCOPE within the Claude Code budget', async () => {
    const seen: Array<{ url: string; body: unknown }> = []
    const r = await missionBlockHook(CFG, { source: 'startup' }, ENV, fakeBrain(200, seen))
    expect(r.output).toBe('# Mission — mission.demo (Demo)')
    expect(r.log).toMatch(/OK mission\.demo startup chars=\d+ trim=none tasks=3 reviews=1 legacy=0/)
    expect(seen[0]).toEqual({ url: 'http://brain.test/mission-block', body: { scope: 'mission.demo', budget: MISSION_BLOCK_BUDGET_CHARS } })
    // The block plus the newline runHook prints stays within Claude Code's 10,000.
    expect(MISSION_BLOCK_BUDGET_CHARS + 1).toBe(10_000)
  })

  it('delivers on every session start source — it keeps no state', async () => {
    for (const source of ['startup', 'resume', 'compact', 'clear', 'startup']) {
      const r = await missionBlockHook(CFG, { source }, ENV, fakeBrain())
      expect(r.output, source).toContain('# Mission')
      expect(r.log).toContain(` ${source} `)
    }
  })

  it('reads a session started before schema 28: EML_PROJECT_SCOPE=project.<id> is mission.<id>', async () => {
    const seen: Array<{ url: string; body: unknown }> = []
    await missionBlockHook(CFG, { source: 'resume' }, { EML_PROJECT_SCOPE: 'project.demo' }, fakeBrain(200, seen))
    expect(seen[0]).toMatchObject({ url: 'http://brain.test/mission-block', body: { scope: 'mission.demo' } })
  })

  it('is silent without a mission scope — it never guesses one from the working directory', async () => {
    const seen: Array<{ url: string; body: unknown }> = []
    for (const env of [{}, { EML_MISSION_SCOPE: 'global' }, { EML_MISSION_SCOPE: 'mission.x; rm' }]) {
      expect((await missionBlockHook(CFG, { source: 'startup' }, env, fakeBrain(200, seen))).output).toBe('')
    }
    expect(seen).toHaveLength(0)
  })

  it('says nothing for a mission the brain does not know', async () => {
    const r = await missionBlockHook(CFG, { source: 'startup' }, ENV, fakeBrain(404))
    expect(r).toEqual({ output: '', log: 'mission-block: no mission mission.demo in the brain (startup)' })
  })

  it('stays silent on a failure or without a config', async () => {
    const down = (async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch
    expect((await missionBlockHook(CFG, { source: 'startup' }, ENV, down)).output).toBe('')
    expect((await missionBlockHook(CFG, { source: 'startup' }, ENV, fakeBrain(500))).output).toBe('')
    expect((await missionBlockHook(null, { source: 'startup' }, ENV, fakeBrain())).output).toBe('')
  })
})

describe('trimSummary', () => {
  it('names what gave way, per kind', () => {
    expect(trimSummary(BUDGET)).toBe('trim=none')
    expect(trimSummary({ ...BUDGET, tasks_title_only: 10, tasks_left_out: 2, log_left_out: true })).toBe('trim=tasks_title_only:10,tasks_left_out:2,log_left_out:1')
    expect(trimSummary({ ...BUDGET, fits: false })).toBe('trim=OVER-BUDGET limit=10000')
    expect(trimSummary(undefined)).toBe('trim=unknown')
  })
})
