import { describe, expect, it } from 'vitest'
import './setup-home.js'
import { SessionLedger } from '../src/session-ledger.js'

describe('what else is kept for a session', () => {
  it('goes with it, once, and only for a session there was', () => {
    const ledger = new SessionLedger()
    const gone: string[] = []
    ledger.onRemoved = (id) => gone.push(id)
    ledger.recordSpawn('s1', null, 'p1', 'claude', false, null, null)
    ledger.remove('s1')
    ledger.remove('s1')
    expect(gone).toEqual(['s1'])
  })
})
