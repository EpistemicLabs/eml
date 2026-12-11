import type { ProjectLead } from './domain/project-lead.js'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { COCKPIT_HOME } from './paths.js'
import { PROVIDER_IDS, type ProviderId, type SessionAgentRuntime, type SessionRef } from './domain/agent-provider.js'
import type { SessionRuntimeKind } from './domain/session-runtime.js'
import type { WorkerStatus } from './domain/session-attention.js'
import type { ToolProfile } from './domain/tool-profile.js'
import type { EndTurn, TurnContext } from './domain/turn-end.js'
import type { PendingRewind } from './domain/rewind.js'

/**
 * Host-owned session ledger (decision cockpit-session-resume-strategy).
 *
 * The host is the control-plane and knows which agent sessions it has
 * started — it does not probe a provider's undocumented transcript layout
 * to decide how to spawn. A pane pre-mints its session UUID; on spawn the
 * bridge asks the ledger whether that id was ever started here: unknown →
 * a new session, known → a resume (with the bridge's exit-1 fallback
 * covering the case of a session that never ran a turn).
 *
 * A session has two ids (ARCHITECTURE.md, "Session identity"): the cockpit's,
 * which keys this ledger, and the provider's own, learned from the session's
 * first hook. A provider that starts under the cockpit's id reports the same.
 *
 * The ledger also carries what the sidebar shows per session: the owning
 * project, a user-chosen title, the title the agent gave the session, the
 * pinned flag. Persisted as
 * ~/.eml-cockpit/sessions.json (ids + metadata only, no content), chmod
 * 600 like the rest of the cockpit home.
 */

const LEDGER_FILE = path.join(COCKPIT_HOME, 'sessions.json')

export interface LedgerEntry {
  /** The agent CLI this session runs with — fixed for its lifetime. */
  provider: ProviderId
  /** The provider's own id of the conversation; null until its first hook. */
  providerSessionId: string | null
  projectId: string | null
  createdAt: string
  lastAttached: string
  paneId: string | null
  spawnCount: number
  title: string | null
  /** The title the agent gave the session itself (session-title-cli.ts); a user-chosen title wins. */
  agentTitle: string | null
  /**
   * The session opened with the cockpit's greeting as its first prompt
   * (session-greeting.ts); null for an entry from before this was recorded.
   */
  greeted: boolean | null
  pinned: boolean
  /** Started for another session (a split, a scheduled run) — always runs in auto mode. */
  worker: boolean
  /** v0.17: a task run — the brain task this session advances (skill task-run). */
  taskId: string | null
  /** Task system: the cockpit created the task for this session (application/session-task.ts). */
  taskAuto?: true
  /** The project it leads, and the day (domain/project-lead.ts); it has no task of its own. */
  leadOf?: ProjectLead
  /** The brain space the session runs in (brain-space.ts); null = the main space (pre-spaces entries). */
  spaceId: string | null
  /**
   * The login of 0.26/0.27 whose folders kept its conversation; only the runtime migration reads and writes it
   * (it moves the chat, then clears it). Absent: in its space's runtime, as every session this version starts.
   */
  loginId?: string
  /**
   * It keeps its temp files in a folder of its own (domain/session-temp.ts), decided at its first spawn (ownTemp) for
   * its whole life. Absent: the system temp (an entry from before, or started while the switch was off). The folder is
   * never stored: it follows from the platform's root and the session id.
   */
  ownTemp?: true
  /** How the session last ran: in a terminal, or through the chat view. The conversation is the same either way. */
  runtime: SessionRuntimeKind
  /** The permission mode and model chosen in the chat view; a resume starts with them. */
  chatMode: string | null
  chatModel: string | null
  /** The reasoning effort chosen in the chat view, for a runtime that takes one; absent: its default. */
  chatEffort?: string | null
  /** An outside service may send it messages (cockpit message endpoint). */
  wakeable: boolean
  /** How it stands for someone, why, and since when; null when nobody has anything to do. */
  attention: { kind: WorkerStatus; reason: string | null; at: string } | null
  /** The last status it gave with a reason, kept after nobody has anything to do: what came of it (session-directory.ts). */
  lastStatus: { kind: WorkerStatus; reason: string; at: string } | null
  /** It is the main pane of a desk. Saved here, beside the pin, so every device lists it as a main session. */
  deskMain: boolean
  /** The session that started this one; null for one started by hand or from before this was recorded. */
  parentSessionId: string | null
  /** When someone last saw it, on any device. */
  readAt: string | null
  /** A turn ended and nobody has seen the result; null once someone has. */
  resultAt: string | null
  /** Out of the lists since then; the conversation stays and a new message brings it back. */
  archivedAt: string | null
  /** What the session may use, for its whole life; null: no limits. */
  toolProfile: ToolProfile | null
  /** A worker's turn is running: a host restart cuts it off (recover-workers.ts). `retried`: it already got its one retry. */
  turnInFlight: { retried: boolean } | null
  /** The job whose run started it (domain/job.ts): its channel tools act for that job on every resume. */
  jobId: string | null
  /** The folder the agent last worked in, as its hooks report it (a worktree, say); null before the first. */
  workdir: string | null
  /**
   * When its current run started, when that is later than the session itself: its task set autonomous continued it
   * (application/task-runner.ts). Its run is then a run of its own (domain/runs.ts runIdOf); null: the session's first run.
   */
  runStartedAt: string | null
  /**
   * What the session said in a turn (its end_turn call, or a status: call null) that the router has not written into
   * its task yet. Kept across restarts, so a turn that ended while the host went down is routed after it starts again
   * (application/unrouted-turns.ts).
   */
  unrouted?: Unrouted
  /**
   * The conversation was rewound and no message has landed since (domain/rewind.ts): its stored conversation still
   * ends after the rewind, so every start goes on from the rewind point, and what is read back is cut before the
   * message. Cleared once the agent answers the next message.
   */
  pendingRewind?: PendingRewind
  /** What the session has seen of its task's journal (application/journal-news.ts): its news goes with a prompt once. */
  journalSeen?: JournalSeen
}

/**
 * What the ledger itself remembers of a session having worked: a title the agent gave it, a task or a
 * worker's prompt, a result or status it reported, a folder its hooks named, its greeting. Its transcript is no
 * proof either way: the agent CLI deletes old ones (Claude Code after 30 days), and a session forgotten for that
 * came back as a "new" one under its old id in every pane still holding it.
 */
export function ledgerShowsWork(entry: LedgerEntry): boolean {
  return entry.agentTitle !== null || entry.taskId !== null || entry.worker || entry.greeted === true ||
    entry.resultAt !== null || entry.lastStatus !== null || entry.attention !== null || entry.workdir !== null ||
    entry.jobId !== null
}

/**
 * The entries of a task's journal a session has seen, by id, the newest of them; one at or before `floor` counts as seen
 * too (application/journal-news.ts).
 */
export interface JournalSeen {
  taskId: string
  ids: string[]
  floor?: string
}

export interface Unrouted {
  at: string
  call: EndTurn | null
  ctx: TurnContext | null
}

interface LedgerFile {
  version: 1
  sessions: Record<string, LedgerEntry>
}

const isEntry = (v: unknown): v is LedgerEntry =>
  !!v && typeof v === 'object' &&
  typeof (v as LedgerEntry).createdAt === 'string' &&
  typeof (v as LedgerEntry).lastAttached === 'string'

function load(): LedgerFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8')) as Partial<LedgerFile>
    const sessions: Record<string, LedgerEntry> = {}
    for (const [id, entry] of Object.entries(parsed.sessions ?? {})) {
      if (isEntry(entry)) {
        sessions[id] = {
          // Entries from before providers existed are Claude Code sessions.
          provider: PROVIDER_IDS.find((known) => known === entry.provider) ?? 'claude',
          providerSessionId: typeof entry.providerSessionId === 'string' && entry.providerSessionId ? entry.providerSessionId : null,
          projectId: typeof entry.projectId === 'string' ? entry.projectId : null,
          createdAt: entry.createdAt,
          lastAttached: entry.lastAttached,
          paneId: typeof entry.paneId === 'string' ? entry.paneId : null,
          spawnCount: typeof entry.spawnCount === 'number' ? entry.spawnCount : 1,
          title: typeof entry.title === 'string' && entry.title ? entry.title : null,
          agentTitle: typeof entry.agentTitle === 'string' && entry.agentTitle ? entry.agentTitle : null,
          greeted: typeof entry.greeted === 'boolean' ? entry.greeted : null,
          pinned: entry.pinned === true,
          worker: entry.worker === true,
          taskId: typeof entry.taskId === 'string' && entry.taskId ? entry.taskId : null,
          ...(entry.taskAuto === true ? { taskAuto: true as const } : {}),
          ...(entry.leadOf && typeof entry.leadOf.projectId === 'string' && typeof entry.leadOf.day === 'string' ? { leadOf: { projectId: entry.leadOf.projectId, day: entry.leadOf.day } } : {}),
          spaceId: typeof entry.spaceId === 'string' && entry.spaceId ? entry.spaceId : null,
          // Only a login's id: the migration makes the ledger's loginId a folder path.
          ...(typeof entry.loginId === 'string' && LEDGER_LOGIN.test(entry.loginId) ? { loginId: entry.loginId } : {}),
          ...(entry.ownTemp === true ? { ownTemp: true as const } : {}),
          // keepRunning (Remote Control, gone) is dropped from older entries.
          runtime: entry.runtime === 'sdk' ? 'sdk' : 'terminal',
          chatMode: typeof entry.chatMode === 'string' && entry.chatMode ? entry.chatMode : null,
          chatModel: typeof entry.chatModel === 'string' && entry.chatModel ? entry.chatModel : null,
          ...(typeof entry.chatEffort === 'string' && entry.chatEffort ? { chatEffort: entry.chatEffort } : {}),
          wakeable: entry.wakeable === true,
          attention: entry.attention && typeof entry.attention.kind === 'string'
            ? { kind: entry.attention.kind, reason: typeof entry.attention.reason === 'string' ? entry.attention.reason : null, at: typeof entry.attention.at === 'string' ? entry.attention.at : entry.lastAttached }
            : null,
          lastStatus: entry.lastStatus && typeof entry.lastStatus.kind === 'string' && typeof entry.lastStatus.reason === 'string'
            ? { kind: entry.lastStatus.kind, reason: entry.lastStatus.reason, at: typeof entry.lastStatus.at === 'string' ? entry.lastStatus.at : entry.lastAttached }
            : null,
          deskMain: entry.deskMain === true,
          parentSessionId: typeof entry.parentSessionId === 'string' && entry.parentSessionId ? entry.parentSessionId : null,
          readAt: typeof entry.readAt === 'string' ? entry.readAt : null,
          resultAt: typeof entry.resultAt === 'string' ? entry.resultAt : null,
          archivedAt: typeof entry.archivedAt === 'string' ? entry.archivedAt : null,
          toolProfile: entry.toolProfile && Array.isArray(entry.toolProfile.deniedTools) ? entry.toolProfile : null,
          turnInFlight: entry.turnInFlight ? { retried: entry.turnInFlight.retried === true } : null,
          jobId: typeof entry.jobId === 'string' && entry.jobId ? entry.jobId : null,
          workdir: typeof entry.workdir === 'string' && entry.workdir ? entry.workdir : null,
          runStartedAt: typeof entry.runStartedAt === 'string' && entry.runStartedAt ? entry.runStartedAt : null,
          ...(entry.unrouted && typeof entry.unrouted.at === 'string'
            ? { unrouted: { at: entry.unrouted.at, call: entry.unrouted.call ?? null, ctx: entry.unrouted.ctx ?? null } }
            : {}),
          ...pendingRewindOf(entry.pendingRewind),
          ...journalSeenOf(entry.journalSeen),
        }
      }
    }
    return { version: 1, sessions }
  } catch (err) {
    // A new home has no file yet; anything else is worth a line, by its code alone (the file may hold anything).
    const code = (err as NodeJS.ErrnoException).code ?? (err as Error).name
    if (code !== 'ENOENT') process.stderr.write(`[ledger] sessions.json could not be read (${code}); starting with no sessions\n`)
    return { version: 1, sessions: {} }
  }
}

/** What a session has seen of its task's journal, as far as it is that: ids that are none are left out. */
function journalSeenOf(value: unknown): { journalSeen?: JournalSeen } {
  const seen = value as { taskId?: unknown; ids?: unknown; floor?: unknown } | null | undefined
  if (typeof seen?.taskId !== 'string' || !seen.taskId || !Array.isArray(seen.ids)) return {}
  const ids = seen.ids.filter((id): id is string => typeof id === 'string' && id !== '')
  return { journalSeen: { taskId: seen.taskId, ids, ...(typeof seen.floor === 'string' && seen.floor ? { floor: seen.floor } : {}) } }
}

/** A stored pending rewind, as far as it is one. */
function pendingRewindOf(value: unknown): { pendingRewind?: PendingRewind } {
  const pending = value as { messageId?: unknown; point?: { at?: unknown; dropsTurn?: unknown } | null } | null | undefined
  const point = pending?.point
  if (typeof pending?.messageId !== 'string' || !pending.messageId || !point || (point.at !== null && typeof point.at !== 'string')) return {}
  return {
    pendingRewind: {
      messageId: pending.messageId,
      point: { at: point.at, ...(typeof point.dropsTurn === 'string' && point.dropsTurn ? { dropsTurn: point.dropsTurn } : {}) },
    },
  }
}

/** A login's id of 0.26/0.27, as the ledger kept it. */
const LEDGER_LOGIN = /^[a-z0-9][a-z0-9-]{0,62}$/

export class SessionLedger {
  private data: LedgerFile = load()
  /** Who asked for a worker that has no entry yet: its first spawn takes it. */
  private expectedParents = new Map<string, string>()
  private expectedTaskParents = new Map<string, string>()
  /** Sessions split off another one (expectOwn): recorded as the user's own even though they start with a prompt. */
  private expectedOwn = new Set<string>()
  /** Whether a new session keeps its temp files in a folder of its own (agent-temp.json); asked at its first spawn only. */
  ownTemp: () => boolean = () => false

  has(sessionId: string): boolean {
    return sessionId in this.data.sessions
  }

  get(sessionId: string): LedgerEntry | undefined {
    return this.data.sessions[sessionId]
  }

  /** What a provider needs to find this session's conversation. */
  ref(sessionId: string, projectPath: string | null, runtime: SessionAgentRuntime | null = null): SessionRef {
    const entry = this.data.sessions[sessionId]
    // Its space's runtime is all a provider needs to find the conversation; without one it reads none.
    return { sessionId, providerSessionId: entry?.providerSessionId ?? null, projectPath, greeted: entry?.greeted ?? null, runtime }
  }

  /**
   * Record a spawn (new or resumed) for `sessionId` bound to `paneId` in
   * `projectId` of `spaceId` (null = main). `provider`, `greeted`, the
   * its own temp folder (ownTemp) apply to a session's first spawn only.
   */
  recordSpawn(
    sessionId: string,
    paneId: string | null,
    projectId: string | null,
    provider: ProviderId,
    worker = false,
    taskId: string | null = null,
    spaceId: string | null = null,
    greeted = false,
  ): void {
    const now = new Date().toISOString()
    const prev = this.data.sessions[sessionId]
    this.data.sessions[sessionId] = {
      provider: prev?.provider ?? provider,
      providerSessionId: prev?.providerSessionId ?? null,
      projectId: projectId ?? prev?.projectId ?? null,
      createdAt: prev?.createdAt ?? now,
      lastAttached: now,
      paneId,
      spawnCount: (prev?.spawnCount ?? 0) + 1,
      title: prev?.title ?? null,
      agentTitle: prev?.agentTitle ?? null,
      greeted: prev ? prev.greeted : greeted,
      pinned: prev?.pinned ?? false,
      worker: (worker && !this.expectedOwn.has(sessionId)) || prev?.worker === true,
      taskId: taskId ?? prev?.taskId ?? null,
      ...(prev?.taskAuto && (taskId === null || taskId === prev.taskId) ? { taskAuto: true as const } : {}),
      ...(prev?.leadOf ? { leadOf: prev.leadOf } : {}),
      spaceId: spaceId ?? prev?.spaceId ?? null,
      ...(prev?.loginId ? { loginId: prev.loginId } : {}),
      ...((prev ? prev.ownTemp : this.ownTemp()) ? { ownTemp: true as const } : {}),
      // A new session runs in the chat; the terminal fallback records 'terminal' itself (pty-bridge.ts).
      runtime: prev?.runtime ?? 'sdk',
      chatMode: prev?.chatMode ?? null,
      chatModel: prev?.chatModel ?? null,
      ...(prev?.chatEffort ? { chatEffort: prev.chatEffort } : {}),
      wakeable: prev?.wakeable ?? false,
      attention: prev?.attention ?? null,
      lastStatus: prev?.lastStatus ?? null,
      deskMain: prev?.deskMain ?? false,
      parentSessionId: prev?.parentSessionId ?? this.expectedParents.get(sessionId) ?? null,
      readAt: prev?.readAt ?? null,
      resultAt: prev?.resultAt ?? null,
      archivedAt: prev?.archivedAt ?? null,
      toolProfile: prev?.toolProfile ?? null,
      jobId: prev?.jobId ?? null,
      turnInFlight: prev?.turnInFlight ?? null,
      workdir: prev?.workdir ?? null,
      runStartedAt: prev?.runStartedAt ?? null,
      ...(prev?.unrouted ? { unrouted: prev.unrouted } : {}),
      ...(prev?.pendingRewind ? { pendingRewind: prev.pendingRewind } : {}),
      ...(prev?.journalSeen ? { journalSeen: prev.journalSeen } : {}),
    }
    this.persist()
  }

  /** Record how the session runs now (chat-bridge.ts, pty-bridge.ts). */
  setRuntime(sessionId: string, runtime: SessionRuntimeKind): void {
    const entry = this.data.sessions[sessionId]
    if (!entry || entry.runtime === runtime) return
    entry.runtime = runtime
    this.persist()
  }

  /** Record how the session stands for someone, or that nobody has anything to do. */
  setAttention(sessionId: string, attention: { kind: WorkerStatus; reason: string | null } | null): void {
    const entry = this.data.sessions[sessionId]
    if (!entry || (entry.attention === null && attention === null)) return
    entry.attention = attention && { ...attention, at: new Date().toISOString() }
    // Nobody has anything to do any more (answered, cleared): what it said is over, routed or not.
    if (!attention) delete entry.unrouted
    // It asks for someone again: back in the lists, even if it had been archived (done does not).
    if (attention && attention.kind !== 'done') entry.archivedAt = null
    if (attention?.reason) entry.lastStatus = { kind: attention.kind, reason: attention.reason, at: entry.attention!.at }
    this.persist()
  }

  /** A session the user split off another one: their own, not a worker, though it starts with a prompt. */
  expectOwn(sessionId: string): void {
    this.expectedOwn.add(sessionId)
  }

  expectsOwn(sessionId: string): boolean {
    return this.expectedOwn.has(sessionId)
  }

  /** A worker was asked for by this session; recorded when it starts, however it starts. */
  expectParent(sessionId: string, parentSessionId: string): void {
    this.expectedParents.set(sessionId, parentSessionId)
  }

  /** Task system: the worker's task is to be a step of this task (spawn --step); read when its task is created. */
  expectTaskParent(sessionId: string, taskId: string): void {
    this.expectedTaskParents.set(sessionId, taskId)
  }

  expectedTaskParent(sessionId: string): string | null {
    return this.expectedTaskParents.get(sessionId) ?? null
  }

  /** The session's lead record, from before leads stopped being started (domain/project-lead.ts). */
  claimLead(sessionId: string): ProjectLead | null {
    return this.data.sessions[sessionId]?.leadOf ?? null
  }

  markRead(sessionId: string): void {
    const entry = this.data.sessions[sessionId]
    if (!entry) return
    entry.readAt = new Date().toISOString()
    entry.resultAt = null
    this.persist()
  }

  /**
   * Undo of a mark read: the read state it had before, as markRead's caller saw it. Only while
   * nothing happened since: a turn that ended or reported after the read is newer than the
   * snapshot and stays. Answers whether it put the state back.
   */
  restoreRead(sessionId: string, before: { readAt: string | null; resultAt: string | null }): boolean {
    const entry = this.data.sessions[sessionId]
    if (!entry) return false
    const newer = entry.resultAt !== null || Boolean(entry.attention && (!entry.readAt || entry.attention.at > entry.readAt))
    if (newer) return false
    entry.readAt = before.readAt
    entry.resultAt = before.resultAt
    this.persist()
    return true
  }

  /** A turn ended, or a new one started and whatever it left no longer waits. */
  setResult(sessionId: string, waiting: boolean): void {
    const entry = this.data.sessions[sessionId]
    if (!entry || (entry.resultAt === null && !waiting)) return
    entry.resultAt = waiting ? new Date().toISOString() : null
    this.persist()
  }

  /** Out of the lists: nothing is left to do for it and it no longer holds a pin. */
  archive(sessionId: string): void {
    const entry = this.data.sessions[sessionId]
    if (!entry) return
    entry.archivedAt = new Date().toISOString()
    entry.attention = null
    delete entry.unrouted
    entry.resultAt = null
    entry.pinned = false
    entry.deskMain = false
    this.persist()
  }

  setDeskMain(sessionId: string, deskMain: boolean): void {
    const entry = this.data.sessions[sessionId]
    if (!entry || entry.deskMain === deskMain) return
    entry.deskMain = deskMain
    this.persist()
  }

  unarchive(sessionId: string): void {
    const entry = this.data.sessions[sessionId]
    if (!entry || entry.archivedAt === null) return
    entry.archivedAt = null
    this.persist()
  }

  /** Set when the session starts; it holds on every resume, in either view. */
  setToolProfile(sessionId: string, toolProfile: ToolProfile): void {
    const entry = this.data.sessions[sessionId]
    if (!entry) return
    entry.toolProfile = toolProfile
    this.persist()
  }

  /** The user lifted the session's limits: from its next start it may use all its space has. */
  clearToolProfile(sessionId: string): void {
    const entry = this.data.sessions[sessionId]
    if (!entry?.toolProfile) return
    entry.toolProfile = null
    this.persist()
  }

  /** Set when a job's run starts the session; it holds on every resume. */
  /** Task system: the brain task the session works on; `auto` when the cockpit created it (application/session-task.ts). */
  setTask(sessionId: string, taskId: string | null, auto = false): void {
    const entry = this.data.sessions[sessionId]
    if (!entry) return
    entry.taskId = taskId
    if (auto) entry.taskAuto = true
    else delete entry.taskAuto
    this.persist()
  }

  /** A new run of the session starts now (its task set autonomous continued it). */
  startRun(sessionId: string, at: string): void {
    const entry = this.data.sessions[sessionId]
    if (!entry) return
    entry.runStartedAt = at
    this.persist()
  }

  setJobId(sessionId: string, jobId: string): void {
    const entry = this.data.sessions[sessionId]
    if (!entry || entry.jobId === jobId) return
    entry.jobId = jobId
    this.persist()
  }

  /** A worker's turn started (keeps a retry already used) or ended. */
  setTurnInFlight(sessionId: string, inFlight: boolean): void {
    const entry = this.data.sessions[sessionId]
    if (!entry?.worker || (!!entry.turnInFlight === inFlight)) return
    entry.turnInFlight = inFlight ? { retried: false } : null
    this.persist()
  }

  markTurnRetried(sessionId: string): void {
    const entry = this.data.sessions[sessionId]
    if (!entry?.turnInFlight) return
    entry.turnInFlight.retried = true
    this.persist()
  }

  /** The session said something in its turn (a call, or a status: call null) that its task does not have yet. */
  setUnrouted(sessionId: string, said: { call: EndTurn | null; ctx: TurnContext | null }): void {
    const entry = this.data.sessions[sessionId]
    if (!entry) return
    entry.unrouted = { at: new Date().toISOString(), ...said }
    this.persist()
  }

  /** The router wrote what the session said at `at` (or it was dropped): nothing left to route, unless it said more since. */
  clearUnrouted(sessionId: string, at: string): void {
    const entry = this.data.sessions[sessionId]
    if (!entry?.unrouted || entry.unrouted.at > at) return
    delete entry.unrouted
    this.persist()
  }

  /** What the session has seen of its task's journal now (application/journal-news.ts). */
  setJournalSeen(sessionId: string, seen: JournalSeen): void {
    const entry = this.data.sessions[sessionId]
    if (!entry) return
    entry.journalSeen = seen
    this.persist()
  }

  /** The conversation was rewound (pending until the next message lands), or that is over: null. */
  setPendingRewind(sessionId: string, pending: PendingRewind | null): void {
    const entry = this.data.sessions[sessionId]
    if (!entry || (!pending && !entry.pendingRewind)) return
    if (pending) entry.pendingRewind = pending
    else delete entry.pendingRewind
    this.persist()
  }

  /** Where the agent works now: the cwd of its latest hook. */
  setWorkdir(sessionId: string, workdir: string): void {
    const entry = this.data.sessions[sessionId]
    if (!entry || entry.workdir === workdir) return
    entry.workdir = workdir
    this.persist()
  }

  /**
   * The login whose folders kept the session's conversation (null: its agent's own runtime), set by the runtime
   * migration for 0.26/0.27, which read it.
   */
  setLoginId(sessionId: string, loginId: string | null): void {
    const entry = this.data.sessions[sessionId]
    if (!entry || (entry.loginId ?? null) === loginId) return
    if (loginId) entry.loginId = loginId
    else delete entry.loginId
    this.persist()
  }

  /** Let an outside service send this session messages. */
  setWakeable(sessionId: string): void {
    const entry = this.data.sessions[sessionId]
    if (!entry || entry.wakeable) return
    entry.wakeable = true
    this.persist()
  }

  /** Remember what the chat view runs with. */
  setChatSettings(sessionId: string, patch: { mode?: string; model?: string; effort?: string }): void {
    const entry = this.data.sessions[sessionId]
    if (!entry) return
    const chatMode = patch.mode ?? entry.chatMode
    const chatModel = patch.model ?? entry.chatModel
    const chatEffort = patch.effort ?? entry.chatEffort ?? null
    if (entry.chatMode === chatMode && entry.chatModel === chatModel && (entry.chatEffort ?? null) === chatEffort) return
    entry.chatMode = chatMode
    entry.chatModel = chatModel
    if (chatEffort) entry.chatEffort = chatEffort
    this.persist()
  }

  /** Remember the provider's own id for a session (from its hooks). Returns true when it changed. */
  bindProviderSession(sessionId: string, providerSessionId: string): boolean {
    const entry = this.data.sessions[sessionId]
    if (!entry || entry.providerSessionId === providerSessionId) return false
    entry.providerSessionId = providerSessionId
    this.persist()
    return true
  }

  /** Bump lastAttached on a client reattach (no new process). */
  touch(sessionId: string, paneId: string | null): void {
    const entry = this.data.sessions[sessionId]
    if (!entry) return
    entry.lastAttached = new Date().toISOString()
    if (paneId) entry.paneId = paneId
    this.persist()
  }

  update(sessionId: string, patch: { title?: string | null; pinned?: boolean }): LedgerEntry | undefined {
    const entry = this.data.sessions[sessionId]
    if (!entry) return undefined
    if (patch.title !== undefined) {
      const trimmed = (patch.title ?? '').trim()
      entry.title = trimmed || null
    }
    if (patch.pinned !== undefined) entry.pinned = patch.pinned
    this.persist()
    return entry
  }

  /** The agent names its session (session-title-cli.ts); an empty title clears it. */
  setAgentTitle(sessionId: string, title: string): LedgerEntry | undefined {
    const entry = this.data.sessions[sessionId]
    if (!entry) return undefined
    entry.agentTitle = title.trim() || null
    this.persist()
    return entry
  }

  /** What else is kept for a session goes with it. */
  onRemoved?: (sessionId: string) => void

  remove(sessionId: string): boolean {
    if (!this.data.sessions[sessionId]) return false
    delete this.data.sessions[sessionId]
    this.persist()
    this.onRemoved?.(sessionId)
    return true
  }

  /**
   * Sessions, optionally of one project and/or one space. `spaceId` null
   * means the main space, whose pre-spaces entries carry no space.
   */
  list(projectId?: string, spaceId?: string | null): Array<{ sessionId: string } & LedgerEntry> {
    return Object.entries(this.data.sessions)
      .filter(([, e]) => projectId === undefined || e.projectId === projectId)
      .filter(([, e]) => spaceId === undefined || (e.spaceId ?? null) === spaceId)
      .map(([sessionId, e]) => ({ sessionId, ...e }))
  }

  /** Move a space's sessions from one project to another (a folder linked to a brain project): same folder, so they resume as before. */
  reassignProject(from: string, to: string, spaceId: string | null): number {
    let moved = 0
    for (const entry of Object.values(this.data.sessions)) {
      if (entry.projectId !== from || (entry.spaceId ?? null) !== spaceId) continue
      entry.projectId = to
      moved++
    }
    if (moved > 0) this.persist()
    return moved
  }

  private persist(): void {
    try {
      fs.mkdirSync(COCKPIT_HOME, { recursive: true, mode: 0o700 })
      const tmp = `${LEDGER_FILE}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
      fs.renameSync(tmp, LEDGER_FILE)
      fs.chmodSync(LEDGER_FILE, 0o600)
    } catch (err) {
      process.stderr.write(`[ledger] persist failed: ${(err as Error).message}\n`)
    }
  }
}
