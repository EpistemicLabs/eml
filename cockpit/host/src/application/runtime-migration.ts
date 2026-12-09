import type { SpaceUse } from '../domain/space-use.js'
import type { Subscription } from '../domain/subscription.js'
import * as path from 'node:path'
import type { ProviderId } from '../domain/agent-provider.js'
import type { AgentRecordV2 } from '../domain/agent-runtime.js'
import {
  matchMemoryFiles,
  migrationReport,
  planRuntimeMigration,
  touchedSpaces,
  type HeldChoice,
  type HeldSpace,
  type HomeSession,
  type HomeSpace,
  type MemoryNote,
  type MemoryProject,
  type MigrationHome,
  type MigrationOp,
  type MigrationPlan,
  type MigrationReport,
  type MigrationStateName,
  type PlannedAgent,
  type SpaceFolder,
} from '../domain/runtime-migration.js'
import type { SessionTranscripts, SpaceSession } from './agents.js'

/**
 * The agent runtime migration (domain/runtime-migration.ts) as use cases: at host start (after the agent upgrade,
 * before any space opens), by hand (`eml-cockpit migrate-runtimes`), and from Settings (an answer for a held space,
 * the undo).
 *
 * A run lives in backups/agent-runtime/<stamp>/: the snapshot of the files it changes (taken before the first change),
 * plan.json and journal.jsonl. The migration in force is the set of runs not fully taken back: the first, then one
 * per answer for a held space and one per change found at a later start (an agent bound since), each with its own
 * snapshot, journal and take-back. Before any change a preflight checks every rename and move (same disk, target
 * free); on a refusal nothing changes and the report says why.
 *
 * Each run's journal says where it stands, by marks: applying, applied; failing, failed (an op failed: the run alone
 * is taken back, the op itself included, as it may have run in part); undoing, undone (an undo takes back every run
 * in force, newest first, each marked undoing before the first is touched). A run is undone or failed only once it is
 * fully taken back. Each op is journaled once it is done and every op can run again, so a start finishes exactly what
 * was in progress: an apply goes on, a failing run is taken back alone, an undo goes on run by run.
 *
 * The undo puts back what each snapshot holds: folders renamed back, records, config marks, logins and the ledger's
 * logins as they were. Every chat in a folder the undo moves aside is first given back to where its login's folders
 * will be, and a folder that still holds a chat is never moved aside (a v1 agent's new one stays, named in its
 * record); chats started since are kept and listed. An undo by the user stays undone; one made for going back to an
 * older version is applied again at the next start of a version with the model.
 *
 * After every mark the home's state is written to one summary file (MigrationSummary), which the way back to an older
 * version and the installer read.
 */

export type MigrationErrorCode = 'NOTHING_TO_UNDO' | 'SESSIONS_RUNNING' | 'NOT_HELD' | 'INVALID_CHOICE' | 'MIGRATION_REFUSED' | 'MIGRATION_FAILED' | 'BUSY'

export class MigrationError extends Error {
  constructor(readonly code: MigrationErrorCode, message: string) {
    super(message)
  }
}

export interface RunFile {
  version: 1
  stamp: string
  /** The cockpit version that made the run. */
  appVersion: string
  at: string
  /** The main space's id: the ledger keys its sessions with null. */
  mainSpace: string | null
  plan: MigrationPlan
  decisions: Record<string, HeldChoice>
  /** migration: planned on a home with nothing in force; answer: a held space's; extension: found at a later start. */
  kind: 'migration' | 'answer' | 'extension' | 'space-subscriptions'
}

/** Where a run stands. */
export type RunMark = 'applying' | 'applied' | 'failing' | 'failed' | 'undoing' | 'undone'

export type JournalLine =
  /** why: what failed (failing, failed); op: the op that failed; for: whose undo (undoing, undone). */
  | { mark: RunMark; at: string; why?: string; op?: number; for?: 'user' | 'rollback' }
  | { step: number; at: string }
  | { undo: number; at: string }
  | { kept: string[]; at: string }
  | { note: { space: string; title: string }; at: string }
  | { memory: { notes: number; unmatched: string[] }; at: string }

/**
 * The home's state in one file (backups/agent-runtime/state.json), written after every mark: what the way back to an
 * older version and the installer read. userUndone: the user undid it, and it stays so.
 */
export interface MigrationSummary {
  state: MigrationStateName
  inProgress: boolean
  userUndone: boolean
  spaceSubscriptions?: boolean
}

export interface MigrationRun {
  dir: string
  file: RunFile
  journal: JournalLine[]
}

/** The home as the snapshot of a run holds it. */
export interface MigrationSnapshot {
  /** agent.json as it was; null when there was none. */
  record(agentId: string): string | null
  /** The login the ledger named for the session; null: none; undefined: the session was not there. */
  sessionLogin(sessionId: string): string | null | undefined
  /** The agent's config entry said `runtime`. */
  runtime(agentId: string): boolean
  /** The agent the space was bound to. */
  spaceAgent(spaceId: string): string | null
  spaceUse?(spaceId: string): SpaceUse | undefined
}

/** The run folders (backups/agent-runtime/<stamp>/). */
export interface MigrationRuns {
  /** Every run, oldest first. */
  list(): MigrationRun[]
  latest(): MigrationRun | null
  /** A new run: its folder with the snapshot of the home's files, and its plan. */
  create(file: RunFile): MigrationRun
  write(run: MigrationRun): void
  append(run: MigrationRun, line: JournalLine): void
  snapshot(run: MigrationRun): MigrationSnapshot
  /** Replaces the summary in one step (a temp file renamed over it). */
  writeSummary(summary: MigrationSummary): void
  readSummary(): MigrationSummary | null
}

/** What the ops do to the home: folders on disk, records, the cockpit config, the ledger, the agents' brains. */
export interface MigrationEffects {
  /** Why the ops can't run (another disk, a target taken); empty when they can. Changes nothing. */
  preflight(ops: MigrationOp[]): string[]
  exists(file: string): boolean
  /** Owner-only, with its parents. */
  mkdir(dir: string): void
  /** A rename on the same disk, its parent made first; never a copy. */
  rename(from: string, to: string): void
  /** The user's config of one agent CLI from an explicit list; never a credential. */
  copyConfig(provider: ProviderId, from: string, to: string): void
  /** Out of the way into the run's folder, never deleted. */
  moveAside(dir: string, run: MigrationRun): void
  /** Removes `dir` and the folders above it while they are empty, up to `stop` (kept): what a move made and took back. */
  removeEmpty(dir: string, stop: string): void
  transcripts: SessionTranscripts
  setSpaceUse?(space: string, use: SpaceUse | undefined): Promise<void>
  putSubscription?(subscription: Subscription): void
  removeSubscription?(id: string): Promise<void>
  writeRecord(record: AgentRecordV2): void
  /** agent.json back as the snapshot had it; null: removed. */
  restoreRecord(agentId: string, raw: string | null): void
  /** The agent's v2 record as it is now; null without one. */
  readRecord?(agentId: string): AgentRecordV2 | null
  /**
   * A fresh main folder at `dir`, owner-only, after its sign-in moved to `account`: for Claude Code the real skills
   * folder goes back into it from the account folder by rename. Again: nothing more.
   */
  freshMainFolder?(provider: ProviderId, dir: string, account: string): void
  /** Its undo: the account folder's skills link removed and the real folder renamed back; the fresh folder set aside. */
  restoreMainFolder?(provider: ProviderId, dir: string, account: string, run: MigrationRun): void
  /** A login in the book, with its folders; nothing when it is there. */
  addLogin(id: string, label: string): Promise<void>
  /** Out of the book, its folders moved aside. */
  removeLogin(id: string, run: MigrationRun): Promise<void>
  setRuntime(agentId: string, on: boolean): Promise<void>
  /** A new agent's brain and config entry (runtime); nothing when it is there. */
  provision(agent: { id: string; name: string }): Promise<void>
  forget(agentId: string): Promise<void>
  bind(spaceId: string, agentId: string): Promise<void>
  ledger: {
    sessions(): HomeSession[]
    setLogin(sessionId: string, loginId: string | null): void
  }
}

/** The Claude memory files and the brains they become notes in. */
export interface MemoryPorts {
  /** The projects of a Claude folder with files under projects/<p>/memory/. */
  projects(claudeDir: string): MemoryProject[]
  folders(): Promise<SpaceFolder[]>
  /**
   * Writes the note unless the space's brain has one of that title; true when it wrote it. The file stays. null where
   * no brain server runs (the CLI): the next start writes them.
   */
  write: ((note: MemoryNote) => Promise<boolean>) | null
}

export interface RuntimeMigrationDeps {
  runs: MigrationRuns
  effects: MigrationEffects
  /**
   * The home as it is now (held spaces and decisions are the service's). `carry`: carry the settings of before over
   * into what the agents run on, writing the subscriptions they become; only when a run is applied, never for a look.
   */
  home: (options?: { carry: boolean }) => Promise<MigrationHome>
  /** The step's plan; `stepped`: the agents a step run in force planned (MigrationHome.stepped). */
  spaceSubscriptions?: (held: HeldSpace[], stepped: string[]) => Promise<MigrationPlan>
  /** Settles what the agents' records name from before `use` (legacy choices); at every start, before anything returns early. */
  settleChoices?: () => Promise<void>
  memory: MemoryPorts | null
  appVersion: string
  now: () => Date
  /** Whether a session of the space runs (any space when none is named). */
  running: (spaceId?: string) => boolean
  log: (line: string) => void
}

export interface RuntimeMigration {
  status(): MigrationReport
  dryRun(): Promise<MigrationReport>
  /** At host start: resume, or plan and apply; never after an undo. */
  atStart(): Promise<MigrationReport>
  /** By hand: as at start, and again after an undo. */
  apply(): Promise<MigrationReport>
  decide(space: unknown, choice: unknown): Promise<MigrationReport>
  /** forRollback: for going back to an older version; the next start applies the migration again. */
  undo(options?: { forRollback?: boolean }): Promise<MigrationReport>
  /** For the way back to an older version (app-update.ts beforeRollback). */
  rollbackState(): 'clean' | 'applied' | 'unfinished'
  hasSpaceSubscriptions?(): boolean
  /** After the start, in the background: the Claude memory files of the migrated agents become notes. */
  importMemory(): Promise<void>
  /** The spaces that wait for an answer. */
  held(): HeldSpace[]
  /** The agents the applied run migrated. */
  migrated(): PlannedAgent[]
}

const stepsOf = (run: MigrationRun) => new Set(run.journal.flatMap((l) => ('step' in l ? [l.step] : [])))
const undoneOf = (run: MigrationRun) => new Set(run.journal.flatMap((l) => ('undo' in l ? [l.undo] : [])))

/**
 * A run's last mark. pending: written, nothing done yet (its first mark comes before its first op). unknown: lines but
 * no mark, which this version never writes: no start goes on with it; `migrate-runtimes --undo` takes it back.
 */
export function stageOf(run: MigrationRun): RunMark | 'pending' | 'unknown' {
  const marks = run.journal.filter((line): line is Extract<JournalLine, { mark: RunMark }> => 'mark' in line)
  return marks.at(-1)?.mark ?? (run.journal.length === 0 ? 'pending' : 'unknown')
}
const markLine = (run: MigrationRun) => run.journal.filter((line): line is Extract<JournalLine, { mark: RunMark }> => 'mark' in line).at(-1)
/** A run something was cut off in. */
const inProgress = (run: MigrationRun) => ['pending', 'unknown', 'applying', 'failing', 'undoing'].includes(stageOf(run))

const sessionOf = (op: Extract<MigrationOp, { op: 'move-session' }>): SpaceSession =>
  ({ sessionId: op.sessionId, provider: op.provider, providerSessionId: op.providerSessionId, loginId: null })

/** What the report says of a run with lines but no marks. */
const UNKNOWN_RUN = 'A migration run has a journal this version cannot read. Nothing more is changed until it is taken back: stop the cockpit and run `eml-cockpit migrate-runtimes --undo`, or restore the home from its backup.'
/** How long the undo for going back to an older version waits for a change in flight. */
const ROLLBACK_WAIT_MS = 30_000

export function createRuntimeMigration(deps: RuntimeMigrationDeps): RuntimeMigration {
  const { runs, effects } = deps
  const at = () => deps.now().toISOString()
  /** The last word of a run that wrote nothing (a refusal, a wait). */
  let unwritten: MigrationReport | null = null
  /** One change at a time: an answer, an undo, an apply. */
  let busy = false
  const alone = async <T>(change: () => Promise<T>, waitMs = 0): Promise<T> => {
    for (const until = Date.now() + waitMs; busy && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50))
    if (busy) throw new MigrationError('BUSY', 'The migration is busy with another change; try again in a moment.')
    busy = true
    try { return await change() } finally { busy = false }
  }

  const memoryOf = (run: MigrationRun) => {
    const line = [...run.journal].reverse().find((l): l is Extract<JournalLine, { memory: unknown }> => 'memory' in l)
    return line?.memory
  }
  const keptOf = (run: MigrationRun) => run.journal.flatMap((line) => ('kept' in line ? line.kept : []))

  async function doOp(op: MigrationOp): Promise<void> {
    switch (op.op) {
      case 'mkdir': effects.mkdir(op.dir); return
      case 'copy-config': effects.copyConfig(op.provider, op.from, op.to); return
      case 'move-session':
        for (const file of effects.transcripts.find(sessionOf(op), op.from)) effects.transcripts.move(file, op.from, op.to)
        return
      case 'rename':
        if (effects.exists(op.from)) effects.rename(op.from, op.to)
        // Gone from where it was and at its target: renamed before a restart cut off the journal line.
        else if (!effects.exists(op.to)) throw new Error(`${op.from} is gone`)
        return
      case 'fresh-folder': effects.mkdir(op.dir); return
      case 'record': effects.writeRecord(op.record); return
      case 'login': await effects.addLogin(op.id, op.label); return
      case 'provision': await effects.provision({ id: op.agent, name: op.name }); return
      case 'bind': await effects.bind(op.space, op.agent); return
      case 'runtime': await effects.setRuntime(op.agent, true); return
      case 'subscription': effects.putSubscription!(op.subscription); return
      case 'space-use': await effects.setSpaceUse!(op.space, op.use); return
      case 'ledger': effects.ledger.setLogin(op.sessionId, op.loginId); return
      case 'account-folder':
        // At its target already: renamed before a restart cut off the journal line (a fresh main may be at `from`).
        if (effects.exists(op.to)) return
        if (!effects.exists(op.from)) throw new Error(`${op.from} is gone`)
        effects.rename(op.from, op.to)
        return
      case 'main-folder': effects.freshMainFolder!(op.provider, op.dir, op.account); return
    }
  }

  /** Undo one op; returns the chats it kept where they are. */
  async function undoOp(op: MigrationOp, run: MigrationRun, snapshot: MigrationSnapshot): Promise<string[]> {
    switch (op.op) {
      case 'mkdir': {
        if (!effects.exists(op.dir)) return []
        if (!holdsChats(op.dir)) { effects.moveAside(op.dir, run); return [] }
        // A folder a v1 agent got new, with a chat started in it since: it stays, and its record names it, so the
        // chat can go on. (Any other new folder's chats went back to their login's folders before.)
        const raw = op.giveBackTo ? null : snapshot.record(op.agent)
        if (!raw) return []
        const record = JSON.parse(raw) as { harnesses?: Record<string, { configDir: string }> }
        effects.restoreRecord(op.agent, JSON.stringify({ ...record, harnesses: { ...record.harnesses, [op.provider]: { configDir: op.dir } } }, null, 2) + '\n')
        const kept = effects.ledger.sessions().filter((s) => effects.transcripts.find(spaceSessionOf(s), op.dir).length > 0)
        for (const session of kept) effects.ledger.setLogin(session.sessionId, null)
        return kept.map((s) => s.sessionId)
      }
      case 'copy-config': return []
      case 'move-session':
        for (const file of effects.transcripts.find(sessionOf(op), op.to)) {
          effects.transcripts.move(file, op.to, op.from)
          effects.removeEmpty(path.dirname(file), op.to)
        }
        return []
      case 'rename':
        if (effects.exists(op.to) && !effects.exists(op.from)) effects.rename(op.to, op.from)
        return []
      case 'fresh-folder': if (effects.exists(op.dir) && !holdsChats(op.dir)) effects.moveAside(op.dir, run); return []
      case 'record': undoRecord(op.record, run, snapshot); return []
      case 'login': await effects.removeLogin(op.id, run); return []
      case 'provision': await effects.forget(op.agent); return []
      case 'bind': {
        const before = snapshot.spaceAgent(op.space)
        if (before) await effects.bind(op.space, before)
        return []
      }
      case 'runtime': await effects.setRuntime(op.agent, snapshot.runtime(op.agent)); return []
      case 'subscription': await effects.removeSubscription!(op.subscription.id); return []
      case 'space-use': await effects.setSpaceUse!(op.space, snapshot.spaceUse?.(op.space)); return []
      case 'ledger': effects.ledger.setLogin(op.sessionId, snapshot.sessionLogin(op.sessionId) ?? null); return []
      case 'account-folder':
        if (effects.exists(op.to) && !effects.exists(op.from)) effects.rename(op.to, op.from)
        return []
      case 'main-folder': effects.restoreMainFolder!(op.provider, op.dir, op.account, run); return []
    }
  }

  /**
   * A record the step wrote goes back by what it changed only: the account entries this run added go, its folders are
   * the snapshot's again; accounts added since stay. A record of the base migration goes back as the snapshot had it.
   */
  function undoRecord(written: AgentRecordV2, run: MigrationRun, snapshot: MigrationSnapshot): void {
    const raw = snapshot.record(written.agentId)
    const now = run.file.kind === 'space-subscriptions' ? effects.readRecord?.(written.agentId) ?? null : null
    if (!now || !raw) { effects.restoreRecord(written.agentId, raw); return }
    const was = JSON.parse(raw) as AgentRecordV2
    const accounts: NonNullable<AgentRecordV2['accounts']> = {}
    for (const cli of Object.keys({ ...now.accounts }) as ProviderId[]) {
      const kept = Object.entries(now.accounts?.[cli] ?? {}).filter(([sub]) => was.accounts?.[cli]?.[sub] || !written.accounts?.[cli]?.[sub])
      const restored = kept.map(([sub, entry]): [string, { configDir: string }] => [sub, was.accounts?.[cli]?.[sub] ?? entry])
      if (restored.length > 0) accounts[cli] = Object.fromEntries(restored)
    }
    const { accounts: _now, ...rest } = now
    effects.restoreRecord(written.agentId, JSON.stringify({ ...rest, harnesses: was.harnesses, ...(Object.keys(accounts).length > 0 ? { accounts } : {}) }, null, 2) + '\n')
  }

  const spaceSessionOf = (s: HomeSession): SpaceSession => ({ sessionId: s.sessionId, provider: s.provider, providerSessionId: s.providerSessionId, loginId: s.loginId })
  /** Whether a folder holds the transcript of any chat the ledger knows. */
  const holdsChats = (dir: string) => effects.ledger.sessions().some((s) => effects.transcripts.find(spaceSessionOf(s), dir).length > 0)

  /**
   * Before ops are taken back: every chat in a folder the undo moves aside (a folder an agent got new, a login's fresh
   * folder) goes to the folder that holds its login's folders after the undo, that is where the login's rename put
   * them now; the ledger names that login. A chat started since in a folder a rename takes back runs on that login
   * again. The ledger and the folders tell which chats there are, not the plan. Returns the chats started since the
   * snapshot.
   */
  function rehome(ops: MigrationOp[], snapshot: MigrationSnapshot): string[] {
    const renames = ops.filter((op): op is Extract<MigrationOp, { op: 'rename' }> => op.op === 'rename')
    const where = (dir: string) => renames.find((r) => r.from === dir)?.to ?? dir
    const sessions = effects.ledger.sessions()
    const kept = new Set<string>()
    const newer = (s: HomeSession) => snapshot.sessionLogin(s.sessionId) === undefined
    const giveBack = (dir: string, to: string, login: string) => {
      for (const session of sessions) {
        const files = effects.transcripts.find(spaceSessionOf(session), dir)
        if (files.length === 0) continue
        for (const file of files) effects.transcripts.move(file, dir, to)
        effects.ledger.setLogin(session.sessionId, login)
        if (newer(session)) kept.add(session.sessionId)
      }
    }
    for (const op of ops) {
      if (op.op === 'mkdir' && op.giveBackTo && op.login) giveBack(op.dir, where(op.giveBackTo), op.login)
      if (op.op === 'fresh-folder') giveBack(op.dir, where(op.dir), op.login)
    }
    for (const rename of renames) {
      for (const session of sessions.filter(newer)) {
        if (effects.transcripts.find(spaceSessionOf(session), rename.to).length === 0) continue
        effects.ledger.setLogin(session.sessionId, rename.login)
        kept.add(session.sessionId)
      }
    }
    return [...kept]
  }

  /** The ops of a run done and not taken back yet, last first (and `failing`, an op that ran in part). */
  const doneOps = (run: MigrationRun, failing?: number) => {
    const undone = undoneOf(run)
    return [...new Set([...stepsOf(run), ...(failing === undefined ? [] : [failing])])].filter((i) => !undone.has(i)).sort((a, b) => b - a)
  }

  /** Undo a run's done ops, last first, journaling each; the chats in its folders are given back first. */
  async function takeBack(run: MigrationRun, failing?: number): Promise<string[]> {
    const snapshot = runs.snapshot(run)
    const indexes = doneOps(run, failing)
    const kept = rehome(indexes.map((i) => run.file.plan.ops[i]), snapshot)
    for (const i of indexes) {
      kept.push(...await undoOp(run.file.plan.ops[i], run, snapshot))
      runs.append(run, { undo: i, at: at() })
    }
    if (kept.length > 0) runs.append(run, { kept: [...new Set(kept)], at: at() })
    return kept
  }

  // --- the state -------------------------------------------------------------------------------------------------

  /** The runs not fully taken back (neither undone nor failed), oldest first. */
  const chain = () => runs.list().filter((run) => stageOf(run) !== 'undone' && stageOf(run) !== 'failed')
  /** The runs in force, oldest first, and the newest of them: its plan says which spaces wait. */
  const inForce = () => runs.list().filter((run) => stageOf(run) === 'applied')
  const current = () => inForce().at(-1) ?? null

  /**
   * The home's state from the journals alone: the runs in force decide; without one, the newer of the last undo and
   * the last migration that failed (answers and extensions that failed leave the runs in force as they were). The
   * user's undo stands until a migration is tried again.
   */
  function summarize(): MigrationSummary {
    const all = runs.list()
    const progress = all.some(inProgress)
    const now = current()
    const subscriptions = all.some((run) => run.file.kind === 'space-subscriptions' && !['failed', 'undone'].includes(stageOf(run)))
    if (now) return { state: now.file.plan.held.length > 0 ? 'held' : 'applied', inProgress: progress, userUndone: false, ...(subscriptions ? { spaceSubscriptions: true } : {}) }
    if (subscriptions) return { state: 'planned', inProgress: progress, userUndone: false, spaceSubscriptions: true }
    const lastIndex = (match: (run: MigrationRun) => boolean) => all.reduce((at, run, i) => (match(run) ? i : at), -1)
    const undone = lastIndex((run) => stageOf(run) === 'undone' || stageOf(run) === 'undoing')
    const failed = lastIndex((run) => stageOf(run) === 'failed' && run.file.kind === 'migration')
    if (failed > undone) return { state: 'failed', inProgress: progress, userUndone: false }
    if (undone >= 0) return { state: 'undone', inProgress: progress, userUndone: markLine(all[undone])?.for === 'user' }
    return { state: 'none', inProgress: progress, userUndone: false }
  }

  /** The summary is a cache of the journals: written after every mark and at the end of every start. */
  const save = () => runs.writeSummary(summarize())

  const mark = (run: MigrationRun, line: Omit<Extract<JournalLine, { mark: RunMark }>, 'at'>) => {
    runs.append(run, { ...line, at: at() })
    save()
  }

  /** Run the ops the journal has not done; an op that fails takes back this run alone, itself included. */
  async function applyRun(run: MigrationRun): Promise<void> {
    if (stageOf(run) !== 'applying') mark(run, { mark: 'applying' })
    const done = stepsOf(run)
    for (const [i, op] of run.file.plan.ops.entries()) {
      if (done.has(i)) continue
      try {
        await doOp(op)
      } catch (err) {
        const why = `${describe(op)}: ${(err as Error).message}`
        deps.log(`runtime migration: ${why} — taking the run back`)
        mark(run, { mark: 'failing', why, op: i })
        await takeBack(run, i)
        mark(run, { mark: 'failed', why })
        return
      }
      runs.append(run, { step: i, at: at() })
    }
    mark(run, { mark: 'applied' })
  }

  /** What a step run added: its subscriptions, and the account entries its records added (not in the snapshot). */
  function addedBy(run: MigrationRun, ops: MigrationOp[]): Set<string> {
    const snapshot = runs.snapshot(run)
    const added = new Set<string>()
    for (const op of ops) {
      if (op.op === 'subscription') added.add(op.subscription.id)
      if (op.op !== 'record') continue
      const raw = snapshot.record(op.record.agentId)
      const was = raw ? JSON.parse(raw) as AgentRecordV2 : null
      for (const cli of Object.keys({ ...op.record.accounts }) as ProviderId[]) {
        for (const sub of Object.keys(op.record.accounts?.[cli] ?? {})) if (!was?.accounts?.[cli]?.[sub]) added.add(sub)
      }
    }
    return added
  }

  /**
   * Before the step's ops are taken back: a space made since the run whose choice names a subscription or an account
   * the run added has it reset, so it runs on its agent's record again (the undo takes those away).
   */
  async function resetLaterChoices(run: MigrationRun): Promise<void> {
    const ops = doneOps(run).map((i) => run.file.plan.ops[i])
    const added = addedBy(run, ops)
    if (added.size === 0) return
    const chose = new Set(ops.flatMap((op) => (op.op === 'space-use' ? [op.space] : [])))
    for (const space of (await deps.home()).spaces) {
      if (chose.has(space.id) || !space.use) continue
      if (Object.values(space.use).some((sub) => sub !== null && added.has(sub))) await effects.setSpaceUse!(space.id, undefined)
    }
  }

  /**
   * Before the step's ops are taken back: every chat of an agent the run gave folders goes to the folder its space runs
   * in after the undo, read from where the chats are now (the fresh main folder, any account folder, also one added
   * since), so chats a later switch moved are found too. A space the run chose for goes to the folder it ran in before;
   * any other to what its choice names after the undo (an account kept, else the main folder of before); a folder the
   * run renamed is taken where the rename put it, whichever agent's it was. A space whose chats are already there is
   * left alone. Returns the chats started since the run that it moved.
   */
  async function rehomeAccounts(run: MigrationRun): Promise<string[]> {
    const ops = doneOps(run).map((i) => run.file.plan.ops[i])
    const made = ops.filter((op): op is Extract<MigrationOp, { op: 'account-folder' | 'main-folder' | 'mkdir' }> => op.op === 'account-folder' || op.op === 'main-folder' || op.op === 'mkdir')
    if (made.length === 0) return []
    const moves = made.filter((op): op is Extract<MigrationOp, { op: 'account-folder' }> => op.op === 'account-folder')
    /** Where a folder is until the undo renames it back: at the target of the run's rename of it, any agent's. */
    const now = (dir: string) => moves.find((m) => m.from === dir)?.to ?? dir
    const added = addedBy(run, ops)
    const snapshot = runs.snapshot(run)
    const home = await deps.home()
    const sessions = effects.ledger.sessions()
    const kept = new Set<string>()
    const mainSpace = run.file.mainSpace
    for (const agentId of new Set(made.map((op) => op.agent))) {
      const record = effects.readRecord?.(agentId) ?? null
      const was = (() => { const raw = snapshot.record(agentId); return raw ? JSON.parse(raw) as AgentRecordV2 : null })()
      const spaces = home.spaces.filter((space) => space.agent === agentId)
      for (const cli of new Set(made.filter((op) => op.agent === agentId).map((op) => op.provider))) {
        const main = was?.harnesses[cli]?.configDir ?? record?.harnesses[cli]?.configDir
        if (!main) continue
        /** The account folders the record names after the undo: those the run did not add, where they are now. */
        const accountAfter = (sub: string | null | undefined): string | undefined => {
          if (!sub || added.has(sub)) return undefined
          const entry = was?.accounts?.[cli]?.[sub] ?? record?.accounts?.[cli]?.[sub]
          return entry ? now(entry.configDir) : undefined
        }
        const runsIn = (space: HomeSpace): string => {
          const chose = ops.find((op): op is Extract<MigrationOp, { op: 'space-use' }> => op.op === 'space-use' && op.space === space.id)
          if (chose) return now(chose.before?.[cli] ?? main)
          const use = space.use ?? record?.use
          return accountAfter(use?.[cli]) ?? now(main)
        }
        const folders = new Set([
          ...made.flatMap((op) => (op.agent !== agentId || op.provider !== cli ? [] : op.op === 'account-folder' ? [op.to] : [op.dir])),
          ...(record?.harnesses[cli] ? [record.harnesses[cli].configDir] : []),
          ...Object.values(record?.accounts?.[cli] ?? {}).map((entry) => entry.configDir),
        ])
        for (const session of sessions.filter((item) => item.provider === cli)) {
          const space = spaces.find((item) => item.id === (session.spaceId ?? mainSpace))
          if (!space) continue
          const dest = runsIn(space)
          for (const folder of folders) {
            if (folder === dest) continue
            const files = effects.transcripts.find(spaceSessionOf(session), folder)
            for (const file of files) effects.transcripts.move(file, folder, dest)
            if (files.length > 0 && snapshot.sessionLogin(session.sessionId) === undefined) kept.add(session.sessionId)
          }
        }
      }
    }
    return [...kept]
  }

  /**
   * Take back the runs in force, newest first, each marked undoing before the first is touched: the step runs alone
   * while there are any (the base migration stays), else the base migration's runs.
   */
  async function undoChain(kind: 'user' | 'rollback'): Promise<string[]> {
    const inForce = chain()
    const steps = inForce.filter((run) => run.file.kind === 'space-subscriptions')
    const runsToUndo = steps.length > 0 ? steps : inForce
    if (runsToUndo.length === 0) return []
    for (const run of runsToUndo) if (stageOf(run) !== 'undoing') mark(run, { mark: 'undoing', for: kind })
    const kept: string[] = steps.length > 0 ? [] : rehome(runsToUndo.flatMap((run) => doneOps(run).map((i) => run.file.plan.ops[i])), runs.snapshot(runsToUndo[0]))
    for (const run of [...runsToUndo].reverse()) {
      if (steps.length > 0) {
        await resetLaterChoices(run)
        kept.push(...await rehomeAccounts(run))
      }
      kept.push(...await takeBack(run))
      mark(run, { mark: 'undone', for: kind })
    }
    const all = [...new Set([...kept, ...runsToUndo.flatMap(keptOf)])]
    if (all.length > 0) deps.log(`runtime migration undone; ${all.length} chat(s) started since are kept`)
    return all
  }

  /** Finish the take-back of each answer or run whose op failed: alone, the op that failed included. */
  async function finishFailing(): Promise<void> {
    for (const run of runs.list().filter((r) => stageOf(r) === 'failing')) {
      const line = markLine(run)
      await takeBack(run, line?.op)
      mark(run, { mark: 'failed', why: line?.why ?? 'cut off' })
    }
  }

  /** Finish what a start or a crash cut off: a failing run is taken back alone, an undo goes on, an apply goes on. */
  async function resume(): Promise<void> {
    await finishFailing()
    const undoing = runs.list().find((r) => stageOf(r) === 'undoing')
    if (undoing) await undoChain(markLine(undoing)?.for ?? 'user')
    for (const run of runs.list().filter((r) => stageOf(r) === 'pending' || stageOf(r) === 'applying')) await applyRun(run)
  }

  /**
   * The Claude memory files of the agents each run in force migrated, as notes in their spaces' brains: each note
   * journaled once written (or found there already), so one that fails stops no other and is tried again at the next
   * import; a run's import is done once every note of it is in.
   */
  async function importMemory(): Promise<void> {
    const write = deps.memory?.write
    if (!deps.memory || !write) return
    const home = await deps.home()
    const main = home.spaces.find((s) => s.main)?.id ?? ''
    for (const run of inForce().filter((r) => !memoryOf(r))) {
      const dirs = [...new Set(run.file.plan.agents.flatMap((a) => (a.claude.after ? [a.claude.after] : [])))]
      const { notes, unmatched } = matchMemoryFiles(dirs.flatMap((dir) => deps.memory!.projects(dir)), await deps.memory.folders(), home.sessions, main)
      const done = new Set(run.journal.flatMap((line) => ('note' in line ? [`${line.note.space}\n${line.note.title}`] : [])))
      let failed = 0
      for (const note of notes) {
        if (done.has(`${note.space}\n${note.title}`)) continue
        // No lock across the brain's writes: before each, the run must still be in force and nothing else changing.
        if (busy || stageOf(runs.list().find((r) => r.dir === run.dir) ?? run) !== 'applied') return
        try {
          await write(note)
          runs.append(run, { note: { space: note.space, title: note.title }, at: at() })
        } catch (err) {
          failed += 1
          deps.log(`runtime migration: memory note "${note.title}" — ${(err as Error).message}; tried again at the next start`)
        }
      }
      if (failed === 0) runs.append(run, { memory: { notes: notes.length, unmatched }, at: at() })
    }
  }

  /** The report: the runs in force, or the outcome of the last change when none is. */
  const report = (): MigrationReport => {
    const all = runs.list()
    const runsInForce = inForce()
    const now = current()
    const lastFailed = all.filter((run) => stageOf(run) === 'failed').at(-1)
    const failedWhy = lastFailed ? [markLine(lastFailed)?.why ?? 'A run failed and was taken back.'] : []
    if (now) {
      const memory = runsInForce.map((run) => memoryOf(run) ?? { notes: run.journal.filter((line) => 'note' in line).length, unmatched: [] })
      // A failure after the newest run in force: an answer that was taken back.
      const failedSince = lastFailed && all.indexOf(lastFailed) > all.indexOf(now) ? failedWhy : []
      return migrationReport({
        state: now.file.plan.held.length > 0 ? 'held' : 'applied',
        at: runsInForce[0].file.at,
        plan: { ...now.file.plan, agents: runsInForce.flatMap((run) => run.file.plan.agents) },
        memory: { notes: memory.reduce((n, m) => n + m.notes, 0), unmatched: memory.flatMap((m) => m.unmatched) },
        problems: failedSince,
      })
    }
    const summary = summarize()
    if (all.length === 0) return migrationReport({ state: 'none', plan: null })
    if (all.some((run) => stageOf(run) === 'unknown')) return migrationReport({ state: 'planned', plan: all.at(-1)!.file.plan, problems: [UNKNOWN_RUN] })
    if (summary.inProgress) return migrationReport({ state: 'planned', plan: all.at(-1)!.file.plan, problems: ['A run was cut off; the next start finishes it.'] })
    const undone = all.filter((run) => stageOf(run) === 'undone')
    if (summary.state === 'undone' && undone.length > 0) {
      const last = undone.filter((run) => markLine(run)?.for === markLine(undone.at(-1)!)?.for)
      return migrationReport({ state: 'undone', at: last[0].file.at, plan: { ...undone.at(-1)!.file.plan, agents: last.flatMap((run) => run.file.plan.agents) } })
    }
    if (summary.state === 'failed' && lastFailed) return migrationReport({ state: 'failed', at: lastFailed.file.at, plan: lastFailed.file.plan, problems: failedWhy })
    return migrationReport({ state: 'none', plan: null })
  }

  const homeWith = async (held: HeldSpace[], decisions: Record<string, HeldChoice> = {}, carry = false) => ({ ...(await deps.home({ carry })), held, decisions })

  /** A new run of `plan`: its snapshot and plan written, then its ops applied. */
  async function runPlan(plan: MigrationPlan, decisions: Record<string, HeldChoice>, kind: RunFile['kind']): Promise<MigrationRun> {
    const home = await deps.home()
    const stamp = deps.now().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
    const run = runs.create({ version: 1, stamp, appVersion: deps.appVersion, at: at(), mainSpace: home.spaces.find((s) => s.main)?.id ?? null, plan, decisions, kind })
    await applyRun(run)
    return run
  }

  /** What changed since the migration in force (an agent bound since): its own run, when there is anything to do. */
  async function extend(now: MigrationRun): Promise<void> {
    const plan = planRuntimeMigration(await homeWith(now.file.plan.held, {}, true))
    if (plan.waits.length > 0 || plan.problems.length > 0) {
      for (const why of [...plan.waits, ...plan.problems]) deps.log(`runtime migration: ${why}`)
      return
    }
    if (plan.ops.length === 0 && sameHeld(now.file.plan.held, plan.held)) return
    const refused = effects.preflight(plan.ops)
    if (refused.length > 0) { deps.log(`runtime migration: ${refused.join(' ')}`); return }
    await runPlan(plan, {}, 'extension')
  }

  async function fresh(): Promise<MigrationReport> {
    const plan = planRuntimeMigration(await homeWith([], {}, true))
    if (plan.waits.length > 0) return (unwritten = migrationReport({ state: 'planned', plan }))
    if (plan.problems.length > 0) return (unwritten = migrationReport({ state: 'failed', plan }))
    if (plan.ops.length === 0 && plan.held.length === 0) return (unwritten = migrationReport({ state: 'none', plan: null }))
    const refused = effects.preflight(plan.ops)
    if (refused.length > 0) return (unwritten = migrationReport({ state: 'failed', plan, problems: refused }))
    unwritten = null
    await runPlan(plan, {}, 'migration')
    return report()
  }

  /**
   * The agents a step run in force planned: one it moved a folder of, wrote the record of, or gave a space a choice.
   * The step never probes or moves their main folders again.
   */
  async function steppedAgents(): Promise<string[]> {
    const ops = inForce().filter((run) => run.file.kind === 'space-subscriptions').flatMap((run) => run.file.plan.ops)
    if (ops.length === 0) return []
    const home = await deps.home()
    const agentOf = new Map(home.spaces.map((space) => [space.id, space.agent]))
    return [...new Set(ops.flatMap((op) => {
      if (op.op === 'record') return [op.record.agentId]
      if (op.op === 'account-folder' || op.op === 'main-folder' || op.op === 'mkdir') return [op.agent]
      if (op.op === 'space-use') return agentOf.get(op.space) ? [agentOf.get(op.space)!] : []
      return []
    }))]
  }

  /**
   * The spaces' subscriptions (planSpaceSubscriptions). At the boot no session runs (they end with the host, and the
   * bridges that would say so are not up yet); asked from Settings, it waits while one runs.
   */
  async function migrateSubscriptions(again: boolean, atBoot: boolean): Promise<void> {
    await deps.settleChoices?.()
    if (!deps.spaceSubscriptions) return
    const last = runs.list().filter((run) => run.file.kind === 'space-subscriptions').at(-1)
    if (!again && last && stageOf(last) === 'undone' && markLine(last)?.for === 'user') return
    const previousHeld = current()?.file.plan.held ?? []
    const plan = await deps.spaceSubscriptions(previousHeld, await steppedAgents())
    if (plan.ops.length === 0 && sameHeld(previousHeld, plan.held)) return
    if (plan.ops.length > 0 && !atBoot && deps.running()) return
    const refused = effects.preflight(plan.ops)
    if (refused.length) { deps.log(`runtime migration: ${refused.join(' ')}`); return }
    await runPlan(plan, {}, 'space-subscriptions')
  }

  async function start(again: boolean, atBoot: boolean): Promise<MigrationReport> {
    try {
      // A run this version can't read goes on no further: the user takes it back by hand.
      if (runs.list().some((run) => stageOf(run) === 'unknown')) return report()
      await resume()
      const now = current()
      if (now) {
        unwritten = null
        await extend(now).catch((err: Error) => deps.log(`runtime migration: ${err.message}`))
        await migrateSubscriptions(again, atBoot)
        return report()
      }
      // Undone by the user, it stays so (until migrate-runtimes applies it again); undone only for going back to an
      // older version, or never applied, this version applies it.
      if (!again && summarize().userUndone) return report()
      const base = await fresh()
      if (base.state === 'failed' || base.state === 'planned') return base
      await migrateSubscriptions(again, atBoot)
      return current() ? report() : base
    } finally {
      if (runs.list().length > 0) save()
    }
  }

  return {
    status: () => unwritten ?? report(),

    async dryRun() {
      const now = current()
      const plan = planRuntimeMigration(await homeWith(now?.file.plan.held ?? []))
      const refused = plan.problems.length === 0 ? effects.preflight(plan.ops) : []
      const home = await deps.home()
      const projects = deps.memory ? plan.agents.flatMap((a) => (a.claude.before ? deps.memory!.projects(a.claude.before) : [])) : []
      const memory = deps.memory ? matchMemoryFiles(projects, await deps.memory.folders(), home.sessions, home.spaces.find((s) => s.main)?.id ?? '') : null
      const empty = plan.ops.length === 0 && plan.held.length === 0
      const named: MigrationStateName = plan.problems.length > 0 || refused.length > 0 ? 'failed' : empty ? (now ? report().state : 'none') : 'planned'
      return migrationReport({ state: named, plan, problems: refused, ...(memory ? { memory: { notes: memory.notes.length, unmatched: memory.unmatched } } : {}) })
    },

    atStart: () => alone(() => start(false, true)),
    apply: () => alone(() => start(true, false)),

    decide: (space, choice) => alone(async () => {
      if (choice !== 'split' && choice !== 'merge') throw new MigrationError('INVALID_CHOICE', 'choice is split or merge.')
      const now = current()
      if (!now || typeof space !== 'string' || !now.file.plan.held.some((h) => h.space === space)) {
        throw new MigrationError('NOT_HELD', 'This space does not wait for an answer.')
      }
      const home = await homeWith(now.file.plan.held, { [space]: choice }, true)
      const plan = planRuntimeMigration(home)
      const refused = [...plan.waits, ...plan.problems]
      if (refused.length === 0 && plan.held.some((h) => h.space === space)) refused.push('The answer changes nothing the migration can do now.')
      if (refused.length > 0) throw new MigrationError('MIGRATION_REFUSED', refused.join(' '))
      // Every space whose folders the answer renames, moves out of or binds: none may run a session meanwhile.
      const running = touchedSpaces(plan, home).filter((id) => deps.running(id))
      if (running.length > 0) {
        const names = running.map((id) => home.spaces.find((s) => s.id === id)?.name ?? id)
        throw new MigrationError('SESSIONS_RUNNING', `Sessions are running in ${names.join(', ')}. Stop them first.`)
      }
      const preflight = effects.preflight(plan.ops)
      if (preflight.length > 0) throw new MigrationError('MIGRATION_REFUSED', preflight.join(' '))
      let run: MigrationRun
      try {
        run = await runPlan(plan, { [space]: choice }, 'answer')
      } catch (err) {
        // Its take-back failed too: the run stays failing, and the next start takes it back.
        throw new MigrationError('MIGRATION_FAILED', `The answer could not be applied, nor fully taken back yet: ${(err as Error).message}. The next start finishes taking it back.`)
      }
      if (stageOf(run) === 'failed') throw new MigrationError('MIGRATION_FAILED', markLine(run)?.why ?? 'The answer could not be applied; nothing changed.')
      return report()
    }),

    // The undo for going back to an older version waits a while for a change in flight rather than failing busy.
    undo: (options = {}) => alone(async () => {
      if (chain().length === 0) throw new MigrationError('NOTHING_TO_UNDO', 'There is no applied migration to undo.')
      if (deps.running()) throw new MigrationError('SESSIONS_RUNNING', 'Sessions are running. Stop them first: the undo renames their folders.')
      // An answer whose take-back failed is finished first, as a start would: alone, its partial op included.
      await finishFailing()
      const kept = await undoChain(options.forRollback ? 'rollback' : 'user')
      unwritten = null
      return { ...report(), problems: kept.length > 0 ? [`Chats started since the migration are kept: ${kept.join(', ')}.`] : [] }
    }, options.forRollback ? ROLLBACK_WAIT_MS : 0),

    importMemory: () => importMemory(),

    hasSpaceSubscriptions: () => chain().some((run) => run.file.kind === 'space-subscriptions'),

    rollbackState() {
      const summary = runs.readSummary()
      // Runs without a summary are from before it, or cut off before the first: not clean until a start has written it.
      if (!summary) return runs.list().length > 0 ? 'unfinished' : 'clean'
      if (summary.inProgress) return 'unfinished'
      return summary.state === 'applied' || summary.state === 'held' ? 'applied' : 'clean'
    },

    held: () => current()?.file.plan.held ?? [],
    migrated: () => inForce().flatMap((run) => run.file.plan.agents),
  }
}

const sameHeld = (a: HeldSpace[], b: HeldSpace[]) => JSON.stringify(a) === JSON.stringify(b)

function describe(op: MigrationOp): string {
  switch (op.op) {
    case 'mkdir': case 'fresh-folder': return `making ${op.dir}`
    case 'copy-config': return `copying the config into ${op.to}`
    case 'move-session': return `moving chat ${op.sessionId}`
    case 'rename': return `renaming ${op.from} to ${op.to}`
    case 'record': return `writing the record of ${op.record.agentId}`
    case 'login': return `adding login ${op.id}`
    case 'provision': return `making agent ${op.agent}`
    case 'bind': return `binding space ${op.space}`
    case 'runtime': return `marking ${op.agent}`
    case 'subscription': return `registering subscription ${op.subscription.id}`
    case 'space-use': return `setting subscriptions of space ${op.space}`
    case 'ledger': return `the login of chat ${op.sessionId}`
    case 'account-folder': return `moving the sign-in of ${op.agent} into ${op.to}`
    case 'main-folder': return `making the main folder ${op.dir}`
  }
}
