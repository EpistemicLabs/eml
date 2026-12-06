import type { TempSettings } from './session-temp.js'

/**
 * What becomes of a session's own temp folder (domain/session-temp.ts) once its work is done: the cleanup moves it to a
 * trash, and the trash deletes it after a while.
 *
 * A folder goes to the trash only when its session is not running, has been put away for the grace time, its task is
 * closed (or it has none, or it is a finished run of a scheduled task), no session it started is still open, no
 * program uses it, and it holds no work that exists nowhere else. Anything the cleanup cannot tell keeps the folder. A
 * folder no session owns goes once it has not changed for the grace time.
 *
 * The trash deletes a folder after trashDays, sooner (dataDays) when it holds files that look like data, and the
 * oldest ones early when the folders take too much space. With confirmDeletes on, nothing is deleted without the
 * user's word.
 *
 * Domain layer: the rules only, with codes the UI turns into words. The clock is passed in.
 */

/** Why a folder stays where it is. */
export type KeepReason =
  | 'running' | 'listed' | 'grace' | 'task_open' | 'task_unknown' | 'child_open'
  | 'in_use' | 'in_use_unknown' | 'unsaved' | 'unsaved_unknown' | 'orphan_fresh'

/** Why a folder went to the trash. */
export type TrashReason = 'task_closed' | 'no_task' | 'run_done' | 'orphan'

export type Verdict =
  | { action: 'keep'; reason: KeepReason; detail?: string }
  | { action: 'trash'; reason: TrashReason }

/** Its task: none, open, closed (resolved, invalidated, superseded), or the brain could not say. */
export type TaskState = 'none' | 'open' | 'closed' | 'unknown'

/** What the cockpit knows of the session that owns a folder. */
export interface OwnerFacts {
  running: boolean
  /** When it was put away; null: still in the lists. */
  archivedAt: number | null
  task: TaskState
  /** A run its task's schedule started (the ledger's jobId): done once it is put away, while the task stays open. */
  scheduledRun: boolean
  /** A session it started, or one started by those, is still open. */
  openChild: boolean
}

/** What exists only in the folder: git changes, stashes and commits not on a remote, bundle or patch files. */
export interface Unsaved {
  changes: number
  stashes: number
  /** Repositories with commits on no remote branch. */
  unpushed: number
  /** *.bundle, *.patch and *.diff files outside .git and node_modules. */
  keptFiles: number
}

export interface FolderFacts {
  /** Its session; null: no ledger entry owns the folder. */
  owner: OwnerFacts | null
  /** Its newest change; null: could not be read. */
  lastChange: number | null
  /** A program has its working folder, a file or its temp variables in it; null: could not be told. */
  inUse: boolean | null
  /** null: could not be checked (a git that failed, a part of the folder that could not be read). */
  unsaved: Unsaved | null
}

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
export const GB = 1024 ** 3

/** Whether a folder goes to the trash now, and why it stays when it does not. */
export function judgeFolder(facts: FolderFacts, settings: TempSettings, now: number): Verdict {
  const grace = settings.graceHours * HOUR
  const owner = facts.owner
  if (owner) {
    if (owner.running) return keep('running')
    if (owner.archivedAt === null) return keep('listed')
    if (now - owner.archivedAt < grace) return keep('grace')
    if (owner.task === 'unknown') return keep('task_unknown')
    if (owner.task === 'open' && !owner.scheduledRun) return keep('task_open')
    if (owner.openChild) return keep('child_open')
  } else if (facts.lastChange === null || now - facts.lastChange < grace) {
    return keep('orphan_fresh')
  }
  if (facts.inUse === null) return keep('in_use_unknown')
  if (facts.inUse) return keep('in_use')
  if (facts.unsaved === null) return keep('unsaved_unknown')
  const detail = unsavedDetail(facts.unsaved)
  if (detail) return { action: 'keep', reason: 'unsaved', detail }
  if (!owner) return { action: 'trash', reason: 'orphan' }
  return { action: 'trash', reason: owner.task === 'closed' ? 'task_closed' : owner.task === 'none' ? 'no_task' : 'run_done' }
}

const keep = (reason: KeepReason): Verdict => ({ action: 'keep', reason })

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** What exists only in the folder, in a few words; null: nothing. */
export function unsavedDetail(unsaved: Unsaved): string | null {
  const parts = [
    unsaved.changes > 0 ? `${count(unsaved.changes, 'change', 'changes')} not uploaded` : null,
    unsaved.stashes > 0 ? count(unsaved.stashes, 'stash', 'stashes') : null,
    unsaved.unpushed > 0 ? 'commits not uploaded' : null,
    unsaved.keptFiles > 0 ? count(unsaved.keptFiles, 'bundle or patch file', 'bundle or patch files') : null,
  ].filter((part): part is string => part !== null)
  return parts.length ? parts.join(', ') : null
}

/** Whether a session it started, or one started by those, is still open (put away sessions are not). */
export function hasOpenDescendant(sessionId: string, sessions: ReadonlyArray<{ sessionId: string; parentSessionId: string | null; open: boolean }>): boolean {
  const seen = new Set([sessionId])
  const below = [sessionId]
  for (let i = 0; i < below.length; i += 1) {
    for (const child of sessions) {
      if (child.parentSessionId !== below[i] || seen.has(child.sessionId)) continue
      if (child.open) return true
      seen.add(child.sessionId)
      below.push(child.sessionId)
    }
  }
  return false
}

const DATA_EXTENSION = /\.(db|sqlite3?|db-wal|db-shm|csv|tsv|xlsx?|eml|mbox|msg|pem|key|p12)$/i
const DATA_WORD = /(^|[^a-z0-9])(export|attachment|dump|backup|secret|credential|password|invoice)s?([^a-z0-9]|$)/i
const NEVER_DATA = new Set(['node_modules', '.git'])

/**
 * Whether a file (its path relative to the folder) looks like data: a database, an env file, a table, mail, a key, or
 * a name that says export, attachment, dump, backup, secret, credential, password or invoice. Never what sits under
 * node_modules or .git. Documents (pdf, docx) do not count.
 */
export function looksLikeData(relativePath: string): boolean {
  const segments = relativePath.split(/[\\/]/).filter(Boolean)
  if (segments.some((segment) => NEVER_DATA.has(segment))) return false
  const name = segments.at(-1) ?? ''
  return name === '.env' || name.startsWith('.env.') || DATA_EXTENSION.test(name) || DATA_WORD.test(name)
}

/** A folder in the trash. */
export interface TrashItem {
  id: string
  /** The session it was the folder of; null: none owned it. */
  sessionId: string | null
  /** Its name in the sessions' root. */
  folder: string
  movedAt: number
  bytes: number
  looksLikeData: boolean
  /** The user said keep: it is never deleted on its own. */
  kept: boolean
  /** Why it went to the trash; null: a reason this version does not know (a newer one wrote it). */
  reason: TrashReason | null
}

/** When a trash item's time is up. */
export function purgeAfter(item: Pick<TrashItem, 'movedAt' | 'looksLikeData'>, settings: TempSettings): number {
  return item.movedAt + (item.looksLikeData ? settings.dataDays : settings.trashDays) * DAY
}

/** Past this share of the budget, the oldest trash goes early … */
export const HIGH_MARK = 0.85
/** … until the folders take no more than this share. */
export const LOW_MARK = 0.75
/** Free disk below this, the oldest trash goes early too. */
export const RESERVE_BYTES = 5 * GB

/** cleanup: its time in the trash is up; budget: it makes room. */
export interface PlannedDelete { id: string; by: 'cleanup' | 'budget' }

export interface PurgePlan {
  /** Deleted now. */
  purge: PlannedDelete[]
  /** Would be deleted, but wait for the user's word (confirmDeletes). */
  awaiting: PlannedDelete[]
  /** Still past its mark once the planned items are gone: the space budget, or the free disk; null: neither. */
  over: 'budget' | 'disk' | null
}

/**
 * Which trash items go: every one past its time; and when the folders take more than HIGH_MARK of the budget or the
 * free disk is below RESERVE_BYTES, the oldest further ones until they take LOW_MARK and the reserve is free, as far
 * as the trash allows. A kept item never goes on its own. With confirmDeletes on, nothing goes: all of them wait.
 * `usedBytes` is the sessions' folders and the trash together; `freeBytes` null: the free disk is not known.
 */
export function planPurge(items: readonly TrashItem[], usedBytes: number, freeBytes: number | null, settings: TempSettings, now: number): PurgePlan {
  const budget = settings.budgetGb * GB
  const candidates = items.filter((item) => !item.kept)
  const planned: PlannedDelete[] = []
  let used = usedBytes
  let free = freeBytes
  const take = (item: TrashItem, by: PlannedDelete['by']) => {
    planned.push({ id: item.id, by })
    used -= item.bytes
    if (free !== null) free += item.bytes
  }
  for (const item of candidates) if (purgeAfter(item, settings) <= now) take(item, 'cleanup')
  const short = () => free !== null && free < RESERVE_BYTES
  if (used > budget * HIGH_MARK || short()) {
    const taken = new Set(planned.map((p) => p.id))
    for (const item of [...candidates].sort((a, b) => a.movedAt - b.movedAt)) {
      if (used <= budget * LOW_MARK && !short()) break
      if (!taken.has(item.id)) take(item, 'budget')
    }
  }
  const over = used > budget * HIGH_MARK ? 'budget' : short() ? 'disk' : null
  return settings.confirmDeletes ? { purge: [], awaiting: planned, over } : { purge: planned, awaiting: [], over }
}

/** A warned folder is warned about again only after it fell below this share of the threshold. */
export const REARM_SHARE = 0.8

/**
 * Whether a running session's folder gets a size notice now (`warn`), and whether it counts as warned from here on.
 * Never a pause, never a delete: a notice once per crossing of sessionWarnGb; 0 turns it off.
 */
export function sizeWarning(bytes: number, settings: TempSettings, warned: boolean): { warn: boolean; warned: boolean } {
  const threshold = settings.sessionWarnGb * GB
  if (threshold <= 0) return { warn: false, warned: false }
  if (bytes > threshold) return { warn: !warned, warned: true }
  return { warn: false, warned: warned && bytes >= threshold * REARM_SHARE }
}

/** What a scan of a folder found. */
export interface FolderScan {
  /** Bytes it takes on disk, each hard-linked file once; null: a part could not be read, so it could not be determined. */
  bytes: number | null
  /** The newest change of anything in it; null: nothing could be read. */
  lastChange: number | null
  /** A file in it looks like data (looksLikeData). */
  looksLikeData: boolean
  /** The folders in it that hold a git repository (a .git folder or file), relative to it. */
  gitDirs: string[]
  /** *.bundle, *.patch and *.diff files outside .git and node_modules. */
  keptFiles: number
}

/** One line of the cleanup's log: ids, sizes and outcomes, never a file name. */
export interface TempLogEntry {
  at: string
  op: 'trash' | 'restore' | 'delete' | 'delete_failed'
  id: string
  sessionId: string | null
  bytes: number | null
  reason: TrashReason | null
  by: 'cleanup' | 'budget' | 'user' | 'resume'
}
