import type Database from 'better-sqlite3'
import { EMLConfig } from './types'
import { initDatabase } from './database'
import { EngramStore } from './engrams'
import { type CommandMap, type CommandName } from './commands'
import { commandStores, takeRelayed, writeOp, type Taken } from './log/apply-op'
import { brainIdOf, hasGenesis, teamBrainOf, type RelayedEntry } from './log/log'
import { stateDump, stateHash } from './log/snapshot'
import type { OpEnvelope } from '@engramprotocol/protocol/log'
import { AgentStore } from './agents'
import { MissionStore } from './missions'
import { WorkspaceStore } from './workspaces'
import { UserStore } from './users'
import { EntityStore } from './entities'
import { TagStore } from './tags'
import { SubjectStore } from './subjects'
import { RunStore } from './runs'
import { type Actor, type Clock, type Env, type IdSource, systemClock, randomId, NO_ACTOR } from './env'

export class EML {
  public engrams!: EngramStore
  public agents!: AgentStore
  public missions!: MissionStore
  public workspaces!: WorkspaceStore
  public users!: UserStore
  public entities!: EntityStore
  public tags!: TagStore
  public subjects!: SubjectStore
  public runs!: RunStore
  private db!: Database.Database
  private ownsConnection: boolean = true
  private clock!: Clock
  private newId!: IdSource

  constructor(config: EMLConfig) {
    this.db = initDatabase(config.dbPath ?? ':memory:', config.clock ?? systemClock, config.brainId)
    this.ownsConnection = true
    this.wireStores(config.namespace, config)
  }

  /**
   * v0.9 (multi-tenant): set up an EML instance on an already open brain DB
   * connection — e.g. a brain DB held by the server-side ConnectionPool.
   *
   * Important: close() is a no-op for EML instances created this way; the pool
   * manages the lifecycle (LRU eviction, idle sweep, shutdown). Without this flag
   * every request boundary would close the shared DB and break all other
   * requests.
   */
  static fromConnection(db: Database.Database, namespace: string, opts: { clock?: Clock, newId?: IdSource } = {}): EML {
    const eml = Object.create(EML.prototype) as EML
    eml.db = db
    eml.ownsConnection = false
    eml.wireStores(namespace, opts)
    return eml
  }

  /**
   * v0.20: the env a write runs in — this brain's clock and id source, and who
   * writes (attribution; default: nobody). Every store write takes one; reads
   * use the same clock (review_due, backlog).
   */
  env(actor: Partial<Actor> = {}): Env {
    return { now: this.clock, newId: this.newId, actor: { ...NO_ACTOR, ...actor } }
  }

  /**
   * v0.20: the one write entry (decision write-command-set). Runs a command —
   * engram.create · engram.update · engram.rescope · engram.retag · task.track · learning.add_evidence ·
   * engram.confirm_review · relation.create · object.create · object.update —
   * in one transaction with one time from `env` (default: no actor). A
   * rejection is a CommandError (INVALID · NOT_FOUND · TOPIC_EXISTS · CONFLICT) and
   * writes nothing. Nothing else writes a brain; v0.21: engrams.delete and
   * agents.delete are gone (decision no-delete-command).
   *
   * v0.21: the write is an op in the brain's log (log/apply-op.ts) — env's
   * newId gives the op_id, its clock the entry's time; the ids the write
   * draws are derived from the op_id.
   */
  apply<N extends CommandName>(command: { name: N, input: CommandMap[N][0] }, env: Env = this.env()): CommandMap[N][1] {
    return writeOp(commandStores(this, this.db), command, env)
  }

  /** v0.21: this brain's id, as its genesis carries it; control.db's brains.id is a cache of it. */
  brainId(): string | null {
    return brainIdOf(this.db)
  }

  /** v0.21: true once this brain's log has its genesis; false while it waits for one from its relay (create or join). */
  hasGenesis(): boolean {
    return hasGenesis(this.db)
  }

  /** v0.21: the team brain this brain's log belongs to (its genesis names it), null for a private brain. */
  teamBrain(): string | null {
    return teamBrainOf(this.db)
  }

  /**
   * v0.21: takes one entry its relay delivered into this shared brain — the
   * replica's write path (log/apply-op.ts takeRelayed): `op` applied, or the
   * entry kept as rejected. Returns the command's result or why it was rejected.
   */
  takeRelayed(entry: RelayedEntry, op: OpEnvelope | null): Taken {
    return takeRelayed(commandStores(this, this.db), entry, op)
  }

  /** v0.21: the hash of this brain's state (log/snapshot.ts) — what a checkpoint states. */
  stateHash(): string {
    return stateHash(stateDump(this.db))
  }

  /** v0.20: the current time on this brain's clock (ISO-8601 UTC, ms). */
  now(): string {
    return this.clock()
  }

  private wireStores(namespace: string, opts: { clock?: Clock, newId?: IdSource }): void {
    this.clock = opts.clock ?? systemClock
    this.newId = opts.newId ?? randomId
    const env = this.env()
    this.missions = new MissionStore(this.db, env)
    this.workspaces = new WorkspaceStore(this.db)
    this.users = new UserStore(this.db)
    this.agents = new AgentStore(this.db)
    this.entities = new EntityStore(this.db)
    this.tags = new TagStore(this.db)
    this.subjects = new SubjectStore(this.db)
    this.runs = new RunStore(this.db)
    this.engrams = new EngramStore(
      this.db, namespace, this.missions, this.users, this.agents, this.entities,
      this.tags, this.subjects, env,
    )
  }

  close(): void {
    if (this.ownsConnection) this.db.close()
  }
}

export * from './types'
export { significanceWeight, recencyBoost } from './decay'
export { bucketByRelevance, BM25_RELEVANCE_EPS, extractWikilinkTargets } from './engrams'
export {
  extractSalientTerms, termCoverage,
  CONFLICT_TYPES, CONFLICT_COVERAGE_THRESHOLD,
  CONFLICT_CANDIDATE_LIMIT, CONFLICT_MAX, CONFLICT_MIN_SHARED_TERMS,
} from './engrams'
export {
  renderRecallMarkdown, renderBrainStateMarkdown, previewText,
  RECALL_PREVIEW_CHARS, SHOW_PREVIEW_CHARS,
} from './render'
export { validateEngramType, validateNoTemplateLeak, validateFormat, formatProblems, isLegacyFormat, RULE_CONTENT_MAX_CHARS, PROFILE_CONTENT_MAX_CHARS, RULE_TRIGGER_MAX_CHARS } from './validate'
export { MissionStore } from './missions'
export { WorkspaceStore, repoKey, repoUrlProblem } from './workspaces'
export { aliasScope, aliasObject, aliasCommandInput, legacyNamesIn } from './aliases'
export { TagStore, slugifyTag } from './tags'
export { REVIEWABLE_TYPES, reviewDueSql, reviewDueParams, hydrateReviewDue } from './review-due'
export { SubjectStore, slugifySubject, hydrateEngramSubjects } from './subjects'
export { RunStore, RUN_ORIGINS, RUN_DRIVERS, RUN_STATES, type Run, type RunState } from './runs'
export { mostUrgentWait } from './task-state'
export { UserStore } from './users'
export { AgentStore } from './agents'
export { EntityStore } from './entities'
export {
  initControlDatabase,
  CURRENT_CONTROL_SCHEMA_VERSION,
  CURRENT_BRAIN_SCHEMA_VERSION,
  OLDEST_MIGRATABLE_BRAIN_SCHEMA,
} from './control'
export {
  issueToken,
  verifyToken,
  revokeToken,
  touchTokenLastUsed,
  TOKEN_BEARER_PREFIX,
  TOKEN_PREFIX_LENGTH,
  TOKEN_SECRET_LENGTH,
  type IssuedToken,
  type VerifiedToken,
} from './tokens'
export {
  seedDefaultBrain,
  slugifyIdentityName,
  DEFAULT_BRAIN_AGENT_ID,
  DEFAULT_BRAIN_USER_ID,
  type DefaultBrainNames,
} from './default-brain'
export { initDatabase } from './database'
export { contractDocument, contractJson, contractId } from './contract/document'
export {
  provisionUser,
  provisionBrain,
  type ProvisionOptions,
  type ProvisionBrainOptions,
  type ProvisionResult,
} from './provisioning'
export {
  runForwardMigrations,
  checkBrainIds,
  type BrainIdMismatch,
  type ForwardMigrationsReport,
  type BrainMigrationOutcome,
  type RunForwardMigrationsOptions,
  type MigrationReport,
  type MigrationOutcomeKind,
} from './forward-migrations'
export { boot, BOOT_PARTS, type BootResult, type BootOptions, type BootPart } from './boot'
export {
  TYPE_FIELDS, ORIGINS, SEED_ORIGIN, BINDINGS, CHANGE_TYPES, RULE_TYPES, APPLIES, TASK_PRIORITIES, TASK_PROVIDERS, STAGES,
  validateFields, splitFields, unknownFieldsError, type FieldSpec, type FieldKind, type Binding,
} from './fields'
export { listEntries, listJournal, JOURNAL_OBJECTS, type JournalObject, type ObjectRef, ENTRY_KINDS, EVIDENCE_SOURCES, EVIDENCE_STANCES, WRITERS, HOWS, AGENT_NOTE_KINDS, COCKPIT_NOTE_KINDS, type EntryInput, type EvidenceSource, type EvidenceStance, type Writer, type How, type NoteKind } from './entries'
export { renderChange, scheduleText, CLOSED_STATUSES, OPEN_STATUSES, type Change, type ChangeCause } from './changes'
export { RelayOrderError, snapshotSchemaOf, type RelayedEntry } from './log/log'
export type { Taken } from './log/apply-op'
export { systemClock, randomId, NO_ACTOR, DEFAULT_ENV, beginWrite, addDays, type Actor, type Env, type Clock, type IdSource, type Stamp } from './env'
export { learningState, LEARNING_RIPE_SESSIONS, type LearningState, type LearningStateName } from './learning'
export { readObject, spacePeople, knownAssignees, OBJECT_KINDS, type ObjectKind, type SpaceMember, type SpaceAgent } from './objects'
export {
  CommandError, COMMAND_NAMES, isValidationMessage,
  type Command, type CommandMap, type CommandName, type CommandErrorCode,
  type EngramCreateInput, type EngramCreateResult, type LearningCreateInput, type EngramUpdateInput, type TaskTrackInput,
  type LearningAddEvidenceInput, type EngramConfirmReviewInput, type ObjectCreateInput, type ObjectUpdateInput,
} from './commands'
export { kpiLine } from './render'
export { LEARNING_CONTENT_MAX_CHARS, type EngramPatch, type LearnInput, type LearnResult } from './engrams'
export { missionBlock, missionScopeChain, inheritedRules, type MissionBlockResult, type MissionBlockOptions, type MissionBlockBudgetReport } from './mission-block'
export { recordedDismissal, DISMISSAL_VERB, DISMISSAL_EXPLANATION_PREFIX } from './write/conflicts'
export { hygieneCheck, hygieneSweep, HYGIENE_CHECKS, type ConflictSweepState, type HygieneCheck, type HygieneCheckKind, type HygieneDecider, type HygieneCheckResult, type HygieneFinding, type HygieneReport } from './hygiene'
export { ALL_RULES, BEHAVIOR_DEFAULTS, SYSTEM_RULES, type SystemRule } from './system-rules'
