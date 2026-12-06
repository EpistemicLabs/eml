import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import './setup-home.js'
import { SessionLedger } from '../src/session-ledger.js'

// A ledger file that cannot be read starts an empty ledger; the log says so, by the error's code alone.
describe('a ledger file that cannot be read', () => {
  const file = join(process.env.EML_COCKPIT_HOME!, 'sessions.json')
  afterEach(() => { vi.restoreAllMocks(); rmSync(file, { force: true }) })
  const logged = () => {
    const lines: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true })
    return lines
  }

  it('is logged when the file is damaged, without its contents', () => {
    writeFileSync(file, '{ "sessions": { "secret-session-id"')
    const lines = logged()
    expect(new SessionLedger().has('secret-session-id')).toBe(false)
    expect(lines).toEqual(['[ledger] sessions.json could not be read (SyntaxError); starting with no sessions\n'])
  })

  it('is not logged for a new home without the file', () => {
    const lines = logged()
    new SessionLedger()
    expect(lines).toEqual([])
  })
})
