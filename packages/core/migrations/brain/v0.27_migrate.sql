-- ============================================================
-- EML v0.26 → v0.27 Migration
--
-- Schema 27 (a task's agent and mode; decision task-agent-and-mode-fields):
-- a task's delegate and delegation give way to three task fields, which core
-- settles on every task write from 27 on (src/task-state.ts settleTaskMode):
--
--   agent        — the agent that works on the task, one of its owner's agents
--   mode         — autonomous (the agent works on its own) · with_you
--   requested_at — the runner's trigger, only on an autonomous task
--
-- This step brings every task into that state:
--   · mode is autonomous where the task was handed to its delegate: a delegate,
--     and either a start request (delegation.requested_at) or a schedule it
--     runs on (repeating times, or a wake-up for the delegate). Everything
--     else is with_you — a delegate without a request was never started by
--     the runner, and is not started now.
--   · agent is the delegate; without one, the one agent that has written for
--     the task's owner (the first of assignee_ids, else its author). An owner
--     with no agent or several leaves the task without one: the hygiene check
--     task-agent-and-mode asks the user (src/hygiene.ts).
--   · an autonomous task keeps its checkpoint, after when it had none, and its
--     request as requested_at.
--   · delegate and delegation are removed.
-- Closed tasks are brought along too, so every task reads the same way.
-- Neither rev nor updated_at changes. Every device derives the same rows: the
-- owner's agent comes from the brain's own engrams and entries, and json_patch
-- drops the keys that are NULL and keeps the order given.
--
-- Right after this file, in the same transaction, the runner writes the
-- checkpoint a rebuild at schema 27 starts from (database.ts applyMigration;
-- a shared brain's comes through its relay).
--
-- No BEGIN/COMMIT: the runner runs a migrate file, its ledger row and the
-- checkpoint in one transaction.
-- ============================================================

-- the one agent that has written for a handle (spacePeople's works_for, read backwards)
CREATE TEMP TABLE m27_owner_agent AS
  SELECT handle, MIN(agent) AS agent FROM (
    SELECT agent, ingested_by AS handle FROM engrams WHERE agent IS NOT NULL AND ingested_by IS NOT NULL
    UNION
    SELECT agent, author AS handle FROM entries WHERE agent IS NOT NULL AND author IS NOT NULL
  )
  GROUP BY handle
  HAVING COUNT(DISTINCT agent) = 1;

-- whether the task was handed over: a delegate, and a start request or a schedule it runs on
CREATE TEMP TABLE m27_task AS
  SELECT id,
         CASE WHEN json_type(properties, '$.delegate') = 'text' AND trim(json_extract(properties, '$.delegate')) <> ''
              THEN json_extract(properties, '$.delegate') END AS delegate,
         COALESCE(
           CASE WHEN json_type(properties, '$.assignee_ids[0]') = 'text' THEN json_extract(properties, '$.assignee_ids[0]') END,
           ingested_by
         ) AS owner,
         CASE WHEN json_type(properties, '$.delegation.requested_at') = 'text'
              THEN json_extract(properties, '$.delegation.requested_at') END AS requested_at,
         CASE WHEN json_type(properties, '$.checkpoint') = 'text' AND json_extract(properties, '$.checkpoint') IN ('before', 'after', 'none')
              THEN json_extract(properties, '$.checkpoint') END AS checkpoint,
         (json_type(properties, '$.schedule.crons') = 'array' AND json_array_length(properties, '$.schedule.crons') > 0)
           OR (json_type(properties, '$.schedule.at') = 'text' AND json_type(properties, '$.schedule.by') = 'text'
               AND json_extract(properties, '$.schedule.by') = json_extract(properties, '$.delegate')) AS on_schedule
    FROM engrams
   WHERE type = 'task' AND json_valid(properties);

UPDATE engrams
   SET properties = json_remove(json_patch(properties, (
         SELECT json_object(
                  'agent', COALESCE(t.delegate, (SELECT o.agent FROM m27_owner_agent o WHERE o.handle = t.owner)),
                  'mode', CASE WHEN t.delegate IS NOT NULL AND (t.requested_at IS NOT NULL OR t.on_schedule) THEN 'autonomous' ELSE 'with_you' END,
                  'checkpoint', CASE WHEN t.delegate IS NOT NULL AND (t.requested_at IS NOT NULL OR t.on_schedule)
                                     THEN COALESCE(t.checkpoint, 'after')
                                     ELSE json_extract(engrams.properties, '$.checkpoint') END,
                  'requested_at', CASE WHEN t.delegate IS NOT NULL THEN t.requested_at END
                )
           FROM m27_task t WHERE t.id = engrams.id
       )), '$.delegate', '$.delegation')
 WHERE id IN (SELECT id FROM m27_task);

DROP TABLE m27_task;
DROP TABLE m27_owner_agent;
