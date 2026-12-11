import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the ledger.
process.env.EML_COCKPIT_HOME = mkdtempSync(join(tmpdir(), 'cockpit-ledger-shows-work-'))

// The host's start sweep forgets sessions that never ran a turn. A transcript the agent CLI deleted
// (Claude Code after 30 days) must not make a session that worked look like one that never did.
describe('ledgerShowsWork', () => {
  const entry = async (id: string, worker = false, task: string | null = null, greeted = false) => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const ledger = new SessionLedger()
    ledger.recordSpawn(id, null, 'bp-eml', 'claude', worker, task, null, greeted)
    return { ledger, get: () => ledger.get(id)! }
  }

  it('is false for a session opened and left without a word', async () => {
    const { ledgerShowsWork } = await import('../src/session-ledger.js')
    expect(ledgerShowsWork((await entry('s-empty')).get())).toBe(false)
  })

  it('is true for a worker, a task run, a greeted session, or one that named itself or reported', async () => {
    const { ledgerShowsWork } = await import('../src/session-ledger.js')
    expect(ledgerShowsWork((await entry('s-worker', true)).get())).toBe(true)
    expect(ledgerShowsWork((await entry('s-task', false, 'task-1')).get())).toBe(true)
    expect(ledgerShowsWork((await entry('s-greeted', false, null, true)).get())).toBe(true)
    const titled = await entry('s-titled')
    titled.ledger.setAgentTitle('s-titled', 'Voice callback options')
    expect(ledgerShowsWork(titled.get())).toBe(true)
    const flagged = await entry('s-flagged')
    flagged.ledger.setAttention('s-flagged', { kind: 'question', reason: 'A or B?' })
    expect(ledgerShowsWork(flagged.get())).toBe(true)
  })
})
