-- ============================================================
-- EML v0.28 → v0.29 Migration
--
-- Schema 29 (the journal; task brain-journal-layer, decisions
-- journal-fact-or-claim-follows-from-writer and
-- journal-entry-epistemic-status-required): entries gets the columns writer,
-- note_kind, how, field, from_value, to_value, cause and data; text may be
-- NULL for a change written as data.
--
--   · writer: a change is the brain's; the cockpit's own lines, known by the
--     fixed words they open with, are the cockpit's (a handoff block is the
--     agent's); every other note, evidence and review is an agent's.
--   · note_kind: the cockpit's lines get their kind (parked, wake_up,
--     go_answered, got_it, started, handoff); other notes keep none (they were
--     written before agents said what kind a note is), and no old note says
--     how its writer knew (how NULL).
--   · a change keeps its words (text) and gets the field its readers look
--     for: closed (to = {status, outcome}), reopened, superseded_by,
--     supersedes, status and stage (from, to), waits (to = [{who, kind}]),
--     waiting_on, created, sharpened, and a bound item's close with its task
--     (field status, cause with:<task id>). Every other change stays words
--     only (field NULL).
-- Nothing else changes: no rev, no updated_at. Every device derives the same
-- rows: the statements read only the entries' own columns, in ord order.
--
-- foreign_keys MUST be OFF while this runs (the forward-migration runner and
-- database.ts runMigrateWithFkOff handle it): entries is rebuilt.
--
-- Right after this file, in the same transaction, the runner writes the
-- checkpoint a rebuild at schema 29 starts from (database.ts applyMigration;
-- a shared brain's comes through its relay).
--
-- No BEGIN/COMMIT: the runner runs a migrate file, its ledger row and the
-- checkpoint in one transaction.
-- ============================================================

CREATE TABLE entries_v029 (
  id          TEXT PRIMARY KEY,
  engram_id   TEXT NOT NULL REFERENCES engrams(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK(kind IN ('note','change','evidence','review')),
  at          TEXT NOT NULL,                  -- ISO-8601, set by the server
  author      TEXT,                           -- ingested-by handle of the caller (NULL in-process)
  agent       TEXT,                           -- as engrams.agent (v0.21)
  session_id  TEXT,
  model       TEXT,
  stage       TEXT,                           -- task: stage at the time of the entry (or the new stage)
  text        TEXT,                           -- a note's words; NULL for a change written as data (v0.29)
  writer      TEXT NOT NULL CHECK(writer IN ('brain','cockpit','agent')),                      -- v0.29: from the write's channel
  note_kind   TEXT CHECK(note_kind IS NULL OR note_kind IN ('progress','decision','blocker','handoff','correction',
                                                           'note','parked','got_it','wake_up','go_answered','started')),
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

INSERT INTO entries_v029 (id, engram_id, kind, at, author, agent, session_id, model, stage, text,
  writer, note_kind, how, field, from_value, to_value, cause, data, source, stance, quote, rule_id, ord)
SELECT e.id, e.engram_id, e.kind, e.at, e.author, e.agent, e.session_id, e.model, e.stage, e.text,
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
  NULL,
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
CREATE INDEX idx_entries_engram ON entries(engram_id, at);
CREATE UNIQUE INDEX idx_entries_ord ON entries(ord);
