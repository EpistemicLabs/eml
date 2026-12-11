import { folderName, type TempSettings } from '../domain/session-temp.js'
import {
  GB, hasOpenDescendant, judgeFolder, planPurge, purgeAfter, RESERVE_BYTES, sizeWarning,
  type FolderFacts, type FolderScan, type KeepReason, type PlannedDelete, type PurgePlan, type TaskState, type TempLogEntry,
  type TrashItem, type TrashReason, type Unsaved, type Verdict,
} from '../domain/temp-cleanup.js'
import type { TempCleanupOs } from '../domain/platform.js'
import type { NotificationInput } from '../notifications.js'
import { CLOSED_STATUSES } from './task-board.js'

/**
 * The cleanup of the sessions' own temp folders (domain/temp-cleanup.ts). Every tick it looks at each folder, one at
 * a time: what it takes, who owns it, whether its work is done. It gathers the facts from the cheapest to the
 * dearest (the task's status, then git) and only as far as the verdict needs them, moves what is done to the trash,
 * then deletes what the trash's plan says, or leaves it waiting for the user's word. Between ticks, watch() measures
 * the running sessions' folders for the size notice.
 *
 * Nothing moves or is deleted where the platform has no cleanup (the OS cleans the folders there) or while the
 * switch is off; the report and the user's own actions on the trash work regardless. Which items wait for the user
 * is worked out on every read, never stored. Notices are told at most as often as the rules below say; a notice that
 * fails is logged and never stops a tick.
 */

/** What the cleanup reads of a session's ledger entry. */
export interface TempLedgerEntry {
  archivedAt: string | null
  taskId: string | null
  spaceId: string | null
  jobId: string | null
  parentSessionId: string | null
  ownTemp?: true
  title: string | null
  agentTitle: string | null
}

/** The folders and the trash on disk (infrastructure/temp-folder-store.ts). */
export interface TempStore {
  readonly root: string
  folders(): Promise<string[]>
  scan(folder: string): Promise<FolderScan>
  free(): Promise<number | null>
  /** not_a_folder, other_volume: nothing moved. */
  move(folder: string, meta: { sessionId: string | null; reason: TrashReason; bytes: number; looksLikeData: boolean }, movedAt: number): Promise<TrashItem | MoveRefusal>
  items(): Promise<TrashItem[]>
  item(id: string): Promise<TrashItem | null>
  restore(id: string): Promise<RestoreOutcome>
  setKept(id: string, kept: boolean): Promise<TrashItem | null>
  remove(id: string, remove: (dir: string) => Promise<void>): Promise<'deleted' | 'not_found'>
  /** When the folder is not there, put back its newest trash item; that item, or null. Synchronous, like a session's start. */
  restoreNewestSync(folder: string): TrashItem | null
}

export interface TempCleanupDeps {
  /** agent-temp.json, read on every use. */
  settings(): TempSettings
  ledger: {
    get(sessionId: string): TempLedgerEntry | undefined
    list(): Array<{ sessionId: string } & TempLedgerEntry>
  }
  isRunning(sessionId: string): boolean
  /** A task's status in a space (null: the main space); null: no such task. Throws when it cannot be asked. */
  taskStatus(spaceId: string | null, taskId: string): Promise<string | null>
  store: TempStore
  /** Platform.tempCleanup; null: nothing moves or is deleted here. */
  os: TempCleanupOs | null
  /** What exists only in a folder (infrastructure/temp-git.ts); null: could not be checked. */
  unsaved(folder: string, scan: FolderScan): Promise<Unsaved | null>
  notify(input: NotificationInput): void
  log: {
    /** The cleanup's own log (agent-temp-log.jsonl). */
    op(entry: TempLogEntry): Promise<void>
    /** The host's log. */
    line(text: string): void
  }
  now(): number
}

/** A folder whose work is done that the cleanup keeps anyway, and why. */
export interface KeptFolder {
  sessionId: string | null
  /** Its folder name when no session owns it (the session's otherwise names it); null for a session's folder. */
  folder: string | null
  title: string | null
  taskId: string | null
  bytes: number | null
  reason: KeepReason
  detail: string | null
}

export interface TrashView {
  id: string
  sessionId: string | null
  title: string | null
  bytes: number
  movedAt: string
  purgeAt: string
  looksLikeData: boolean
  kept: boolean
  /** Its time is up, or it makes room, and it waits for the user's word. */
  awaiting: boolean
}

export interface TempReport {
  usage: { sessionsBytes: number | null; trashBytes: number; budgetBytes: number; freeBytes: number | null; measuredAt: string | null }
  /** The largest first. */
  kept: KeptFolder[]
  /** The newest first. */
  trash: TrashView[]
  cleanup: { moves: boolean; why: 'os_unsupported' | 'disabled' | null }
}

/** deleted · not_found: no such item (deleted already) · failed: it stays; a retry may help. */
/** Why a folder was not moved: it is not a real folder, or the trash is on another volume (a move would copy). */
export type MoveRefusal = 'not_a_folder' | 'other_volume'
/** broken: the item has no folder (a crash during its move left only its item.json). */
export type RestoreOutcome = 'restored' | 'not_found' | 'target_exists' | 'broken'
export type ApproveOutcome = 'deleted' | 'not_found' | 'failed'
/** owned: a session owns the folder, so it is moved by that session (moveAnyway). */
export type MoveAnyway = { moved: TrashItem } | { refused: KeepReason | TrashReason | MoveRefusal | 'not_found' | 'owned' }

export interface TempCleanup {
  tick(): Promise<void>
  watch(): Promise<void>
  report(): Promise<TempReport>
  restore(id: string): Promise<RestoreOutcome>
  setKept(id: string, kept: boolean): Promise<TrashItem | null>
  /** Delete exactly these items; 'unsupported': this system deletes nothing (no Platform.tempCleanup), none was touched. */
  approve(ids: readonly string[]): Promise<Record<string, ApproveOutcome> | 'unsupported'>
  moveAnyway(sessionId: string): Promise<MoveAnyway>
  /** The same for a folder no session owns, by its name. */
  moveFolderAnyway(folder: string): Promise<MoveAnyway>
  /**
   * At a session's start (application/session-temp.ts): when its folder is not there, put back the newest one of it
   * from the trash. Synchronous; throws when the folder could not be put back.
   */
  restoreAtStart(sessionId: string, folder: string): void
}

/** Kept although the session is done with it: what the Settings list shows. */
const DONE_BUT_KEPT: ReadonlySet<KeepReason> = new Set<KeepReason>(['task_unknown', 'child_open', 'in_use', 'in_use_unknown', 'unsaved', 'unsaved_unknown'])
const NOTICE_EVERY_MS = 24 * 60 * 60 * 1000
const NOTHING_UNSAVED: Unsaved = { changes: 0, stashes: 0, unpushed: 0, keptFiles: 0 }
const GENERAL_TITLE = 'Temporary files'

const iso = (ms: number) => new Date(ms).toISOString()
const gb = (bytes: number) => `${(bytes / GB).toFixed(1)} GB`
const titleOf = (entry: TempLedgerEntry | undefined) => entry?.title ?? entry?.agentTitle ?? null
/** An error for the log: its code where it has one (a file system error's message names the file), else its message. */
const errorText = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' ? code : err instanceof Error ? err.message : String(err)
}

interface Owner { sessionId: string; entry: TempLedgerEntry }
interface Judged { verdict: Verdict; facts: FolderFacts }
interface Kept { owner: Owner | null; reason: KeepReason; detail: string | null }

export function createTempCleanup(deps: TempCleanupDeps): TempCleanup {
  let ticking = false
  /** The folders' sizes as last measured, by folder name; null: could not be determined. */
  let measured: { at: number; sizes: Map<string, number | null> } | null = null
  /** The folders kept although their work is done, by folder name, as the last tick judged them. */
  let kept = new Map<string, Kept>()
  const warned = new Set<string>()
  let overToldAt = -Infinity
  let awaitingCount = 0
  let awaitingToldAt = -Infinity

  const state = (settings: TempSettings): TempReport['cleanup'] =>
    !deps.os ? { moves: false, why: 'os_unsupported' } : !settings.enabled ? { moves: false, why: 'disabled' } : { moves: true, why: null }

  const owners = (): Map<string, Owner> => {
    const byFolder = new Map<string, Owner>()
    for (const { sessionId, ...entry } of deps.ledger.list()) {
      const name = folderName(sessionId)
      if (name) byFolder.set(name, { sessionId, entry })
    }
    return byFolder
  }

  const openSessions = () => deps.ledger.list().map((e) => ({ sessionId: e.sessionId, parentSessionId: e.parentSessionId, open: e.archivedAt === null || deps.isRunning(e.sessionId) }))

  const taskState = async (entry: TempLedgerEntry): Promise<TaskState> => {
    if (!entry.taskId) return 'none'
    try {
      const status = await deps.taskStatus(entry.spaceId, entry.taskId)
      if (status === null) return 'unknown'
      return CLOSED_STATUSES.has(status) ? 'closed' : 'open'
    } catch {
      return 'unknown'
    }
  }

  /** The verdict on one folder, with the task's status and git asked only when the verdict hinges on them. */
  const judge = async (folder: string, scan: FolderScan, owner: Owner | null, inUse: Set<string> | null, sessions: ReturnType<typeof openSessions>, settings: TempSettings, now: number): Promise<Judged> => {
    const archivedAt = owner?.entry.archivedAt ? Date.parse(owner.entry.archivedAt) : null
    const facts: FolderFacts = {
      owner: owner
        ? {
            running: deps.isRunning(owner.sessionId),
            archivedAt: archivedAt !== null && Number.isFinite(archivedAt) ? archivedAt : null,
            task: owner.entry.taskId ? 'unknown' : 'none',
            scheduledRun: owner.entry.jobId !== null,
            openChild: hasOpenDescendant(owner.sessionId, sessions),
          }
        : null,
      lastChange: scan.lastChange,
      inUse: inUse ? inUse.has(folder) : null,
      unsaved: null,
    }
    let verdict = judgeFolder(facts, settings, now)
    if (facts.owner && verdict.action === 'keep' && verdict.reason === 'task_unknown' && owner?.entry.taskId) {
      facts.owner.task = await taskState(owner.entry)
      verdict = judgeFolder(facts, settings, now)
    }
    if (verdict.action === 'keep' && verdict.reason === 'unsaved_unknown' && scan.bytes !== null) {
      facts.unsaved = await deps.unsaved(folder, scan)
      verdict = judgeFolder(facts, settings, now)
    }
    return { verdict, facts }
  }

  const op = async (entry: Omit<TempLogEntry, 'at'>) => {
    try {
      await deps.log.op({ at: iso(deps.now()), ...entry })
    } catch (err) {
      deps.log.line(`temp: log not written: ${errorText(err)}`)
    }
  }

  const tell = (input: Omit<NotificationInput, 'kind' | 'jobId' | 'spaceId'>) => {
    try {
      deps.notify({ kind: 'storage', jobId: null, spaceId: null, ...input })
    } catch (err) {
      deps.log.line(`temp: a storage notice failed: ${errorText(err)}`)
    }
  }

  const move = async (folder: string, owner: Owner | null, scan: FolderScan, reason: TrashReason, by: TempLogEntry['by']): Promise<TrashItem | MoveRefusal> => {
    const item = await deps.store.move(folder, { sessionId: owner?.sessionId ?? null, reason, bytes: scan.bytes ?? 0, looksLikeData: scan.looksLikeData }, deps.now())
    if (typeof item === 'string') return item
    measured?.sizes.delete(folder)
    kept.delete(folder)
    await op({ op: 'trash', id: item.id, sessionId: item.sessionId, bytes: item.bytes, reason, by })
    return item
  }

  const remove = async (item: TrashItem, by: TempLogEntry['by']): Promise<ApproveOutcome> => {
    const os = deps.os
    const logged = { id: item.id, sessionId: item.sessionId, bytes: item.bytes, reason: item.reason, by }
    try {
      if (!os) throw new Error('no cleanup on this system')
      const outcome = await deps.store.remove(item.id, (dir) => os.remove(dir))
      if (outcome === 'deleted') await op({ op: 'delete', ...logged })
      return outcome
    } catch (err) {
      deps.log.line(`temp: ${item.id} not deleted: ${errorText(err)}`)
      await op({ op: 'delete_failed', ...logged })
      return 'failed'
    }
  }

  /** What the folders take as last measured: the known sum, and null when a folder could not be determined. */
  const sessionsBytes = () => {
    const sizes = [...(measured?.sizes.values() ?? [])]
    const known = sizes.reduce<number>((sum, bytes) => sum + (bytes ?? 0), 0)
    return { known, total: sizes.includes(null) ? null : known }
  }

  const plan = async (settings: TempSettings, now: number): Promise<{ items: TrashItem[]; plan: PurgePlan; free: number | null; used: number }> => {
    const [items, free] = await Promise.all([deps.store.items(), deps.store.free()])
    const used = sessionsBytes().known + items.reduce((sum, item) => sum + item.bytes, 0)
    return { items, plan: planPurge(items, used, free, settings, now), free, used }
  }

  const measure = async (): Promise<void> => {
    const sizes = new Map<string, number | null>()
    for (const folder of await deps.store.folders()) {
      try {
        sizes.set(folder, (await deps.store.scan(folder)).bytes)
      } catch {
        // Gone since it was listed.
      }
    }
    measured = { at: deps.now(), sizes }
  }

  const notices = (settings: TempSettings, now: number, purge: PurgePlan, used: number) => {
    if (purge.over && now - overToldAt >= NOTICE_EVERY_MS) {
      overToldAt = now
      tell({
        title: GENERAL_TITLE, sessionId: null, key: 'storage:space',
        body: purge.over === 'budget'
          ? `Temporary files take ${gb(used)}, more than the ${settings.budgetGb} GB set for them`
          : `Less than ${RESERVE_BYTES / GB} GB free on the disk of the temporary files`,
      })
    }
    const count = purge.awaiting.length
    if (count > 0 && (awaitingCount === 0 || now - awaitingToldAt >= NOTICE_EVERY_MS)) {
      awaitingToldAt = now
      tell({ title: GENERAL_TITLE, sessionId: null, key: 'storage:waiting', body: `${count} ${count === 1 ? 'folder waits' : 'folders wait'} for your OK to be deleted` })
    }
    awaitingCount = count
  }

  /**
   * On the user's word: move a folder kept for unsaved work, and for nothing else, to the trash, as the cleanup would.
   * A retry whose first answer got lost finds the folder in the trash already, and answers that item.
   */
  const moveKeptForUnsaved = async (folder: string, owner: Owner | null): Promise<MoveAnyway> => {
    let scan: FolderScan
    try {
      scan = await deps.store.scan(folder)
    } catch {
      const sessionId = owner?.sessionId ?? null
      const trashed = (await deps.store.items()).filter((item) => item.sessionId === sessionId && item.folder === folder).sort((a, b) => b.movedAt - a.movedAt)[0]
      return trashed ? { moved: trashed } : { refused: 'not_found' }
    }
    const settings = deps.settings()
    const now = deps.now()
    const inUse = deps.os ? await deps.os.inUse(deps.store.root) : null
    const { verdict, facts } = await judge(folder, scan, owner, inUse, openSessions(), settings, now)
    if (verdict.action === 'trash' || verdict.reason !== 'unsaved') return { refused: verdict.reason }
    const otherwise = judgeFolder({ ...facts, unsaved: NOTHING_UNSAVED }, settings, now)
    if (otherwise.action !== 'trash') return { refused: otherwise.reason }
    const moved = await move(folder, owner, scan, otherwise.reason, 'user')
    return typeof moved === 'string' ? { refused: moved } : { moved }
  }

  return {
    async tick() {
      if (ticking) return
      ticking = true
      try {
        const settings = deps.settings()
        const now = deps.now()
        const cleanup = state(settings)
        const folders = await deps.store.folders()
        const byFolder = owners()
        const sessions = openSessions()
        const inUse = cleanup.moves && deps.os ? await deps.os.inUse(deps.store.root) : null
        const sizes = new Map<string, number | null>()
        const keptNow = new Map<string, Kept>()
        for (const folder of folders) {
          let scan: FolderScan
          try {
            scan = await deps.store.scan(folder)
          } catch {
            continue
          }
          sizes.set(folder, scan.bytes)
          if (!cleanup.moves) continue
          const owner = byFolder.get(folder) ?? null
          const { verdict } = await judge(folder, scan, owner, inUse, sessions, settings, now)
          if (verdict.action === 'keep') {
            if (DONE_BUT_KEPT.has(verdict.reason)) keptNow.set(folder, { owner, reason: verdict.reason, detail: verdict.detail ?? null })
            continue
          }
          try {
            const moved = await move(folder, owner, scan, verdict.reason, 'cleanup')
            if (typeof moved === 'string') deps.log.line(`temp: ${folder} not moved to the trash: ${moved}`)
            else sizes.delete(folder)
          } catch (err) {
            deps.log.line(`temp: ${folder} not moved to the trash: ${errorText(err)}`)
          }
        }
        measured = { at: now, sizes }
        kept = keptNow
        const planned = await plan(settings, now)
        if (cleanup.moves) {
          const items = new Map(planned.items.map((item) => [item.id, item]))
          for (const { id, by } of planned.plan.purge) {
            const item = items.get(id)
            if (item) await remove(item, by)
          }
        }
        notices(settings, now, planned.plan, planned.used)
      } finally {
        ticking = false
      }
    },

    async watch() {
      const settings = deps.settings()
      const live = new Set<string>()
      for (const { sessionId, ...entry } of deps.ledger.list()) {
        const folder = entry.ownTemp ? folderName(sessionId) : null
        if (!folder || !deps.isRunning(sessionId)) continue
        live.add(sessionId)
        let bytes: number | null
        try {
          bytes = (await deps.store.scan(folder)).bytes
        } catch {
          continue
        }
        measured?.sizes.set(folder, bytes)
        if (bytes === null) continue
        const result = sizeWarning(bytes, settings, warned.has(sessionId))
        if (result.warned) warned.add(sessionId)
        else warned.delete(sessionId)
        if (result.warn) tell({ title: titleOf(entry) ?? '', sessionId, body: `Its temporary files take ${gb(bytes)}` })
      }
      for (const sessionId of warned) if (!live.has(sessionId)) warned.delete(sessionId)
    },

    async report() {
      if (!measured) await measure()
      const settings = deps.settings()
      const now = deps.now()
      const { items, plan: purge, free } = await plan(settings, now)
      const awaiting = new Set(purge.awaiting.map((p: PlannedDelete) => p.id))
      const sizes = measured?.sizes
      return {
        usage: {
          sessionsBytes: sessionsBytes().total,
          trashBytes: items.reduce((sum, item) => sum + item.bytes, 0),
          budgetBytes: settings.budgetGb * GB,
          freeBytes: free,
          measuredAt: measured ? iso(measured.at) : null,
        },
        kept: [...kept.entries()]
          .map(([folder, k]): KeptFolder => ({
            sessionId: k.owner?.sessionId ?? null, folder: k.owner ? null : folder, title: titleOf(k.owner?.entry), taskId: k.owner?.entry.taskId ?? null,
            bytes: sizes?.get(folder) ?? null, reason: k.reason, detail: k.detail,
          }))
          .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)),
        trash: [...items]
          .sort((a, b) => b.movedAt - a.movedAt)
          .map((item): TrashView => ({
            id: item.id, sessionId: item.sessionId, title: item.sessionId ? titleOf(deps.ledger.get(item.sessionId)) : null, bytes: item.bytes,
            movedAt: iso(item.movedAt), purgeAt: iso(purgeAfter(item, settings)), looksLikeData: item.looksLikeData, kept: item.kept,
            awaiting: awaiting.has(item.id),
          })),
        cleanup: state(settings),
      }
    },

    async restore(id) {
      const item = await deps.store.item(id)
      const outcome = await deps.store.restore(id)
      if (outcome === 'restored' && item) {
        measured?.sizes.set(item.folder, item.bytes)
        await op({ op: 'restore', id, sessionId: item.sessionId, bytes: item.bytes, reason: item.reason, by: 'user' })
      }
      // A retry whose first answer got lost: the item is gone and its folder is back, so it is restored.
      if (outcome === 'not_found' && (await deps.store.folders()).includes(id.slice(0, id.lastIndexOf('-')))) return 'restored'
      return outcome
    },

    setKept: (id, keep) => deps.store.setKept(id, keep),

    async approve(ids) {
      if (!deps.os) return 'unsupported'
      const outcomes: Record<string, ApproveOutcome> = {}
      for (const id of new Set(ids)) {
        const item = await deps.store.item(id)
        outcomes[id] = item ? await remove(item, 'user') : 'not_found'
      }
      return outcomes
    },

    restoreAtStart(sessionId, folder) {
      const item = deps.store.restoreNewestSync(folder)
      if (!item) return
      measured?.sizes.set(folder, item.bytes)
      deps.log.line(`temp: folder of ${sessionId} restored from the trash (${item.id})`)
      void op({ op: 'restore', id: item.id, sessionId, bytes: item.bytes, reason: item.reason, by: 'resume' })
    },

    async moveAnyway(sessionId) {
      const entry = deps.ledger.get(sessionId)
      const folder = entry ? folderName(sessionId) : null
      if (!entry || !folder) return { refused: 'not_found' }
      return moveKeptForUnsaved(folder, { sessionId, entry })
    },

    async moveFolderAnyway(folder) {
      if (owners().has(folder)) return { refused: 'owned' }
      return moveKeptForUnsaved(folder, null)
    },
  }
}
