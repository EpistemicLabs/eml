import { nextCronTime, parseCron, shortestGap, type CronSpec } from './schedule.js'
import type { ScheduleFields } from './task-mode.js'

/**
 * A task's schedule (decision task-schedules-live-in-the-brain): the task's schedule field is the only place a schedule
 * lives, apart from its agent and mode: who works on a task and when someone looks again are separate. It holds repeating
 * times (crons, read in time_zone) and at most one wake-up (at, with its reason why, who it is for, by, and
 * the session that set it, by_session). paused holds for the whole schedule; ends_at ends the repeating times and
 * leaves the wake-up alone, which fires at its own time. The next run is computed from it, never stored, and the
 * task's text says what each time is for.
 *
 * Only firing, an explicit removal or the task closing ends a wake-up: a mode switch never does.
 *
 * The cockpit of the task's owner fires it. What only that machine needs it keeps in a local record per task
 * (domain/job.ts): among it the cursor the crons are due after and the wake-up it fired last.
 *
 * Everything here is pure. The edit helpers take a schedule (or null: none) and return the next one, or null when
 * nothing is left; a bad input throws a ScheduleError whose message the caller shows. A schedule is written to the
 * brain through application/task-schedule-write.ts, never by hand.
 */

/**
 * The notes the schedule mirror (removed with schema 24) wrote with a schedule before it wrote the field alone. A task
 * whose newest note is one of them has no status line from it (domain/status-line.ts): it says nothing about where
 * the task stands.
 */
export const MIRROR_NOTES: readonly string[] = [
  'Its schedule, as the job on the owner\'s cockpit runs it.',
  'No job runs it at a time any more: its schedule is cleared.',
]

/** What the brain accepts (packages/core): more is refused, so the helpers refuse or cut before the write. */
export const SCHEDULE_LIMITS = {
  /** Repeating times per task. */
  crons: 10,
  /** Characters of a wake-up's reason; a longer one is cut. */
  whyChars: 2000,
} as const

/** A schedule edit that cannot be made; its message says why, for whoever asked. */
export class ScheduleError extends Error {}

type Scheduled = { properties?: { schedule?: ScheduleFields | null } | null }

/** The task's schedule, or null: one without a repeating time and without a wake-up is none. */
export function scheduleOf(task: Scheduled): ScheduleFields | null {
  return tidy(task.properties?.schedule)
}

/**
 * The task has a schedule: the task is the truth, whatever this cockpit knows of it. A paused schedule and one past
 * its end still count: only ending it takes it off the task.
 */
export function hasSchedule(task: Scheduled): boolean {
  return scheduleOf(task) !== null
}

const iso = (at: number) => new Date(at).toISOString()
const time = (text: string | null | undefined): number | null => {
  const at = text ? Date.parse(text) : NaN
  return Number.isFinite(at) ? at : null
}

/** The schedule with its keys in the brain's order and nothing empty; null when it has no time at all. */
function tidy(schedule: ScheduleFields | null | undefined): ScheduleFields | null {
  if (!schedule) return null
  const crons = [...new Set((schedule.crons ?? []).map((c) => c.trim()).filter(Boolean))]
  const at = time(schedule.at)
  if (crons.length === 0 && at === null) return null
  const ends = time(schedule.ends_at)
  return {
    ...(crons.length > 0 ? { crons } : {}),
    ...(at !== null ? { at: iso(at) } : {}),
    ...(at !== null && schedule.why?.trim() ? { why: schedule.why.trim().slice(0, SCHEDULE_LIMITS.whyChars) } : {}),
    ...(at !== null && schedule.by?.trim() ? { by: schedule.by.trim() } : {}),
    ...(at !== null && schedule.by_session ? { by_session: schedule.by_session } : {}),
    ...(schedule.time_zone ? { time_zone: schedule.time_zone } : {}),
    ...(schedule.paused ? { paused: true } : {}),
    ...(ends !== null ? { ends_at: iso(ends) } : {}),
  }
}

/** A cron's next time after `after` in the zone; null when it never fires or is not a cron. */
function nextOf(cron: string, zone: string, after: number): number | null {
  try {
    return nextCronTime(parseCron(cron), zone, after)
  } catch {
    return null
  }
}

/** The repeating times fire nothing now: the schedule is paused, or past its end. */
const isOff = (schedule: ScheduleFields, now: number): boolean => {
  const ends = time(schedule.ends_at)
  return Boolean(schedule.paused) || (ends !== null && now > ends)
}

/**
 * The schedule's repeating times fire nothing at `now`: there is none, it is paused, or its end has passed. The
 * wake-up is not the end's: a schedule past its end may still hold one that fires at its time (dueOf).
 */
export function scheduleIsOff(schedule: ScheduleFields | null | undefined, now: number): boolean {
  const s = tidy(schedule)
  return !s || isOff(s, now)
}

/** Two times name the same instant, whatever their ISO form; false when either is no time. */
export function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  const at = time(a)
  return at !== null && at === time(b)
}

/**
 * When the schedule fires next after `now` (ISO): the earliest of its wake-up and each repeating time's next one.
 * Null: no schedule, paused, or no time ahead (the repeating times have ended: none at or before ends_at is left, and
 * no wake-up is ahead). ends_at ends the repeating times only: a wake-up ahead is next whatever the end says. A
 * wake-up that has passed is not ahead: it is due (dueOf), not next.
 */
export function nextRunOfSchedule(schedule: ScheduleFields | null | undefined, now: number): string | null {
  const s = tidy(schedule)
  if (!s || s.paused) return null
  const times: number[] = []
  const at = time(s.at)
  if (at !== null && at > now) times.push(at)
  const ends = time(s.ends_at)
  for (const cron of s.crons ?? []) {
    const next = nextOf(cron, s.time_zone ?? 'UTC', now)
    if (next !== null && (ends === null || next <= ends)) times.push(next)
  }
  return times.length === 0 ? null : iso(Math.min(...times))
}

/** What this cockpit remembers of a task's schedule (the local record, domain/job.ts). */
export interface ScheduleState {
  /** Repeating times are due after it (ISO); null: the schedule was not seen before. */
  cursor?: string | null
  /** The wake-up fired last (its at): it fires once, also when clearing it on the task failed. */
  firedWake?: string | null
}

export interface DueWake { at: string; why: string | null; by: string | null; bySession: string | null }
export interface DueCron { cron: string; dueAt: string }

export interface ScheduleDue {
  /** What fires now, as ONE firing that names every time that is due; null when nothing is. dueAt: the earliest of them. */
  firing: { dueAt: string; wake: DueWake | null; crons: DueCron[] } | null
  /** Repeating times that were due longer ago than the late limit (the cockpit was not running): recorded, not run. */
  missed: DueCron[]
  /** The cursor to keep from now on. It moves only when it has to, so a pass with nothing due writes nothing. */
  cursor: string
}

/**
 * What of a schedule is due at `now`.
 *
 *   - The wake-up is due once its time has come, however long ago (it fires late), unless it is the one fired last.
 *   - A repeating time is due when its first time after the cursor has come; later than `lateLimitMs` it is missed
 *     instead. Each cron gives at most one time per pass: what else fell due while the cockpit was down is not made up.
 *   - A schedule seen for the first time (no cursor) is due from now on: no repeating time of the past fires.
 *   - A paused schedule is never due. The end (ends_at) ends the repeating times, and is judged at the time a time
 *     was due, not when the cockpit looks: a repeating time due at or before the end still fires when the pass comes
 *     just after it (within the late limit, as always), one due after the end never does. The wake-up is independent
 *     of the end: it fires at its time, also after it. For a paused schedule and one past its end the cursor moves
 *     to now, so nothing from that time is made up afterwards.
 *
 * The caller keeps `cursor` at once. The wake-up has fired only when a run that carries it got to a session: then the
 * caller sets firedWake to its at and clears it on the task; until then it is due again at every pass.
 */
export function dueOf(schedule: ScheduleFields | null | undefined, state: ScheduleState, now: number, lateLimitMs: number): ScheduleDue {
  const s = tidy(schedule)
  const cursor = time(state.cursor)
  if (!s || s.paused) return { firing: null, missed: [], cursor: iso(now) }
  const ends = time(s.ends_at)
  const inTime = (due: number) => ends === null || due <= ends

  const at = time(s.at)
  const wake: DueWake | null = at !== null && at <= now && at !== time(state.firedWake)
    ? { at: iso(at), why: s.why ?? null, by: s.by ?? null, bySession: s.by_session ?? null }
    : null

  const due: DueCron[] = []
  const missed: DueCron[] = []
  if (cursor !== null) {
    for (const cron of s.crons ?? []) {
      const next = nextOf(cron, s.time_zone ?? 'UTC', cursor)
      if (next === null || next > now || !inTime(next)) continue
      ;(now - next > lateLimitMs ? missed : due).push({ cron, dueAt: iso(next) })
    }
  }
  const moved = cursor === null || due.length > 0 || missed.length > 0 || isOff(s, now)
  const firing = wake || due.length > 0
    ? { dueAt: iso(Math.min(...(wake ? [Date.parse(wake.at)] : []), ...due.map((d) => Date.parse(d.dueAt)))), wake, crons: due }
    : null
  return { firing, missed, cursor: moved ? iso(now) : iso(cursor) }
}

/** What this cockpit knows of a task's schedule beside the task: its record's state, and a run of it that waits to start. */
export interface ScheduleFacts extends ScheduleState {
  /** The due time of a run that waits to start (no room yet, a busy session); null or absent: none. */
  waitingRunDueAt?: string | null
  /**
   * The record waits for the user's OK (its pendingApproval): the board shows it, and the task's repeating times are
   * held meanwhile (runComingAt).
   */
  needsOk?: boolean
}

/**
 * What of a schedule fires while the task's record waits for the user's OK (its pendingApproval): the wake-up alone.
 * The OK holds the channel, Run now and the repeating times; the wake-up was set by a session, not an outside sender.
 * Null when the schedule has no wake-up.
 */
export const whileHeldForOk = (schedule: ScheduleFields | null | undefined): ScheduleFields | null => setCrons(schedule, [])

/**
 * When the task is started next for its schedule, as this cockpit knows it (ISO), or null when nothing is coming: a
 * run that waits to start (its due time), else a time that is due now and not fired yet (the wake-up, a repeating
 * time after the cursor), else the schedule's next time ahead. Only what will really fire: while the record waits for
 * the user's OK (`needsOk`) no repeating time counts, only the wake-up (whileHeldForOk). The one answer to "the next
 * run" for what holds the task runner off a task, what the next-step check counts as a next trigger, and what the
 * board shows as the next run. A time already due lies in the past.
 */
export function runComingAt(schedule: ScheduleFields | null | undefined, facts: ScheduleFacts, now: number, lateLimitMs: number): string | null {
  if (facts.waitingRunDueAt) return facts.waitingRunDueAt
  const firing = facts.needsOk ? whileHeldForOk(schedule) : schedule
  return dueOf(firing, facts, now, lateLimitMs).firing?.dueAt ?? nextRunOfSchedule(firing, now)
}

const DAY_MIN = 24 * 60

/**
 * Two crons can fire closer to each other than `minGapMs`, judged by their minutes of the day whatever the date.
 * Both at the same minute are one firing. Crons that never share a day only meet over midnight.
 */
function tooClose(a: string, b: string, minGapMs: number): boolean {
  let x: CronSpec, y: CronSpec
  // A stored rule that is no cron fires never.
  try { [x, y] = [parseCron(a), parseCron(b)] } catch { return false }
  const min = minGapMs / 60_000
  const minutes = (s: CronSpec) => s.hours.flatMap((h) => s.minutes.map((m) => h * 60 + m))
  const meet = (p: Iterable<number>, q: Set<number>) => [...p].some((v) => q.has(v))
  const shareDay = meet(x.months, y.months) && (x.dayOr || y.dayOr || (meet(x.days, y.days) && meet(x.weekdays, y.weekdays)))
  const others = minutes(y)
  return minutes(x).some((m) => others.some((n) => {
    const gap = Math.abs(m - n)
    return (gap > 0 && gap < min && shareDay) || DAY_MIN - gap < min
  }))
}

/**
 * Why a repeating time cannot be taken, or null: not a cron, one that never fires, or one that fires, alone or together
 * with the task's `others`, more often than
 * `minGapMs` (domain/job.ts JOB_LIMITS.minGapMs).
 */
export function cronRefusal(cron: string, zone: string, now: number, minGapMs: number, others: readonly string[] = []): string | null {
  let spec
  try { spec = parseCron(cron) } catch (err) { return `cron: ${(err as Error).message}` }
  if (nextCronTime(spec, zone, now) === null) return 'that cron never fires'
  const gap = shortestGap(spec, zone, now)
  if (gap !== null && gap < minGapMs) return `that cron fires every ${Math.round(gap / 60_000)} min; at most every ${minGapMs / 60_000} min`
  for (const other of others) {
    if (other.trim() === cron.trim()) continue
    if (tooClose(cron, other, minGapMs)) return `that cron fires less than ${minGapMs / 60_000} min from the task's repeating time "${other}"; all of a task's times together fire at most every ${minGapMs / 60_000} min`
  }
  return null
}

const checked = (cron: string): string => {
  const text = cron.trim()
  try { parseCron(text) } catch (err) { throw new ScheduleError(`cron: ${(err as Error).message}`) }
  return text
}

/**
 * Set the wake-up: it replaces the task's wake-up and never touches a repeating time. `at` is an instant (ISO); `by`
 * who it is for (an agent's handle: a run; a person's: a reminder).
 * `timeZone` (where its writer reads it) is kept only on a schedule that names no zone and has no repeating time:
 * time_zone is the zone the repeating times are read in, and a wake-up never moves them (ones without a zone are
 * read in UTC, and stay there).
 */
export function setWake(schedule: ScheduleFields | null | undefined, wake: { at: string; why?: string | null; by?: string | null; bySession?: string | null; timeZone?: string }): ScheduleFields {
  const at = time(wake.at)
  if (at === null) throw new ScheduleError(`at: "${wake.at}" is not a date and time`)
  const { why: _why, by: _who, by_session: _by, ...rest } = schedule ?? {}
  return tidy({
    ...rest, at: iso(at),
    ...(wake.why ? { why: wake.why } : {}),
    ...(wake.by ? { by: wake.by } : {}),
    ...(wake.bySession ? { by_session: wake.bySession } : {}),
    ...(rest.time_zone || rest.crons?.length || !wake.timeZone ? {} : { time_zone: wake.timeZone }),
  })!
}

/** Clear the wake-up, with its reason, who it was for and its session; the repeating times stay. Null when nothing is left. */
export function clearWake(schedule: ScheduleFields | null | undefined): ScheduleFields | null {
  if (!schedule) return null
  const { at: _at, why: _why, by: _who, by_session: _by, ...rest } = schedule
  return tidy(rest)
}

/**
 * Add a repeating time; one the task already has is not added twice. `timeZone` is the zone the crons are read in
 * when the schedule has no repeating time yet: all of a task's crons are read in one zone, so a later one joins it
 * and never changes it.
 */
export function addCron(schedule: ScheduleFields | null | undefined, cron: string, timeZone?: string): ScheduleFields {
  const text = checked(cron)
  const crons = schedule?.crons ?? []
  if (crons.map((c) => c.trim()).includes(text)) return tidy(schedule)!
  if (crons.length >= SCHEDULE_LIMITS.crons) throw new ScheduleError(`a task has at most ${SCHEDULE_LIMITS.crons} repeating times; remove one first`)
  // Repeating times that name no zone are read in UTC: the new one joins them there (cronZoneRefusal says so first).
  const zone = crons.length > 0 ? schedule?.time_zone : timeZone ?? schedule?.time_zone
  return tidy({ ...schedule, crons: [...crons, text], ...(zone ? { time_zone: zone } : {}) })!
}

/**
 * The zone a cron must be written in to join the schedule, when `zone` is another one: a task's repeating times are
 * read in ONE zone, so a cron written elsewhere would join it at other hours than its writer meant. Null when the
 * cron can be added as it is (the schedule has no repeating time yet, or theirs is this zone). The one rule for every
 * way a repeating time is added: the schedule tool and the page's switch to autonomous.
 */
export function cronZoneRefusal(schedule: ScheduleFields | null | undefined, zone: string): string | null {
  // Repeating times that name no zone are read in UTC (nextRunOfSchedule, dueOf).
  const theirs = schedule?.crons?.length ? schedule.time_zone ?? 'UTC' : undefined
  return theirs && theirs !== zone ? theirs : null
}

/** Remove a repeating time. Removing the last one of a schedule without a wake-up leaves no schedule: null. */
export function removeCron(schedule: ScheduleFields | null | undefined, cron: string): ScheduleFields | null {
  if (!schedule) return null
  const { crons = [], ...rest } = schedule
  const left = crons.filter((c) => c.trim() !== cron.trim())
  return tidy(left.length > 0 ? { ...rest, crons: left } : rest)
}

/** Replace all repeating times; an empty list removes them. Null when nothing is left. */
export function setCrons(schedule: ScheduleFields | null | undefined, crons: readonly string[], timeZone?: string): ScheduleFields | null {
  const next = [...new Set(crons.map(checked))]
  if (next.length > SCHEDULE_LIMITS.crons) throw new ScheduleError(`a task has at most ${SCHEDULE_LIMITS.crons} repeating times`)
  const { crons: _old, ...rest } = schedule ?? {}
  return tidy({ ...rest, ...(next.length > 0 ? { crons: next } : {}), ...(timeZone ? { time_zone: timeZone } : {}) })
}

/** Pause or resume the whole schedule. Null without one. */
export function setPaused(schedule: ScheduleFields | null | undefined, paused: boolean): ScheduleFields | null {
  if (!schedule) return null
  const { paused: _was, ...rest } = schedule
  return tidy(paused ? { ...rest, paused: true } : rest)
}

/** Set when the schedule ends (ISO), or take the end off with null. Null without a schedule. */
export function setEndsAt(schedule: ScheduleFields | null | undefined, endsAt: string | null): ScheduleFields | null {
  if (!schedule) return null
  const { ends_at: _was, ...rest } = schedule
  if (endsAt === null) return tidy(rest)
  const at = time(endsAt)
  if (at === null) throw new ScheduleError(`ends_at: "${endsAt}" is not a date and time`)
  return tidy({ ...rest, ends_at: iso(at) })
}

/** The same schedule, whatever the key order or the ISO form of its times. */
export function sameSchedule(a: ScheduleFields | null | undefined, b: ScheduleFields | null | undefined): boolean {
  return JSON.stringify(tidy(a)) === JSON.stringify(tidy(b))
}

/** Who a wake-up can be a person's reminder for: this cockpit's member and the task's owners (assignee_ids name people only). */
export interface WakePeople {
  me: string
  owners?: readonly string[]
}

/**
 * The wake-up is a person's reminder: its by is this cockpit's member or one of the task's owners. Any other by is an
 * agent's, and a wake-up that names nobody is the task's agent's: both fire as a run on the task.
 */
export function isReminder(by: string | null | undefined, people: WakePeople): boolean {
  return Boolean(by) && (by === people.me || (people.owners ?? []).includes(by!))
}

/** Who a wake-up is for, as a journal or an answer says it: "a reminder for kim", "atlas checks back", "the agent checks back". */
export function wakeOwnerText(by: string | null | undefined, people: WakePeople): string {
  return isReminder(by, people) ? `a reminder for ${by}` : `${by || 'the agent'} checks back`
}

/** The schedule as the brain stores it (keys in order, nothing empty), or null for none. */
export const storedSchedule = (schedule: ScheduleFields | null | undefined): ScheduleFields | null => tidy(schedule)

/** "0 8 * * 1-5; 0 18 * * 1-5 (Europe/Berlin), wake-up 2026-11-27T02:00:00.000Z, paused": a schedule for a journal line or a report. */
export function scheduleText(schedule: ScheduleFields | null | undefined): string {
  const s = tidy(schedule)
  if (!s) return 'none'
  const parts = [
    ...(s.crons ? [`${s.crons.join('; ')}${s.time_zone ? ` (${s.time_zone})` : ''}`] : []),
    ...(s.at ? [`wake-up ${s.at}${s.by ? ` for ${s.by}` : ''}`] : []),
    ...(s.ends_at ? [`until ${s.ends_at}`] : []),
    ...(s.paused ? ['paused'] : []),
  ]
  return parts.join(', ')
}
