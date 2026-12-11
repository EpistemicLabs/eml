import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the ledger.
process.env.EML_COCKPIT_HOME = mkdtempSync(join(tmpdir(), 'cockpit-ledger-journal-seen-'))

// What a session has seen of its task's journal (application/journal-news.ts) survives a restart and a respawn.
describe('ledger journal seen', () => {
  it('is kept through a respawn and a reload', async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const ledger = new SessionLedger()
    ledger.recordSpawn('s1', null, 'bp-eml', 'claude', false, 't1', null)
    expect(ledger.get('s1')!.journalSeen).toBeUndefined()
    ledger.setJournalSeen('s1', { taskId: 't1', ids: ['e1', 'e2'], floor: '2026-12-10T10:00:00.000Z' })
    ledger.recordSpawn('s1', 'pane', 'bp-eml', 'claude', false, null, null)
    expect(ledger.get('s1')!.journalSeen).toEqual({ taskId: 't1', ids: ['e1', 'e2'], floor: '2026-12-10T10:00:00.000Z' })
    expect(new SessionLedger().get('s1')!.journalSeen).toEqual({ taskId: 't1', ids: ['e1', 'e2'], floor: '2026-12-10T10:00:00.000Z' })
    ledger.setJournalSeen('nobody', { taskId: 't1', ids: [] })
    expect(new SessionLedger().get('nobody')).toBeUndefined()
  })

  it('loads old files without it, and leaves out what is not one', async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const ledger = new SessionLedger()
    ledger.recordSpawn('old', null, 'bp-eml', 'claude', false, 't1', null)
    ledger.recordSpawn('bad', null, 'bp-eml', 'claude', false, 't1', null)
    ledger.recordSpawn('mixed', null, 'bp-eml', 'claude', false, 't1', null)
    const file = join(process.env.EML_COCKPIT_HOME!, 'sessions.json')
    const data = JSON.parse(readFileSync(file, 'utf8')) as { sessions: Record<string, Record<string, unknown>> }
    delete data.sessions.old.journalSeen
    data.sessions.bad.journalSeen = { taskId: 7, ids: 'e1' }
    data.sessions.mixed.journalSeen = { taskId: 't1', ids: ['e1', 3, ''], floor: 5 }
    writeFileSync(file, JSON.stringify(data))
    const loaded = new SessionLedger()
    expect(loaded.get('old')!.journalSeen).toBeUndefined()
    expect(loaded.get('bad')!.journalSeen).toBeUndefined()
    expect(loaded.get('mixed')!.journalSeen).toEqual({ taskId: 't1', ids: ['e1'] })
  })
})
