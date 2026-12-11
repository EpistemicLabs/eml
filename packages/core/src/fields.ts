import { TASK_STAGES, type EngramType } from './types'
import { RULE_TRIGGER_MAX_CHARS } from './validate'
import { unknownKeys } from './contract/calls'

// --- The engram field model (v0.19) ----------------------------------------------
//
// Every engram type has a fixed set of fields. They are stored in `properties`,
// but properties is no longer free: a write may only carry the fields of its
// type, with the values the field allows. This file is the one place that says
// what they are — core enforces it for every surface (MCP, REST, CLI), and the
// v0.19 migration folded what existed before into these fields.
//
// What is not here: the columns every engram has (content, scope, title, status,
// tags, subjects) and the write-time inputs that are not stored as a field
// (supersedes, task_id, parent_id, from_learning, keep, review_note, …), which
// the write paths take as their own parameters.

export type FieldKind = 'text' | 'text[]' | 'enum' | 'bool' | 'date' | 'number' | 'map' | 'map[]'

export interface FieldSpec {
  kind: FieldKind
  /** enum: the allowed values. */
  values?: readonly string[]
  /** text: the maximum length in characters. */
  max?: number
  /** Required on create (further conditional requirements live in the write path). */
  required?: boolean
  /** text: optional, but a value must not be blank — null clears it (decision task-intent-blank-rejected). */
  notBlank?: boolean
  /**
   * v0.23 map · map[]: the keys an entry has, each with its own spec (text, enum or
   * date). Without it a map is a flat map of free text keys (waiting_on, metadata).
   */
  keys?: Record<string, FieldSpec>
  /** v0.23 map[]: the key whose value is unique across the list's entries. */
  uniqueBy?: string
  /**
   * v0.24 text[]: the list has between min and max entries, none of them blank
   * and none twice (both read without the white space around an entry).
   * v0.28 map[]: the list has between min and max entries.
   */
  entries?: { min: number, max: number }
}

export const BINDINGS = ['task', 'standing'] as const
export type Binding = typeof BINDINGS[number]

export const RULE_TYPES = ['constraint', 'process', 'convention', 'behavior', 'security'] as const
export const APPLIES = ['always', 'situational'] as const
export const TASK_PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const
export const STAGES = TASK_STAGES
/** v0.22 task system: where a step stops for its person (before it acts, after it acted, not at all). */
export const CHECKPOINTS = ['before', 'after', 'none'] as const
/** v0.26: the agent CLI a task's runs use (claude · codex · qwen); absent: the cockpit's default. */
export const TASK_PROVIDERS = ['claude', 'codex', 'qwen'] as const
/**
 * v0.27: how a task's agent works on it — on its own (the runner starts it and it stops at the task's checkpoint)
 * or with its owner in the chat (decision task-agent-and-mode-fields).
 */
export const TASK_MODES = ['autonomous', 'with_you'] as const
export type TaskMode = typeof TASK_MODES[number]
/**
 * v0.23: what a wait is for, most urgent first — the order core picks waiting_on
 * from a task's waits by (task-state.ts). A question, a go or a failed run block
 * the agent and sort above the rest. v0.25: do (a step the person does themself,
 * "your move") sorts above a review, which does not block anything; outside
 * (someone outside has the next move) comes last.
 */
export const WAIT_KINDS = ['question', 'go', 'stopped', 'do', 'review', 'outside'] as const
/** v0.24: the most repeating times (crons) one task's schedule holds. */
export const SCHEDULE_CRONS_MAX = 10
/** v0.24: the most characters the reason of a schedule's wake-up (why) has. */
export const SCHEDULE_WHY_MAX = 2000
/** v0.23: a wait parked without an end date (snoozed_until). */
export const SNOOZED_OPEN = 'open'
const bool = (o: Omit<FieldSpec, 'kind'> = {}): FieldSpec => ({ kind: 'bool', ...o })
/** v0.19: the checked list (launched → released; incident and other for what the list does not cover). */
export const CHANGE_TYPES = [
  'created', 'started', 'completed', 'released', 'deployed', 'failed', 'incident', 'paused', 'resumed', 'deleted', 'other',
] as const

/** Engram origins the software writes (the cockpit notes pane, review triage, the default brain). */
export const ORIGINS = ['cockpit-notes', 'cockpit-review-triage', 'eml-default-brain'] as const
/** The origin of the default-brain seeds: its rules wait for the user's agreement (getting-started). */
export const SEED_ORIGIN = 'eml-default-brain'

const text = (o: Omit<FieldSpec, 'kind'> = {}): FieldSpec => ({ kind: 'text', ...o })
const list = (o: Omit<FieldSpec, 'kind'> = {}): FieldSpec => ({ kind: 'text[]', ...o })
const date = (o: Omit<FieldSpec, 'kind'> = {}): FieldSpec => ({ kind: 'date', ...o })
const oneOf = (values: readonly string[], o: Omit<FieldSpec, 'kind' | 'values'> = {}): FieldSpec => ({ kind: 'enum', values, ...o })

export const TYPE_FIELDS: Record<EngramType, Record<string, FieldSpec>> = {
  decision: {
    rationale: text({ required: true }),
    alternatives: list({ required: true }),
    binding: oneOf(BINDINGS),
    review_due_at: date(),
    detail: text(),
  },
  rule: {
    applies: oneOf(APPLIES, { required: true }),
    trigger: text({ max: RULE_TRIGGER_MAX_CHARS }),
    why: text({ required: true }),
    agreed: text({ required: true }),
    rule_type: oneOf(RULE_TYPES),
    detail: text(),
    review_due_at: date(),
  },
  profile: {
    core: { kind: 'bool' },
    detail: text(),
    review_due_at: date(),
  },
  status: {
    state: text({ required: true }),
    next_step: text(),
    blockers: list(),
    detail: text(),
  },
  task: {
    intent: text({ notBlank: true }),
    context: text(),
    priority: oneOf(TASK_PRIORITIES),
    assignee_ids: list(),
    due_date: date(),
    blockers: list(),
    stage: oneOf(STAGES),
    outcome: text(),
    // v0.22 task system (cockpit spaces that switch it on): the steps that must
    // be done before this one starts, where it stops for its person, and who
    // has to act next ({ who, why, since, session_id }, written by the cockpit's router).
    depends_on: list(),
    checkpoint: oneOf(CHECKPOINTS),
    // Who acts next, written by the cockpit: who, kind (question · go · stopped · do ·
    // review · outside), why, since, session_id, due.
    waiting_on: { kind: 'map' },
    // What has to be true for the task to be done; the agent proposes it and
    // checks it at every wake-up (decision agent-schedules-own-follow-ups).
    goal: text(),
    // v0.27: the agent that works on the task, one of its owner's agents (the
    // server checks it where the write is authored); the owner stays in
    // assignee_ids. It stays when the mode changes (decision task-agent-and-mode-fields).
    agent: text({ notBlank: true }),
    // v0.27: autonomous (the agent works on its own) · with_you (it works with
    // its owner). Setting autonomous makes the task ready for it in the same
    // write (task-state.ts settleTaskMode).
    mode: oneOf(TASK_MODES),
    // v0.27: the runner's trigger — a request is open while no run on the task
    // started at or after it. Only an autonomous task has one.
    requested_at: date(),
    // v0.22: the task's name as a person reads it in a list (verb + object + scope,
    // about 60 characters). The kebab title stays the recall anchor and is not shown.
    display_title: text({ max: 80, notBlank: true }),
    // v0.26: the agent CLI the runner starts the task's sessions with (claude ·
    // codex · qwen); absent, the cockpit's default. Its own field: a change of
    // agent or mode leaves it.
    provider: oneOf(TASK_PROVIDERS),
    // The task's schedule — its repeating times (crons, five-field, read in
    // time_zone) and at most one wake-up (at, with why it was set); paused and
    // ends_at hold for the whole schedule. The next run time is computed, not
    // stored. It is a field of the task, apart from its agent and mode (who works
    // on a task and when someone looks again are separate), and the wake-up names who
    // it is for: by, a handle (an agent: a run on the task; a person: a
    // reminder), and by_session, the session that set it.
    // task-state.ts checks that it has a time and brings it to its stored form.
    schedule: {
      kind: 'map',
      keys: {
        crons: list({ entries: { min: 1, max: SCHEDULE_CRONS_MAX } }),
        at: date(),
        why: text({ max: SCHEDULE_WHY_MAX }),
        by: text({ notBlank: true }),
        by_session: text(),
        time_zone: text({ notBlank: true }),
        paused: bool(),
        ends_at: date(),
      },
    },
    // v0.23: everyone the task waits on, one entry per wait; core keeps waiting_on
    // as the most urgent one (task-state.ts).
    waits: {
      kind: 'map[]',
      uniqueBy: 'id',
      keys: {
        id: text({ required: true, notBlank: true }),
        who: text({ required: true, notBlank: true }),
        kind: oneOf(WAIT_KINDS),
        why: text(),
        since: date(),
        session_id: text(),
        // parked: an ISO date it comes back at, or "open" (task-state.ts checks it)
        snoozed_until: text({ notBlank: true }),
        // v0.25: when the step this wait asks for is due (an ISO date, or a date and time)
        due: date(),
      },
    },
  },
  event: {
    occurred_at: date({ required: true }),
    change_type: oneOf(CHANGE_TYPES, { required: true }),
    source_url: text(),
    detail: text(),
  },
  log: {
    what: text({ required: true }),
    landed: text({ required: true }),
    next: text({ required: true }),
    open_threads: list(),
    detail: text(),
  },
  reference: {
    source: text({ required: true }),
    source_name: text(),
    checked_at: date(),
    detail: text(),
  },
  note: {
    binding: oneOf(BINDINGS),
    detail: text(),
  },
  learning: {},
}

const article = (type: string) => (/^[aeio]/.test(type) ? 'an' : 'a')

/** "Invalid engram: unknown field(s) … for a <type>. Allowed: …". */
export function unknownFieldsError(type: string, unknown: string[], allowed: readonly string[]): Error {
  return new Error(
    `Invalid engram: unknown field${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')} for ${article(type)} ${type}. ` +
    `Allowed: ${allowed.join(', ')}.`,
  )
}

/** A date field's text: a date, or a timestamp with an optional zone (it must also parse). */
export const ISO_DATE_FIELD = /^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/

function isIsoDate(v: string): boolean {
  return ISO_DATE_FIELD.test(v) && !Number.isNaN(Date.parse(v.replace(' ', 'T')))
}

/**
 * v0.20: a date field stored as a timestamp, ISO-8601 UTC with milliseconds —
 * review_due_at, so it compares with the clock as text. A date alone is
 * midnight UTC; a value without a zone is UTC (SQLite's own format).
 */
export function isoTimestamp(value: string): string {
  const zoneless = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value)
  return new Date(Date.parse(zoneless ? `${value.replace(' ', 'T')}Z` : value)).toISOString()
}

/** The timestamp-valued date fields, normalized on every write (isoTimestamp). */
export const TIMESTAMP_FIELDS: readonly string[] = ['review_due_at']

/** Normalize the timestamp-valued fields of a properties object in place (after validateFields). */
export function normalizeTimestampFields(props: Record<string, unknown>): void {
  for (const k of TIMESTAMP_FIELDS) if (typeof props[k] === 'string') props[k] = isoTimestamp(props[k] as string)
}

/** A task's assignee_ids as stored: each handle once, an empty list as no assignee. */
export function normalizeAssignees(props: Record<string, unknown>): void {
  if (!Array.isArray(props.assignee_ids)) return
  const handles = [...new Set(props.assignee_ids as string[])]
  if (handles.length === 0) delete props.assignee_ids
  else props.assignee_ids = handles
}

/** One field's value against its spec; null is a clear (handled by the caller). Returns a problem or null. */
export function fieldProblem(name: string, spec: FieldSpec, value: unknown): string | null {
  switch (spec.kind) {
    case 'text':
      if (typeof value !== 'string') return `${name} must be text.`
      if (spec.max !== undefined && value.length > spec.max) return `${name} is at most ${spec.max} characters (got ${value.length}).`
      return null
    case 'text[]':
      if (!Array.isArray(value) || value.some(v => typeof v !== 'string')) return `${name} must be a list of text.`
      if (spec.entries) {
        const { min, max } = spec.entries
        if (value.length < min || value.length > max) return `${name} takes ${min} to ${max} entries (got ${value.length}).`
        const seen = new Set<string>()
        for (const [i, entry] of (value as string[]).entries()) {
          const v = entry.trim()
          if (v === '') return `${name}[${i}] must not be blank.`
          if (seen.has(v)) return `${name}: ${v} occurs twice.`
          seen.add(v)
        }
      }
      return null
    case 'enum':
      if (typeof value !== 'string' || !spec.values!.includes(value)) return `${name} must be one of ${spec.values!.join(', ')}.`
      return null
    case 'bool':
      if (typeof value !== 'boolean') return `${name} must be true or false.`
      return null
    case 'date':
      if (typeof value !== 'string' || !isIsoDate(value)) return `${name} must be an ISO date (YYYY-MM-DD or a full timestamp).`
      return null
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${name} must be a number.`
      return null
    case 'map':
      if (spec.keys) return entryProblem(name, spec.keys, value)
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.values(value as Record<string, unknown>).some(v => typeof v !== 'string')) {
        return `${name} must be a flat map of text values.`
      }
      return null
    case 'map[]': {
      if (!Array.isArray(value)) return `${name} must be a list of entries.`
      if (spec.entries && (value.length < spec.entries.min || value.length > spec.entries.max)) {
        return `${name} takes ${spec.entries.min} to ${spec.entries.max} entries (got ${value.length}).`
      }
      for (let i = 0; i < value.length; i++) {
        const p = entryProblem(`${name}[${i}]`, spec.keys ?? {}, value[i])
        if (p) return p
      }
      if (spec.uniqueBy) {
        const seen = new Set<unknown>()
        for (const entry of value as Array<Record<string, unknown>>) {
          if (seen.has(entry[spec.uniqueBy])) return `${name}: ${spec.uniqueBy} ${String(entry[spec.uniqueBy])} occurs twice.`
          seen.add(entry[spec.uniqueBy])
        }
      }
      return null
    }
  }
}

/**
 * v0.23: one entry of a shaped map (or of a map[] list) against its keys: an
 * object with only those keys, every required one there, each value as its
 * spec says. A key is left out, not null.
 */
function entryProblem(name: string, keys: Record<string, FieldSpec>, value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return `${name} must be an object with ${Object.keys(keys).join(', ')}.`
  const entry = value as Record<string, unknown>
  const unknown = unknownKeys(entry, keys)
  if (unknown.length > 0) return `${name} has unknown key${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')} (it takes ${Object.keys(keys).join(', ')}).`
  for (const [k, spec] of Object.entries(keys)) {
    const v = entry[k]
    if (v === undefined || v === null) {
      if (v === null) return `${name}.${k} is left out, not null.`
      if (spec.required) return `${name} needs ${k}.`
      continue
    }
    const p = fieldProblem(`${name}.${k}`, spec, v)
    if (p) return p
    if ((spec.required || spec.notBlank) && isBlank(v)) return `${name}.${k} must not be blank.`
  }
  return null
}

/** True when a required text / list field has no content. */
export function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return !value.some(v => typeof v === 'string' && v.trim() !== '')
  return false
}

/**
 * Check the typed fields of a write. `fields` holds only the type's fields (the
 * caller split them from the universal ones). On create, required fields must
 * be there; on update a null clears an optional field and a required one
 * cannot be cleared. Throws `Invalid engram: …` naming every problem.
 */
export function validateFields(type: EngramType, fields: Record<string, unknown>, mode: 'create' | 'update', notRequired: readonly string[] = []): void {
  const specs = TYPE_FIELDS[type]
  const unknown = unknownKeys(fields, specs)
  if (unknown.length > 0) throw unknownFieldsError(type, unknown, Object.keys(specs))
  const problems: string[] = []
  for (const [name, spec] of Object.entries(specs)) {
    const value = fields[name]
    if (value === undefined) {
      if (mode === 'create' && spec.required && !notRequired.includes(name)) problems.push(`${article(type)} ${type} needs ${name}.`)
      continue
    }
    if (value === null) {
      if (spec.required) problems.push(`${name} is required and cannot be cleared.`)
      continue
    }
    const p = fieldProblem(name, spec, value)
    if (p) { problems.push(p); continue }
    if (spec.required && isBlank(value)) problems.push(`${name} must not be empty.`)
    else if (spec.notBlank && isBlank(value)) problems.push(`${name} must not be blank — leave it out, or send null to clear it.`)
  }
  if (problems.length > 0) throw new Error(`Invalid engram: ${problems.join(' ')}`)
}

/** Split a flat write body into the type's fields and everything else. */
export function splitFields(type: EngramType, body: Record<string, unknown>): { fields: Record<string, unknown>, rest: Record<string, unknown> } {
  const specs = TYPE_FIELDS[type]
  const fields: Record<string, unknown> = {}
  const rest: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined) continue
    if (Object.hasOwn(specs, k)) fields[k] = v
    else rest[k] = v
  }
  return { fields, rest }
}
