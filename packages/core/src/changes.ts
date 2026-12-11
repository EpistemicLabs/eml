// --- Structured changes (v0.29) --------------------------------------------------
//
// A change entry is what the brain recorded about one of its own writes, as
// data: the field it changed, the value before and after it, and why (cause).
// The command that applies an op writes it from the op and the state before
// it, so every replay writes the same rows. The words people and agents read
// are rendered from it at read time (renderChange): wording is presentation,
// not replay behaviour, and readers check fields instead of parsing text
// (decision journal-fact-or-claim-follows-from-writer, task brain-journal-layer).
//
// A large value (content, goal, intent, context) is not copied: from and to
// only say whether there was a value (true) or not (null); the op holds the text.

/** The cause of a change: the call itself, a side effect of a write to another engram, or a migration step. */
export type ChangeCause = 'direct' | `with:${string}` | `migration:${number}`

export interface Change {
  field: string
  from?: unknown
  to?: unknown
  cause?: ChangeCause
}

/** The task statuses that are closed (a change into one of them closes the task). */
export const CLOSED_STATUSES = ['resolved', 'invalidated'] as const
/** The open task statuses (a change from a closed one into one of them reopens it). */
export const OPEN_STATUSES = ['planned', 'active'] as const

/** The marker a bound item's journal keeps when it closed with its task (rendered "closed with task <id>"). */
export const CLOSED_WITH_TASK = 'closed with task'
/** The marker a learning's journal keeps when its lesson was sharpened. */
export const LEARNING_SHARPENED = 'content sharpened'

type Item = { type?: string, id?: string, title?: string | null, label?: string }
type Wait = { who?: string, why?: string, kind?: string }

const show = (v: unknown): string => v === undefined || v === null ? 'none'
  : Array.isArray(v) ? (v.length ? v.map(x => (typeof x === 'object' && x !== null ? JSON.stringify(x) : String(x))).join(', ') : 'none')
  : typeof v === 'object' ? JSON.stringify(v) : String(v)
const itemLabel = (i: Item) => `${i.title ?? i.id}`
const who = (w: unknown) => (w && typeof w === 'object' ? `${(w as Wait).who ?? '?'} · ${(w as Wait).why ?? '?'}` : 'nobody')

/**
 * A schedule as one journal word group — "crons <rule>; <rule> (<time zone>)",
 * "at <time> by <handle>" and "ends <time>" as far as it has them, paused
 * marked; "none" without one.
 */
export function scheduleText(s: Record<string, unknown> | undefined | null): string {
  if (!s) return 'none'
  const parts: string[] = []
  if (Array.isArray(s.crons) && s.crons.length > 0) parts.push(`crons ${s.crons.join('; ')}${s.time_zone ? ` (${String(s.time_zone)})` : ''}`)
  if (s.at !== undefined) parts.push(`at ${String(s.at)}${s.by !== undefined ? ` by ${String(s.by)}` : ''}`)
  if (s.ends_at !== undefined) parts.push(`ends ${String(s.ends_at)}`)
  return `${parts.join(', ')}${s.paused === true ? ' (paused)' : ''}`
}

/** The words of a change, as the journal shows it. */
export function renderChange(c: Change): string {
  const { field, from, to, cause } = c
  if (typeof cause === 'string' && cause.startsWith('with:') && field === 'status') return `${CLOSED_WITH_TASK} ${cause.slice('with:'.length)}`
  switch (field) {
    case 'created': {
      const t = (to ?? {}) as { status?: string, stage?: string }
      return `created (${t.status}${t.stage ? ` · stage ${t.stage}` : ''})`
    }
    case 'closed': { const t = (to ?? {}) as { status?: string, outcome?: string }; return `${t.status}: ${t.outcome}` }
    case 'reopened': return `reopened (${String(to)})`
    case 'superseded_by': return `superseded by ${String(to)}`
    case 'supersedes': return `supersedes ${String(to)}`
    case 'waiting_on': return `waiting on ${who(from)} → ${who(to)}`
    case 'waits': {
      const waits = (Array.isArray(to) ? to : []) as Wait[]
      return `waits → ${waits.length > 0 ? waits.map(w => `${w.who} · ${w.kind ?? 'wait'}`).join(', ') : 'none'}`
    }
    case 'start_request': return to === true ? 'start requested' : 'start request cleared'
    case 'schedule': return `schedule ${scheduleText(from as Record<string, unknown> | null)} → ${scheduleText(to as Record<string, unknown> | null)}`
    case 'description': case 'status_tracks': case 'metadata':
      return to === null || to === undefined ? `${field} cleared` : from === null || from === undefined ? `${field} set` : `${field} changed`
    case 'goal': case 'intent': return to === null || to === undefined ? `${field} cleared` : from === null || from === undefined ? `${field} set` : `${field} changed`
    case 'context': return 'context changed'
    case 'content': return 'content rewritten'
    case 'tags': case 'subjects': return `${field} → ${show(to)}`
    case 'bound': {
      const i = (to ?? {}) as Item
      const verb = i.type === 'decision' ? 'taken' : i.type === 'event' ? 'recorded' : 'written'
      return `${i.type} ${verb}: ${i.label ?? itemLabel(i)} (${i.id})`
    }
    case 'bound_moved': { const i = (to ?? {}) as Item; return `${i.type} moved here from ${String(from)}: ${itemLabel(i)} (${i.id})` }
    case 'bound_kept': { const i = (to ?? {}) as Item; return `kept as standing: ${i.type} ${itemLabel(i)} (${i.id})` }
    case 'bound_closed': { const i = (to ?? {}) as Item; return `closed with the task: ${i.type} ${itemLabel(i)} (${i.id})` }
    case 'sharpened': return LEARNING_SHARPENED
    case 'corrected': {
      const t = (to ?? {}) as { fields?: string[], session?: string | null }
      return `${(t.fields ?? []).join(', ')} corrected from session ${t.session ?? '(unknown)'}`
    }
    case 'run': {
      const r = (to ?? {}) as { id?: string, event?: string, origin?: string, driver?: string, agent?: string | null, end_reason?: string | null, ended?: boolean }
      if (r.event === 'ended') return `run ${r.id} ended${r.end_reason ? ` (${r.end_reason})` : ''}`
      if (r.event === 'resumed') return `run ${r.id} resumed`
      return `run ${r.id} started (${r.origin}, ${r.driver}${r.agent ? `, ${r.agent}` : ''})${r.ended ? ` and ended${r.end_reason ? ` (${r.end_reason})` : ''}` : ''}`
    }
    default: return `${field} ${show(from)} → ${show(to)}`
  }
}
