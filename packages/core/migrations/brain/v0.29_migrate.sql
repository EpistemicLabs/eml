-- ============================================================
-- EML v0.28 → v0.29 Migration
--
-- Schema 29 (the journal; task brain-journal-layer, decisions
-- journal-fact-or-claim-follows-from-writer and
-- journal-entry-epistemic-status-required): engrams.ingestion_method takes
-- person (a person's own action in the cockpit's page); entries gets the columns writer,
-- note_kind, how, field, from_value, to_value, cause and data; text may be
-- NULL for a change written as data.
--
--   · writer: a change is the brain's; the cockpit's own lines, known by the
--     fixed words they open with, are the cockpit's (a handoff block is the
--     agent's); every other note, evidence and review is an agent's (a
--     person's note from before 29 cannot be told from an agent's).
--   · note_kind: the cockpit's lines get their kind (parked, wake_up,
--     go_answered, got_it, started, handoff, came_back, left_to_check,
--     reviewed, hand_back with its id, run_limit with the runs that were
--     left); other notes keep none (they were
--     written before agents said what kind a note is), and no old note says
--     how its writer knew (how NULL).
--   · a change keeps its words (text) and gets the field its readers look
--     for: closed (to = {status, outcome}), reopened, superseded_by,
--     supersedes, status and stage (from, to), waits (to = [{who, kind}]),
--     waiting_on, created, sharpened, and a bound item's close with its task
--     (field status, cause with:<task id>). Every other change stays words
--     only (field NULL).
--   · log engrams become handoff entries of their task's or mission's
--     journal, or notes (see the logs section below).
--   · every entry is an engram's journal line (object_kind engram); op_seq is
--     NULL: the op that wrote a line before 29 was not recorded with it, and a
--     guessed one (the checkpoint's seq) would differ between the replicas of
--     a shared brain, which migrate at different heads.
-- The rebuilt engrams table also takes status proposed (a decision written
-- before the user's yes; decision decision-proposed-state-and-reach-binding);
-- no existing row has it.
-- Nothing else changes: no rev, no updated_at. Every device derives the same
-- rows: the statements read only the entries' own columns, in ord order.
--
-- foreign_keys MUST be OFF while this runs (the forward-migration runner and
-- database.ts runMigrateWithFkOff handle it): engrams and entries are
-- rebuilt; engrams_fts is a standalone table keyed by id and stays.
--
-- Right after this file, in the same transaction, the runner writes the
-- checkpoint a rebuild at schema 29 starts from (database.ts applyMigration;
-- a shared brain's comes through its relay).
--
-- No BEGIN/COMMIT: the runner runs a migrate file, its ledger row and the
-- checkpoint in one transaction.
-- ============================================================

-- ---------- entries ----------
CREATE TABLE entries_v029 (
  id          TEXT PRIMARY KEY,
  object_kind TEXT NOT NULL CHECK(object_kind IN ('engram','mission','workspace')),            -- v0.29: whose journal
  object_id   TEXT NOT NULL,                  -- v0.29: the engram, mission or workspace (no FK: removing one removes its journal in code)
  op_seq      INTEGER,                        -- v0.29: the seq of the op it belongs to; NULL for a line from before 29
  kind        TEXT NOT NULL CHECK(kind IN ('note','change','evidence','review')),
  at          TEXT NOT NULL,                  -- ISO-8601, set by the server
  author      TEXT,                           -- ingested-by handle of the caller (NULL in-process)
  agent       TEXT,                           -- as engrams.agent (v0.21)
  session_id  TEXT,
  model       TEXT,
  stage       TEXT,                           -- task: stage at the time of the entry (or the new stage)
  text        TEXT,                           -- a note's words; NULL for a change written as data (v0.29)
  writer      TEXT NOT NULL CHECK(writer IN ('brain','cockpit','agent','person')),                      -- v0.29: from the write's channel
  note_kind   TEXT CHECK(note_kind IS NULL OR note_kind IN ('progress','decision','blocker','handoff','correction',
                                                           'note','parked','got_it','wake_up','go_answered','started',
                                                           'came_back','left_to_check','reviewed','hand_back','run_limit')),
  how         TEXT CHECK(how IS NULL OR how IN ('observed','inferred','told','decided')),     -- v0.29: an agent's note
  field       TEXT,                           -- v0.29: a change — the field it changed
  from_value  TEXT,                           -- v0.29: a change — the value before, JSON
  to_value    TEXT,                           -- v0.29: a change — the value after, JSON
  cause       TEXT,                           -- v0.29: a change — direct · with:<engram id> · migration:<N>
  data        TEXT,                           -- v0.29: a note's parts, a JSON object
  source      TEXT CHECK(source IS NULL OR source IN ('user','observed','self')),        -- evidence
  stance      TEXT CHECK(stance IS NULL OR stance IN ('supports','contradicts','declined')), -- evidence
  quote       TEXT,                           -- evidence: the user's words, verbatim
  rule_id     TEXT,                           -- evidence: the rule the incident concerns
  ord         INTEGER NOT NULL,               -- insertion order (v0.21), as engrams.ord
  CHECK(text IS NOT NULL OR field IS NOT NULL)
);

-- The cockpit's own lines, by the words they open with (cockpit/host: task-commands.ts,
-- turn-wake.ts, task-router.ts, task-runner.ts); NULL for every other note.
CREATE TEMP TABLE _cockpit_kind AS
SELECT id,
  CASE
    WHEN text LIKE '### Handoff%' THEN 'handoff'
    WHEN text LIKE 'Parked by the owner%' OR text LIKE 'Unparked by the owner%' THEN 'parked'
    WHEN text LIKE 'Turn end:%' THEN 'wake_up'
    WHEN text LIKE 'Go answered by %' THEN 'go_answered'
    WHEN text GLOB '[a-z0-9_-]* got it: *' THEN 'got_it'
    WHEN text LIKE 'Started by the task runner%' OR text LIKE 'Continued in its own session by the task runner%' THEN 'started'
    WHEN text LIKE 'All sub-tasks done: its last sub-task closed, so the task comes back to %'
      OR text LIKE 'All steps done: its last step closed, so the task comes back to %' THEN 'came_back'
    WHEN text = 'All sub-tasks done: its last sub-task closed, and the task has a check-back of its own, so nobody is asked.'
      OR text = 'All steps done: its last step closed, and the task has a check-back of its own, so nobody is asked.' THEN 'left_to_check'
    WHEN text LIKE 'Run reviewed by the owner: looks good.%' THEN 'reviewed'
    WHEN text LIKE 'From %[hand-back %]%' THEN 'hand_back'   -- "From sub-task …", before 0.28 "From step …"
    WHEN text LIKE 'Was set to end after % more run%. That limit no longer exists%' THEN 'run_limit'
  END AS note_kind
FROM entries WHERE kind = 'note';

-- What a change's words say, as the field its readers look for.
CREATE TEMP TABLE _change_field AS
SELECT id, text,
  CASE
    WHEN text LIKE 'resolved: %' OR text LIKE 'invalidated: %' THEN 'closed'
    WHEN text LIKE 'reopened (%)' THEN 'reopened'
    WHEN text LIKE 'superseded by %' THEN 'superseded_by'
    WHEN text LIKE 'supersedes %' THEN 'supersedes'
    WHEN text LIKE 'closed with task %' THEN 'status'
    WHEN text GLOB 'status [a-z]* → [a-z]*' THEN 'status'
    WHEN text LIKE 'stage % → %' THEN 'stage'
    WHEN text LIKE 'waits → %' THEN 'waits'
    WHEN text LIKE 'waiting on % → %' THEN 'waiting_on'
    WHEN text LIKE 'created (%' THEN 'created'
    WHEN text = 'content sharpened' THEN 'sharpened'
  END AS field
FROM entries WHERE kind = 'change';

-- A waits line "waits → lara · review, juno · go" as [{"who":"lara","kind":"review"}, …]; "none" is [].
CREATE TEMP TABLE _waits AS
SELECT id,
  CASE
    WHEN substr(text, 9) = 'none' THEN '[]'
    ELSE '[{"who":"' || replace(replace(substr(text, 9), ' · ', '","kind":"'), ', ', '"},{"who":"') || '"}]'
  END AS waits
FROM _change_field WHERE field = 'waits';

INSERT INTO entries_v029 (id, object_kind, object_id, op_seq, kind, at, author, agent, session_id, model, stage, text,
  writer, note_kind, how, field, from_value, to_value, cause, data, source, stance, quote, rule_id, ord)
SELECT e.id, 'engram', e.engram_id, NULL, e.kind, e.at, e.author, e.agent, e.session_id, e.model, e.stage, e.text,
  CASE
    WHEN e.kind = 'change' THEN 'brain'
    WHEN k.note_kind IS NOT NULL AND k.note_kind <> 'handoff' THEN 'cockpit'
    ELSE 'agent'
  END,
  k.note_kind,
  NULL,
  CASE WHEN c.field = 'waits' AND NOT json_valid(w.waits) THEN NULL ELSE c.field END,
  CASE
    WHEN c.field IN ('status', 'stage') AND e.text NOT LIKE 'closed with task %'
      THEN CASE WHEN substr(e.text, length(c.field) + 2, instr(e.text, ' → ') - length(c.field) - 2) = 'none' THEN NULL
                ELSE json_quote(substr(e.text, length(c.field) + 2, instr(e.text, ' → ') - length(c.field) - 2)) END
  END,
  CASE
    WHEN c.field = 'closed' THEN json_object('status', substr(e.text, 1, instr(e.text, ': ') - 1), 'outcome', substr(e.text, instr(e.text, ': ') + 2))
    WHEN c.field = 'reopened' THEN json_quote(substr(e.text, length('reopened (') + 1, length(e.text) - length('reopened (') - 1))
    WHEN c.field = 'superseded_by' THEN json_quote(substr(e.text, length('superseded by ') + 1))
    WHEN c.field = 'supersedes' THEN json_quote(substr(e.text, length('supersedes ') + 1))
    WHEN c.field IN ('status', 'stage') AND e.text NOT LIKE 'closed with task %'
      THEN CASE WHEN substr(e.text, instr(e.text, ' → ') + 3) = 'none' THEN NULL ELSE json_quote(substr(e.text, instr(e.text, ' → ') + 3)) END
    WHEN c.field = 'waits' AND json_valid(w.waits) THEN w.waits
  END,
  CASE WHEN e.text LIKE 'closed with task %' AND e.kind = 'change' THEN 'with:' || substr(e.text, length('closed with task ') + 1) END,
  CASE
    -- a hand-back names its row: "… [hand-back <id>]"
    WHEN k.note_kind = 'hand_back' THEN json_object('id', substr(e.text, instr(e.text, '[hand-back ') + 11,
      instr(substr(e.text, instr(e.text, '[hand-back ') + 11), ']') - 1))
    -- a run limit that went: "Was set to end after <n> more run(s). …"
    WHEN k.note_kind = 'run_limit' THEN json_object('left', CAST(substr(e.text, 22, instr(e.text, ' more run') - 22) AS INTEGER))
  END,
  e.source, e.stance, e.quote, e.rule_id, e.ord
FROM entries e
LEFT JOIN _cockpit_kind k ON k.id = e.id
LEFT JOIN _change_field c ON c.id = e.id
LEFT JOIN _waits w ON w.id = e.id
ORDER BY e.ord;

DROP TABLE _cockpit_kind;
DROP TABLE _change_field;
DROP TABLE _waits;

DROP TABLE entries;
ALTER TABLE entries_v029 RENAME TO entries;
CREATE INDEX idx_entries_object ON entries(object_kind, object_id, at);
CREATE UNIQUE INDEX idx_entries_ord ON entries(ord);

-- ---------- logs: a session's handoff in its task's or mission's journal ----------
-- (decision log-removal-ships-in-schema-29; plan log-into-journal-plan) Every log
-- engram becomes a handoff entry: of the task whose run started with the log's
-- session (the "run <session> started" change, the earliest such task), else of
-- the mission its scope names. A log in another scope (global, entity, agent,
-- user) becomes a note there with the same text. The entry keeps the log's
-- words (title, then content: its START HERE block and narrative), time,
-- author, agent, session and model; writer agent, how unknown, cause
-- migration:29, op_seq NULL. The moved log's own journal (corrections),
-- tags and subjects go with it; a relation to it moves to its task (one that
-- would point at itself or repeat another goes), and one to a log that went
-- into a mission's journal goes (a relation joins engrams).
CREATE TEMP TABLE _log_target AS
SELECT l.id, l.ord,
  (SELECT x.object_id FROM entries x
    WHERE l.session_id IS NOT NULL AND x.kind = 'change' AND x.object_kind = 'engram'
      AND x.text LIKE 'run ' || l.session_id || ' started%'
      AND x.object_id IN (SELECT t.id FROM engrams t WHERE t.type = 'task')
    ORDER BY x.ord LIMIT 1) AS task_id,
  CASE WHEN l.scope LIKE 'mission.%' AND substr(l.scope, 9) IN (SELECT id FROM missions) THEN substr(l.scope, 9) END AS mission_id
FROM engrams l WHERE l.type = 'log';

INSERT INTO entries (id, object_kind, object_id, op_seq, kind, at, author, agent, session_id, model, stage, text,
  writer, note_kind, how, field, from_value, to_value, cause, data, source, stance, quote, rule_id, ord)
SELECT l.id,
  CASE WHEN t.task_id IS NOT NULL THEN 'engram' ELSE 'mission' END,
  COALESCE(t.task_id, t.mission_id),
  NULL, 'note', l.created_at, l.ingested_by, l.agent, l.session_id, l.model, NULL,
  CASE WHEN l.title IS NOT NULL THEN l.title || char(10) || char(10) || l.content ELSE l.content END,
  'agent', 'handoff', NULL, NULL, NULL, NULL, 'migration:29', NULL, NULL, NULL, NULL, NULL,
  (SELECT COALESCE(MAX(ord), 0) FROM entries) + ROW_NUMBER() OVER (ORDER BY l.ord)
FROM engrams l JOIN _log_target t ON t.id = l.id
WHERE t.task_id IS NOT NULL OR t.mission_id IS NOT NULL
ORDER BY l.ord;

CREATE TEMP TABLE _log_moved AS
SELECT id, task_id FROM _log_target WHERE task_id IS NOT NULL OR mission_id IS NOT NULL;

-- relations: to the task the log went into; self-references, repeats and ends in a mission's journal go
CREATE TEMP TABLE _log_relations AS
SELECT r.id,
  COALESCE((SELECT task_id FROM _log_moved m WHERE m.id = r.source_id), r.source_id) AS source_id,
  COALESCE((SELECT task_id FROM _log_moved m WHERE m.id = r.target_id), r.target_id) AS target_id,
  r.relation, r.detection_method, r.strength, r.explanation, r.metadata, r.created_at, r.ord, r.source_brain, r.target_brain
FROM relations r
WHERE r.source_id IN (SELECT id FROM _log_moved) OR r.target_id IN (SELECT id FROM _log_moved);
DELETE FROM relations WHERE source_id IN (SELECT id FROM _log_moved) OR target_id IN (SELECT id FROM _log_moved);
INSERT OR IGNORE INTO relations (id, source_id, target_id, relation, detection_method, strength, explanation, metadata, created_at, ord, source_brain, target_brain)
SELECT id, source_id, target_id, relation, detection_method, strength, explanation, metadata, created_at, ord, source_brain, target_brain
FROM _log_relations
WHERE source_id NOT IN (SELECT id FROM _log_moved) AND target_id NOT IN (SELECT id FROM _log_moved)
  AND NOT (source_id = target_id AND source_brain IS NULL AND target_brain IS NULL)
ORDER BY ord;
DROP TABLE _log_relations;

DELETE FROM entries WHERE object_kind = 'engram' AND object_id IN (SELECT id FROM _log_moved);
DELETE FROM engram_tags WHERE engram_id IN (SELECT id FROM _log_moved);
DELETE FROM engram_subjects WHERE engram_id IN (SELECT id FROM _log_moved);
DELETE FROM engrams_fts WHERE id IN (SELECT id FROM _log_moved);
DELETE FROM engrams WHERE id IN (SELECT id FROM _log_moved);

-- a log the journal takes nowhere is a note in its scope, with its words
UPDATE engrams SET type = 'note', properties = NULL WHERE type = 'log';

DROP TABLE _log_target;
DROP TABLE _log_moved;

-- ---------- engrams: ingestion_method takes person, type takes no log ----------
CREATE TABLE engrams_v029 (
  -- ============ Identity ============
  id                  TEXT PRIMARY KEY,

  -- ============ Categorization (Type → Scope/Title) ============
  type                TEXT NOT NULL
                      CHECK(type IN (
                        'decision','rule','profile','status',
                        'task','event',
                        'reference',
                        'note',
                        'learning'
                      )),
  scope               TEXT NOT NULL,
  title               TEXT,

  -- ============ Content ============
  content             TEXT NOT NULL,

  -- ============ Lifecycle ============
  status              TEXT NOT NULL DEFAULT 'active'
                      CHECK(status IN ('planned','proposed','active','superseded','invalidated','resolved')),
  significance        TEXT NOT NULL DEFAULT 'normal'
                      CHECK(significance IN ('critical','high','normal','low','trivial')),

  -- ============ Type-specific Properties (validated by application layer) ============
  properties          TEXT,

  -- ============ Provenance ============
  origin              TEXT,                   -- the software that wrote it (cockpit-notes, …); NULL for agent writes
  ingested_by         TEXT,
  agent               TEXT,                   -- the agent that wrote for ingested_by (v0.21); NULL for a human's own write
  ingestion_method    TEXT
                      CHECK(ingestion_method IS NULL OR ingestion_method IN ('hook','direct','bulk','mcp','other','person')),
  session_id          TEXT,                   -- stamped by the server on every write (v0.19)
  model               TEXT,                   -- the model that wrote it, when the server can know it
  harness             TEXT,                   -- the MCP client (claude-code, codex, …)

  -- ============ Timestamps ============
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,

  -- ============ Revision (v0.20) ============
  -- 1 on create, +1 on every write that changes the row; engram.update and
  -- task.track take an optional base_rev precondition (decision engram-revision-counter)
  rev                 INTEGER NOT NULL,

  -- ============ Insertion order (v0.21) ============
  -- 1, 2, … in the order rows were written: the tiebreak for every ordering by
  -- time (a write stamps all its rows with one time), kept by a rebuild from
  -- the log where the rowid is not
  ord                 INTEGER NOT NULL
);

INSERT INTO engrams_v029 (id, type, scope, title, content, status, significance, properties, origin, ingested_by, agent, ingestion_method, session_id, model, harness, created_at, updated_at, rev, ord)
SELECT id, type, scope, title, content, status, significance, properties, origin, ingested_by, agent, ingestion_method, session_id, model, harness, created_at, updated_at, rev, ord
FROM engrams
ORDER BY ord;

DROP TABLE engrams;
ALTER TABLE engrams_v029 RENAME TO engrams;
CREATE INDEX idx_engrams_scope            ON engrams(scope);
CREATE INDEX idx_engrams_title            ON engrams(title);
CREATE INDEX idx_engrams_type             ON engrams(type);
CREATE INDEX idx_engrams_status           ON engrams(status);
CREATE INDEX idx_engrams_significance     ON engrams(significance);
CREATE INDEX idx_engrams_created          ON engrams(created_at);
CREATE INDEX idx_engrams_ingested_by      ON engrams(ingested_by);
CREATE INDEX idx_engrams_origin           ON engrams(origin);
CREATE INDEX idx_engrams_session          ON engrams(session_id);
CREATE UNIQUE INDEX idx_engrams_ord       ON engrams(ord);
-- One core profile (the identity the boot loads) per scope among active engrams.
CREATE UNIQUE INDEX idx_engrams_core_profile ON engrams(scope)
  WHERE type = 'profile' AND status = 'active' AND json_extract(properties, '$.core') = 1;

