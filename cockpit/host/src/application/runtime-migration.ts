import type { SpaceUse } from '../domain/space-use.js'
import type { Subscription } from '../domain/subscription.js'
import * as path from 'node:path'
import type { ProviderId } from '../domain/agent-provider.js'
import type { AgentRecordV2 } from '../domain/agent-runtime.js'
import {
  matchMemoryFiles,
  migrationReport,
  planRuntimeMigration,
  sharedKey,
  type HeldSpace,
  type HomeSession,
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
 * before any space opens), and by hand (`eml-cockpit migrate-runtimes`). Nothing takes it back: there is no way back to
 * an older version, only the backup made before the update.
 *
 * A run lives in backups/agent-runtime/<stamp>/: the snapshot of the files it changes (taken before the first change),
 * plan.json and journal.jsonl. The migration in force is the set of runs not fully taken back: the base run (each
 * agent on a runtime of its own), one per change found at a later start (an agent bound since), alpha.1's step to
 * account folders where a home has it, and the layout run (one folder per subscription, domain/runtime-migration.ts
 * planSubscriptionFolders). Before any change a preflight checks every rename and move (same disk, target free) and
 * that what is copied fits; on a refusal nothing changes and the report says why.
 *
 * Each run's journal says where it stands, by marks: applying, applied; failing, failed (an op failed: the run alone
 * is taken back, the op itself included, as it may have run in part, and the old folders are where they were); undoing,
 * undone (written by older versions only). A run is undone or failed only once it is fully taken back. Each op is
 * journaled once it is done and every op can run again, so a start finishes exactly what was in progress: an apply
 * goes on, a failing run is taken back alone, an undo an older version left goes on run by run.
 *
 * Every home migrates at start: one that never ran the migration, and one whose base run 0.26/0.27 undid. This version
 * undoes nothing itself.
 *
 * After every mark the home's state is written to one summary file (MigrationSummary), which the installer reads.
 */

export type MigrationErrorCode = 'BUSY'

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
  /** The answers for held spaces a run of 0.26/0.27 applied (split, merge); this version writes none. */
  decisions: Record<string, string>
  /**
   * migration: planned on a home with nothing in force; answer: a held space's (0.26/0.27); extension: found at a later
   * start; space-subscriptions: alpha.1's step to account folders; subscription-folders: the layout run.
   */
  kind: 'migration' | 'answer' | 'extension' | 'space-subscriptions' | 'subscription-folders'
}

/** The kinds of run that lay out the spaces' subscriptions: alpha.1's step and the layout run. */
const STEP_KINDS: ReadonlyArray<RunFile['kind']> = ['space-subscriptions', 'subscription-folders']
const isStep = (run: MigrationRun) => STEP_KINDS.includes(run.file.kind)

/** Where a run stands. */
export type RunMark = 'applying' | 'applied' | 'failing' | 'failed' | 'undoing' | 'undone'

export type JournalLine =
  /** why: what failed (failing, failed); op: the op that failed; for: whose undo (undoing, undone; older versions). */
  | { mark: RunMark; at: string; why?: string; op?: number; for?: 'user' | 'rollback' }
  | { step: number; at: string }
  | { undo: number; at: string }
  | { kept: string[]; at: string }
  | { note: { space: string; title: string }; at: string }
  | { memory: { notes: number; unmatched: string[] }; at: string }

/**
 * The home's state in one file (backups/agent-runtime/state.json), written after every mark: what the installer reads.
 * spaceSubscriptions: the spaces run on their subscriptions' folders (a step in force or cut off).
 */
export interface MigrationSummary {
  state: MigrationStateName
  inProgress: boolean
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
  /** A run's folder deleted: only a failed sharing of chats, which changed nothing. */
  remove(run: MigrationRun): void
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
  /**
   * A fresh main folder at `dir`, owner-only, after its sign-in moved to `account`: for Claude Code the real skills
   * folder goes back into it from the account folder by rename. Again: nothing more.
   */
  freshMainFolder?(provider: ProviderId, dir: string, account: string): void
  /** Its take-back: the account folder's skills link removed, the real one renamed back, the fresh folder set aside. */
  restoreMainFolder?(provider: ProviderId, dir: string, account: string, run: MigrationRun): void
  /** A subscription's folder, owner-only, with its chat links (infrastructure/subscription-folders.ts). */
  ensureSubscriptionFolder?(provider: ProviderId, dir: string): void
  /** Every chat of an old folder hard-linked into the shared chat folder of its CLI; nothing is moved out of the old folder. */
  shareChats?(provider: ProviderId, from: string): void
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
   * The home as it is now (the held spaces of a run of 0.26/0.27 are the service's). `carry`: carry the settings of
   * before over into what the agents run on, writing the subscriptions they become; only when a run is applied, never
   * for a look.
   */
  home: (options?: { carry: boolean }) => Promise<MigrationHome>
  /**
   * The layout run's plan (planSubscriptionFolders), with what the runs in force tell: the held spaces, the agents an
   * alpha.1 step planned (MigrationHome.stepped), those a base run gave empty folders beside a login's (fromLogin), and
   * the old folders a layout run shared (shared).
   */
  subscriptionFolders?: (input: { held: HeldSpace[]; stepped: string[]; fromLogin: Record<string, string>; shared: string[] }) => Promise<MigrationPlan>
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
  /** At host start: resume, then the base run where needed, then the layout run. */
  atStart(): Promise<MigrationReport>
  /** By hand or from Settings: as at start, the layout run only while no session runs. */
  apply(): Promise<MigrationReport>
  /** After the start, in the background: the Claude memory files of the migrated agents become notes. */
  importMemory(): Promise<void>
  /** The agents the applied run migrated. */
  migrated(): PlannedAgent[]
}

/**
 * Why the spaces open unbound after a base run that failed and was taken back: the agents stayed without a runtime of
 * their own. Undefined for any other outcome (then a space without one says to bind an agent).
 */
export function unboundReasonOf(report: Pick<MigrationReport, 'state' | 'problems'>): string | undefined {
  if (report.state !== 'failed') return undefined
  const why = report.problems.join(' ') || 'it was taken back'
  return `The move of this agent to a runtime of its own failed and was taken back: ${why}. Restart the cockpit to try again.`
}

const stepsOf = (run: MigrationRun) => new Set(run.journal.flatMap((l) => ('step' in l ? [l.step] : [])))
const undoneOf = (run: MigrationRun) => new Set(run.journal.flatMap((l) => ('undo' in l ? [l.undo] : [])))

/**
 * A run's last mark. pending: written, nothing done yet (its first mark comes before its first op). unknown: lines but
 * no mark, which this version never writes: no start goes on with it.
 */
export function stageOf(run: MigrationRun): RunMark | 'pending' | 'unknown' {
  const marks = run.journal.filter((line): line is Extract<JournalLine, { mark: RunMark }> => 'mark' in line)
  return marks.at(-1)?.mark ?? (run.journal.length === 0 ? 'pending' : 'unknown')
}
const markLine = (run: MigrationRun) => run.journal.filter((line): line is Extract<JournalLine, { mark: RunMark }> => 'mark' in line).at(-1)
/** A run something was cut off in. */
const inProgress = (run: MigrationRun) => ['pending', 'unknown', 'applying', 'failing', 'undoing'].includes(stageOf(run))

const sessionOf = (op: Extract<MigrationOp, { op: 'move-session' }>): SpaceSession =>
  ({ sessionId: op.sessionId, provider: op.provider, providerSessionId: op.providerSessionId })

/** What the report says of a run with lines but no marks. */
const UNKNOWN_RUN = 'A migration run has a journal this version cannot read, so nothing more is changed. Restore the home from a backup made before the update: the release notes of 0.28.0-alpha.2 have the steps.'

export function createRuntimeMigration(deps: RuntimeMigrationDeps): RuntimeMigration {
  const { runs, effects } = deps
  const at = () => deps.now().toISOString()
  /** The last word of a run that wrote nothing (a refusal, a wait). */
  let unwritten: MigrationReport | null = null
  /** Why the preflight refused the layout run's last sharing of chats; tried again at the next start. */
  let shareRefused: string[] = []
  /** One change at a time: a start, an apply. */
  let busy = false
  const alone = async <T>(change: () => Promise<T>): Promise<T> => {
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
      case 'subscription-folder': effects.ensureSubscriptionFolder!(op.provider, op.dir); return
      case 'share-chats': effects.shareChats!(op.provider, op.from); return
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
      case 'record': effects.restoreRecord(op.record.agentId, snapshot.record(op.record.agentId)); return []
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
        if (!effects.exists(op.to)) return []
        // Something made the old folder again since (a version that writes its own files there): it is set aside into
        // the run, never deleted, so the sign-in and the chats go back to where the record will name them.
        if (effects.exists(op.from)) {
          deps.log(`runtime migration: ${op.from} was there again; set aside before its account folder goes back`)
          effects.moveAside(op.from, run)
        }
        effects.rename(op.to, op.from)
        return []
      case 'main-folder': effects.restoreMainFolder!(op.provider, op.dir, op.account, run); return []
      // The subscription folders and the shared chats stay: an older version reads neither, and no old folder was written.
      case 'subscription-folder': return []
      case 'share-chats': return []
      default: throw unknownOp(op)
    }
  }


  const spaceSessionOf = (s: HomeSession): SpaceSession => ({ sessionId: s.sessionId, provider: s.provider, providerSessionId: s.providerSessionId })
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

  /** The runs in force, oldest first, and the newest of them: its plan says which spaces wait. */
  const inForce = () => runs.list().filter((run) => stageOf(run) === 'applied')
  const current = () => inForce().at(-1) ?? null


  /**
   * The home's state from the journals alone: the runs in force decide; without one, the newer of the last undo (an
   * older version's) and the last migration that failed (extensions that failed leave the runs in force as they were).
   */
  function summarize(): MigrationSummary {
    const all = runs.list()
    const progress = all.some(inProgress)
    const now = current()
    const subscriptions = all.some((run) => isStep(run) && !['failed', 'undone'].includes(stageOf(run)))
    if (now) return { state: 'applied', inProgress: progress, ...(subscriptions ? { spaceSubscriptions: true } : {}) }
    if (subscriptions) return { state: 'planned', inProgress: progress, spaceSubscriptions: true }
    const lastIndex = (match: (run: MigrationRun) => boolean) => all.reduce((at, run, i) => (match(run) ? i : at), -1)
    const undone = lastIndex((run) => stageOf(run) === 'undone' || stageOf(run) === 'undoing')
    const failed = lastIndex((run) => stageOf(run) === 'failed' && run.file.kind === 'migration')
    if (failed > undone) return { state: 'failed', inProgress: progress }
    if (undone >= 0) return { state: 'undone', inProgress: progress }
    return { state: 'none', inProgress: progress }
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


  /**
   * Every run an older version left undoing, newest first, taken back op by op; for the base runs the chats in folders
   * they move aside are given back to their logins' first (rehome), as that version would have.
   */
  async function finishUndoing(): Promise<void> {
    const undoing = runs.list().filter((run) => stageOf(run) === 'undoing')
    if (undoing.length === 0) return
    const base = undoing.filter((run) => !isStep(run))
    const kept: string[] = base.length > 0 ? rehome(base.flatMap((run) => doneOps(run).map((i) => run.file.plan.ops[i])), runs.snapshot(base[0])) : []
    for (const run of [...undoing].reverse()) {
      kept.push(...await takeBack(run))
      mark(run, { mark: 'undone', for: markLine(run)?.for ?? 'user' })
    }
    const all = [...new Set([...kept, ...undoing.flatMap(keptOf)])]
    if (all.length > 0) deps.log(`runtime migration undone; ${all.length} chat(s) started since are kept`)
  }

  /** Finish the take-back of each answer or run whose op failed: alone, the op that failed included. */
  async function finishFailing(): Promise<void> {
    for (const run of runs.list().filter((r) => stageOf(r) === 'failing')) {
      const line = markLine(run)
      await takeBack(run, line?.op)
      mark(run, { mark: 'failed', why: line?.why ?? 'cut off' })
    }
  }

  /** Finish what a start or a crash cut off: a failing run is taken back alone, an older undo goes on, an apply goes on. */
  async function resume(): Promise<void> {
    await finishFailing()
    await finishUndoing()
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
    if (all.some((run) => stageOf(run) === 'unknown')) return migrationReport({ state: 'planned', plan: all.at(-1)!.file.plan, problems: [UNKNOWN_RUN] })
    if (now) {
      const memory = runsInForce.map((run) => memoryOf(run) ?? { notes: run.journal.filter((line) => 'note' in line).length, unmatched: [] })
      // A failure after the newest run in force: an extension or a step that was taken back; or sharing refused.
      const placeOf = (run: MigrationRun) => all.findIndex((item) => item.dir === run.dir)
      const failedSince = lastFailed && placeOf(lastFailed) > placeOf(now) ? failedWhy : []
      const notShared = shareRefused.length > 0 ? [`The chats of the old folders are not shared yet: ${shareRefused.join(' ')} The next start tries again.`] : []
      return migrationReport({
        state: 'applied',
        at: runsInForce[0].file.at,
        // What each run in force did: a later run that made no folder keeps the sign-ins an earlier one asks for.
        plan: {
          ...now.file.plan,
          agents: runsInForce.flatMap((run) => run.file.plan.agents),
          accounts: runsInForce.flatMap((run) => run.file.plan.accounts ?? []),
          subscriptions: runsInForce.flatMap((run) => run.file.plan.subscriptions ?? []),
        },
        memory: { notes: memory.reduce((n, m) => n + m.notes, 0), unmatched: memory.flatMap((m) => m.unmatched) },
        problems: [...failedSince, ...notShared],
      })
    }
    const summary = summarize()
    if (all.length === 0) return migrationReport({ state: 'none', plan: null })
    if (summary.inProgress) return migrationReport({ state: 'planned', plan: all.at(-1)!.file.plan, problems: ['A run was cut off; the next start finishes it.'] })
    if (summary.state === 'failed' && lastFailed) return migrationReport({ state: 'failed', at: lastFailed.file.at, plan: lastFailed.file.plan, problems: failedWhy })
    return migrationReport({ state: 'none', plan: null })
  }

  const homeWith = async (held: HeldSpace[], carry = false) => ({ ...(await deps.home({ carry })), held })

  /** A new run of `plan`: its snapshot and plan written, then its ops applied. */
  async function runPlan(plan: MigrationPlan, kind: RunFile['kind']): Promise<MigrationRun> {
    const home = await deps.home()
    const stamp = deps.now().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
    const run = runs.create({ version: 1, stamp, appVersion: deps.appVersion, at: at(), mainSpace: home.spaces.find((s) => s.main)?.id ?? null, plan, decisions: {}, kind })
    await applyRun(run)
    return run
  }

  /** What changed since the migration in force (an agent bound since): its own run, when there is anything to do. */
  async function extend(now: MigrationRun): Promise<void> {
    const plan = planRuntimeMigration(await homeWith(now.file.plan.held, true))
    if (plan.problems.length > 0) {
      for (const why of plan.problems) deps.log(`runtime migration: ${why}`)
      return
    }
    if (plan.ops.length === 0) return
    const refused = effects.preflight(plan.ops)
    if (refused.length > 0) { deps.log(`runtime migration: ${refused.join(' ')}`); return }
    await runPlan(plan, 'extension')
  }

  async function fresh(): Promise<MigrationReport> {
    const plan = planRuntimeMigration(await homeWith([], true))
    if (plan.problems.length > 0) return (unwritten = migrationReport({ state: 'failed', plan }))
    if (plan.ops.length === 0) return (unwritten = migrationReport({ state: 'none', plan: null }))
    const refused = effects.preflight(plan.ops)
    if (refused.length > 0) return (unwritten = migrationReport({ state: 'failed', plan, problems: refused }))
    unwritten = null
    await runPlan(plan, 'migration')
    return report()
  }

  /**
   * The agents an alpha.1 step in force planned: one it moved a folder of, wrote the record of, or gave a space a
   * choice. The layout run never probes their main folders.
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
   * The agents a base run in force gave empty folders beside a login's (kind B, nothing copied or moved into them), by
   * that login: their chats and sign-in are in the login's folders (MigrationHome.fromLogin). A base run of 0.26/0.27
   * copied and moved into them: those agents run on their own folders.
   */
  function fromLogin(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const run of inForce().filter((item) => !isStep(item))) {
      const filled = new Set(run.file.plan.ops.flatMap((op) => (op.op === 'copy-config' || op.op === 'move-session' ? [op.to] : [])))
      for (const agent of run.file.plan.agents) {
        if (agent.kind !== 'B' || agent.claude.after !== null) continue
        const own = run.file.plan.ops.flatMap((op) => (op.op === 'mkdir' && op.agent === agent.id ? [op.dir] : []))
        if (!own.some((dir) => filled.has(dir))) out[agent.id] = agent.login
      }
    }
    return out
  }

  const layoutOps = () => inForce().filter((run) => run.file.kind === 'subscription-folders').flatMap((run) => run.file.plan.ops)
  /** The old folders a layout run in force shared the chats of (MigrationHome.shared). */
  const sharedFolders = (): string[] => layoutOps().flatMap((op) => (op.op === 'share-chats' ? [sharedKey(op.provider, op.from)] : []))

  /**
   * The layout run (planSubscriptionFolders), in two runs: the spaces' subscriptions and their folders, then the old
   * folders' chats shared. Sharing that the preflight refuses or that fails leaves the spaces on their subscriptions;
   * the report says why, and the next start plans it again (it is not in `shared`). At the boot no session runs (they
   * end with the host, and the bridges that would say so are not up yet); asked from Settings, it waits while one runs.
   */
  async function migrateSubscriptions(atBoot: boolean): Promise<void> {
    shareRefused = []
    if (!deps.subscriptionFolders) return
    const previousHeld = current()?.file.plan.held ?? []
    const plan = await deps.subscriptionFolders({ held: previousHeld, stepped: await steppedAgents(), fromLogin: fromLogin(), shared: sharedFolders() })
    if (plan.ops.length === 0 && sameHeld(previousHeld, plan.held)) return
    if (plan.ops.length > 0 && !atBoot && deps.running()) return
    const started = Date.now()
    const choose: MigrationPlan = { ...plan, ops: plan.ops.filter((op) => op.op !== 'share-chats') }
    const share: MigrationPlan = { agents: [], held: plan.held, ops: plan.ops.filter((op) => op.op === 'share-chats'), orphans: [], problems: [], waits: [], notes: [] }
    if (choose.ops.length > 0 || !sameHeld(previousHeld, plan.held)) {
      const refused = effects.preflight(choose.ops)
      if (refused.length) { deps.log(`runtime migration: ${refused.join(' ')}`); return }
      // Taken back: the spaces are as they were, so nothing is shared for them now either.
      if (stageOf(await runPlan(choose, 'subscription-folders')) === 'failed') return
    }
    shareRefused = share.ops.length > 0 ? effects.preflight(share.ops) : []
    if (shareRefused.length) deps.log(`runtime migration: ${shareRefused.join(' ')}`)
    else if (share.ops.length > 0) {
      // A sharing that failed before changed nothing (it only adds links): once this one ran, its run goes, so failing
      // at every start leaves one run, not one per start.
      const failedBefore = runs.list().filter((run) => stageOf(run) === 'failed' && isSharing(run))
      await runPlan(share, 'subscription-folders')
      for (const run of failedBefore) runs.remove(run)
    }
    deps.log(`runtime migration: one folder per subscription, ${plan.ops.length} op(s) in ${Date.now() - started} ms`)
  }

  async function start(atBoot: boolean): Promise<MigrationReport> {
    try {
      // What a record from before `use` runs on is settled first, whatever returns early below.
      await deps.settleChoices?.()
      // A run this version can't read goes on no further: the report names the backup.
      if (runs.list().some((run) => stageOf(run) === 'unknown')) return report()
      await resume()
      const now = current()
      if (now) {
        unwritten = null
        await extend(now).catch((err: Error) => deps.log(`runtime migration: ${err.message}`))
        await migrateSubscriptions(atBoot)
        return report()
      }
      // Never applied, or undone by 0.26/0.27: this version applies it.
      const base = await fresh()
      if (base.state === 'failed') return base
      await migrateSubscriptions(atBoot)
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
      const empty = plan.ops.length === 0
      const named: MigrationStateName = plan.problems.length > 0 || refused.length > 0 ? 'failed' : empty ? (now ? report().state : 'none') : 'planned'
      return migrationReport({ state: named, plan, problems: refused, ...(memory ? { memory: { notes: memory.notes.length, unmatched: memory.unmatched } } : {}) })
    },

    atStart: () => alone(() => start(true)),
    apply: () => alone(() => start(false)),

    importMemory: () => importMemory(),

    migrated: () => inForce().flatMap((run) => run.file.plan.agents),
  }
}

/** An op of a newer version in a run's plan: refused with which one, never skipped. */
function unknownOp(op: never): Error {
  return new Error(`A run holds an op this version does not know (${JSON.stringify((op as { op?: unknown }).op)}); it is not taken back.`)
}

/** A layout run that only shares chats. */
const isSharing = (run: MigrationRun) => run.file.kind === 'subscription-folders' && run.file.plan.ops.length > 0 && run.file.plan.ops.every((op) => op.op === 'share-chats')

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
    case 'subscription-folder': return `making the folder of subscription ${op.subscription}`
    case 'share-chats': return `sharing the chats of ${op.from}`
  }
}
