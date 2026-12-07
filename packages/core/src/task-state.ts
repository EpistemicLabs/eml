import { WAIT_KINDS, ISO_DATE_FIELD, SNOOZED_OPEN, isoTimestamp } from './fields'

// --- A task's agent and mode, schedule and waits (v0.23, v0.25, v0.27) ----------
//
// A task carries, next to its owner (assignee_ids):
//
//   agent        — v0.27: the agent that works on it, one of its owner's agents
//                  (the server checks that where the write is authored, never on
//                  replay). It cannot be cleared, and a change of mode keeps it.
//   mode         — v0.27: autonomous (the agent works on its own: the runner
//                  starts it, it stops at the checkpoint) · with_you (it works with
//                  its owner in the chat). A task without one is with_you.
//   checkpoint   — where an autonomous agent stops for its owner: before · after ·
//                  none. A with_you task keeps the one it had.
//   requested_at — the runner's trigger: a request is open while no run on the
//                  task started at or after it. Only an autonomous task has one.
//   schedule     — { crons?, at?, why?, by?, by_session?, time_zone?, paused?,
//                  ends_at? }: the task's repeating times and its one wake-up,
//                  owned by `by` (a handle: an agent's wake-up is a run, a
//                  person's a reminder) and set in by_session. It stands on its
//                  own: who works on a task and when someone looks again are separate.
//   waits        — [{ id, who, kind?, why?, since?, session_id?, snoozed_until?,
//                  due? }], everyone the task waits on; waiting_on is its most
//                  urgent entry.
//
// Core settles these on every task write (create and track), so every surface —
// MCP, REST, CLI, the cockpit — reads the same state and a replay derives it the
// same way. The rules:
//
// - v0.27 (decision task-agent-and-mode-fields): autonomous is the stored state,
//   and the write that sets it makes the task ready for it: the task has an agent
//   and a goal (else the write is refused), its checkpoint is after when it had
//   none, and it gets a start request at the write's time — unless it runs on its
//   schedule (repeating times, or a wake-up for its agent). A write with
//   start=true is a new request on an autonomous task that does not run on its
//   schedule. A goal or checkpoint is not cleared while the task is autonomous.
// - with_you changes the mode only: the agent and checkpoint stay, an open
//   request is cleared.
// - A new owner (assignee_ids' first handle changes) sets the mode to with_you,
//   unless the same write names the mode: an agent never works on its own for
//   someone who did not say so (the server lets only the owner set autonomous).
// - v0.25: no write of agent, mode or checkpoint touches the schedule, and a
//   write of the schedule touches neither.
// - A schedule has at least one of crons and at. Stored: its keys in the order
//   above, the absent ones left out; crons without the white space around an
//   entry, each once, in the order given; at and ends_at as ISO-8601 UTC with
//   milliseconds; why, by and by_session only next to at (they belong to the
//   wake-up).
// - A write of waits sets waiting_on to its most urgent entry (a wait that is
//   not parked first, then WAIT_KINDS order, an entry without a kind last, then
//   the oldest since, then list order), without its id and snoozed_until; an
//   empty list clears both. Parked is data, not the clock: a replay must derive
//   the same state, so a snooze that has run out still counts as parked here.
//   A wait's due (v0.25) is stored as given when it is a date, as ISO-8601 UTC
//   with milliseconds when it has a time.
// - A write of waiting_on (a cockpit that knows one wait) replaces waits with
//   that one wait; one without who is no wait.
// - One call writes one shape: waits or waiting_on.

type Props = Record<string, unknown>
type Wait = Record<string, string>
type Schedule = { crons?: string[], at?: string, why?: string, by?: string, by_session?: string, time_zone?: string, paused?: boolean, ends_at?: string }

/** v0.25: a schedule's stored keys, in their stored order. */
const SCHEDULE_KEYS = ['crons', 'at', 'why', 'by', 'by_session', 'time_zone', 'paused', 'ends_at'] as const
const WAIT_KEYS = ['id', 'who', 'kind', 'why', 'since', 'session_id', 'snoozed_until', 'due'] as const

const has = (o: Props, k: string) => o[k] !== undefined

/** An object with only `keys`, in that order, without the absent ones: the stored form is the same whatever order a caller sent. */
function ordered<T extends string>(value: Record<string, unknown>, keys: readonly string[], take: (v: unknown) => v is T): Record<string, T> {
  const out: Record<string, T> = {}
  for (const k of keys) if (take(value[k])) out[k] = value[k] as T
  return out
}
const isText = (v: unknown): v is string => typeof v === 'string'

/**
 * A schedule as stored (see the header): its keys in order; crons trimmed, each
 * once, in the order given; at and ends_at as ISO-8601 UTC with milliseconds;
 * why, by and by_session only with at. Throws when it has neither a repeating
 * time nor a wake-up.
 */
function storedSchedule(s: Record<string, unknown>): Schedule {
  const out: Schedule = {}
  if (Array.isArray(s.crons)) {
    const crons = [...new Set(s.crons.filter(isText).map(c => c.trim()).filter(c => c !== ''))]
    if (crons.length > 0) out.crons = crons
  }
  if (isText(s.at)) {
    out.at = isoTimestamp(s.at)
    if (isText(s.why)) out.why = s.why
    if (isText(s.by)) out.by = s.by
    if (isText(s.by_session)) out.by_session = s.by_session
  }
  if (out.crons === undefined && out.at === undefined) {
    throw new Error('Invalid engram: schedule needs a repeating time (crons) or a wake-up (at).')
  }
  if (isText(s.time_zone)) out.time_zone = s.time_zone
  if (typeof s.paused === 'boolean') out.paused = s.paused
  if (isText(s.ends_at)) out.ends_at = isoTimestamp(s.ends_at)
  return Object.fromEntries(SCHEDULE_KEYS.filter(k => out[k] !== undefined).map(k => [k, out[k]])) as Schedule
}

/**
 * A wait as stored: its keys in order, since and a dated snoozed_until as ISO-8601
 * UTC with milliseconds, due as given when it is a date and as ISO-8601 UTC with
 * milliseconds when it has a time. Throws on a snoozed_until that is neither a
 * date nor "open".
 */
function storedWait(w: Record<string, unknown>): Wait {
  const out = ordered(w, WAIT_KEYS, isText)
  if (out.since !== undefined) out.since = isoTimestamp(out.since)
  if (out.due !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(out.due)) out.due = isoTimestamp(out.due)
  if (out.snoozed_until !== undefined && out.snoozed_until !== SNOOZED_OPEN) {
    if (!isDate(out.snoozed_until)) throw new Error(`Invalid engram: a wait's snoozed_until is an ISO date or "${SNOOZED_OPEN}".`)
    out.snoozed_until = isoTimestamp(out.snoozed_until)
  }
  return out
}

const isDate = (v: string) => ISO_DATE_FIELD.test(v) && !Number.isNaN(Date.parse(v.replace(' ', 'T')))

const urgency = (w: Wait) => {
  const i = (WAIT_KINDS as readonly string[]).indexOf(w.kind)
  return i === -1 ? WAIT_KINDS.length : i
}

/** The most urgent of a task's waits (see the header), or undefined for none. */
export function mostUrgentWait(waits: readonly Wait[]): Wait | undefined {
  let best: Wait | undefined
  const parked = (w: Wait) => (w.snoozed_until === undefined ? 0 : 1)
  for (const w of waits) {
    if (best === undefined) { best = w; continue }
    const p = parked(w) - parked(best)
    if (p !== 0) { if (p < 0) best = w; continue }
    const d = urgency(w) - urgency(best)
    if (d < 0 || (d === 0 && w.since !== undefined && (best.since === undefined || w.since < best.since))) best = w
  }
  return best
}

/** waiting_on as the flat fields of a wait: the wait without its id. */
function waitingOnOf(w: Wait): Wait {
  const { id: _id, snoozed_until: _snoozed, ...rest } = w
  return rest
}

/**
 * The one wait a flat waiting_on stands for. Its values are taken as far as
 * they fit a wait (a kind outside WAIT_KINDS or a since that is no date is left
 * out); its id is its session_id, else "waiting_on". Undefined without who.
 */
function waitOf(waitingOn: Record<string, unknown>): Wait | undefined {
  const who = waitingOn.who
  if (typeof who !== 'string' || who.trim() === '') return undefined
  const w: Record<string, unknown> = { ...waitingOn }
  if (!(WAIT_KINDS as readonly unknown[]).includes(w.kind)) delete w.kind
  if (typeof w.since !== 'string' || !isDate(w.since)) delete w.since
  delete w.snoozed_until
  const sessionId = typeof w.session_id === 'string' && w.session_id.trim() !== '' ? w.session_id : 'waiting_on'
  return storedWait({ ...w, id: sessionId })
}

/**
 * The mirror of one task write: `patch` holds the typed fields the call sets
 * (validated; null clears one), `old` the task's stored properties ({} on
 * create). Adds to `patch` what the other shape becomes — null where it is
 * cleared — and brings the new shapes to their stored form. Throws `Invalid
 * engram: …` for a call that writes both shapes of one thing.
 */
export function mirrorTaskState(_old: Props, patch: Props): void {
  if (has(patch, 'waits') && has(patch, 'waiting_on')) {
    throw new Error('Invalid engram: pass waits or waiting_on, not both — waiting_on follows the most urgent wait.')
  }

  // v0.25: the schedule on its own; null ends it
  if (has(patch, 'schedule') && patch.schedule !== null) patch.schedule = storedSchedule(patch.schedule as Props)

  if (has(patch, 'waits')) {
    const waits = patch.waits === null ? [] : (patch.waits as Props[]).map(storedWait)
    const urgent = mostUrgentWait(waits)
    patch.waits = waits.length > 0 ? waits : null
    patch.waiting_on = urgent ? waitingOnOf(urgent) : null
  } else if (has(patch, 'waiting_on')) {
    const wait = patch.waiting_on === null ? undefined : waitOf(patch.waiting_on as Props)
    patch.waits = wait ? [wait] : null
  }
}

/** The patch's fields applied to stored properties: null deletes one, a value sets it. */
export function applyPatch(props: Props, patch: Props): void {
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete props[k]
    else if (v !== undefined) props[k] = v
  }
}

/** The first handle of a task's assignee_ids: its owner, when one is named. */
const ownerIn = (p: Props): unknown => (Array.isArray(p.assignee_ids) ? p.assignee_ids[0] : undefined)

/** The task runs at its own times: repeating times, or a wake-up for its agent (a person's wake-up is a reminder). */
function runsOnSchedule(schedule: unknown, agent: unknown): boolean {
  if (!schedule || typeof schedule !== 'object') return false
  const s = schedule as Schedule
  return (Array.isArray(s.crons) && s.crons.length > 0) || (s.at !== undefined && s.by !== undefined && s.by === agent)
}

const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '')

/**
 * v0.27: a task write's agent, mode, checkpoint and start request, settled (see the header): `patch` holds the
 * fields the call sets (validated; null clears one), `old` the stored properties ({} on create), `at` the write's
 * time and `start` whether the call asks for a new start request. Adds to `patch` what follows; throws `Invalid
 * engram: …` for a write that would leave an autonomous task without what it needs.
 */
export function settleTaskMode(old: Props, patch: Props, opts: { at: string, create: boolean, start?: boolean }): void {
  const after = (k: string) => (has(patch, k) ? patch[k] : old[k])
  if (!opts.create && has(patch, 'agent') && patch.agent === null && old.agent !== undefined) {
    throw new Error("Invalid engram: a task always has an agent — name another one of its owner's agents instead of clearing it.")
  }
  if (opts.create && !has(patch, 'mode')) patch.mode = 'with_you'
  // a new owner: their agent works with them until they say otherwise
  if (!opts.create && has(patch, 'assignee_ids') && !has(patch, 'mode') && ownerIn(patch) !== ownerIn(old) && old.mode === 'autonomous') {
    patch.mode = 'with_you'
  }
  if (has(patch, 'mode') && patch.mode === null) patch.mode = 'with_you'
  const mode = after('mode') ?? 'with_you'
  const becomes = mode === 'autonomous' && old.mode !== 'autonomous'
  if (opts.start && mode !== 'autonomous') {
    throw new Error('Invalid engram: start — the task works with its owner (mode with_you); set mode autonomous to let its agent work on it on its own.')
  }
  if (mode !== 'autonomous') {
    if (has(patch, 'requested_at') && patch.requested_at !== null) {
      throw new Error('Invalid engram: requested_at — only an autonomous task has a start request.')
    }
    if (old.requested_at !== undefined) patch.requested_at = null
    return
  }
  if (blank(after('agent'))) {
    throw new Error("Invalid engram: mode autonomous needs the task's agent — one of its owner's agents (agent).")
  }
  if ((becomes || opts.start || has(patch, 'goal')) && blank(after('goal'))) {
    throw new Error('Invalid engram: mode autonomous needs a goal — what has to be true for the task to be done, one checkable sentence (goal).')
  }
  if (blank(after('checkpoint'))) {
    if (has(patch, 'checkpoint')) throw new Error('Invalid engram: an autonomous task keeps a checkpoint (before · after · none); set mode with_you first to clear it.')
    patch.checkpoint = 'after'
  }
  const onSchedule = runsOnSchedule(after('schedule'), after('agent'))
  if (opts.start) {
    if (onSchedule) throw new Error('Invalid engram: start — the task runs at its own times (its schedule); change the schedule instead.')
    patch.requested_at = opts.at
  } else if (becomes && !onSchedule && !has(patch, 'requested_at')) {
    patch.requested_at = opts.at
  }
  if (has(patch, 'requested_at') && typeof patch.requested_at === 'string') patch.requested_at = isoTimestamp(patch.requested_at)
}
