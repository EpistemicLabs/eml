import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import './setup-home.js'
import { SessionLedger } from '../src/session-ledger.js'

// Whether the ledger read its file: what is kept for sessions is only cleaned up against a ledger that did.
describe('a ledger that could not read its file', () => {
  const file = join(process.env.EML_COCKPIT_HOME!, 'sessions.json')

  it('says so when the file is damaged', () => {
    writeFileSync(file, '{ "sessions": {')
    expect(new SessionLedger().intact).toBe(false)
  })

  it('is intact without a file (a new home) and with a readable one', () => {
    rmSync(file, { force: true })
    expect(new SessionLedger().intact).toBe(true)
    writeFileSync(file, JSON.stringify({ version: 1, sessions: {} }))
    expect(new SessionLedger().intact).toBe(true)
  })
})
