import { readFileSync } from 'fs'
import { join } from 'path'
import Database from 'better-sqlite3'
import { EML, type EngramInput, type StoredEngram, type Env, type LearnInput, type LearnResult, type RelationInput } from '../src'
import { brainRef, exportSet } from '../src/log/move'

// Shared fixtures for engram writes in tests. v0.19: every type has required
// fields (fields.ts) and a title (except status); tests that are not about those
// rules write through these helpers instead of repeating them. A task is never
// created closed — closedTask() creates it and closes it through trackTask.
// Server tests import this file too (they already reach into core/src).

type Overrides = Partial<Omit<EngramInput, 'type'>>
type Typed<T extends string> = EngramInput & { type: T }

let n = 0
const title = (prefix: string) => `${prefix}-${++n}`

function build<T extends EngramInput['type']>(type: T, defaults: Record<string, unknown>, overrides: Overrides): Typed<T> {
  return {
    content: `a test ${type}`,
    scope: 'global',
    ...(type === 'status' ? {} : { title: title(`test-${type}`) }),
    ...overrides,
    type,
    properties: { ...defaults, ...overrides.properties },
  } as Typed<T>
}

/** A decision that passes create-time validation. Overrides win; properties merge. */
export function validDecision(overrides: Overrides = {}): Typed<'decision'> {
  return build('decision', { rationale: 'test rationale', alternatives: ['test alternative'] }, { content: 'chose the test option', ...overrides })
}

/** An open task (planned unless status says active). Overrides win; properties merge. */
export function validTask(overrides: Overrides = {}): Typed<'task'> {
  return build('task', {}, overrides)
}

/** A rule the user agreed to (always, unless properties say otherwise). v0.21: a rule has an owner — agent.assistant unless the test says. */
export function validRule(overrides: Overrides = {}): Typed<'rule'> {
  return build('rule', { applies: 'always', why: 'test why', agreed: 'yes' }, { content: 'Do the test thing.', scope: 'agent.assistant', ...overrides })
}

/**
 * A rule in global as it sits in a brain written before v0.21 (no rule is
 * written there any more): stored in `owner`, then re-scoped raw.
 */
export function legacyGlobalRule(eml: EML, input: Omit<EngramInput, 'type' | 'scope'>, owner = 'agent.assistant'): StoredEngram {
  return legacyRule(eml, input, 'global', owner)
}

/**
 * A rule in a scope no rule is written in any more (global, or a user scope —
 * decision agent-brain-rules-at-agent-user-is-profile), as a brain written
 * before v0.21 holds it: stored in `owner`, then re-scoped raw.
 */
export function legacyRule(eml: EML, input: Omit<EngramInput, 'type' | 'scope'>, scope: string, owner = 'agent.assistant'): StoredEngram {
  return rescopeRaw(eml, writes(eml).store({ ...input, type: 'rule', scope: owner } as EngramInput), scope)
}

/** A learning outside an agent scope (user, mission or global), as a brain written before v0.21 holds it. */
export function legacyLearning(eml: EML, input: { title: string; content: string }, scope: string, owner = 'agent.assistant'): StoredEngram {
  const r = writes(eml).learn({ ...input, scope: owner, source: 'self', happened: 'once', new_topic: true })
  if (!r.written) throw new Error('learning not written')
  return rescopeRaw(eml, r.engram, scope)
}

function rescopeRaw(eml: EML, r: StoredEngram, scope: string): StoredEngram {
  ;(eml as any).db.prepare(`UPDATE engrams SET scope = ? WHERE id = ?`).run(scope, r.id)
  ;(eml as any).db.prepare(`UPDATE engrams_fts SET scope = ? WHERE id = ?`).run(scope, r.id)
  return { ...r, scope }
}

export function validNote(overrides: Overrides = {}): Typed<'note'> {
  return build('note', {}, overrides)
}

export function validEvent(overrides: Overrides = {}): Typed<'event'> {
  return build('event', { occurred_at: '2026-10-01T10:00:00Z', change_type: 'completed' }, overrides)
}

export function validLog(overrides: Overrides = {}): Typed<'log'> {
  return build('log', { what: 'test what', landed: 'test landed', next: 'test next' }, overrides)
}

export function validReference(overrides: Overrides = {}): Typed<'reference'> {
  return build('reference', { source: 'https://example.org/doc' }, overrides)
}

export function validProfile(overrides: Overrides = {}): Typed<'profile'> {
  return build('profile', {}, { scope: 'user.default', ...overrides })
}

export function validStatus(overrides: Overrides = {}): Typed<'status'> {
  return build('status', { state: 'test state' }, overrides)
}

/** Create a task and close it (resolved by default) — done things are never created closed. */
export function closedTask(
  eml: EML,
  overrides: Overrides = {},
  status: 'resolved' | 'invalidated' = 'resolved',
  ctx?: Env,
): StoredEngram {
  const task = writes(eml).store(validTask(overrides), ctx)
  return writes(eml).trackTask(task.id, { status, outcome: 'test outcome', text: 'closed in a test', keep: [] }, ctx)!
}

// v0.20: every write goes through eml.apply(command, env). Tests that are not
// about the command layer write through this facade, shaped like the store
// methods it replaced: NOT_FOUND reads as null, a learning's topic match as
// { written: false, matches }, an object write returns the object.
type AnyFields = Record<string, unknown>

function orNull<T>(f: () => T): T | null {
  try { return f() } catch (e) {
    if ((e as { code?: string })?.code === 'NOT_FOUND') return null
    throw e
  }
}

export function writes(eml: EML) {
  const run = (name: string, input: unknown, env?: Env): any => eml.apply({ name, input } as never, env)
  const object = (kind: string) => ({
    create: (fields: AnyFields, env?: Env): any => run('object.create', { object: kind, fields }, env).object,
    update: (id: string, patch: AnyFields, env?: Env): any => orNull(() => run('object.update', { object: kind, id, patch }, env).object),
  })
  const agent = object('agent')
  return {
    store: (input: EngramInput, env?: Env): StoredEngram & Record<string, any> => run('engram.create', input, env),
    update: (id: string, patch: AnyFields, env?: Env): (StoredEngram & Record<string, any>) | null => orNull(() => run('engram.update', { id, patch }, env)),
    // v0.29: an agent's note names its kind and how it knows — a test that is not about them writes progress it observed
    trackTask: (id: string, input: AnyFields, env?: Env): (StoredEngram & Record<string, any>) | null => orNull(() => run('task.track', { ...agentNote(input, env), id }, env)),
    confirmReview: (id: string, text?: string, env?: Env): any => orNull(() => run('engram.confirm_review', { id, ...(text !== undefined ? { text } : {}) }, env)),
    relate: (input: RelationInput, env?: Env): boolean => run('relation.create', input, env).created,
    learn: (input: LearnInput, env?: Env): LearnResult => {
      if (input.id !== undefined) return { written: true, ...run('learning.add_evidence', input, env) }
      const { source, happened, quote, stance, rule_id, ...lesson } = input
      const evidence = Object.fromEntries(Object.entries({ source, happened, quote, stance, rule_id }).filter(([, v]) => v !== undefined))
      try {
        const { learning, ...engram } = run('engram.create', { ...lesson, type: 'learning', evidence }, env)
        return { written: true, engram, learning }
      } catch (e) {
        const err = e as { code?: string, data?: { matches: any } }
        if (err?.code === 'TOPIC_EXISTS') return { written: false, matches: err.data!.matches }
        throw e
      }
    },
    // v0.28: a new mission needs a goal, a KPI and a mode — tests that are not about them get these
    missions: {
      create: (fields: AnyFields, env?: Env): any => object('mission').create({ ...MISSION_DEFAULTS, ...fields }, env),
      update: object('mission').update,
    },
    workspaces: object('workspace'),
    entities: object('entity'),
    users: object('user'),
    tags: object('tag'),
    subjects: object('subject'),
    agents: { store: agent.create, update: agent.update },
  }
}

/** What a test mission gets unless it names its own (v0.28: a new mission needs them). */
export const MISSION_DEFAULTS = { goal: 'the test goal is reached', kpi: { due: '2027-06-30' }, mode: 'grows' } as const

/** object.create / object.update in the shape of the v0.19 functions. */
export function createObject(eml: EML, object: string, fields: AnyFields, env?: Env): { object: any, created: boolean } {
  const withDefaults = object === 'mission' || object === 'project' ? { ...MISSION_DEFAULTS, ...fields } : fields
  return eml.apply({ name: 'object.create', input: { object, fields: withDefaults } }, env) as never
}
export function updateObject(eml: EML, object: string, id: string, patch: AnyFields, env?: Env): { object: any, diff: Record<string, [unknown, unknown]> } | null {
  return orNull(() => eml.apply({ name: 'object.update', input: { object, id, patch } }, env)) as never
}

/**
 * The same writes on any brain: every mutator, with the side effects that touch
 * several rows (supersede, part_of, task_id, bound items, wikilinks, tags,
 * subjects, objects).
 */
/** v0.29: an agent's note (written through MCP) without kind or how gets progress · observed. */
export function agentNote(input: AnyFields, env?: Env): AnyFields {
  const agent = env?.actor.ingestion_method === 'mcp' || env?.actor.ingestion_method === 'hook'
  if (!agent || typeof input.text !== 'string' || input.text.trim() === '' || input.kind === 'handoff') return input
  return { kind: 'progress', how: 'observed', ...input }
}

export function writeEverything(eml: EML): void {
  const juno = eml.env({ handle: 'juno', session_id: 's1', model: 'm', harness: 'h', ingestion_method: 'mcp' })
  const ada = eml.env({ handle: 'ada', session_id: 's2', ingestion_method: 'direct' })
  writes(eml).agents.store({ id: 'juno', name: 'Juno' }, juno)
  writes(eml).agents.update('juno', { description: 'the agent' })
  writes(eml).users.create({ id: 'ada', name: 'Ada' }, juno)
  writes(eml).users.update('ada', { email: 'ada@example.com' }, juno)
  createObject(eml, 'mission', { id: 'p', name: 'P' }, juno)
  // v0.28: the old names still work on the way in (aliases.ts) — object project, parent_project
  createObject(eml, 'project', { id: 'q', name: 'Q', parent_project: 'p', goal: 'q is done', kpi: { label: 'steps', value: 1, target: 3 }, mode: 'ends', milestones: [{ title: 'first', state: 'open' }] }, juno)
  createObject(eml, 'workspace', { id: 'p-repo', name: 'P repo', kind: 'repo', repo_url: 'https://example.com/p.git', missions: ['p'] }, juno)
  updateObject(eml, 'workspace', 'p-repo', { missions: ['p', 'q'], description: 'the code of p and q' }, juno)
  updateObject(eml, 'mission', 'q', { status: 'done' }, juno)
  createObject(eml, 'entity', { id: 'acme', name: 'Acme', kind: 'org' }, juno)
  createObject(eml, 'tag', { name: 'ops' }, juno)
  createObject(eml, 'tag', { name: 'old', status: 'archived' }, juno)
  createObject(eml, 'subject', { name: 'launch' }, juno)
  createObject(eml, 'subject', { name: 'done-strand', status: 'closed' }, juno)
  updateObject(eml, 'entity', 'acme', { description: 'a customer' }, juno)
  updateObject(eml, 'tag', 'ops', { description: 'operations' }, juno)
  updateObject(eml, 'subject', 'launch', { description: 'the launch' }, juno)

  const scope = 'mission.p'
  const parent = writes(eml).store(validTask({ scope, title: 'parent', status: 'active' }), juno)
  const child = writes(eml).store(validTask({ scope, title: 'child', parent_id: parent.id, properties: { display_title: 'Build the child step of the parent', goal: 'the child step is built', agent: 'assistant', mode: 'autonomous', checkpoint: 'after', depends_on: [parent.id] } }), juno)
  const bound = writes(eml).store(validDecision({ scope, title: 'bound', task_id: parent.id, properties: { binding: 'task' } }), juno)
  const kept = writes(eml).store(validNote({ scope, title: 'kept', task_id: parent.id, properties: { binding: 'task' } }), juno)
  const note = writes(eml).store(validNote({ scope, title: 'note', content: 'see [[bound]] and [[nowhere]]', tags: ['ops'], subjects: ['launch'] }), ada)
  writes(eml).store(validStatus({ scope }), juno)
  writes(eml).store(validStatus({ scope, content: 'next state', properties: { state: 'next' } }), ada)
  writes(eml).store(validRule({ scope, title: 'rule-one' }), juno)
  writes(eml).store(validProfile({ scope: 'user.ada', title: 'ada', properties: { core: true } }), juno)
  writes(eml).store(validProfile({ scope: 'user.ada', title: 'ada-2', properties: { core: true } }), juno)
  writes(eml).store(validEvent({ scope, title: 'shipped' }), juno)
  // v0.29: no log — a session's recap is a handoff in its task's or mission's journal
  const log = writes(eml).store(validNote({ scope, title: 'session' }), juno)
  writes(eml).store(validReference({ scope, title: 'ref' }), juno)

  writes(eml).trackTask(child.id, { text: 'started', status: 'active', stage: 'implementation', tags: ['ops'] }, juno)
  // v0.28: closing clears the waits
  writes(eml).trackTask(child.id, { waits: [{ id: 'w1', who: 'ada', why: 'which way?' }] }, juno)
  writes(eml).trackTask(child.id, { status: 'resolved', outcome: 'done', text: 'finished' }, juno)
  writes(eml).trackTask(parent.id, { status: 'resolved', outcome: 'done', text: 'closed', keep: [kept.id] }, ada)
  writes(eml).trackTask(parent.id, { status: 'active', text: 'reopened' }, ada)
  const successor = writes(eml).store(validTask({ scope, title: 'successor', supersedes: [parent.id] }), juno)
  writes(eml).trackTask(successor.id, { subjects: ['launch'], priority: 'high' }, juno)
  writes(eml).trackTask(successor.id, { display_title: 'Launch the successor', text: 'named for the list' }, juno)
  // v0.27: the agent and the mode; autonomous brings its checkpoint and start request; the waits and waiting_on, a run on the task
  writes(eml).trackTask(successor.id, { agent: 'juno', mode: 'autonomous', goal: 'the successor is launched', requested_at: '2026-11-19T09:00:00Z', text: 'autonomous' }, ada)
  writes(eml).trackTask(successor.id, { checkpoint: 'before' }, ada)
  writes(eml).trackTask(successor.id, { start: true, text: 'start it again' }, ada)
  // v0.24: the schedule holds the repeating times and the one wake-up; why and by_session go with the wake-up
  // v0.25: the schedule is the task's own field, and the wake-up names who it is for (by)
  writes(eml).trackTask(successor.id, { schedule: { crons: ['0 8 * * 1-5', ' 0 18,22 * * 1-5 '], time_zone: 'Europe/Berlin' } }, ada)
  writes(eml).trackTask(successor.id, { schedule: { ends_at: '2026-12-31', paused: true, by_session: 's1', by: 'juno', why: 'check whether the vendor answered', at: '2026-11-20', crons: ['0 8 * * 1-5'], time_zone: 'Europe/Berlin' }, text: 'checks again on Friday' }, juno)
  writes(eml).trackTask(successor.id, { schedule: { crons: ['0 8 * * 1-5'], time_zone: 'Europe/Berlin', why: 'no wake-up to go with', by: 'juno', by_session: 's1' }, text: 'the wake-up fired' }, juno)
  writes(eml).trackTask(successor.id, { schedule: { at: '2026-11-21T08:00:00Z', why: 'look again', by: 'juno', by_session: 's1', crons: ['0 8 * * 1-5'], time_zone: 'Europe/Berlin' } }, juno)
  writes(eml).trackTask(successor.id, { schedule: { at: '2026-11-21T08:00:00Z', why: 'call the vendor', by: 'ada', crons: ['0 8 * * 1-5'], time_zone: 'Europe/Berlin' } }, ada)
  writes(eml).trackTask(successor.id, { waits: [
    { id: 's1', who: 'ada', kind: 'question', why: 'which one?', since: '2026-11-19T09:05:00.000Z', session_id: 's1' },
    { id: 's2', who: 'ada', kind: 'review', why: 'please look', since: '2026-11-19T09:06:00Z', session_id: 's2', snoozed_until: '2026-11-22' },
    { id: 's4', who: 'ada', kind: 'outside', why: 'waiting for the vendor', since: '2026-11-19T09:06:30.000Z', snoozed_until: 'open' },
    // v0.25: a do is the person's own step; due is a date, or a date and time
    { id: 's5', who: 'ada', kind: 'do', why: 'call the vendor', since: '2026-11-19T09:06:40.000Z', due: '2026-11-21' },
    { id: 's6', who: 'outside:vendor', kind: 'outside', why: 'send the quote', due: '2026-11-21T10:00:00+01:00' },
  ] }, juno)
  writes(eml).trackTask(successor.id, { waiting_on: { who: 'ada', kind: 'go', why: 'go ahead?', since: '2026-11-19T09:07:00.000Z', session_id: 's3' } }, juno)
  writes(eml).trackTask(successor.id, { waits: [] }, juno)
  writes(eml).trackTask(successor.id, { agent: 'assistant' }, ada)
  writes(eml).trackTask(successor.id, { mode: 'with_you', text: 'with its owner; the schedule and the agent stay' }, ada)
  // v0.26: the agent CLI the task's runs use; a change of mode leaves it, null clears it
  writes(eml).trackTask(successor.id, { provider: 'codex', text: 'runs on Codex' }, ada)
  writes(eml).trackTask(child.id, { provider: 'qwen' }, juno)
  writes(eml).trackTask(child.id, { provider: null }, juno)
  writes(eml).trackTask(child.id, { mode: 'with_you', text: 'with its owner' }, ada)
  // v0.29: an agent's note says its kind and how it knows; the cockpit's own lines have their kinds and parts; a handoff is the agent's
  writes(eml).trackTask(successor.id, { text: 'the vendor said Friday', kind: 'blocker', how: 'told' }, juno)
  writes(eml).trackTask(successor.id, { text: 'Parked by the owner until 2026-11-22.', kind: 'parked', data: { until: '2026-11-22' } }, ada)
  writes(eml).trackTask(successor.id, { text: 'Result: the quote is in', kind: 'handoff', data: { result: 'the quote is in', checked: ['the mail arrived'], claimed: ['the price holds'] } }, ada)
  writes(eml).trackTask(successor.id, { text: 'All sub-tasks done: its last sub-task closed, so the task comes back to ada for review.', kind: 'came_back', data: { owner: 'ada' } }, ada)
  writes(eml).trackTask(successor.id, { text: 'I called the vendor myself.' }, eml.env({ handle: 'ada', ingestion_method: 'person' }))
  // v0.29: a mission's and a workspace's journal: a session without a task leaves its handoff in its mission's
  eml.apply({ name: 'journal.append', input: { object: 'mission', id: 'p', text: 'Result: the launch plan stands', kind: 'handoff', how: 'observed' } }, juno)
  eml.apply({ name: 'journal.append', input: { object: 'workspace', id: 'p-repo', text: 'moved the repo to the new host' } }, eml.env({ handle: 'ada', ingestion_method: 'person' }))
  createObject(eml, 'run', { id: 'session-1', task_id: successor.id, member: 'juno', agent: 'juno', origin: 'runner', driver: 'agent' }, juno)
  updateObject(eml, 'run', 'session-1', { state: 'idle', result: 'Draft ready for review.' }, juno)
  updateObject(eml, 'run', 'session-1', { state: 'ended', end_reason: 'finished' }, juno)
  updateObject(eml, 'run', 'session-1', { state: 'running', last_activity_at: '2026-11-19T09:40:00Z' }, juno)
  updateObject(eml, 'run', 'session-1', { state: 'ended', end_reason: 'crashed', ended_at: '2026-11-19T09:50:00Z' }, juno)
  createObject(eml, 'run', { id: 'session-2', task_id: successor.id, member: 'ada', origin: 'user', driver: 'human', state: 'idle', started_at: '2026-11-19T09:30:00.000Z' }, ada)

  writes(eml).update(note.id, { content: 'see [[kept]] again', tags: [], subjects: ['launch'] }, ada)
  writes(eml).update(log.id, { content: 'go on' }, ada)
  const decision = writes(eml).store(validDecision({ scope, title: 'standing-one' }), juno)
  writes(eml).update(decision.id, { review_note: 'still holds' }, juno)
  writes(eml).confirmReview(decision.id, 'confirmed again', ada)
  writes(eml).confirmReview(successor.id, 'still relevant', ada)
  const replacement = writes(eml).store(validDecision({ scope, title: 'replacement' }), juno)
  writes(eml).update(replacement.id, { supersedes: [decision.id] }, juno)
  writes(eml).update(bound.id, { status: 'invalidated' }, juno)

  const learned = writes(eml).learn({ scope: 'agent.juno', title: 'ask-first', content: 'Ask before acting.', source: 'user', happened: 'once', quote: 'ask me' }, juno)
  if (!learned.written) throw new Error('learning not written')
  writes(eml).learn({ id: learned.engram.id, source: 'observed', happened: 'twice', content: 'Ask before acting, always.' }, ada)
  writes(eml).relate({ source_id: note.id, target_id: decision.id, relation: 'supports', detection_method: 'manual' }, juno)

  // v0.28: a scope by its old name lands in the mission
  eml.apply({ name: 'engram.rescope', input: { ids: [log.id, kept.id], scope: 'project.q' } }, juno)
  eml.apply({ name: 'engram.retag', input: { ids: [kept.id, note.id], add: ['ops'], remove: ['old'] } }, ada)

  // v0.21: a task with its journal leaves for another brain; its part_of edge crosses the set and is dropped
  const leaving = writes(eml).store(validTask({ scope, title: 'leaving', parent_id: successor.id }), juno)
  writes(eml).trackTask(leaving.id, { text: 'handed over' }, ada)
  moveOut(eml, [leaving.id], juno)

  updateObject(eml, 'mission', 'p', { status: 'archived' }, juno)

  // v0.21: a cockpit that stamped the agent's name as the handle sets the record straight
  eml.apply({ name: 'provenance.restamp', input: { from_handle: 'juno', to_handle: 'ada', agent: 'juno' } }, ada)

  // v0.21: a reference into another brain follows the engram it names when that one moves on
  const ELSEWHERE = '0f8fad5b-d9cb-469f-a165-70867728950e'
  const MOVED_TO = '1f8fad5b-d9cb-469f-a165-70867728950e'
  writes(eml).relate({ source_id: learned.engram.id, target_id: '2f8fad5b-d9cb-469f-a165-70867728950e', relation: 'refines', detection_method: 'manual', target_brain: ELSEWHERE }, juno)
  const reference = (eml as any).db.prepare('SELECT id FROM relations WHERE target_brain = ?').get(ELSEWHERE).id as string
  eml.apply({ name: 'relation.move_end', input: { from_brain: ELSEWHERE, to_brain: MOVED_TO, relations: [reference] } }, juno)

  // v0.21: engrams from another brain, with their history and their project
  const other = otherBrain()
  const set = exportSet((other as any).db, (((other as any).db.prepare('SELECT id FROM engrams').all()) as Array<{ id: string }>).map(r => r.id))
  eml.apply({ name: 'engram.import', input: { source: brainRef((other as any).db), set_hash: set.set_hash, rows: set.rows } }, juno)
  other.close()
}

/** A brain with a clock that moves 1 ms per read from `start` and ids from a counter: the same on every call. */
export function fixedBrain(namespace: string, start: string, idPrefix: string): EML {
  let t = Date.parse(start)
  let n = 0
  return new EML({
    dbPath: ':memory:', namespace,
    clock: () => new Date(t++).toISOString(),
    newId: () => `${idPrefix}-0000-4000-8000-${(n++).toString(16).padStart(12, '0')}`,
  })
}

/**
 * The two ops of a cross-brain move by hand: engrams `ids` imported into a
 * fresh brain, then engram.move_out in `eml` naming that import and dropping
 * the relations that cross the set.
 */
export function moveOut(eml: EML, ids: string[], env?: Env): unknown {
  const db = (eml as any).db
  const set = exportSet(db, ids)
  const there = fixedBrain('there', '2026-10-21T08:00:00.000Z', '20000000')
  there.apply({ name: 'engram.import', input: { source: brainRef(db), set_hash: set.set_hash, rows: set.rows } })
  const target = { brain: brainRef((there as any).db).brain, op_id: (there as any).db.prepare('SELECT op_id FROM op_log ORDER BY seq DESC LIMIT 1').get().op_id as string }
  there.close()
  return eml.apply({ name: 'engram.move_out', input: { ids, set_hash: set.set_hash, drop_relations: set.crossing.map(r => r.id), target } }, env)
}

/**
 * A second brain, the same on every call: a project with a task, its journal
 * and a decision bound to it, tagged with a tag of its own and one (ops) that
 * writeEverything's brain has too.
 */
export function otherBrain(): EML {
  const other = fixedBrain('other', '2026-10-20T08:00:00.000Z', '10000000')
  const kai = other.env({ handle: 'kai', session_id: 's9', ingestion_method: 'mcp' })
  createObject(other, 'mission', { id: 'moved', name: 'Moved' }, kai)
  createObject(other, 'tag', { name: 'ops' }, kai)
  createObject(other, 'tag', { name: 'carried' }, kai)
  const task = writes(other).store(validTask({ scope: 'mission.moved', title: 'moved-task', status: 'active', tags: ['carried', 'ops'] }), kai)
  writes(other).trackTask(task.id, { text: 'progress' }, kai)
  writes(other).store(validDecision({ scope: 'mission.moved', title: 'moved-decision', task_id: task.id, properties: { binding: 'task' } }), kai)
  return other
}

/** A brain file as v0.20 left it (tests/fixtures/brain-v20.sql), with a row in every state table. */
export function createV20Brain(file: string): void {
  const db = new Database(file)
  db.exec(readFileSync(join(__dirname, 'fixtures', 'brain-v20.sql'), 'utf-8'))
  const at = '2026-10-23T09:00:00.000Z'
  db.prepare(`INSERT INTO agents (id, name, created_at) VALUES ('juno', 'Juno', ?)`).run(at)
  db.prepare(`INSERT INTO users (id, name, created_at, updated_at) VALUES ('ada', 'Ada', ?, ?)`).run(at, at)
  db.prepare(`INSERT INTO entities (id, name, kind, created_at, updated_at) VALUES ('acme', 'Acme', 'org', ?, ?)`).run(at, at)
  db.prepare(`INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p', 'P', ?, ?)`).run(at, at)
  db.prepare(`INSERT INTO tags (id, name, created_at) VALUES ('ops', 'ops', ?)`).run(at)
  db.prepare(`INSERT INTO subjects (id, name, created_at, updated_at) VALUES ('launch', 'launch', ?, ?)`).run(at, at)
  const engram = db.prepare(`INSERT INTO engrams (id, type, scope, title, content, status, properties, created_at, updated_at, rev)
    VALUES (?, ?, 'project.p', ?, ?, 'active', ?, ?, ?, 1)`)
  engram.run('d-1', 'decision', 'pick', 'chose the test option', JSON.stringify({ rationale: 'r', alternatives: ['a'] }), at, at)
  engram.run('t-1', 'task', 'build', 'build it', JSON.stringify({ stage: 'planning' }), at, at)
  for (const id of ['d-1', 't-1']) {
    db.prepare(`INSERT INTO engrams_fts (id, content, scope, title) SELECT id, content, scope, COALESCE(title, '') FROM engrams WHERE id = ?`).run(id)
  }
  db.prepare(`INSERT INTO relations (id, source_id, target_id, relation, detection_method, created_at) VALUES ('rel-1', 'd-1', 't-1', 'supports', 'manual', ?)`).run(at)
  db.prepare(`INSERT INTO engram_tags (engram_id, tag_id, created_at) VALUES ('d-1', 'ops', ?)`).run(at)
  db.prepare(`INSERT INTO engram_subjects (engram_id, subject_id, created_at) VALUES ('t-1', 'launch', ?)`).run(at)
  db.prepare(`INSERT INTO entries (id, engram_id, kind, at, text) VALUES ('e-1', 't-1', 'change', ?, 'created (planned)')`).run(at)
  db.close()
}

/**
 * A state dump as it was before schema 27, for a brain whose tasks had no delegate: schema 27 gives every task its
 * mode (with_you), appended to its properties. Older migration tests compare checkpoints from before 27 with it.
 */
export function before27<T extends Record<string, Array<Record<string, unknown>>>>(dump: T): T {
  const engrams = (before28(dump).engrams ?? []).map(row => {
    if (row.type !== 'task' || typeof row.properties !== 'string') return row
    const { mode: _mode, ...rest } = JSON.parse(row.properties) as Record<string, unknown>
    return { ...row, properties: JSON.stringify(rest) }
  })
  return { ...before28(dump), engrams }
}

/**
 * A state dump as it was before schema 29, for a brain migrated to it: schema 29 adds the journal's columns to
 * entries (writer, note_kind, how, field, from_value, to_value, cause, data, op_seq), keys them by object (object_kind,
 * object_id for engram_id) and keeps every old entry's text.
 * Older migration tests compare checkpoints from before 29 with it.
 */
export function before29<T extends Record<string, Array<Record<string, unknown>>>>(dump: T): T {
  if (!dump.entries || dump.entries.length === 0 || !('writer' in dump.entries[0])) return dump
  const entries = dump.entries.map(({ writer: _w, note_kind: _k, how: _h, field: _f, from_value: _fv, to_value: _tv, cause: _c, data: _d, object_kind: _ok, object_id, op_seq: _os, ...row }) => ({ ...row, engram_id: object_id }))
  return { ...dump, entries }
}

/**
 * A state dump as it was before schema 28, for a brain whose projects had no KPI in their metadata and whose
 * closed tasks waited on nobody: schema 28 turns the projects into missions (mode grows, description → intent),
 * renames project.<id> to mission.<id> and adds the workspace tables. Older migration tests compare checkpoints
 * from before 28 with it.
 */
export function before28<T extends Record<string, Array<Record<string, unknown>>>>(dump29: T): T {
  const dump = before29(dump29)
  if (!('missions' in dump)) return dump
  const { missions, workspaces: _w, mission_workspaces: _mw, ...rest } = dump as Record<string, Array<Record<string, unknown>>>
  const oldScope = (scope: unknown) => typeof scope === 'string' && scope.startsWith('mission.') ? `project.${scope.slice('mission.'.length)}` : scope
  const projects = missions.map(m => ({
    id: m.id, name: m.name, status: m.status, goal: m.goal, description: m.intent, owner: m.owner,
    parent_project: m.parent_mission, started_at: m.started_at, ended_at: m.ended_at, metadata: m.metadata,
    status_tracks: m.status_tracks, created_at: m.created_at, updated_at: m.updated_at,
  }))
  const engrams = (rest.engrams ?? []).map(row => ({ ...row, scope: oldScope(row.scope) }))
  const fts = rest.engrams_fts ? { engrams_fts: rest.engrams_fts.map(row => ({ ...row, scope: oldScope(row.scope) })) } : {}
  return { ...rest, projects, engrams, ...fts } as unknown as T
}
