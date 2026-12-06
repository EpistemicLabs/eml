import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the ledger.
const home = mkdtempSync(join(tmpdir(), 'cockpit-ledger-own-temp-'))
process.env.EML_COCKPIT_HOME = home

// A session started while sessions get their own temp folder keeps that for its whole life;
// one started before, or while the switch was off, stays on the system temp.
describe('ledger own temp', () => {
  it('is set at a session\'s first spawn only, when the switch says so, and kept through a resume and a reload', async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const ledger = new SessionLedger()
    let on = true
    ledger.ownTemp = () => on
    ledger.recordSpawn('s1', null, 'bp-eml', 'claude')
    expect(ledger.get('s1')!.ownTemp).toBe(true)
    on = false
    ledger.recordSpawn('s1', 'pane', 'bp-eml', 'claude')
    expect(ledger.get('s1')!.ownTemp).toBe(true)
    ledger.recordSpawn('s2', null, 'bp-eml', 'claude')
    expect(ledger.get('s2')).not.toHaveProperty('ownTemp')
    on = true
    ledger.recordSpawn('s2', null, 'bp-eml', 'claude')
    expect(ledger.get('s2')).not.toHaveProperty('ownTemp')
    const reloaded = new SessionLedger()
    expect(reloaded.get('s1')!.ownTemp).toBe(true)
    expect(reloaded.get('s2')).not.toHaveProperty('ownTemp')
    // The folder is never stored: it follows from the root and the session id.
    const stored = JSON.parse(readFileSync(join(home, 'sessions.json'), 'utf8')) as { sessions: Record<string, Record<string, unknown>> }
    expect(stored.sessions.s1.ownTemp).toBe(true)
    expect(JSON.stringify(stored)).not.toMatch(/tempDir|TMPDIR/)
  })

  it('is off for a session without the hook, and for an old entry or one whose mark is not exactly true', async () => {
    writeFileSync(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: {
      old: { createdAt: '2026-01-01T00:00:00Z', lastAttached: '2026-01-01T00:00:00Z', projectId: 'bp-eml' },
      odd: { createdAt: '2026-01-01T00:00:00Z', lastAttached: '2026-01-01T00:00:00Z', projectId: 'bp-eml', ownTemp: 'yes' },
      own: { createdAt: '2026-01-01T00:00:00Z', lastAttached: '2026-01-01T00:00:00Z', projectId: 'bp-eml', ownTemp: true },
    } }))
    const { SessionLedger } = await import('../src/session-ledger.js')
    const ledger = new SessionLedger()
    expect(ledger.get('old')).not.toHaveProperty('ownTemp')
    expect(ledger.get('odd')).not.toHaveProperty('ownTemp')
    expect(ledger.get('own')!.ownTemp).toBe(true)
    ledger.recordSpawn('fresh', null, 'bp-eml', 'claude')
    expect(ledger.get('fresh')).not.toHaveProperty('ownTemp')
  })
})
