import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the ledger.
process.env.EML_COCKPIT_HOME = mkdtempSync(join(tmpdir(), 'cockpit-ledger-rewind-'))

// A rewound conversation goes on from its rewind point until the next message lands, also across a host restart.
describe('ledger: a pending rewind', () => {
  it('is kept through a reload, and cleared for good', async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const ledger = new SessionLedger()
    ledger.recordSpawn('s1', null, 'bp-eml', 'claude', false, null, null)
    ledger.setPendingRewind('s1', { messageId: 'u2', point: { at: 'a1', dropsTurn: 'u2' } })
    expect(new SessionLedger().get('s1')!.pendingRewind).toEqual({ messageId: 'u2', point: { at: 'a1', dropsTurn: 'u2' } })
    ledger.setPendingRewind('s1', { messageId: 'u1', point: { at: null } })
    expect(new SessionLedger().get('s1')!.pendingRewind).toEqual({ messageId: 'u1', point: { at: null } })
    ledger.setPendingRewind('s1', null)
    expect(new SessionLedger().get('s1')!.pendingRewind).toBeUndefined()
  })

  it('outlives the spawn that starts the session again at it', async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const ledger = new SessionLedger()
    ledger.recordSpawn('s2', null, 'bp-eml', 'claude', false, null, null)
    ledger.setPendingRewind('s2', { messageId: 'u2', point: { at: 'a1' } })
    ledger.recordSpawn('s2', 'pane', 'bp-eml', 'claude', false, null, null)
    expect(ledger.get('s2')!.pendingRewind).toEqual({ messageId: 'u2', point: { at: 'a1' } })
  })

  it('is absent from an entry written without it, and from one whose field is broken', async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const file = join(process.env.EML_COCKPIT_HOME!, 'sessions.json')
    new SessionLedger().recordSpawn('old', null, 'bp-eml', 'claude', false, null, null)
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { sessions: Record<string, Record<string, unknown>> }
    expect(stored.sessions.old).not.toHaveProperty('pendingRewind')
    stored.sessions.broken = { ...stored.sessions.old, pendingRewind: { messageId: 7, point: null } }
    writeFileSync(file, JSON.stringify(stored))
    const ledger = new SessionLedger()
    expect(ledger.get('old')).toBeDefined()
    expect(ledger.get('old')!.pendingRewind).toBeUndefined()
    expect(ledger.get('broken')!.pendingRewind).toBeUndefined()
  })

  it('does nothing for a session it does not know', async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const ledger = new SessionLedger()
    ledger.setPendingRewind('unknown', { messageId: 'u1', point: { at: null } })
    expect(ledger.get('unknown')).toBeUndefined()
  })
})
