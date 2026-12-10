import { describe, it, expect } from 'vitest'
import { ProtocolError, type OpenedOp, type TeamOp } from '@engramprotocol/protocol'
import { CROSSINGS_SINCE, checkCrossing } from '../src/sync/crossing'

// The crossing before an update (decision shared-brain-crossing-before-update):
// what a replica accepts as one. The replica tests play crossings through at
// this schema; here the gate itself.

const crossing = (schema: number, args: unknown = {}): OpenedOp =>
  ({ envelope: { call: 'brain.crossing', schema, args } as unknown as TeamOp, payload: '', sig: '', epoch: 0 })

describe('a crossing', () => {
  it('exists from brain schema 29 on: one stamped lower is refused, as the builds of schema 28 refused it', () => {
    expect(CROSSINGS_SINCE).toBe(29)
    expect(() => checkCrossing(crossing(28), 27)).toThrow(ProtocolError)
    expect(() => checkCrossing(crossing(28), 27)).toThrow('a crossing is stamped with brain schema 29 or newer, not 28')
  })

  it('moves the brain past the schema of its latest snapshot, with empty args', () => {
    expect(() => checkCrossing(crossing(29), 28)).not.toThrow()
    expect(() => checkCrossing(crossing(29), 29)).toThrow('a crossing moves the brain to a newer schema than 29, not to 29')
    expect(() => checkCrossing(crossing(29), null)).toThrow(ProtocolError)
    expect(() => checkCrossing(crossing(29, { schema: 29 }), 28)).toThrow('a crossing takes no args')
    expect(() => checkCrossing(crossing(29, []), 28)).toThrow('a crossing takes no args')
  })
})
