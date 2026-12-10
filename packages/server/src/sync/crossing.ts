import { ProtocolError, type OpenedOp } from '@engramprotocol/protocol'

// --- The crossing before an update (decision shared-brain-crossing-before-update) ---
//
// A cockpit about to install an update to a newer brain schema writes
// `brain.crossing {}`, stamped with that schema, into each live shared brain:
// every cockpit of an older schema stops at it, so nobody writes older-schema
// entries between one member's migration and their first checkpoint at the
// new schema (PROTOCOL.md §10).

/**
 * The first brain schema a crossing can be stamped with. A replica of schema
 * 28 decides every crossing as the schema-28 builds before it did — one
 * stamped 28 or lower is a rejected entry (they rejected it as an unknown
 * command), a newer one stops it — so within a schema what a replica decides
 * does not change.
 */
export const CROSSINGS_SINCE = 29

/**
 * Checks an opened `brain.crossing`: stamped with a schema crossings exist
 * in, newer than the brain's state is at (`stateSchema`, its latest
 * snapshot's), with empty args. Throws ProtocolError: the entry is kept as
 * rejected.
 */
export function checkCrossing(opened: OpenedOp, stateSchema: number | null): void {
  checkCrossingSince(opened, stateSchema, CROSSINGS_SINCE)
}

/** checkCrossing with the first schema crossings exist in as a parameter — what the tests of this schema run it with. */
export function checkCrossingSince(opened: OpenedOp, stateSchema: number | null, since: number): void {
  const { args, schema } = opened.envelope
  if (schema < since) throw new ProtocolError(`a crossing is stamped with brain schema ${since} or newer, not ${schema}`)
  if (args === null || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length > 0) throw new ProtocolError('a crossing takes no args')
  if (stateSchema === null || schema <= stateSchema) throw new ProtocolError(`a crossing moves the brain to a newer schema than ${stateSchema ?? 'none'}, not to ${schema}`)
}
