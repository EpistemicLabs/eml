import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the host modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-project-lead-'))
process.env.EML_COCKPIT_HOME = home

// The project lead: nothing starts a new one any more; a session recorded as
// one before still gets no task of its own and leaves the project's status.

describe('project lead', () => {
  let lead: typeof import('../src/domain/project-lead.js')
  let SessionLedger: typeof import('../src/session-ledger.js')['SessionLedger']
  let createSessionTask: typeof import('../src/application/session-task.js')['createSessionTask']
  beforeAll(async () => {
    lead = await import('../src/domain/project-lead.js')
    SessionLedger = (await import('../src/session-ledger.js')).SessionLedger
    createSessionTask = (await import('../src/application/session-task.js')).createSessionTask
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('a lead recorded before gets no task and hands off the status', async () => {
    const first = new SessionLedger()
    first.recordSpawn('lead-1', 'pane', 'bp-website', 'claude')
    const file = JSON.parse(JSON.stringify((first as unknown as { data: unknown }).data)) as { sessions: Record<string, Record<string, unknown>> }
    file.sessions['lead-1'].leadOf = { projectId: 'bp-website', day: '2026-11-18' }
    writeFileSync(join(home, 'sessions.json'), JSON.stringify(file))
    const ledger = new SessionLedger()
    expect(ledger.claimLead('lead-1')).toEqual({ projectId: 'bp-website', day: '2026-11-18' })
    const posts: unknown[] = []
    const tasks = createSessionTask({
      ledger, spaces: { resolve: () => ({ shared: false }) as never }, me: 'kim', endTurnTool: () => true,
      brain: () => ({ get: async () => ({}), post: async (...a: unknown[]) => { posts.push(a); return { id: 'x' } } }),
      writer: () => ({ post: async (...a: unknown[]) => { posts.push(a); return { id: 'x' } } }),
    })
    expect(await tasks.context('lead-1')).toBe('')
    expect(posts).toEqual([])
    expect(tasks.handoffBeforeStop('lead-1')).toBe(lead.LEAD_HANDOFF)
  })
})
