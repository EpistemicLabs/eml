import { describe, it, expect, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { newBrainKey, newDeviceKeys, ready, wrapKey } from '@engramprotocol/protocol'
import { EML, CURRENT_BRAIN_SCHEMA_VERSION } from '@engramprotocol/core'
import { verify } from '../../core/src/log/rebuild'
import { validNote } from '../../core/tests/fixtures'
import { Replica } from '../src/sync/replica'
import { BRAIN, OTHER, Team, json, person, time } from './team'

// v0.21 replica (spec team-brain-sync-client-spec §4): a shared brain takes
// the entries its relay delivers. The test plays the relay: records built with
// the protocol package, delivered at the next seq, a second apart.

/** A team whose genesis the replica took, holding the epoch-0 key. */
function founded(): Team {
  const team = new Team()
  expect(team.deliver(team.genesis())).toMatchObject({ kind: 'applied' })
  team.replica.addKey(team.wrapped(0))
  return team
}

/** A founded team whose log began at the schema before this one: the file is migrated, the log has no checkpoint of this schema yet. */
function migrated(): Team {
  const team = founded()
  team.db.prepare('UPDATE op_snapshots SET schema = ? WHERE seq = 1').run(CURRENT_BRAIN_SCHEMA_VERSION - 1)
  return team
}

const titles = (db: Database.Database): string[] =>
  (db.prepare(`SELECT title FROM engrams WHERE title LIKE 't-%' ORDER BY title`).all() as Array<{ title: string }>).map(r => r.title)
const entries = (db: Database.Database) => db.prepare('SELECT seq, op_id, rejected FROM op_log ORDER BY seq').all() as Array<{ seq: number, op_id: string | null, rejected: string | null }>

// crossings exist from brain schema 29 on (crossing.ts); here they do from this schema, so a crossing to it can be played through
vi.mock('../src/sync/crossing', async (original) => {
  const mod = await original<typeof import('../src/sync/crossing')>()
  const { CURRENT_BRAIN_SCHEMA_VERSION: current } = await import('@engramprotocol/core')
  return { ...mod, checkCrossing: (opened: Parameters<typeof mod.checkCrossing>[0], stateSchema: number | null) => mod.checkCrossingSince(opened, stateSchema, current) }
})

// libsodium is loaded before collection, so a describe body may build keys too.
await ready()

describe('the replica', () => {
  it('replays a log from its genesis: the genesis, members, a rotation and their writes', () => {
    const team = founded()
    const ava = person('ava')
    expect(team.deliver(team.write(team.owner, 't-juno'))).toMatchObject({ kind: 'applied' })
    expect(team.deliver(team.addMember(ava))).toMatchObject({ kind: 'applied' })
    expect(team.deliver(team.write(ava, 't-ava'))).toMatchObject({ kind: 'applied' })
    expect(team.deliver(team.rotate())).toMatchObject({ kind: 'applied' })
    team.replica.addKey(team.wrapped(1))
    expect(team.deliver(team.write(ava, 't-ava-1'))).toMatchObject({ kind: 'applied' })
    expect(titles(team.db)).toEqual(['t-ava', 't-ava-1', 't-juno'])
    const byAva = team.db.prepare(`SELECT ingested_by FROM engrams WHERE title = 't-ava'`).get() as { ingested_by: string }
    expect(byAva.ingested_by).toBe('ava')
    expect(entries(team.db).every(e => e.rejected === null)).toBe(true)
    expect(verify(team.db)).toMatchObject({ ok: true, entries: 6 })
    expect(EML.fromConnection(team.db, 'test').brainId()).toBe(BRAIN)
    expect(team.replica.state).toEqual({ kind: 'live' })
  })

  it('waits for the key of the current epoch, writes nothing, and goes on once the key is there', () => {
    const team = new Team()
    expect(team.deliver(team.genesis())).toMatchObject({ kind: 'applied' })
    const write = team.write(team.owner, 't-later')
    expect(team.deliver(write)).toEqual({ kind: 'waiting', epoch: 0 })
    expect(team.replica.state).toEqual({ kind: 'waiting', epoch: 0 })
    expect(team.head).toBe(1)
    team.replica.addKey(team.wrapped(0))
    expect(team.deliver(write)).toMatchObject({ kind: 'applied' })
    expect(team.replica.state).toEqual({ kind: 'live' })
  })

  it('refuses a key that is not the log\'s, or not wrapped for this device', () => {
    const team = founded()
    const stranger = newBrainKey(0)
    const forged = json(wrapKey(team.set, stranger, team.owner.device.sign.publicKey, team.owner.device.sign))
    expect(() => team.replica.addKey(forged)).toThrow(/not the key the log names/)
    expect(() => team.replica.addKey(team.wrapped(0, newDeviceKeys()))).toThrow()
  })

  describe('keeps as rejected, in the chain and changing nothing', () => {
    it('a record whose op_id is in the log already, unopened', () => {
      const team = founded()
      const write = team.write(team.owner, 't-once')
      expect(team.deliver(write)).toMatchObject({ kind: 'applied' })
      const again = team.deliver(write)
      expect(again).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^DUPLICATE: /) })
      const dup = team.db.prepare('SELECT op_id, payload, signature FROM op_log WHERE seq = 3').get() as { op_id: string, payload: string, signature: Buffer | null }
      expect(dup.op_id).toBe(write.op_id)
      expect(JSON.parse(dup.payload)).toEqual(write)
      expect(dup.signature).toBeNull()
      expect(titles(team.db)).toEqual(['t-once'])
    })

    it('a record that does not open, with its op_id only when it is one', () => {
      const team = founded()
      const garbled = { ...team.write(team.owner, 't-garbled'), ct: 'AAAA' }
      expect(team.deliver(garbled)).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^UNOPENABLE: /) })
      const nameless = { ...team.write(team.owner, 't-nameless'), op_id: 'not-a-uuid' }
      expect(team.deliver(nameless)).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^UNOPENABLE: /) })
      expect(entries(team.db).slice(1).map(e => e.op_id)).toEqual([garbled.op_id, null])
      expect(team.deliver(team.write(team.owner, 't-after'))).toMatchObject({ kind: 'applied' })
      expect(titles(team.db)).toEqual(['t-after'])
      expect(verify(team.db)).toMatchObject({ ok: true, entries: 4 })
    })

    it('a sealed record under an older epoch, unopened, though this device holds that key', () => {
      const team = founded()
      expect(team.deliver(team.rotate())).toMatchObject({ kind: 'applied' })
      team.replica.addKey(team.wrapped(1))
      const stale = team.write(team.owner, 't-stale', { epoch: 0 })
      expect(team.deliver(stale)).toEqual({ kind: 'rejected', why: 'REFUSED: the op is sealed under epoch 0, the brain is at 1' })
      const kept = team.db.prepare('SELECT payload FROM op_log WHERE seq = 3').get() as { payload: string }
      expect(JSON.parse(kept.payload)).toEqual(stale)
      expect(titles(team.db)).toEqual([])
    })

    it('a sealed record under an epoch the log has not reached', () => {
      const team = founded()
      team.keys.push(newBrainKey(1))
      expect(team.deliver(team.write(team.owner, 't-ahead', { epoch: 1 }))).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^REFUSED: .*epoch 1, the brain is at 0/) })
    })

    it('an op whose author is not allowed: a handle that is not its member\'s, a device that is no member\'s', () => {
      const team = founded()
      expect(team.deliver(team.write(team.owner, 't-posing', { handle: 'ava' }))).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^REFUSED: .*handle/) })
      expect(team.deliver(team.write(person('mallory'), 't-stranger'))).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^REFUSED: .*not a current device/) })
      expect(titles(team.db)).toEqual([])
    })

    it('a membership record the member set does not allow', () => {
      const team = founded()
      const ava = person('ava')
      expect(team.deliver(team.addMember(ava))).toMatchObject({ kind: 'applied' })
      expect(team.deliver(team.addMember(ava))).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^REFUSED: .*member already/) })
    })

    it('an op stamped with an older brain schema in a log that began at this one is applied, as v0.21.4 does', () => {
      // within a schema what a replica decides does not change: v0.21.4 does not look at an op's schema below its own
      const team = founded()
      expect(team.deliver(team.write(team.owner, 't-stamped-older', { schema: CURRENT_BRAIN_SCHEMA_VERSION - 1 }))).toMatchObject({ kind: 'applied' })
      expect(titles(team.db)).toEqual(['t-stamped-older'])
    })

    it('a checkpoint right after the state it names, by another member\'s device: compared, and it counts', () => {
      const team = founded()
      const mira = person('mira')
      expect(team.deliver(team.addMember(mira))).toMatchObject({ kind: 'applied' })
      expect(team.deliver(team.write(mira, 't-by-mira'))).toMatchObject({ kind: 'applied' })
      expect(team.deliver(team.write(mira, '', { call: 'brain.checkpoint', args: { seq: 3, state_hash: team.stateHash() } }))).toEqual({ kind: 'applied', result: undefined, checkpoint: true })
      expect(team.replica.lastCheckpointSeq()).toBe(4)
      expect(team.replica.state).toEqual({ kind: 'live' })
    })

    it('an op of an older brain schema, once a log that began at that schema has the checkpoint of this one', () => {
      const team = migrated()
      expect(team.deliver(team.write(team.owner, '', { call: 'brain.checkpoint', args: { seq: 1, state_hash: team.stateHash() } }))).toMatchObject({ kind: 'applied', checkpoint: true })
      expect(team.deliver(team.write(team.owner, 't-late', { schema: CURRENT_BRAIN_SCHEMA_VERSION - 1 }))).toMatchObject({ kind: 'rejected', why: `REFUSED: the op is brain schema ${CURRENT_BRAIN_SCHEMA_VERSION - 1}, the brain is at ${CURRENT_BRAIN_SCHEMA_VERSION}` })
      expect(team.deliver(team.write(team.owner, 't-kept'))).toMatchObject({ kind: 'applied' })
      expect(titles(team.db)).toEqual(['t-kept'])
      expect(verify(team.db)).toMatchObject({ ok: true, entries: 4 })
    })

    it('after a crossing to this schema: an op of an older schema is refused, while the log has no checkpoint of this one yet', () => {
      // decision shared-brain-crossing-before-update: a member moved the brain before its update; another member's older cockpit wrote on
      const team = migrated()
      expect(team.deliver(team.write(team.owner, '', { call: 'brain.crossing', args: {} }))).toMatchObject({ kind: 'applied' })
      expect(team.replica.behindSchema()).toBe(true)
      expect(team.deliver(team.write(team.owner, 't-late', { schema: CURRENT_BRAIN_SCHEMA_VERSION - 1 }))).toMatchObject({
        kind: 'rejected', why: `REFUSED: the op is brain schema ${CURRENT_BRAIN_SCHEMA_VERSION - 1}, and the brain moved to brain schema ${CURRENT_BRAIN_SCHEMA_VERSION} at entry 2`,
      })
      expect(team.replica.state).toEqual({ kind: 'live' })
      expect(team.deliver(team.write(team.owner, '', { call: 'brain.checkpoint', args: { seq: 3, state_hash: team.stateHash() } }))).toMatchObject({ kind: 'applied', checkpoint: true })
      expect(team.deliver(team.write(team.owner, 't-kept'))).toMatchObject({ kind: 'applied' })
      expect(titles(team.db)).toEqual(['t-kept'])
      expect(verify(team.db)).toMatchObject({ ok: true, entries: 5 })
    })

    it('a crossing that does not move the brain forward, or carries args', () => {
      const team = founded()
      expect(team.deliver(team.write(team.owner, '', { call: 'brain.crossing', args: {} }))).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^REFUSED: a crossing moves the brain to a newer schema/) })
      const moved = migrated()
      expect(moved.deliver(moved.write(moved.owner, '', { call: 'brain.crossing', args: { schema: 1 } }))).toMatchObject({ kind: 'rejected', why: 'REFUSED: a crossing takes no args' })
    })

    it('an op written after its own seq', () => {
      const team = founded()
      expect(team.deliver(team.write(team.owner, 't-future', { team: { base_seq: 2 } }))).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^REFUSED: base_seq 2/) })
    })

    it('an op the brain refuses, and a rebuild skips it', () => {
      const team = founded()
      expect(team.deliver(team.write(team.owner, 't-empty', { args: { ...validNote({ title: 't-empty' }), content: '' } }))).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^INVALID: /) })
      expect(team.deliver(team.write(team.owner, 't-kept'))).toMatchObject({ kind: 'applied' })
      expect(titles(team.db)).toEqual(['t-kept'])
      expect(verify(team.db)).toMatchObject({ ok: true, entries: 3 })
    })

    it('after a schema bump: the checkpoint right after the migrated state becomes the snapshot rebuilds start from', () => {
      const team = migrated()
      expect(team.replica.behindSchema()).toBe(true)
      expect(team.deliver(team.write(team.owner, 't-new-schema'))).toMatchObject({ kind: 'applied' })
      expect(team.deliver(team.write(team.owner, '', { call: 'brain.checkpoint', args: { seq: 2, state_hash: team.stateHash() } }))).toEqual({ kind: 'applied', result: undefined, checkpoint: true })
      expect(team.replica.behindSchema()).toBe(false)
      expect(team.db.prepare('SELECT seq, schema FROM op_snapshots ORDER BY seq').all()).toEqual([{ seq: 1, schema: CURRENT_BRAIN_SCHEMA_VERSION - 1 }, { seq: 3, schema: CURRENT_BRAIN_SCHEMA_VERSION }])
      expect(team.deliver(team.write(team.owner, 't-after'))).toMatchObject({ kind: 'applied' })
      expect(verify(team.db)).toMatchObject({ ok: true, entries: 4 })
    })

    it('a checkpoint before the head: its format is checked, not its hash', () => {
      const team = founded()
      expect(team.deliver(team.write(team.owner, 't-1'))).toMatchObject({ kind: 'applied' })
      const old = team.write(team.owner, '', { call: 'brain.checkpoint', args: { seq: 1, state_hash: 'f'.repeat(64) }, team: { base_seq: 1, head_hash: (team.db.prepare('SELECT hash FROM op_log WHERE seq = 1').get() as { hash: string }).hash } })
      expect(team.deliver(old)).toEqual({ kind: 'applied', result: undefined, checkpoint: false })
      expect(team.replica.lastCheckpointSeq()).toBe(1)
      const malformed = team.write(team.owner, '', { call: 'brain.checkpoint', args: { seq: 3, state_hash: 'nope' } })
      expect(team.deliver(malformed)).toMatchObject({ kind: 'rejected', why: expect.stringMatching(/^REFUSED: state_hash/) })
    })
  })

  describe('stops, writes nothing and takes nothing more', () => {
    const stopped = (team: Team, why: RegExp) => {
      const before = team.head
      expect(team.replica.state).toMatchObject({ kind: 'stopped', why: expect.stringMatching(why) })
      expect(team.deliver(team.write(team.owner, 't-after-stop'))).toMatchObject({ kind: 'stopped' })
      expect(team.head).toBe(before)
    }

    it('on a gap', () => {
      const team = founded()
      expect(team.deliver(team.write(team.owner, 't-gap'), 3)).toMatchObject({ kind: 'stopped' })
      stopped(team, /expects seq 2/)
    })

    it('on a time that goes back', () => {
      const team = founded()
      expect(team.deliver(team.write(team.owner, 't-back'), 2, time(-1))).toMatchObject({ kind: 'stopped' })
      stopped(team, /before the head/)
    })

    it('on a fork: the author\'s link at base_seq is not this log\'s', () => {
      const team = founded()
      expect(team.deliver(team.write(team.owner, 't-fork', { team: { head_hash: 'a'.repeat(64) } }))).toMatchObject({ kind: 'stopped' })
      stopped(team, /author's log differs/)
    })

    it('on a checkpoint at the head whose state is not this replica\'s', () => {
      const team = founded()
      const checkpoint = team.write(team.owner, '', { call: 'brain.checkpoint', args: { seq: 1, state_hash: 'f'.repeat(64) } })
      expect(team.deliver(checkpoint)).toMatchObject({ kind: 'stopped' })
      stopped(team, /differs from the checkpoint/)
    })

    it('on an op of an older brain schema while the log has no checkpoint of this one: the file was migrated ahead of it', () => {
      const team = migrated()
      expect(team.deliver(team.write(team.owner, 't-missed', { schema: CURRENT_BRAIN_SCHEMA_VERSION - 1 }))).toMatchObject({ kind: 'stopped' })
      stopped(team, /migrated before it had every entry of the older schemas/)
      expect(team.head).toBe(1)
    })

    it('on a crossing to a newer brain schema: update needed, naming the member who moved the brain', () => {
      const team = founded()
      expect(team.deliver(team.write(team.owner, '', { call: 'brain.crossing', args: {}, schema: CURRENT_BRAIN_SCHEMA_VERSION + 1 }))).toEqual({
        kind: 'update_needed', schema: CURRENT_BRAIN_SCHEMA_VERSION + 1,
        why: `juno moved this shared brain to brain schema ${CURRENT_BRAIN_SCHEMA_VERSION + 1} at entry 2; this cockpit knows ${CURRENT_BRAIN_SCHEMA_VERSION}`,
      })
      expect(team.head).toBe(1)
      expect(team.deliver(team.write(team.owner, 't-after'))).toMatchObject({ kind: 'update_needed' })
      expect(team.head).toBe(1)
    })

    it('on a genesis of an older brain schema: such a log is not replayed from its start', () => {
      const team = new Team()
      expect(team.deliver(team.genesis(CURRENT_BRAIN_SCHEMA_VERSION - 1))).toMatchObject({ kind: 'stopped', why: expect.stringMatching(/began at an older schema/) })
      expect(team.head).toBe(0)
    })

    it('on a log that does not start with a genesis', () => {
      const team = new Team()
      team.genesis()
      expect(team.deliver(team.write(team.owner, 't-first'))).toMatchObject({ kind: 'stopped', why: expect.stringMatching(/does not start with a genesis/) })
      expect(team.head).toBe(0)
    })

    it('on a genesis that names another state than the empty brain\'s', () => {
      const team = new Team()
      const genesis = team.genesis()
      team.db.prepare(`INSERT INTO agents (id, name, created_at) VALUES ('stray', 'stray', '2026-10-28T08:00:00.000Z')`).run()  // a brain that is not empty any more
      expect(team.deliver(genesis)).toMatchObject({ kind: 'stopped', why: expect.stringMatching(/does not found this brain/) })
      expect(team.head).toBe(0)
    })

    it('until an update, on a newer brain schema or protocol version', () => {
      const team = founded()
      expect(team.deliver(team.write(team.owner, 't-newer', { schema: CURRENT_BRAIN_SCHEMA_VERSION + 1 }))).toMatchObject({ kind: 'update_needed' })
      expect(team.head).toBe(1)
      const other = founded()
      expect(other.deliver({ ...other.write(other.owner, 't-v2'), v: 2 })).toMatchObject({ kind: 'update_needed' })
    })

    it('when the team file is for another brain than the genesis names', () => {
      const team = founded()
      const elsewhere = new Replica(team.db, { v: 1, brain: OTHER, relay: 'wss://relay.test', device: team.owner.device })
      expect(elsewhere.state).toMatchObject({ kind: 'stopped', why: expect.stringMatching(/team file/) })
    })
  })

  it('after a restart, knows the members, the epoch and the handles again from the log', () => {
    const team = founded()
    const ava = person('ava')
    team.deliver(team.addMember(ava))
    team.deliver(team.rotate())
    team.replica = new Replica(team.db, { v: 1, brain: BRAIN, relay: 'wss://relay.test', device: team.owner.device })
    team.replica.addKey(team.wrapped(1))
    expect(team.deliver(team.write(ava, 't-ava-after-restart'))).toMatchObject({ kind: 'applied' })
    expect(team.deliver(team.write(team.owner, 't-posing-after-restart', { handle: 'ava' }))).toMatchObject({ kind: 'rejected' })
  })
})
