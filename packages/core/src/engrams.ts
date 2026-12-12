import Database from 'better-sqlite3'
import {
  Engram, EngramQuery, EngramWithRelations,
  Relation, RelationWithTarget, ScopedBrainState,
  EngramType, EngramStatus, BoundItem, TASK_LINK_RELATION,
} from './types'
import { significanceWeight, recencyBoost } from './decay'
import { TYPE_FIELDS } from './fields'
import { CALL_KEYS } from './contract/calls'
import { listEntries, listJournal, type Entry, type EntryKind, type ObjectRef } from './entries'
import { learningState, type LearningState } from './learning'
import { MissionStore } from './missions'
import { UserStore } from './users'
import { AgentStore } from './agents'
import { EntityStore } from './entities'
import { TagStore, slugifyTag, hydrateEngramTags } from './tags'
import { type Env, DEFAULT_ENV } from './env'
import { reviewDueSql, reviewDueParams, hydrateReviewDue } from './review-due'
import { SubjectStore, slugifySubject, hydrateEngramSubjects } from './subjects'
import { OPEN_TASKS_IN_SCOPE_SQL, OPEN_TASKS_COUNT_SQL, BACKLOG_COUNT_SQL, inactivityCutoff } from './open-tasks'

// v0.9 Cluster 1: namespace concept removed entirely (Phase 1.3 code, Phase 1.4 DB).

/** v0.19.1: the change entry on a bound item that closed with its task (followed by the task id). */
export { CLOSED_WITH_TASK } from './changes'

/**
 * v0.14 Cluster C: parse `[[target]]` wikilinks out of engram content into a
 * clean, de-duplicated, order-preserving list of targets. Tolerant: an Obsidian
 * `[[target|display]]` keeps only the target; whitespace is trimmed; empty and
 * newline-spanning matches are dropped. Pure + exported so the parse is unit-
 * testable independent of resolution. `target` is later resolved to an engram id
 * (title-slug or id-prefix) by the write path — see materializeWikilinks.
 */
export function extractWikilinkTargets(content: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const re = /\[\[([^\][\n]+?)\]\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(content)) !== null) {
    const target = m[1].split('|')[0].trim()
    if (!target || seen.has(target)) continue
    seen.add(target)
    out.push(target)
  }
  return out
}

/**
 * v0.10.5: relative bm25 gap (measured against a bucket's best row) that still
 * counts as "comparably relevant" for the recall tiebreak. Tunable; see decision
 * read-layer-and-boot-architecture.
 */
export const BM25_RELEVANCE_EPS = 0.15

/**
 * v0.10.5 bucket-tiebreak. `ranked` is bm25-ordered (best match first). Rows
 * within `eps` relative gap of a bucket's best row form one "comparable
 * relevance" bucket; within a bucket, `scoreFn` (significance × recency) decides.
 * Buckets stay in bm25 order. Counteracts bm25 length-normalisation burying long,
 * important engrams under short term-dense ones, without a hand-tuned blend.
 * Pure + exported so the EPS gate is unit-testable independent of FTS internals.
 */
export function bucketByRelevance<E>(
  ranked: { engram: E; rank: number }[],
  scoreFn: (e: E) => number,
  eps: number,
): E[] {
  const buckets: { engram: E; rank: number }[][] = []
  for (const item of ranked) {
    const cur = buckets[buckets.length - 1]
    const anchor = cur ? cur[0].rank : null
    const gap = anchor !== null ? Math.abs(item.rank - anchor) / Math.abs(anchor) : Infinity
    if (gap < eps) cur.push(item)
    else buckets.push([item])
  }
  return buckets.flatMap(bucket =>
    [...bucket].sort((a, b) => scoreFn(b.engram) - scoreFn(a.engram)).map(x => x.engram),
  )
}

// ============================================================
// v0.10.9: write-time conflict guardrail (`potential_conflicts`)
// ----
// On a knowledge-bearing write we surface the active same-scope engrams the write
// may duplicate/contradict, and let the writing agent (already an LLM) resolve them.
// The server does the cheap deterministic half: FTS-retrieve scoped active candidates,
// then gate on TERM-COVERAGE (not BM25 magnitude — BM25 only ranks). Coverage is the
// fraction of the new write's salient terms present in the candidate: inherently 0–1,
// so the threshold is corpus-independent and stable as a brain grows. See
// docs/specs/v0.10.9-PROPOSAL.md + decision v0.10.9-conflict-guardrail-scope.
// ============================================================

/**
 * Written types that get a conflict scan. A log is the session's own narrative;
 * an event is only compared with events (v0.19: the same change_type, close in
 * time — the duplicate protection of eml_event). Learnings have their own
 * topic check (engram.create with type learning), not this scan.
 */
export const CONFLICT_TYPES: ReadonlySet<EngramType> = new Set<EngramType>([
  'decision', 'status', 'rule', 'reference', 'note', 'task', 'event', 'profile',
])
/** v0.19: two events of the same change_type this close together may be one. */
export const EVENT_DUPLICATE_WINDOW_MS = 36 * 3600_000
/** Coverage gate, calibrated ≈0.5 (live-brain eval-set 2026-06-05; revisit task 1ce18eb9). */
export const CONFLICT_COVERAGE_THRESHOLD = 0.5
/** Over-fetch generously, THEN filter, THEN cap — never SQL limit:N then post-filter (the C0 bug class). */
export const CONFLICT_CANDIDATE_LIMIT = 25
/**
 * v0.19: a candidate also shares at least this many salient terms with the
 * write. Coverage alone is a share: a write of three or four words reached
 * 50–75 % against any long note that happened to use two of them.
 */
export const CONFLICT_MIN_SHARED_TERMS = 3
/** Backstop cap on survivors. The real precision lever is the coverage gate. */
export const CONFLICT_MAX = 3

// Stopwords len≥4 (shorter ones are dropped by the len≥4 cut anyway). Keeps content
// salient-term extraction honest without favouring filler that overlaps everywhere.
const CONFLICT_STOPWORDS: ReadonlySet<string> = new Set([
  'this', 'that', 'these', 'those', 'with', 'from', 'have', 'has', 'had', 'been',
  'were', 'they', 'them', 'their', 'there', 'what', 'when', 'which', 'while', 'would',
  'could', 'should', 'about', 'into', 'than', 'then', 'also', 'such', 'only', 'some',
  'more', 'most', 'other', 'over', 'after', 'before', 'because', 'will', 'shall',
  'does', 'done', 'each', 'both', 'here', 'very', 'just', 'like', 'much', 'many',
])

function conflictTokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? []
}

/**
 * v1 salient-term extraction (pure, exported for unit-testing the coverage gate
 * independent of FTS internals). Title tokens (the recall anchor, kebab-split,
 * unfiltered) + content terms that are stopword-stripped and len≥4. Deduped.
 * The acceptance gate confirmed this naive cut is sufficient at threshold 0.5.
 */
export function extractSalientTerms(title: string | null, content: string): string[] {
  const terms = new Set<string>()
  for (const t of conflictTokenize(title ?? '')) terms.add(t)
  for (const t of conflictTokenize(content)) {
    if (t.length >= 4 && !CONFLICT_STOPWORDS.has(t)) terms.add(t)
  }
  return [...terms]
}

/**
 * Term-coverage (pure, exported): fraction of the new write's salient terms that
 * appear anywhere in the candidate's text. 0–1, corpus-independent. Empty salient
 * set → 0 (cannot judge overlap → never fires).
 */
export function termCoverage(salient: string[], candidateText: string): number {
  if (salient.length === 0) return 0
  const candTokens = new Set(conflictTokenize(candidateText))
  let hit = 0
  for (const t of salient) if (candTokens.has(t)) hit++
  return hit / salient.length
}

// --- v0.19 write inputs -------------------------------------------------------------


/** eml_update's patch: the universal fields; the type's fields go in properties. */
export interface EngramPatch {
  content?: string
  title?: string | null
  scope?: string
  status?: EngramStatus
  properties?: Record<string, unknown>
  tags?: string[]
  subjects?: string[]
  supersedes?: string[]
  review_note?: string
  /** The software's own state, replaced as a whole; only on an engram with an origin. */
  app?: Record<string, string>
}
export const UPDATE_PATCH_KEYS: ReadonlySet<string> = new Set(Object.keys(CALL_KEYS['engram.update'].patch))

/** eml_track_task: everything that happens to an existing task. */
export interface TrackTaskInput {
  text?: string
  status?: EngramStatus
  outcome?: string
  keep?: string[]
  stage?: string | null
  content?: string
  title?: string
  intent?: string | null
  context?: string | null
  priority?: string | null
  assignee_ids?: string[] | null
  due_date?: string | null
  blockers?: string[] | null
  parent_id?: string | null
  scope?: string
  /** Tasks this one replaces after the fact (task → task; their bound items move here). */
  supersedes?: string[]
  tags?: string[]
  subjects?: string[]
  /** v0.22 task system: steps that must be done first; null clears. */
  depends_on?: string[] | null
  /** v0.22 task system: where an autonomous agent stops for its owner — before · after · none; null clears (not while autonomous). */
  checkpoint?: string | null
  /** v0.22 task system: who acts next, set by the cockpit's router; null clears. */
  waiting_on?: Record<string, string> | null
  /** v0.22 task system: what has to be true for the task to be done; null clears. */
  goal?: string | null
  /** v0.27: the agent that works on the task, one of its owner's agents; it cannot be cleared. */
  agent?: string | null
  /** v0.27: autonomous · with_you (task-state.ts settleTaskMode). */
  mode?: string | null
  /** v0.27: the start request (the runner's trigger); only on an autonomous task, null clears. */
  requested_at?: string | null
  /** v0.27: true = a new start request now (requested_at = the write's time); needs an autonomous task without a schedule. */
  start?: boolean
  display_title?: string | null
  /** v0.25: the task's schedule ({ crons?, at?, why?, by?, by_session?, time_zone?, paused?, ends_at? }, see task-state.ts); null ends it. */
  schedule?: Record<string, unknown> | null
  /** v0.26: the agent CLI the task's runs use (claude · codex · qwen); null clears (the cockpit's default). */
  provider?: string | null
  /** v0.23: everyone the task waits on ({ id, who, kind?, why?, since?, session_id?, snoozed_until?, due? }); waiting_on follows the most urgent; null or [] clears both. */
  waits?: Array<Record<string, string>> | null
  /** v0.29: the kind of the note `text` writes (entries.ts AGENT_NOTE_KINDS for an agent, COCKPIT_NOTE_KINDS for the cockpit). */
  kind?: string
  /** v0.29: how an agent knows what `text` says (observed · inferred · told · decided); required on an agent's note. */
  how?: string
  /** v0.29: the note's parts (a handoff's result, checked, claimed …; a cockpit line's facts). */
  data?: Record<string, unknown>
}
/** What a track takes besides the task's id and base_rev. */
export const TRACK_TASK_KEYS: ReadonlySet<string> = new Set(Object.keys(CALL_KEYS['task.track']).filter(k => k !== 'id' && k !== 'base_rev'))

/** eml_learning: a new lesson, or an incident added to one (id). */
export interface LearnInput {
  id?: string
  content?: string
  scope?: string
  title?: string
  source: string
  happened: string
  quote?: string
  stance?: string
  new_topic?: boolean
  rule_id?: string
  tags?: string[]
  subjects?: string[]
}
/** The flat keys of eml_learning, as its unknown-field answer lists them; what each call takes is in contract/calls.ts. */
export const LEARN_KEYS: ReadonlySet<string> = new Set([
  'id', 'content', 'scope', 'title', 'source', 'happened', 'quote', 'stance', 'new_topic',
  'rule_id', 'tags', 'subjects',
])

export type LearnResult =
  | { written: true, engram: Engram, learning: LearningState }
  | { written: false, matches: Array<{ id: string, scope: string, title: string | null, content: string, coverage: number }> }

/** A learning says what to do, like a rule. */
export const LEARNING_CONTENT_MAX_CHARS = 200

/** The keys a create of this type takes (for the unknown-field error). */
export function createInputKeys(type: EngramType): string[] {
  const keys = ['content', 'scope']
  if (type !== 'status') keys.push('title')
  keys.push('tags', 'subjects')
  if (type === 'task') keys.push('status', 'parent_id')
  if (TASK_LINK_RELATION[type]) keys.push('task_id')
  if (type !== 'status' && type !== 'event') keys.push('supersedes')
  if (type === 'rule') keys.push('from_learning')
  return keys.concat(Object.keys(TYPE_FIELDS[type]).filter(k => !(type === 'task' && k === 'outcome')))
}


/**
 * v0.21: where a project went when a move archived it (log/move-engrams.ts writes
 * moved_to, moved_at and, when the caller named the target space, moved_to_name).
 */
export function movedFrom(metadata: Record<string, unknown> | null): ScopedBrainState['moved'] {
  if (!metadata || typeof metadata.moved_to !== 'string' || typeof metadata.moved_at !== 'string') return null
  return { to: metadata.moved_to, at: metadata.moved_at, name: typeof metadata.moved_to_name === 'string' ? metadata.moved_to_name : null }
}

export class EngramStore {
  constructor(
    protected db: Database.Database,
    // v0.9.1 Cluster 1: namespace stays in the constructor as a display aid
    // (e.g. brain.name for logs). No longer used for filtering.
    protected namespace: string,
    protected missionStore?: MissionStore,
    protected userStore?: UserStore,
    protected agentStore?: AgentStore,
    protected entityStore?: EntityStore,
    // v0.12: tag registry — used to validate that engram tags are registered.
    protected tagStore?: TagStore,
    // v0.14: subject registry — used to validate that engram subjects are registered.
    protected subjectStore?: SubjectStore,
    // v0.20: clock, ids and default actor (env.ts). Reads use its clock for
    // review_due; a write takes a Stamp (its one time, ids, actor) from apply().
    protected env: Env = DEFAULT_ENV,
  ) {}

  /** status_tracks of the scope's object (mission, entity); agent / user / global have none. */
  statusTracksOf(scope: string): { hasObject: boolean, value: string | null } {
    const m = /^(mission|entity)\.(.+)$/.exec(scope)
    if (!m) return { hasObject: false, value: null }
    const table = m[1] === 'mission' ? 'missions' : 'entities'
    const row = this.db.prepare(`SELECT status_tracks FROM ${table} WHERE id = ?`).get(m[2]) as { status_tracks: string | null } | undefined
    return { hasObject: !!row, value: row?.status_tracks ?? null }
  }

  /** An engram's entries, oldest first (all kinds, or the ones asked for). */
  entries(id: string, kinds?: readonly EntryKind[]): Entry[] {
    return listEntries(this.db, id, kinds)
  }

  /**
   * The decisions and notes bound to a task (binding task), by the edge their
   * task_id drew. `statuses` defaults to the open ones (active, and a proposed
   * decision, v0.29) — the ones that close with it.
   */
  boundItems(taskId: string, statuses: readonly EngramStatus[] = ['active', 'proposed']): BoundItem[] {
    return this.db.prepare(`
      SELECT e.id, e.type, e.title, e.status FROM relations r
      JOIN engrams e ON e.id = r.source_id
      WHERE r.target_id = ? AND r.relation IN ('derived_from', 'refines')
        AND e.type IN ('decision', 'note')
        AND json_extract(e.properties, '$.binding') = 'task'
        AND e.status IN (${statuses.map(() => '?').join(', ')})
      ORDER BY e.created_at ASC, e.ord ASC
    `).all(taskId, ...statuses) as BoundItem[]
  }

  /**
   * v0.9.1 Cluster 1: namespaces filter is gone. The depth option is kept for
   * relations loading (irrelevant for the UI today but API-stable).
   */
  get(id: string, _options?: { depth?: number }): EngramWithRelations | null {
    const row = this.db.prepare(
      `SELECT * FROM engrams WHERE id = ?`
    ).get(id) as any
    if (!row) return null

    const engram = this.rowToEngram(row)
    this.hydrateFacets([engram])

    // v0.15: a task carries its journal, so a fresh session can take it over cold.
    // v0.19: every engram its entries (evidence, reviews); a task its bound items,
    // a learning its ripeness.
    const entries = this.entries(id)
    return {
      ...engram,
      relations: this.relationsOf(id),
      ...(entries.length > 0 ? { entries } : {}),
      ...(engram.type === 'task' ? { bound: this.boundItems(id) } : {}),
      ...(engram.type === 'learning' ? { learning: learningState(entries) } : {}),
    }
  }

  /**
   * Every relation with `id` at either end, with the bodies of the ends this
   * brain holds. v0.9.1 Cluster 1: no namespace filter. v0.21: the engram
   * itself need not be in this brain — a cross-brain reference (source_brain /
   * target_brain) names an engram of another brain, and that brain's host
   * asks here for the links that point at it.
   */
  relationsOf(id: string): RelationWithTarget[] {
    const rels = this.db.prepare(`
      SELECT r.*,
        c1.content as src_engram_content, c1.type as src_engram_type,
        c2.content as tgt_engram_content, c2.type as tgt_engram_type
      FROM relations r
      LEFT JOIN engrams c1 ON r.source_id = c1.id
      LEFT JOIN engrams c2 ON r.target_id = c2.id
      WHERE (r.source_id = ? OR r.target_id = ?)
      ORDER BY r.ord
    `).all(id, id) as any[]
    return rels.map(r => this.rowToRelationWithTarget(r))
  }

  /**
   * All relations with at least one endpoint in `scope` — the edge set for a
   * scope-level relations graph. Includes cross-scope edges (one endpoint
   * outside the scope) so the caller can surface them as boundary/external
   * links. Plain Relation[] (no joined engram bodies) — nodes come separately.
   */
  relationsInScope(scope: string): Relation[] {
    const rows = this.db.prepare(`
      SELECT r.* FROM relations r
      WHERE r.source_id IN (SELECT id FROM engrams WHERE scope = ?)
         OR r.target_id IN (SELECT id FROM engrams WHERE scope = ?)
      ORDER BY r.ord
    `).all(scope, scope) as any[]
    return rows.map(r => this.rowToRelation(r))
  }

  /**
   * conflict-detection: for every engram in scope, the task it is bound to —
   * the derived_from/refines edge to a task of ANY status and ANY scope,
   * mirroring boundTaskOf (write/task-binding.ts), which resolves the task
   * without a status filter. One query; the conflict sweep uses it for its
   * same-task thread test.
   */
  /**
   * v0.29: the active standing decisions taken in a task (a task edge) and written before
   * the brain reached `schema`, without a review entry since then — the ones the
   * reach question has not been asked of (hygiene check decision-binding-reach).
   * Nothing before the migration row: a brain created at `schema` has none.
   */
  standingTaskDecisionsUnreviewedSince(schema: number): Array<{ id: string, scope: string, title: string | null, type: string, task: string }> {
    const migrated = this.db.prepare('SELECT applied_at FROM _eml_migrations WHERE version = ?').get(schema) as { applied_at: string } | undefined
    if (!migrated) return []
    return this.db.prepare(`
      SELECT e.id, e.scope, e.title, e.type, MIN(t.id) AS task FROM engrams e
      JOIN relations r ON r.source_id = e.id AND r.relation = 'derived_from'
      JOIN engrams t ON t.id = r.target_id AND t.type = 'task'
      WHERE e.type = 'decision' AND e.status = 'active'
        AND coalesce(json_extract(e.properties, '$.binding'), 'standing') = 'standing'
        AND e.created_at < ?
        AND NOT EXISTS (SELECT 1 FROM entries x WHERE x.object_kind = 'engram' AND x.object_id = e.id AND x.kind = 'review' AND x.at >= ?)
      GROUP BY e.id
      ORDER BY e.created_at ASC, e.ord ASC
    `).all(migrated.applied_at, migrated.applied_at) as Array<{ id: string, scope: string, title: string | null, type: string, task: string }>
  }

  taskBindings(scope: string): Array<{ id: string, task: string }> {
    return this.db.prepare(`
      SELECT e.id, t.id AS task FROM relations r
      JOIN engrams e ON e.id = r.source_id AND e.scope = ?
      JOIN engrams t ON t.id = r.target_id AND t.type = 'task'
      WHERE r.relation IN ('derived_from', 'refines')
    `).all(scope) as Array<{ id: string, task: string }>
  }

  /**
   * v0.12/v0.14: batch-load registered facet ids (tags + subjects) onto a set of
   * engrams IN PLACE — ONE query per facet for the whole array, not one per engram
   * (rowToEngram stays pure). Called at every read boundary (query/get/getRaw/
   * queryEngramsRaw) so all read paths expose them without an N+1.
   * Chunked to stay under SQLite's variable limit. v0.20: review_due, computed
   * at `now` (the read's clock), rides along.
   */
  protected hydrateFacets(engrams: Engram[], now: string = this.env.now()): void {
    hydrateEngramTags(this.db, engrams)
    hydrateEngramSubjects(this.db, engrams)
    hydrateReviewDue(this.db, engrams, now)
  }

  /**
   * v0.12: all engram↔tag memberships whose engram is in `scope` — the backbone
   * edge set for the cockpit graph's tag-hubs. One query (no N+1); nodes (engrams)
   * and the tag registry come separately.
   */
  engramTagsInScope(scope: string): Array<{ engram_id: string, tag_id: string }> {
    return this.db.prepare(`
      SELECT et.engram_id, et.tag_id
      FROM engram_tags et
      WHERE et.engram_id IN (SELECT id FROM engrams WHERE scope = ?)
    `).all(scope) as Array<{ engram_id: string, tag_id: string }>
  }

  query(q: EngramQuery): Engram[] {
    const conditions: string[] = []
    const params: any[] = []
    const now = q.now ?? this.env.now()

    // v0.9.1 Cluster 1: namespaces filter removed entirely — 1 user = 1 brain.

    if (q.scope) {
      conditions.push('c.scope = ?')
      params.push(q.scope)
    }
    if (q.scopes && q.scopes.length > 0) {
      conditions.push(`c.scope IN (${q.scopes.map(() => '?').join(', ')})`)
      params.push(...q.scopes)
    }
    if (q.title) {
      conditions.push('c.title = ?')
      params.push(q.title)
    }
    if (q.type) {
      conditions.push('c.type = ?')
      params.push(q.type)
    }
    // v0.10.5: status-set takes precedence over single status. recall passes
    // {active, planned} so live knowledge AND open work surface; list still
    // uses single `status` for precise filtering (incl. historical states).
    if (q.statuses && q.statuses.length > 0) {
      conditions.push(`c.status IN (${q.statuses.map(() => '?').join(', ')})`)
      params.push(...q.statuses)
    } else if (q.status) {
      conditions.push('c.status = ?')
      params.push(q.status)
    }
    if (q.before) {
      conditions.push('c.created_at < ?')
      params.push(q.before)
    }
    if (q.after) {
      conditions.push('c.created_at > ?')
      params.push(q.after)
    }
    // v0.10.5: FTS search. Tokens are phrase-quoted; joined by OR for fuzzy
    // recall, by space (implicit AND) for precise list-filtering. Default AND
    // preserves pre-v0.10.5 behaviour. A whitespace-only search yields zero
    // tokens → no text constraint (avoids MATCH '' which FTS5 rejects).
    const tokens = q.search
      ? q.search.split(/\s+/).filter(Boolean).map(t => `"${t.replace(/"/g, '""')}"`)
      : []
    const matchExpr = tokens.length > 0
      ? tokens.join(q.search_mode === 'or' ? ' OR ' : ' ')
      : null

    // v0.10.5: bm25 relevance ranking on the recall path (order_by='score' WITH
    // a search term). JOINs the FTS table to expose the bm25 rank so the LIMIT
    // keeps the most RELEVANT rows, not the newest. Every other path (list, and
    // the no-search score path) keeps the IN-subquery + its ordering unchanged.
    const bm25Path = q.order_by === 'score' && matchExpr !== null

    if (matchExpr !== null && !bm25Path) {
      conditions.push('c.id IN (SELECT id FROM engrams_fts WHERE engrams_fts MATCH ?)')
      params.push(matchExpr)
    }
    // v0.10.9 (audit C0): property-filters in SQL via json_extract, so LIMIT applies
    // AFTER filtering. Was a CLI post-LIMIT filter → matches past the limit silently dropped.
    if (q.due_before) {
      conditions.push("json_extract(c.properties, '$.due_date') < ?")
      params.push(q.due_before)
    }
    if (q.assignee) {
      conditions.push("EXISTS (SELECT 1 FROM json_each(c.properties, '$.assignee_ids') WHERE value = ?)")
      params.push(q.assignee)
    }
    if (q.priority) {
      conditions.push("json_extract(c.properties, '$.priority') = ?")
      params.push(q.priority)
    }
    if (q.waiting_on) {
      conditions.push("json_extract(c.properties, '$.waiting_on.who') = ?")
      params.push(q.waiting_on)
    }
    if (q.task_agent) {
      conditions.push("json_extract(c.properties, '$.agent') = ?")
      params.push(q.task_agent)
    }
    if (q.change_type) {
      conditions.push("json_extract(c.properties, '$.change_type') = ?")
      params.push(q.change_type)
    }
    if (q.binding) {
      // v0.19: decisions / notes by binding; without one a decision or note is standing.
      conditions.push(q.binding === 'standing'
        ? "c.type IN ('decision', 'note') AND coalesce(json_extract(c.properties, '$.binding'), 'standing') = 'standing'"
        : "json_extract(c.properties, '$.binding') = ?")
      if (q.binding !== 'standing') params.push(q.binding)
    }
    if (q.learning_state) {
      // v0.19: a learning's state is computed from its evidence, so the matching
      // ids are resolved first and the LIMIT still applies after filtering.
      const ids = (this.db.prepare(`SELECT id FROM engrams WHERE type = 'learning'`).all() as Array<{ id: string }>)
        .map(r => r.id)
        .filter(id => learningState(this.entries(id)).state === q.learning_state)
      conditions.push(ids.length > 0 ? `c.id IN (${ids.map(() => '?').join(', ')})` : '0')
      params.push(...ids)
    }
    if (q.task_id) {
      // v0.19: everything a task_id write tied to this task (decisions, notes, events, …).
      conditions.push(`c.id IN (SELECT source_id FROM relations WHERE target_id = ? AND relation IN ('derived_from', 'refines'))`)
      params.push(q.task_id)
    }
    if (q.origin) {
      conditions.push('c.origin = ?')
      params.push(q.origin)
    }
    if (q.session_id) {
      conditions.push('c.session_id = ?')
      params.push(q.session_id)
    }
    if (q.stage) {
      // v0.15: task stage (a property, filtered like priority)
      conditions.push("json_extract(c.properties, '$.stage') = ?")
      params.push(q.stage)
    }
    if (q.tag) {
      // v0.12: membership filter — engrams carrying this registered tag. Slugify
      // the filter value so it matches stored slugs (writes normalize the same way).
      conditions.push('c.id IN (SELECT engram_id FROM engram_tags WHERE tag_id = ?)')
      params.push(slugifyTag(q.tag))
    }
    if (q.review_due !== undefined) {
      // v0.20: review due, computed at read time (review-due.ts) — the cockpit's
      // pending-reviews queue and badge, eml_list review_due=true, hygiene.
      conditions.push(q.review_due ? reviewDueSql('c') : `NOT ${reviewDueSql('c')}`)
      params.push(...reviewDueParams(now))
    }
    if (q.subject) {
      // v0.14: membership filter on the subjects axis (cross-scope strand)
      conditions.push('c.id IN (SELECT engram_id FROM engram_subjects WHERE subject_id = ?)')
      params.push(slugifySubject(q.subject))
    }
    if (q.has_relations === true) {
      conditions.push('(EXISTS (SELECT 1 FROM relations r WHERE (r.source_id = c.id OR r.target_id = c.id)))')
    } else if (q.has_relations === false) {
      conditions.push('(NOT EXISTS (SELECT 1 FROM relations r WHERE (r.source_id = c.id OR r.target_id = c.id)))')
    }

    // Order
    let orderClause: string
    if (bm25Path) {
      orderClause = 'fts.rank ASC' // bm25: more-negative = better, so ASC = best match first
    } else {
      switch (q.order_by) {
        case 'updated_at':     orderClause = 'c.updated_at DESC'; break
        case 'score':          orderClause = 'c.created_at DESC'; break // score computed post-query
        case 'created_at':
        default:               orderClause = 'c.created_at DESC'; break
      }
      orderClause += ', c.ord DESC'  // v0.21: one write stamps its rows alike — the newer insert first
    }

    const whereClause = conditions.length > 0 ? conditions.join(' AND ') : '1=1'
    const fromClause = bm25Path
      ? 'engrams c JOIN (SELECT id, bm25(engrams_fts) AS rank FROM engrams_fts WHERE engrams_fts MATCH ?) fts ON fts.id = c.id'
      : 'engrams c'
    const sql = `SELECT ${bm25Path ? 'c.*, fts.rank AS bm25_rank' : 'c.*'} FROM ${fromClause} WHERE ${whereClause}
      ORDER BY ${orderClause} LIMIT ? OFFSET ?`
    // The bm25 MATCH param sits in the JOIN (before the WHERE conditions) → prepend it.
    const finalParams = bm25Path
      ? [matchExpr, ...params, q.limit ?? 20, q.offset ?? 0]
      : [...params, q.limit ?? 20, q.offset ?? 0]

    const rows = this.db.prepare(sql).all(...finalParams) as any[]

    // v0.10.5: bm25 sets the broad order; bucketByRelevance reorders comparably-
    // relevant hits by significance × recency (see the helper above).
    if (bm25Path) {
      const ranked = rows.map(r => ({ engram: this.rowToEngram(r), rank: r.bm25_rank as number }))
      this.hydrateFacets(ranked.map(x => x.engram), now)
      return bucketByRelevance(ranked, e => this.score(e, now), BM25_RELEVANCE_EPS)
    }

    let engrams = rows.map(r => this.rowToEngram(r))
    this.hydrateFacets(engrams, now)

    // Post-query: score-based sorting (significance × recency) — the no-search
    // score path (e.g. recall with an empty query) keeps the original behaviour.
    if (q.order_by === 'score') {
      engrams.sort((a, b) => this.score(b, now) - this.score(a, now))
    }

    return engrams
  }

  /** A learning's ripeness from its evidence (brain hygiene, lists). */
  learningStateOf(id: string): LearningState {
    return learningState(this.entries(id))
  }


  /** Decisions and notes linked to a task by task_id, with the task's status (brain hygiene). */
  taskLinkedItems(): Array<{ id: string, task_status: string }> {
    return this.db.prepare(`
      SELECT e.id, t.status AS task_status FROM relations r
      JOIN engrams e ON e.id = r.source_id
      JOIN engrams t ON t.id = r.target_id AND t.type = 'task'
      WHERE r.relation IN ('derived_from', 'refines') AND e.type IN ('decision', 'note')
    `).all() as Array<{ id: string, task_status: string }>
  }

  /** How many engrams live in a scope (any type, any status) — object usage. */
  /** v0.20: an engram's revision counter, or undefined for an unknown id. */
  /** v0.29: an object's journal (a mission's, a workspace's, an engram's), oldest first. */
  journal(object: ObjectRef, kinds?: readonly EntryKind[]): Entry[] {
    return listJournal(this.db, object, kinds)
  }

  revOf(id: string): number | undefined {
    return (this.db.prepare('SELECT rev FROM engrams WHERE id = ?').get(id) as { rev: number } | undefined)?.rev
  }

  /** v0.21: every agent that has written in this brain (engrams and journal entries) with the handle it wrote for, ordered. */
  writingAgents(): Array<{ agent: string, handle: string }> {
    return this.db.prepare(`
      SELECT agent, ingested_by AS handle FROM engrams WHERE agent IS NOT NULL AND ingested_by IS NOT NULL
      UNION
      SELECT agent, author AS handle FROM entries WHERE agent IS NOT NULL AND author IS NOT NULL
      ORDER BY agent, handle
    `).all() as Array<{ agent: string, handle: string }>
  }

  countInScope(scope: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM engrams WHERE scope = ?').get(scope) as { n: number }).n
  }

  /** The ids that start with `prefix`, at most `limit` of them (a short id's lookup: server id-prefix.ts). */
  idsWithPrefix(prefix: string, limit: number): string[] {
    return (this.db.prepare('SELECT id FROM engrams WHERE id >= ? AND id < ? ORDER BY id LIMIT ?')
      .all(prefix, prefix + '\uffff', limit) as Array<{ id: string }>).map(r => r.id)
  }

  /** Does an engram with this id exist? (for relate-target validation) */
  exists(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM engrams WHERE id = ?').get(id)
  }

  /**
   * v0.9 Cluster 4: generic BrainState for any scope.
   *
   * Works for `global`, `mission.X`, `entity.X`, `agent.X`, `user.X`.
   * Returns a curated snapshot:
   *   - current_status: active status engrams in the scope (top 3 by updated_at DESC)
   *   - open_tasks: planned/active tasks in the scope, sorted by priority, due_date, last activity (limit 10)
   *   - recent_decisions: top 5 decisions by created_at DESC (not rendered by eml_show since v0.19)
   *   - relations: relations where source or target is in the scope (limit 20)
   *
   * The caller checks itself whether the scope exists (e.g. a mission lookup
   * before the call, or an existence check via validate.ts). We only return the
   * engram snapshot here.
   */
  buildBrainState(scope: string): ScopedBrainState {
    const current_status = this.queryEngramsRaw(`
      SELECT * FROM engrams
      WHERE scope = ? AND type = 'status'
        AND status = 'active'
      ORDER BY updated_at DESC, ord DESC LIMIT 3
    `, [scope])

    const now = this.env.now()
    const cutoff = inactivityCutoff(now)
    const open_tasks = this.queryEngramsRaw(OPEN_TASKS_IN_SCOPE_SQL, [scope, cutoff], now)
    const open_tasks_total = (this.db.prepare(OPEN_TASKS_COUNT_SQL).get(scope, cutoff) as { n: number }).n
    const backlog_tasks = (this.db.prepare(BACKLOG_COUNT_SQL).get(scope, cutoff) as { n: number }).n

    // v0.10.5: recency, not significance — orientation wants the decisions that
    // are live in current work, not the biggest strategic ones (titles-only in render).
    const recent_decisions = this.queryEngramsRaw(`
      SELECT * FROM engrams
      WHERE scope = ? AND type = 'decision'
      ORDER BY created_at DESC, ord DESC
      LIMIT 5
    `, [scope])

    // v0.10.5: active rules in scope — name-only in the dashboard render. (relations
    // dropped from the dashboard: noise for orientation, reachable via eml_get --with-relations.)
    const rules = this.queryEngramsRaw(`
      SELECT * FROM engrams
      WHERE scope = ? AND type = 'rule' AND status = 'active'
      ORDER BY created_at DESC, ord DESC LIMIT 15
    `, [scope])

    // v0.13: engrams in scope that are review due (review-due.ts: standing
    // decision/rule/profile past review_due_at, active task idle too long) —
    // the staleness queue. Kept SEPARATE from open_tasks so it never pollutes
    // the real todo list.
    const pending_reviews = this.queryEngramsRaw(`
      SELECT c.* FROM engrams c
      WHERE c.scope = ? AND ${reviewDueSql('c')}
      ORDER BY json_extract(c.properties, '$.review_due_at') ASC, c.ord ASC
      LIMIT 15
    `, [scope, ...reviewDueParams(now)], now)

    // v0.19: the scope's object (mission / entity).
    const m = /^(mission|entity)\.(.+)$/.exec(scope)
    const object = m
      ? this.db.prepare(`SELECT status_tracks, metadata FROM ${m[1] === 'mission' ? 'missions' : 'entities'} WHERE id = ?`).get(m[2]) as { status_tracks: string | null, metadata: string | null } | undefined
      : undefined
    const metadata = object?.metadata ? JSON.parse(object.metadata) as Record<string, unknown> : null
    // v0.28: a mission's goal, KPI and workspaces
    const mission = m?.[1] === 'mission' ? this.missionStore?.get(m[2]) ?? null : null
    const workspaces = mission
      ? (this.db.prepare(`SELECT w.id, w.name, w.repo_url FROM workspaces w JOIN mission_workspaces mw ON mw.workspace_id = w.id
           WHERE mw.mission_id = ? AND w.status = 'active' ORDER BY w.name COLLATE NOCASE, w.id`).all(mission.id) as Array<{ id: string, name: string, repo_url: string | null }>)
      : []
    return {
      scope, current_status, open_tasks, open_tasks_total, backlog_tasks, recent_decisions, rules, pending_reviews,
      status_tracks: object?.status_tracks ?? null,
      metadata,
      moved: movedFrom(metadata),
      ...(mission ? { mission_facts: { goal: mission.goal, kpi: mission.kpi, mode: mission.mode, status: mission.status, intent: mission.intent, workspaces } } : {}),
    }
  }

  // === Private ===

  protected queryEngramsRaw(sql: string, params: any[], now?: string): Engram[] {
    const engrams = (this.db.prepare(sql).all(...params) as any[]).map(r => this.rowToEngram(r))
    this.hydrateFacets(engrams, now)
    return engrams
  }

  protected rowToRelation(row: any): Relation {
    return {
      id: row.id,
      source_id: row.source_id,
      target_id: row.target_id,
      relation: row.relation,
      detection_method: row.detection_method,
      strength: row.strength,
      explanation: row.explanation ?? null,
      metadata: row.metadata ? JSON.parse(row.metadata) : null,
      created_at: row.created_at,
      source_brain: row.source_brain ?? null,
      target_brain: row.target_brain ?? null,
    }
  }

  /** `now`: the read's time — a write passes its stamp's, so the response reads no clock of its own. */
  getRaw(id: string, now?: string): Engram | null {
    const row = this.db.prepare(
      'SELECT * FROM engrams WHERE id = ?'
    ).get(id) as any
    if (!row) return null
    const engram = this.rowToEngram(row)
    this.hydrateFacets([engram], now)
    return engram
  }

  protected score(engram: Engram, now: string): number {
    // v0.8 C7: no decay_factor on the engram anymore (decay mechanism not activated).
    const sig = significanceWeight(engram.significance)
    const recency = recencyBoost(engram.created_at, Date.parse(now))
    return sig * recency
  }

  protected rowToEngram(row: any): Engram {
    // v0.9 Cluster 1: namespace column dropped (Phase 1.4).
    // v0.11 team-brains: ingested_by IS now exposed — it carries the server-stamped
    // authorship handle (caller, = tokens.name) so readers see who wrote an engram
    // in a shared brain. Pre-v0.11 rows have NULL/legacy values (legacy brain audit trail).
    // v0.10.5: bm25_rank is a transient ranking column on the recall path — drop
    // it so it never leaks into the Engram (harmless no-op on every other path).
    const { bm25_rank: _r, ...rest } = row
    return {
      ...rest,
      properties: row.properties ? JSON.parse(row.properties) : null,
      // v0.12/v0.14: tags, subjects and review_due are batch-hydrated at the
      // read boundary (hydrateFacets) so the row mapper stays pure — no per-row
      // query. Defaults until hydrated.
      tags: [],
      subjects: [],
      review_due: false,
    }
  }

  protected rowToRelationWithTarget(row: any): RelationWithTarget {
    return {
      id: row.id,
      source_id: row.source_id,
      target_id: row.target_id,
      relation: row.relation,
      detection_method: row.detection_method,
      strength: row.strength,
      explanation: row.explanation ?? null,
      metadata: row.metadata ? JSON.parse(row.metadata) : null,
      created_at: row.created_at,
      source_brain: row.source_brain ?? null,
      target_brain: row.target_brain ?? null,
      ...(row.src_engram_content ? { source_engram: { content: row.src_engram_content, type: row.src_engram_type } } : {}),
      ...(row.tgt_engram_content ? { target_engram: { content: row.tgt_engram_content, type: row.tgt_engram_type } } : {}),
    }
  }
}
