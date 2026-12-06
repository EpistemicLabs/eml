import * as path from 'node:path'
import type { ProviderId } from '../domain/agent-provider.js'
import type { AgentRecordV2 } from '../domain/agent-runtime.js'
import {
  matchMemoryFiles,
  migrationReport,
  planRuntimeMigration,
  type HeldChoice,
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
 * before any space opens), by hand (`eml-cockpit migrate-runtimes`), and from Settings (an answer for a held space,
 * the undo).
 *
 * A run lives in backups/agent-runtime/<stamp>/: the snapshot of the files it changes (taken before the first change),
 * plan.json and journal.jsonl. Before any change a preflight checks every rename and move (same disk, target free); on
 * a refusal nothing changes and the report says why. Each op is journaled once it is done; every op can run again, so
 * a restart resumes after the last line without repeating a rename. An op that fails takes the run back and the run
 * is failed. The undo replays the journal backwards and puts back what the snapshot holds: folders renamed back,
 * records, config marks, logins and the ledger's logins as they were; chats started since are kept (their transcripts
 * given back to the login's folders) and listed.
 */

export type MigrationErrorCode = 'NOTHING_TO_UNDO' | 'SESSIONS_RUNNING' | 'NOT_HELD' | 'INVALID_CHOICE' | 'MIGRATION_REFUSED'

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
}

export type JournalLine =
  | { step: number; at: string }
  | { applied: string }
  | { failed: string; at: string }
  | { undo: number; at: string }
  | { undone: string; kept: string[] }
  | { memory: { notes: number; unmatched: string[] }; at: string }
  | { decision: { space: string; choice: HeldChoice }; at: string }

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
}

/** The run folders (backups/agent-runtime/<stamp>/). */
export interface MigrationRuns {
  latest(): MigrationRun | null
  /** A new run: its folder with the snapshot of the home's files, and its plan. */
  create(file: RunFile): MigrationRun
  write(run: MigrationRun): void
  append(run: MigrationRun, line: JournalLine): void
  snapshot(run: MigrationRun): MigrationSnapshot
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
  writeRecord(record: AgentRecordV2): void
  /** agent.json back as the snapshot had it; null: removed. */
  restoreRecord(agentId: string, raw: string | null): void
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
  folders(): SpaceFolder[]
  /**
   * Writes the note unless the space's brain has one of that title; true when it wrote it. The file stays. null where
   * no brain server runs (the CLI): the next start writes them.
   */
  write: ((note: MemoryNote) => Promise<boolean>) | null
}

export interface RuntimeMigrationDeps {
  runs: MigrationRuns
  effects: MigrationEffects
  /** The home as it is now (held spaces and decisions are the service's). */
  home: () => Promise<MigrationHome>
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
  undo(): Promise<MigrationReport>
  /** The spaces that wait for an answer. */
  held(): HeldSpace[]
  /** The agents the applied run migrated. */
  migrated(): PlannedAgent[]
  /** Whether the latest run is applied (held spaces or not). */
  applied(): boolean
}

const stepsOf = (run: MigrationRun) => new Set(run.journal.flatMap((l) => ('step' in l ? [l.step] : [])))
const undoneOf = (run: MigrationRun) => new Set(run.journal.flatMap((l) => ('undo' in l ? [l.undo] : [])))

/** The state the journal says: the last word of each kind wins in the order written. */
export function runState(run: MigrationRun | null): MigrationStateName | 'applying' | 'undoing' {
  if (!run) return 'none'
  let state: MigrationStateName | 'applying' | 'undoing' = 'planned'
  for (const line of run.journal) {
    if ('step' in line) state = 'applying'
    else if ('applied' in line) state = run.file.plan.held.length > 0 ? 'held' : 'applied'
    else if ('failed' in line) state = 'failed'
    else if ('undo' in line) state = 'undoing'
    else if ('undone' in line) state = 'undone'
  }
  return state
}

const sessionOf = (op: Extract<MigrationOp, { op: 'move-session' }>): SpaceSession =>
  ({ sessionId: op.sessionId, provider: op.provider, providerSessionId: op.providerSessionId, loginId: null })

export function createRuntimeMigration(deps: RuntimeMigrationDeps): RuntimeMigration {
  const { runs, effects } = deps
  const at = () => deps.now().toISOString()
  /** The last word of a run that wrote nothing (a refusal, a wait). */
  let unwritten: MigrationReport | null = null

  const memoryOf = (run: MigrationRun) => {
    const line = [...run.journal].reverse().find((l): l is Extract<JournalLine, { memory: unknown }> => 'memory' in l)
    return line?.memory
  }

  const reportOf = (run: MigrationRun | null): MigrationReport => {
    if (!run) return migrationReport({ state: 'none', plan: null })
    const state = runState(run)
    const failed = [...run.journal].reverse().find((l): l is Extract<JournalLine, { failed: string }> => 'failed' in l)
    const named: MigrationStateName = state === 'applying' ? 'planned' : state === 'undoing' ? (run.file.plan.held.length ? 'held' : 'applied') : state
    return migrationReport({
      state: named,
      at: run.file.at,
      plan: run.file.plan,
      memory: memoryOf(run),
      problems: named === 'failed' && failed ? [failed.failed] : [],
    })
  }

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
      case 'ledger': effects.ledger.setLogin(op.sessionId, op.loginId); return
    }
  }

  async function undoOp(op: MigrationOp, run: MigrationRun, snapshot: MigrationSnapshot): Promise<void> {
    switch (op.op) {
      // Never aside with a chat in it: one that could not be given back stays where it is.
      case 'mkdir': if (effects.exists(op.dir) && !holdsChats(op.dir)) effects.moveAside(op.dir, run); return
      case 'copy-config': return
      case 'move-session':
        for (const file of effects.transcripts.find(sessionOf(op), op.to)) {
          effects.transcripts.move(file, op.to, op.from)
          effects.removeEmpty(path.dirname(file), op.to)
        }
        return
      case 'rename':
        if (effects.exists(op.to) && !effects.exists(op.from)) effects.rename(op.to, op.from)
        return
      case 'fresh-folder': if (effects.exists(op.dir) && !holdsChats(op.dir)) effects.moveAside(op.dir, run); return
      case 'record': effects.restoreRecord(op.record.agentId, snapshot.record(op.record.agentId)); return
      case 'login': await effects.removeLogin(op.id, run); return
      case 'provision': await effects.forget(op.agent); return
      case 'bind': {
        const before = snapshot.spaceAgent(op.space)
        if (before) await effects.bind(op.space, before)
        return
      }
      case 'runtime': await effects.setRuntime(op.agent, snapshot.runtime(op.agent)); return
      case 'ledger': effects.ledger.setLogin(op.sessionId, snapshot.sessionLogin(op.sessionId) ?? null); return
    }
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

  /** Undo the run's done steps (and `failing`, an op that ran in part), last first, journaling each; the chats in its folders are given back first. */
  async function takeBack(run: MigrationRun, failing?: number): Promise<string[]> {
    const snapshot = runs.snapshot(run)
    const undone = undoneOf(run)
    const indexes = [...new Set([...stepsOf(run), ...(failing === undefined ? [] : [failing])])].filter((i) => !undone.has(i)).sort((a, b) => b - a)
    const kept = rehome(indexes.map((i) => run.file.plan.ops[i]), snapshot)
    for (const i of indexes) {
      await undoOp(run.file.plan.ops[i], run, snapshot)
      runs.append(run, { undo: i, at: at() })
    }
    return kept
  }

  /** Run the ops the journal has not done; an op that fails takes the run back. */
  async function applyFrom(run: MigrationRun): Promise<void> {
    const done = stepsOf(run)
    for (const [i, op] of run.file.plan.ops.entries()) {
      if (done.has(i)) continue
      try {
        await doOp(op)
      } catch (err) {
        const reason = `${describe(op)}: ${(err as Error).message}`
        deps.log(`runtime migration: ${reason} — taking the run back`)
        // The failing op may have run in part (a chat's first file moved): it is taken back with the rest.
        await takeBack(run, i)
        runs.append(run, { failed: reason, at: at() })
        return
      }
      runs.append(run, { step: i, at: at() })
    }
    runs.append(run, { applied: at() })
  }

  async function importMemory(run: MigrationRun): Promise<void> {
    const write = deps.memory?.write
    if (!deps.memory || !write || memoryOf(run)) return
    const state = runState(run)
    if (state !== 'applied' && state !== 'held') return
    const home = await deps.home()
    const main = home.spaces.find((s) => s.main)?.id ?? ''
    const dirs = [...new Set(run.file.plan.agents.flatMap((a) => (a.claude.after ? [a.claude.after] : [])))]
    const projects = dirs.flatMap((dir) => deps.memory!.projects(dir))
    const { notes, unmatched } = matchMemoryFiles(projects, deps.memory.folders(), home.sessions, main)
    for (const note of notes) await write(note)
    runs.append(run, { memory: { notes: notes.length, unmatched }, at: at() })
  }

  const withHeld = async (run: MigrationRun | null, decisions: Record<string, HeldChoice> = {}) => {
    const home = await deps.home()
    return { ...home, held: run?.file.plan.held ?? [], decisions: { ...(run?.file.decisions ?? {}), ...decisions } }
  }

  /** New ops for an applied run (an answer, an agent bound since): planned, checked, appended and applied. */
  async function extend(run: MigrationRun, decisions: Record<string, HeldChoice>): Promise<boolean> {
    const plan = planRuntimeMigration(await withHeld(run, decisions))
    if (plan.problems.length > 0) throw new MigrationError('MIGRATION_REFUSED', plan.problems.join(' '))
    const refused = effects.preflight(plan.ops)
    if (refused.length > 0) throw new MigrationError('MIGRATION_REFUSED', refused.join(' '))
    const before = run.file.plan
    if (plan.ops.length === 0 && sameHeld(before.held, plan.held)) return false
    run.file = {
      ...run.file,
      decisions: { ...run.file.decisions, ...decisions },
      plan: { ...before, agents: [...before.agents, ...plan.agents], held: plan.held, ops: [...before.ops, ...plan.ops], notes: plan.notes, orphans: plan.orphans },
    }
    runs.write(run)
    await applyFrom(run)
    return true
  }

  async function fresh(): Promise<MigrationReport> {
    const plan = planRuntimeMigration(await withHeld(null))
    if (plan.waits.length > 0) return (unwritten = migrationReport({ state: 'planned', plan }))
    if (plan.problems.length > 0) return (unwritten = migrationReport({ state: 'failed', plan }))
    if (plan.ops.length === 0 && plan.held.length === 0) return (unwritten = migrationReport({ state: 'none', plan: null }))
    const refused = effects.preflight(plan.ops)
    if (refused.length > 0) return (unwritten = migrationReport({ state: 'failed', plan, problems: refused }))
    unwritten = null
    const stamp = deps.now().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
    const home = await deps.home()
    const run = runs.create({ version: 1, stamp, appVersion: deps.appVersion, at: at(), mainSpace: home.spaces.find((s) => s.main)?.id ?? null, plan, decisions: {} })
    await applyFrom(run)
    await importMemory(run).catch((err: Error) => deps.log(`runtime migration: memory notes — ${err.message}`))
    return reportOf(run)
  }

  async function start(again: boolean): Promise<MigrationReport> {
    const run = runs.latest()
    const state = runState(run)
    if (run && state === 'undoing') {
      const kept = await takeBack(run)
      runs.append(run, { undone: at(), kept })
      return reportOf(run)
    }
    if (run && state === 'undone' && !again) return reportOf(run)
    // A run is written just before its first op: one with no outcome yet was cut off and goes on.
    if (run && (state === 'applying' || state === 'planned')) await applyFrom(run)
    const now = runState(run)
    if (run && (now === 'applied' || now === 'held')) {
      unwritten = null
      try {
        await extend(run, {})
      } catch (err) {
        deps.log(`runtime migration: ${(err as Error).message}`)
      }
      await importMemory(run).catch((err: Error) => deps.log(`runtime migration: memory notes — ${err.message}`))
      return reportOf(run)
    }
    return fresh()
  }

  return {
    status: () => unwritten ?? reportOf(runs.latest()),

    async dryRun() {
      const run = runs.latest()
      const state = runState(run)
      const applied = state === 'applied' || state === 'held'
      const plan = planRuntimeMigration(await withHeld(applied ? run : null))
      const refused = plan.problems.length === 0 ? effects.preflight(plan.ops) : []
      const home = await deps.home()
      const projects = deps.memory ? plan.agents.flatMap((a) => (a.claude.before ? deps.memory!.projects(a.claude.before) : [])) : []
      const memory = deps.memory ? matchMemoryFiles(projects, deps.memory.folders(), home.sessions, home.spaces.find((s) => s.main)?.id ?? '') : null
      const empty = plan.ops.length === 0 && plan.held.length === 0
      const named: MigrationStateName = plan.problems.length > 0 || refused.length > 0 ? 'failed' : empty ? (applied ? reportOf(run).state : 'none') : 'planned'
      return migrationReport({ state: named, plan, problems: refused, ...(memory ? { memory: { notes: memory.notes.length, unmatched: memory.unmatched } } : {}) })
    },

    atStart: () => start(false),
    apply: () => start(true),

    async decide(space, choice) {
      if (choice !== 'split' && choice !== 'merge') throw new MigrationError('INVALID_CHOICE', 'choice is split or merge.')
      const run = runs.latest()
      if (!run || runState(run) !== 'held' || typeof space !== 'string' || !run.file.plan.held.some((h) => h.space === space)) {
        throw new MigrationError('NOT_HELD', 'This space does not wait for an answer.')
      }
      if (deps.running(space)) throw new MigrationError('SESSIONS_RUNNING', 'Sessions are running in this space. Stop them first.')
      runs.append(run, { decision: { space, choice }, at: at() })
      await extend(run, { [space]: choice })
      return reportOf(run)
    },

    async undo() {
      const run = runs.latest()
      const state = runState(run)
      if (!run || (state !== 'applied' && state !== 'held' && state !== 'undoing')) throw new MigrationError('NOTHING_TO_UNDO', 'There is no applied migration to undo.')
      if (deps.running()) throw new MigrationError('SESSIONS_RUNNING', 'Sessions are running. Stop them first: the undo renames their folders.')
      const kept = await takeBack(run)
      runs.append(run, { undone: at(), kept })
      if (kept.length > 0) deps.log(`runtime migration undone; chats started since are kept: ${kept.join(', ')}`)
      unwritten = null
      return { ...reportOf(run), problems: kept.length > 0 ? [`Chats started since the migration are kept: ${kept.join(', ')}.`] : [] }
    },

    held() {
      const run = runs.latest()
      const state = runState(run)
      return run && (state === 'held' || state === 'undoing') ? run.file.plan.held : []
    },

    migrated() {
      const run = runs.latest()
      const state = runState(run)
      return run && (state === 'applied' || state === 'held') ? run.file.plan.agents : []
    },

    applied() {
      const state = runState(runs.latest())
      return state === 'applied' || state === 'held'
    },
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
    case 'ledger': return `the login of chat ${op.sessionId}`
  }
}
