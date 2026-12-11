import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'

/**
 * Control-Plane Database Layer.
 *
 * Lives at <data-dir>/control.db, separate from brain files
 * (<data-dir>/brains/<uuid>.db). Holds the state for token → user → brain
 * routing — see v0.9-cluster-a-explained.md §1.
 *
 * Symmetric to database.ts (brain side): schema init from migrations/control/,
 * forward-only migrations tracked in meta_migrations.
 */

const CONTROL_MIGRATIONS_DIR = join(__dirname, '..', 'migrations', 'control')

/**
 * Current control-plane schema version. Bumped when migrations/control/
 * gets a new vX.Y.sql (e.g. pre-release: additive BetterAuth tables).
 */
export const CURRENT_CONTROL_SCHEMA_VERSION = 1

/**
 * Brain DB schema version. A fresh brain is created from
 * migrations/brain/v0.<N>.sql; existing brains migrate through the
 * v0.<N>_migrate.sql files (database.ts, forward-migrations.ts).
 * v0.13: labels + engram_labels (workflow/role facet; `review` staleness flag);
 *   unused since v0.20 (review_due is computed at read time).
 * v0.14: engrams rebuilt for the `note` type (type CHECK); Cluster B adds subjects.
 * v0.15: relations rebuilt for the `part_of` verb (relation CHECK); task_entries.
 * v0.16: epistemic mode removed — engrams rebuilt without `mode` and the five
 *   epistemic types (old rows become notes), relations without `evaluates`.
 * v0.18: no table change — the engram model changes (short rule/profile format,
 *   trigger for situational rules); unchanged default-brain seed rules are rewritten.
 * v0.19: the tool surface rework — engrams rebuilt for the `learning` type and
 *   the provenance columns origin / model / harness; task_entries → entries
 *   (journal, evidence, review); tag / entity status, status_tracks; free
 *   properties folded into the typed fields.
 * v0.20: the sync-ready write path — engrams.rev (revision counter).
 * v0.21: the local op log — op_log and op_snapshots, with the genesis.
 * v0.22: the task system's task fields (depends_on, checkpoint, waiting_on, goal,
 *   delegate) and display_title, the name a person reads; and the contract of a
 *   shared brain — one document per schema (contract/document.ts); every command
 *   refuses a key its call does not take. op_log.verdicts, local to the replica.
 *   No state table changes.
 * v0.23: task state — the runs table (one session on a task, written only by
 *   the member it names) and the task fields delegation and waits, mirrored
 *   with delegate/checkpoint and waiting_on (task-state.ts). Additive only.
 * v0.24: a task holds its schedule — delegation.schedule is { crons?, at?, why?,
 *   by_session?, time_zone?, paused?, ends_at? }: a list of repeating times and
 *   at most one wake-up (task-state.ts). cron (one rule) and session (new ·
 *   resume) are gone; the migration rewrites the stored schedules. A new agent
 *   keeps the task's schedule. No state table changes.
 * v0.25: asks and check-backs are separate — the schedule moves out of the
 *   delegation into its own task field schedule, whose wake-up names who it is
 *   for (by); a hand-over no longer touches it. A wait can be a do (the person's
 *   own step) and carry a due date. The migration moves the stored schedules.
 *   No state table changes.
 * v0.26: a task can name the agent CLI its runs use — the task field provider
 *   (claude · codex · qwen); absent, the cockpit's default. No state table
 *   changes and no stored row changes.
 * v0.27: a task's agent and mode — the task fields agent (one of its owner's
 *   agents), mode (autonomous · with_you) and requested_at replace delegate and
 *   delegation; setting autonomous makes the task ready for it in the same write
 *   (task-state.ts settleTaskMode). The migration rewrites every task. No state
 *   table changes.
 * v0.28: missions and workspaces — the mission replaces the project (table
 *   missions, scope mission.<id>, with mode, intent, kpi, milestones, agent,
 *   autonomy, follows); workspaces and mission_workspaces hold the repos and
 *   folders missions work in (their paths stay with each device's cockpit).
 *   A new mission needs a goal (≤ 100 characters) and a KPI. A closed task
 *   waits on nobody. The migration renames every project and its scope.
 * The brain migration runner (Phase A.5) brings brain files up to it.
 */
export const CURRENT_BRAIN_SCHEMA_VERSION = 28

/**
 * The oldest brain schema this release can migrate forward: brains at 12 or
 * newer run the vX.Y_migrate.sql files from 13 up to CURRENT_BRAIN_SCHEMA_VERSION.
 * Older brains have to be brought to 12 with an earlier EML release first.
 */
export const OLDEST_MIGRATABLE_BRAIN_SCHEMA = 12

export function initControlDatabase(controlPath: string): Database.Database {
  const db = new Database(controlPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  const hasMetaMigrations = !!db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='meta_migrations'"
  ).get()

  if (!hasMetaMigrations) {
    // Fresh DB — apply v0.9 initial schema
    runMigration(db, 'v0.9.sql')
    db.prepare('INSERT INTO meta_migrations (schema_version) VALUES (?)').run(1)
    return db
  }

  // Existing DB — chain pending migrations forward.
  // (v0.9 is the initial version, so no-op. Pre-release will chain v0.10/v0.11 etc. here.)
  const currentVersion = (db.prepare(
    'SELECT MAX(schema_version) as v FROM meta_migrations'
  ).get() as { v: number | null }).v ?? 0

  if (currentVersion < CURRENT_CONTROL_SCHEMA_VERSION) {
    throw new Error(
      `Control-Plane schema_version=${currentVersion} < required ${CURRENT_CONTROL_SCHEMA_VERSION}. ` +
      `Forward-migrations between these versions not yet implemented (v0.9 is initial).`
    )
  }

  return db
}

function runMigration(db: Database.Database, file: string): void {
  const sql = readFileSync(join(CONTROL_MIGRATIONS_DIR, file), 'utf-8')
  db.exec(sql)
}
