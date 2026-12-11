import type Database from 'better-sqlite3'
import type { Stamp } from './env'
import { renderChange, type Change, type ChangeCause } from './changes'

// --- Entries (v0.19, was task_entries; v0.29 the journal) -----------------------
//
// An engram's append-only entries, stamped with time, author, session and model:
//   note     — a journal entry an agent or the cockpit wrote (progress, a handoff, the cockpit's own lines)
//   change   — what the brain recorded about its own write, as data (field, from, to, cause; changes.ts)
//   evidence — an incident behind a learning (source, stance, quote)
//   review   — a confirmation that a decision, rule or profile still holds
// Entries are never edited or deleted (only with their engram).
//
// v0.29: the journal of an object — an engram, a mission or a workspace
// (object_kind, object_id) — and every line names the op it belongs to (op_seq:
// the seq of the op in this brain's log; NULL for a line from before 29, whose
// op the brain did not record). Every entry names its writer, stamped from the channel the write came
// through, never from the call (decision journal-fact-or-claim-follows-from-writer):
//   brain   — a change the brain recorded itself, or an in-process write
//   cockpit — a direct (non-MCP) client: the cockpit host's own lines
//   agent   — written through the MCP server (or a hook), and every handoff
//   person  — a person's own words, written through the cockpit's page (ingestion person)
// What a writer brain or cockpit says is recorded; what an agent says is its
// claim, and its note says how it knows (`how`, decision
// journal-entry-epistemic-status-required).

export const ENTRY_KINDS = ['note', 'change', 'evidence', 'review'] as const
export type EntryKind = typeof ENTRY_KINDS[number]

export const EVIDENCE_SOURCES = ['user', 'observed', 'self'] as const
export type EvidenceSource = typeof EVIDENCE_SOURCES[number]
export const EVIDENCE_STANCES = ['supports', 'contradicts', 'declined'] as const
export type EvidenceStance = typeof EVIDENCE_STANCES[number]

export const WRITERS = ['brain', 'cockpit', 'agent', 'person'] as const
export type Writer = typeof WRITERS[number]
/** How an agent knows what its note says: it saw it, it inferred it, it was told (by the user or another), it decided it. */
export const HOWS = ['observed', 'inferred', 'told', 'decided'] as const
export type How = typeof HOWS[number]
/** The kinds of an agent's note. */
export const AGENT_NOTE_KINDS = ['progress', 'decision', 'blocker', 'handoff', 'correction'] as const
/**
 * The kinds of the cockpit's own lines ('note' is a line of no particular kind): a wait parked, an ask seen, a
 * wake-up set, a go answered, a run started, a handoff carried, a main task back after its last step (came_back) or
 * left to its own check-back (left_to_check), a run reviewed, a step's hand-back, a run limit that went.
 */
export const COCKPIT_NOTE_KINDS = ['note', 'parked', 'got_it', 'wake_up', 'go_answered', 'started', 'handoff',
  'came_back', 'left_to_check', 'reviewed', 'hand_back', 'run_limit'] as const
export const NOTE_KINDS = [...new Set([...AGENT_NOTE_KINDS, ...COCKPIT_NOTE_KINDS])] as const
export type NoteKind = typeof AGENT_NOTE_KINDS[number] | typeof COCKPIT_NOTE_KINDS[number]

/** v0.29: the objects that have a journal. */
export const JOURNAL_OBJECTS = ['engram', 'mission', 'workspace'] as const
export type JournalObject = typeof JOURNAL_OBJECTS[number]
export interface ObjectRef { kind: JournalObject, id: string }

export interface Entry {
  id: string
  object_kind: JournalObject
  object_id: string
  /** The engram's id for an engram's journal (as before 29), null for another object's. */
  engram_id: string | null
  /** v0.29: the seq of the op this line belongs to; null for a line from before 29. */
  op_seq: number | null
  kind: EntryKind
  at: string
  author: string | null
  agent: string | null
  session_id: string | null
  model: string | null
  stage: string | null
  /** The words: a note's text, or a change rendered from its fields. */
  text: string
  writer: Writer
  note_kind: NoteKind | null
  how: How | null
  field: string | null
  from: unknown
  to: unknown
  cause: string | null
  /** A note's parts (a handoff's result, checked, claimed …; a cockpit line's facts). */
  data: Record<string, unknown> | null
  source: EvidenceSource | null
  stance: EvidenceStance | null
  quote: string | null
  rule_id: string | null
}

export interface EntryInput {
  kind: EntryKind
  text?: string
  change?: Change
  stage?: string | null
  note_kind?: NoteKind
  how?: How
  data?: Record<string, unknown>
  source?: EvidenceSource
  stance?: EvidenceStance
  quote?: string
  rule_id?: string
}

/** The entry row as stored (v0.29). */
export interface EntryRow {
  id: string
  object_kind: JournalObject
  object_id: string
  op_seq: number | null
  kind: EntryKind
  at: string
  author: string | null
  agent: string | null
  session_id: string | null
  model: string | null
  stage: string | null
  text: string | null
  writer: Writer
  note_kind: string | null
  how: string | null
  field: string | null
  from_value: string | null
  to_value: string | null
  cause: string | null
  data: string | null
  source: string | null
  stance: string | null
  quote: string | null
  rule_id: string | null
}

export const ENTRY_COLUMNS = ['id', 'object_kind', 'object_id', 'op_seq', 'kind', 'at', 'author', 'agent', 'session_id', 'model', 'stage', 'text',
  'writer', 'note_kind', 'how', 'field', 'from_value', 'to_value', 'cause', 'data',
  'source', 'stance', 'quote', 'rule_id'] as const

/**
 * Who wrote an entry, from the channel the write came through (Actor.ingestion_method, set by the server from
 * x-eml-ingestion): a change is the brain's; MCP and hooks are agents; any other caller is the cockpit; an
 * in-process write without an actor is the brain's. A handoff is an agent's claim whoever carries it.
 */
export function writerOf(kind: EntryKind, ingestion: string | null, noteKind?: NoteKind | null): Writer {
  if (kind === 'change') return 'brain'
  if (noteKind === 'handoff') return 'agent'
  if (ingestion === 'mcp' || ingestion === 'hook') return 'agent'
  if (ingestion === 'person') return 'person'
  if (ingestion === null) return 'brain'
  return 'cockpit'
}

const json = (v: unknown): string | null => v === undefined ? null : JSON.stringify(v)
const parse = (v: string | null): unknown => v === null ? null : JSON.parse(v)

/** An entry as readers get it: values parsed, a change's words rendered. */
export function entryOf(row: EntryRow): Entry {
  const from = parse(row.from_value)
  const to = parse(row.to_value)
  const text = row.text ?? (row.field !== null ? renderChange({ field: row.field, from, to, cause: (row.cause ?? undefined) as ChangeCause | undefined }) : '')
  return {
    id: row.id, object_kind: row.object_kind, object_id: row.object_id, engram_id: row.object_kind === 'engram' ? row.object_id : null,
    op_seq: row.op_seq, kind: row.kind, at: row.at, author: row.author, agent: row.agent,
    session_id: row.session_id, model: row.model, stage: row.stage, text,
    writer: row.writer, note_kind: row.note_kind as NoteKind | null, how: row.how as How | null,
    field: row.field, from, to, cause: row.cause, data: parse(row.data) as Record<string, unknown> | null,
    source: row.source as EvidenceSource | null, stance: row.stance as EvidenceStance | null, quote: row.quote, rule_id: row.rule_id,
  }
}

/**
 * v0.20: the write changed engram `id` — its rev goes up by one, once per write
 * (decision engram-revision-counter). An engram the write created stays at 1.
 */
export function bumpRev(db: Database.Database, w: Stamp, id: string): void {
  if (w.created.has(id) || w.touched.has(id)) return
  w.touched.add(id)
  db.prepare('UPDATE engrams SET rev = rev + 1 WHERE id = ?').run(id)
}

/** Append one entry to an engram's journal, at the write's time and by its actor; an entry is a change of its engram (rev). Runs inside the caller's transaction when there is one. */
export function appendEntry(db: Database.Database, engramId: string, input: EntryInput, w: Stamp): Entry {
  const entry = appendJournal(db, { kind: 'engram', id: engramId }, input, w)
  bumpRev(db, w, engramId)
  return entry
}

/** v0.29: append one line to an object's journal (an engram's through appendEntry), with the seq of the op it belongs to. */
export function appendJournal(db: Database.Database, object: ObjectRef, input: EntryInput, w: Stamp): Entry {
  const c = input.change
  if (input.kind === 'change' && c === undefined) throw new Error('A change entry is written from its fields (changes.ts), not as text.')
  const row: EntryRow = {
    id: w.newId(),
    object_kind: object.kind,
    object_id: object.id,
    op_seq: w.seq,
    kind: input.kind,
    at: w.at,
    author: w.actor.handle,
    agent: w.actor.agent,
    session_id: w.actor.session_id,
    model: w.actor.model,
    stage: input.stage ?? null,
    text: c !== undefined ? null : input.text ?? '',
    writer: writerOf(input.kind, w.actor.ingestion_method, input.note_kind),
    note_kind: input.note_kind ?? null,
    how: input.how ?? null,
    field: c?.field ?? null,
    from_value: c !== undefined ? json(c.from) : null,
    to_value: c !== undefined ? json(c.to) : null,
    cause: c !== undefined ? c.cause ?? 'direct' : null,
    data: json(input.data),
    source: input.source ?? null,
    stance: input.stance ?? null,
    quote: input.quote ?? null,
    rule_id: input.rule_id ?? null,
  }
  insertEntryRow(db, row)
  return entryOf(row)
}

const COLS = ENTRY_COLUMNS.join(', ')

/** An entry row as given, with the next ord (v0.21) — the one place entries are inserted. */
export function insertEntryRow(db: Database.Database, row: EntryRow): void {
  db.prepare(`
    INSERT INTO entries (${COLS}, ord)
    VALUES (${ENTRY_COLUMNS.map(c => `@${c}`).join(', ')},
      (SELECT COALESCE(MAX(ord), 0) + 1 FROM entries))
  `).run(row)
}

/** An engram's entries, oldest first; optionally only some kinds. */
export function listEntries(db: Database.Database, engramId: string, kinds?: readonly EntryKind[]): Entry[] {
  return listJournal(db, { kind: 'engram', id: engramId }, kinds)
}

/** v0.29: an object's journal, oldest first; optionally only some kinds. */
export function listJournal(db: Database.Database, object: ObjectRef, kinds?: readonly EntryKind[]): Entry[] {
  const filter = kinds && kinds.length > 0 ? ` AND kind IN (${kinds.map(() => '?').join(', ')})` : ''
  return (db.prepare(
    `SELECT ${COLS} FROM entries WHERE object_kind = ? AND object_id = ?${filter} ORDER BY at ASC, ord ASC`,
  ).all(object.kind, object.id, ...(kinds ?? [])) as EntryRow[]).map(entryOf)
}

const DATA_MAX = 8000

/**
 * A note's entry input from a call's text, kind, how and data, checked against its writer (from the channel,
 * writerOf): an agent's note names its kind (AGENT_NOTE_KINDS) and how it knows (HOWS); the cockpit's line takes
 * one of its own kinds (COCKPIT_NOTE_KINDS, 'note' when left out) and no how; a handoff is the agent's, carried by
 * the cockpit, and says how it knows in its parts (data.checked, data.claimed). Throws on what does not fit.
 */
export function noteInput(ingestion: string | null, call: { text: string, kind?: unknown, how?: unknown, data?: unknown, stage?: string | null }): EntryInput {
  const { text, kind, how, data } = call
  if (kind !== undefined && !(NOTE_KINDS as readonly unknown[]).includes(kind)) {
    throw new Error(`Invalid engram: kind is one of ${AGENT_NOTE_KINDS.join(', ')} (got ${String(kind)}).`)
  }
  if (how !== undefined && !(HOWS as readonly unknown[]).includes(how)) {
    throw new Error(`Invalid engram: how is one of ${HOWS.join(', ')} (got ${String(how)}).`)
  }
  if (data !== undefined) {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('Invalid engram: data is an object.')
    if (JSON.stringify(data).length > DATA_MAX) throw new Error(`Invalid engram: data is at most ${DATA_MAX} characters as JSON.`)
  }
  const noteKind = kind as NoteKind | undefined
  const writer = writerOf('note', ingestion, noteKind)
  if (writer === 'agent' && noteKind !== 'handoff') {
    if (noteKind === undefined || !(AGENT_NOTE_KINDS as readonly string[]).includes(noteKind)) {
      throw new Error(`Invalid engram: a note needs its kind — ${AGENT_NOTE_KINDS.join(', ')}.`)
    }
    if (how === undefined) {
      throw new Error('Invalid engram: a note needs how — how you know what text says: observed (you saw it yourself), '
        + 'inferred (you concluded it), told (the user or someone else said it), decided (a decision taken).')
    }
  } else {
    if (how !== undefined && noteKind !== 'handoff') throw new Error('Invalid engram: how is for an agent\'s note; the cockpit\'s own lines and a person\'s words take none.')
    if (writer === 'person' && noteKind !== undefined && noteKind !== 'note') throw new Error('Invalid engram: a person\'s note takes no kind.')
    if (noteKind !== undefined && !(COCKPIT_NOTE_KINDS as readonly string[]).includes(noteKind)) {
      throw new Error(`Invalid engram: the cockpit's own lines are one of ${COCKPIT_NOTE_KINDS.join(', ')} (got ${noteKind}).`)
    }
  }
  return {
    kind: 'note', text, stage: call.stage ?? null,
    note_kind: noteKind ?? (writer === 'agent' ? undefined : 'note'),
    ...(how !== undefined ? { how: how as How } : {}),
    ...(data !== undefined ? { data: data as Record<string, unknown> } : {}),
  }
}
