import * as fs from 'node:fs'
import * as path from 'node:path'
import { isUnread, settingsOf, type HandBack, type HandBackSettings } from './domain/hand-back.js'
import { COCKPIT_HOME } from './paths.js'

/** Rows nobody waits for any more are dropped after this. */
const KEEP_MS = 14 * 24 * 60 * 60 * 1000

interface HandBacksFile {
  /** Since when this cockpit records hand-backs: a step that closed before is not handed back. */
  since: string
  rows: HandBack[]
  /** The sessions started on a main task without an agent: they only check the goal. */
  goalSessions?: string[]
  /** The thresholds (domain/hand-back.ts HandBackSettings); the person may edit them here, they are read at start. */
  settings?: unknown
}

const isRow = (r: unknown): r is HandBack => {
  const row = r as Partial<HandBack> | null
  return !!row && typeof row === 'object' && [row.id, row.spaceId, row.parentId, row.stepId, row.createdAt, row.state].every((v) => typeof v === 'string') && Array.isArray(row.items)
}

/** On its way, and not the close of a last step: only an older version records such a row. */
const isOlder = (r: HandBack): boolean => !r.lastStep && (isUnread(r) || r.state === 'delivered')

/**
 * hand-backs.json: the hand-backs of this cockpit's main tasks, one row each. Rewritten whole, owner-only. A file that
 * cannot be read is set aside, never overwritten: its rows are still owed to someone.
 */
export class HandBackStore {
  private data: HandBacksFile

  constructor(readonly file = path.join(COCKPIT_HOME, 'hand-backs.json'), now = Date.now()) {
    this.data = { since: new Date(now).toISOString(), rows: [] }
    let raw: string | null = null
    let older = false
    try {
      raw = fs.readFileSync(file, 'utf8')
      const parsed = JSON.parse(raw) as Partial<HandBacksFile>
      if (!Array.isArray(parsed.rows) || typeof parsed.since !== 'string') throw new Error('not a hand-backs file')
      this.data = { since: parsed.since, rows: parsed.rows.filter(isRow), goalSessions: Array.isArray(parsed.goalSessions) ? parsed.goalSessions.filter((id) => typeof id === 'string') : [], settings: parsed.settings }
      older = this.data.rows.some(isOlder)
    } catch (err) {
      if (raw === null && (err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      if (raw !== null) fs.renameSync(file, `${file}.unreadable-${now}`)
      this.persist()
    }
    if (older) this.keepOnSteps(raw!)
    this.dropBefore(now)
  }

  get since(): string { return this.data.since }
  settings(): HandBackSettings { return settingsOf(this.data.settings) }
  rows(): readonly HandBack[] { return this.data.rows }
  get(id: string): HandBack | undefined { return this.data.rows.find((r) => r.id === id) }

  isGoalSession(sessionId: string | null): boolean { return sessionId !== null && (this.data.goalSessions ?? []).includes(sessionId) }

  markGoalSession(sessionId: string, is: boolean): void {
    const others = (this.data.goalSessions ?? []).filter((id) => id !== sessionId)
    this.change({ goalSessions: is ? [...others, sessionId] : others })
  }

  /** Adds the row; false when this hand-back is recorded already. */
  add(row: HandBack, now: number): boolean {
    if (this.get(row.id)) return false
    const keep = (r: HandBack) => (r.state !== 'acked' && r.state !== 'orphaned') || now - Date.parse(r.createdAt) < KEEP_MS
    this.change({ rows: [...this.data.rows.filter(keep), row] })
    return true
  }

  update(ids: readonly string[], patch: Partial<HandBack> | ((row: HandBack) => Partial<HandBack>)): void {
    if (ids.length === 0) return
    this.change({ rows: this.data.rows.map((r) => (ids.includes(r.id) ? { ...r, ...(typeof patch === 'function' ? patch(r) : patch) } : r)) })
  }

  /**
   * Rows of an older version that were still on their way (updates, failures, a close that was not the last one): what
   * they say is in their steps' journals, where the main task's agent reads it. They start nothing any more. The file as
   * it was is kept beside it for KEEP_MS, for a return to the version before.
   */
  private keepOnSteps(raw: string): void {
    const rows = this.data.rows.map((r) => (isOlder(r) ? { ...r, state: 'acked' as const, journaledAt: r.journaledAt ?? r.createdAt } : r))
    try {
      if (!fs.existsSync(this.before)) {
        fs.writeFileSync(`${this.before}.tmp`, raw, { mode: 0o600 })
        fs.renameSync(`${this.before}.tmp`, this.before)
      }
      this.change({ rows })
    } catch (err) {
      // A full disk must not keep the host from starting: nothing old goes out, and the next start writes it.
      this.data = { ...this.data, rows }
      console.error(`[hand-back] the older rows could not be put away, tried again at the next start: ${(err as NodeJS.ErrnoException).code}`)
    }
  }

  /** The file as an older version left it goes once its rows would have. */
  private dropBefore(now: number): void {
    try {
      if (now - fs.statSync(this.before).mtimeMs > KEEP_MS) fs.rmSync(this.before)
    } catch { /* there is none */ }
  }

  private get before(): string { return `${this.file}.before-steps` }

  /** What could not be written did not happen: memory and file say the same. */
  private change(patch: Partial<HandBacksFile>): void {
    const before = this.data
    this.data = { ...before, ...patch }
    try { this.persist() } catch (err) {
      this.data = before
      throw err
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }
}
