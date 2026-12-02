-- ============================================================
-- EML v0.25 → v0.26 Migration
--
-- Schema 26 (a task names its agent CLI): a task can carry provider (claude ·
-- codex · qwen), the agent CLI the cockpit's runner starts its sessions with;
-- absent, the cockpit's default (src/fields.ts). No table changes and no
-- stored row changes: no task holds a provider before 26. The version moves so
-- that a replica at 25 does not replay a write that names one.
--
-- Right after this file, in the same transaction, the runner writes the
-- checkpoint a rebuild at schema 26 starts from (database.ts applyMigration;
-- a shared brain's comes through its relay).
--
-- No BEGIN/COMMIT: the runner runs a migrate file, its ledger row and the
-- checkpoint in one transaction.
-- ============================================================

SELECT 1;
