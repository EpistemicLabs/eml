-- ============================================================
-- EML v0.27 → v0.28 Migration
--
-- Schema 28 (missions and workspaces; decision
-- missions-replace-projects-with-workspaces): the mission replaces the project
-- as the container for work and knowledge.
--
--   · every project becomes a mission with mode grows: its description becomes
--     the intent, parent_project parent_mission; its goal stays. A KPI the
--     cockpit kept in the metadata (kpi_label, kpi_unit, kpi_start, kpi_value,
--     kpi_target) moves into the field kpi when it names a numeric target, and
--     those keys leave the metadata.
--   · every scope project.<id> becomes mission.<id> (the same id), in engrams
--     and in the search index.
--   · workspaces and mission_workspaces start empty: where a repo or folder
--     lies is known to each device's cockpit, not to the brain; the cockpit
--     registers the folders it links after the update.
--   · a closed task waits on nobody: waits and waiting_on leave every resolved,
--     invalidated or superseded task (from 28 on core clears them on close and
--     reopen).
-- What needs judgement — a mission without a goal or a KPI, a goal over 100
-- characters — is the hygiene check mission-goal-and-kpi (src/hygiene.ts).
-- Neither rev nor updated_at changes. Every device derives the same rows: the
-- statements read only the brain's own rows, and json_patch drops the keys
-- that are NULL and keeps the order given.
--
-- foreign_keys MUST be OFF while this runs (the forward-migration runner and
-- database.ts runMigrateWithFkOff handle it): projects is dropped while
-- missions still has to be filled from it.
--
-- Right after this file, in the same transaction, the runner writes the
-- checkpoint a rebuild at schema 28 starts from (database.ts applyMigration;
-- a shared brain's comes through its relay).
--
-- No BEGIN/COMMIT: the runner runs a migrate file, its ledger row and the
-- checkpoint in one transaction.
-- ============================================================

CREATE TABLE missions (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'active'
                      CHECK(status IN ('active','paused','done','archived')),
  mode                TEXT NOT NULL CHECK(mode IN ('ends','grows')),
  goal                TEXT,
  intent              TEXT,
  kpi                 TEXT,                   -- {label?, unit?, start?, value?, target?, due?}
  milestones          TEXT,                   -- [{title, goal?, state, due?}]
  owner               TEXT,
  agent               TEXT,
  autonomy            TEXT CHECK(autonomy IS NULL OR autonomy IN ('before','after','none')),
  parent_mission      TEXT REFERENCES missions(id),
  follows             TEXT REFERENCES missions(id),
  started_at          TEXT,
  ended_at            TEXT,
  metadata            TEXT,
  status_tracks       TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

-- a metadata value that is a JSON number, as that number; else NULL
CREATE TEMP TABLE m28_kpi AS
  SELECT id,
         metadata,
         CASE WHEN json_type(metadata, '$.kpi_target') = 'text'
                   AND (CASE WHEN json_valid(trim(json_extract(metadata, '$.kpi_target'))) THEN json_type(trim(json_extract(metadata, '$.kpi_target'))) END) IN ('integer', 'real')
              THEN json_patch('{}', json_object(
                'label',  CASE WHEN json_type(metadata, '$.kpi_label') = 'text' AND trim(json_extract(metadata, '$.kpi_label')) <> ''
                               THEN trim(json_extract(metadata, '$.kpi_label')) END,
                'unit',   CASE WHEN json_type(metadata, '$.kpi_unit') = 'text' AND trim(json_extract(metadata, '$.kpi_unit')) <> ''
                               THEN trim(json_extract(metadata, '$.kpi_unit')) END,
                'start',  CASE WHEN json_type(metadata, '$.kpi_start') = 'text' AND (CASE WHEN json_valid(trim(json_extract(metadata, '$.kpi_start'))) THEN json_type(trim(json_extract(metadata, '$.kpi_start'))) END) IN ('integer', 'real')
                               THEN json(trim(json_extract(metadata, '$.kpi_start'))) END,
                'value',  CASE WHEN json_type(metadata, '$.kpi_value') = 'text' AND (CASE WHEN json_valid(trim(json_extract(metadata, '$.kpi_value'))) THEN json_type(trim(json_extract(metadata, '$.kpi_value'))) END) IN ('integer', 'real')
                               THEN json(trim(json_extract(metadata, '$.kpi_value'))) END,
                'target', json(trim(json_extract(metadata, '$.kpi_target')))
              ))
         END AS kpi
    FROM projects
   WHERE metadata IS NOT NULL AND json_valid(metadata);

INSERT INTO missions (
  id, name, status, mode, goal, intent, kpi, milestones, owner, agent, autonomy,
  parent_mission, follows, started_at, ended_at, metadata, status_tracks, created_at, updated_at
)
SELECT p.id, p.name, p.status, 'grows', p.goal, p.description, k.kpi, NULL, p.owner, NULL, NULL,
       p.parent_project, NULL, p.started_at, p.ended_at,
       CASE WHEN k.kpi IS NULL THEN p.metadata
            ELSE NULLIF(json_remove(p.metadata, '$.kpi_label', '$.kpi_unit', '$.kpi_start', '$.kpi_value', '$.kpi_target'), '{}')
       END,
       p.status_tracks, p.created_at, p.updated_at
  FROM projects p LEFT JOIN m28_kpi k ON k.id = p.id;

DROP TABLE m28_kpi;
DROP TABLE projects;

CREATE INDEX idx_missions_status          ON missions(status);
CREATE INDEX idx_missions_parent          ON missions(parent_mission);

CREATE TABLE workspaces (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  kind                TEXT NOT NULL CHECK(kind IN ('repo','folder')),
  repo_url            TEXT,
  description         TEXT,
  status              TEXT NOT NULL DEFAULT 'active'
                      CHECK(status IN ('active','archived')),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
CREATE INDEX idx_workspaces_repo_url      ON workspaces(repo_url);

CREATE TABLE mission_workspaces (
  mission_id          TEXT NOT NULL REFERENCES missions(id),
  workspace_id        TEXT NOT NULL REFERENCES workspaces(id),
  created_at          TEXT NOT NULL,
  PRIMARY KEY (mission_id, workspace_id)
);
CREATE INDEX idx_mission_workspaces_workspace ON mission_workspaces(workspace_id);

-- scopes: project.<id> → mission.<id>
UPDATE engrams
   SET scope = 'mission.' || substr(scope, 9)
 WHERE substr(scope, 1, 8) = 'project.';

UPDATE engrams_fts
   SET scope = 'mission.' || substr(scope, 9)
 WHERE substr(scope, 1, 8) = 'project.';

-- a closed task waits on nobody
UPDATE engrams
   SET properties = json_remove(properties, '$.waits', '$.waiting_on')
 WHERE type = 'task'
   AND status IN ('resolved', 'invalidated', 'superseded')
   AND json_valid(properties)
   AND (json_type(properties, '$.waits') IS NOT NULL OR json_type(properties, '$.waiting_on') IS NOT NULL);
