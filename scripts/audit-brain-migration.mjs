#!/usr/bin/env node
// Audit a brain migration on a copy (rule eml-deploy-audit): counts before and
// after, on a COPY of the given brain file — the brain itself is never opened
// for writing. Run it in the release step against a copy of the production
// brain, after `pnpm run build`:
//
//   node scripts/audit-brain-migration.mjs <path/to/brain.db>
//
// Prints rows per table, the distribution per type × status, timestamp formats
// per column, the review_due_at formats, the state hash and the sizes (brain
// file, op_log, op_snapshots), before and after; exits 1 when the migration
// lost or added rows, left a non-ISO timestamp, an expired engram, an
// expires_at or the labels tables, fails the integrity / foreign-key check, or
// (schema 21) left the op log without exactly one valid genesis whose snapshot
// holds the migrated state, or a log a rebuild from does not equal the brain,
// left ord unfilled, repeated or out of rowid order — or changed the state
// when it only had to add the log and ord.

import { copyFileSync, mkdtempSync, rmSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const require = createRequire(join(root, 'packages', 'core', 'package.json'))
const Database = require('better-sqlite3')
const { EML, CURRENT_BRAIN_SCHEMA_VERSION } = require(join(root, 'packages', 'core', 'dist', 'index.js'))
// the op log's pieces are not in core's index (only this script and the tests
// use them; rebuild needs the EML class, so an index export would be a require cycle)
const { GENESIS_PREV_HASH, chainHash, sha256Hex } = require(join(root, 'packages', 'protocol', 'dist', 'log.js'))
const { stateDump, stateHash, decodeSnapshot } = require(join(root, 'packages', 'core', 'dist', 'log', 'snapshot.js'))
const { verify } = require(join(root, 'packages', 'core', 'dist', 'log', 'rebuild.js'))

const source = process.argv[2]
if (!source || !existsSync(source)) {
  console.error('usage: node scripts/audit-brain-migration.mjs <path/to/brain.db>')
  process.exit(2)
}

const ROW_TABLES = ['agents', 'users', 'entities', 'projects', 'engrams', 'relations', 'tags', 'engram_tags', 'subjects', 'engram_subjects', 'entries']
const TIME_COLUMNS = {
  agents: ['created_at'], users: ['created_at', 'updated_at'], entities: ['created_at', 'updated_at'],
  projects: ['created_at', 'updated_at'], engrams: ['created_at', 'updated_at'], relations: ['created_at'],
  tags: ['created_at'], engram_tags: ['created_at'], subjects: ['created_at', 'updated_at'],
  engram_subjects: ['created_at'], entries: ['at'],
}
const FORMAT = `CASE
  WHEN v IS NULL THEN 'null'
  WHEN v GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' THEN 'iso-ms'
  WHEN v GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]' THEN 'sqlite'
  WHEN v GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' THEN 'date'
  ELSE 'other' END`

function stats(file) {
  const db = new Database(file, { readonly: true })
  const has = (t) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t)
  // schema 28 renames projects to missions: the same rows, read under the name the brain has
  const tableOf = (t) => (t === 'projects' && !has('projects') ? 'missions' : t)
  try {
    const formats = {}
    for (const [table, cols] of Object.entries(TIME_COLUMNS)) {
      for (const col of cols) {
        formats[`${table}.${col}`] = Object.fromEntries(db.prepare(`SELECT ${FORMAT} AS f, COUNT(*) AS n FROM (SELECT ${col} AS v FROM ${tableOf(table)}) GROUP BY f ORDER BY f`).all().map(r => [r.f, r.n]))
      }
    }
    return {
      schema: db.prepare('SELECT MAX(version) AS v FROM _eml_migrations').get().v,
      rows: Object.fromEntries(ROW_TABLES.map(t => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${tableOf(t)}`).get().n])),
      // schema 28: project.<id> scopes become mission.<id>, one for one
      scopes: db.prepare(`SELECT SUM(substr(scope, 1, 8) = 'project.') AS project, SUM(substr(scope, 1, 8) = 'mission.') AS mission FROM engrams`).get(),
      labels: has('labels') ? { labels: db.prepare('SELECT COUNT(*) AS n FROM labels').get().n, engram_labels: db.prepare('SELECT COUNT(*) AS n FROM engram_labels').get().n } : null,
      byTypeStatus: Object.fromEntries(db.prepare(`SELECT type || ' · ' || status AS k, COUNT(*) AS n FROM engrams GROUP BY k ORDER BY k`).all().map(r => [r.k, r.n])),
      expired: db.prepare(`SELECT COUNT(*) AS n FROM engrams WHERE status = 'expired'`).get().n,
      expiresAt: db.prepare(`SELECT COUNT(*) AS n FROM engrams WHERE json_valid(properties) AND json_extract(properties, '$.expires_at') IS NOT NULL`).get().n,
      reviewDueAt: Object.fromEntries(db.prepare(`SELECT ${FORMAT} AS f, COUNT(*) AS n FROM (SELECT json_extract(properties, '$.review_due_at') AS v FROM engrams WHERE json_valid(properties) AND json_type(properties, '$.review_due_at') = 'text') GROUP BY f ORDER BY f`).all().map(r => [r.f, r.n])),
      formats,
      integrity: db.pragma('integrity_check', { simple: true }),
      fkViolations: db.pragma('foreign_key_check').length,
      comparableHash: stateHash(comparable(stateDump(db), db.prepare('SELECT MAX(version) AS v FROM _eml_migrations').get().v === 20)),
      // schema 29: the journal's columns, keyed by object; every entry keeps its words and its place; the logs go into journals
      entryRows: Object.fromEntries(db.prepare(`SELECT id, ${db.prepare(`SELECT 1 FROM pragma_table_info('entries') WHERE name = 'object_id'`).get() ? 'object_id' : 'engram_id'} AS owner, kind, at, text, ord FROM entries`).all().map(r => [r.id, r])),
      entriesWithoutWriter: db.prepare(`SELECT 1 FROM pragma_table_info('entries') WHERE name = 'writer'`).get()
        ? db.prepare('SELECT COUNT(*) AS n FROM entries WHERE writer IS NULL').get().n : null,
      logs: db.prepare(`SELECT id, type, status, scope FROM engrams WHERE type = 'log'`).all(),
      engramTypes: Object.fromEntries(db.prepare('SELECT id, type FROM engrams').all().map(r => [r.id, r.type])),
      handoffsFromLogs: db.prepare(`SELECT 1 FROM pragma_table_info('entries') WHERE name = 'cause'`).get()
        ? db.prepare(`SELECT id FROM entries WHERE cause = 'migration:29' AND note_kind = 'handoff'`).all().map(r => r.id) : [],
      sizes: sizes(db, file),
    }
  } finally { db.close() }
}

/** The state without ord (schema 21 adds it to engrams, relations and entries; every other value stays). */
/**
 * The state as the step to 21 is compared on: without ord and the columns 21
 * adds empty (agent, source_brain, target_brain), engram properties parsed —
 * and, for a brain at 20, a task's one assignee as the list the step makes of it.
 */
function comparable(dump, from20) {
  return Object.fromEntries(Object.entries(dump).map(([t, rows]) => [t, rows.map(({ ord, ...row }) => {
    for (const c of ['agent', 'source_brain', 'target_brain']) if (row[c] === null) delete row[c]
    if (t === 'engrams' && typeof row.properties === 'string') {
      const props = JSON.parse(row.properties)
      if (from20 && 'assignee_id' in props) {
        const a = props.assignee_id
        delete props.assignee_id
        if (row.type === 'task' && typeof a === 'string' && a.trim() !== '') props.assignee_ids = [a.trim()]
      }
      row.properties = props
    }
    return row
  })]))
}

/** Schema 21: ord is filled on engrams, relations and entries — 1…n, unique, in the rows' rowid order. */
function ordFacts(file) {
  const db = new Database(file, { readonly: true })
  try {
    return Object.fromEntries(['engrams', 'relations', 'entries'].map(t => [t, db.prepare(`
      SELECT COUNT(*) AS rows, COUNT(DISTINCT ord) AS distinct_ord, MIN(ord) AS min_ord, MAX(ord) AS max_ord,
        (SELECT COUNT(*) FROM (SELECT ord, ROW_NUMBER() OVER (ORDER BY rowid) AS n FROM ${t}) WHERE ord IS NOT n) AS out_of_rowid_order
      FROM ${t}`).get()]))
  } finally { db.close() }
}

/** Bytes on disk: the brain file (with its WAL) and the pages of the log tables. */
function sizes(db, file) {
  const pages = Object.fromEntries(db.prepare(`SELECT name, SUM(pgsize) AS bytes FROM dbstat WHERE name IN ('op_log', 'op_snapshots') GROUP BY name`).all().map(r => [r.name, r.bytes]))
  const wal = existsSync(file + '-wal') ? statSync(file + '-wal').size : 0
  return { file: statSync(file).size + wal, op_log: pages.op_log ?? 0, op_snapshots: pages.op_snapshots ?? 0 }
}

/** From 21 on: the log verifies, and after a step its last entry is the checkpoint of the current schema. */
function liveLogProblems(file, stepped) {
  const db = new Database(file, { readonly: true })
  try {
    const result = verify(db)
    const problems = result.ok ? [] : [`the op log does not verify: ${JSON.stringify(result).slice(0, 300)}`]
    const last = db.prepare('SELECT payload FROM op_log ORDER BY seq DESC LIMIT 1').get()
    const payload = last ? JSON.parse(last.payload) : null
    if (stepped && (payload?.call !== 'brain.checkpoint' || payload.schema !== CURRENT_BRAIN_SCHEMA_VERSION)) {
      problems.push(`the op log does not end in the checkpoint of schema ${CURRENT_BRAIN_SCHEMA_VERSION} (last: ${payload?.call} at ${payload?.schema})`)
    }
    return problems
  } finally {
    db.close()
  }
}

/** Schema 21: the log holds exactly the genesis, its link is valid, and it and its snapshot hold the brain's state. */
function genesisProblems(file) {
  const db = new Database(file, { readonly: true })
  try {
    const problems = []
    const log = db.prepare('SELECT * FROM op_log ORDER BY seq').all()
    if (log.length !== 1) return [`op_log has ${log.length} entries, expected the genesis alone`]
    const g = log[0]
    const state = stateHash(stateDump(db))
    const payload = JSON.parse(g.payload)
    if (g.seq !== 1 || g.prev_hash !== GENESIS_PREV_HASH) problems.push('genesis is not seq 1 after the zero hash')
    if (g.payload_hash !== sha256Hex(g.payload)) problems.push('genesis payload_hash does not match its payload')
    if (g.hash !== chainHash(g.prev_hash, g.seq, g.at, g.payload_hash)) problems.push('genesis chain link is not valid')
    if (payload.call !== 'brain.genesis' || payload.schema !== CURRENT_BRAIN_SCHEMA_VERSION) problems.push(`genesis payload is ${payload.call} at schema ${payload.schema}`)
    if (payload.args?.state_hash !== state) problems.push('genesis state_hash is not the hash of the migrated brain')
    const snaps = db.prepare('SELECT seq, schema, state_hash, data FROM op_snapshots').all()
    if (snaps.length !== 1 || snaps[0].seq !== 1 || snaps[0].schema !== CURRENT_BRAIN_SCHEMA_VERSION) problems.push(`expected one snapshot at seq 1, schema ${CURRENT_BRAIN_SCHEMA_VERSION}`)
    else {
      if (snaps[0].state_hash !== state) problems.push('snapshot state_hash is not the hash of the migrated brain')
      if (stateHash(decodeSnapshot(snaps[0].data)) !== state) problems.push('snapshot data does not decode to the migrated brain')
    }
    // and the brain is its log: a rebuild from the genesis equals the migrated state
    const verified = verify(db)
    if (!verified.ok) problems.push(`the log does not verify: ${verified.problem}`)
    return problems
  } finally { db.close() }
}

const work = mkdtempSync(join(tmpdir(), 'eml-audit-'))
const copy = join(work, 'brain.db')
copyFileSync(source, copy)
for (const ext of ['-wal', '-shm']) if (existsSync(source + ext)) copyFileSync(source + ext, copy + ext)

try {
  const before = stats(copy)
  new EML({ namespace: 'audit', dbPath: copy }).close()
  const after = stats(copy)

  const problems = []
  const step29 = after.schema >= 29 && before.schema < 29
  // schema 29 moves the logs into journals: the engrams, entries, relations and memberships of the moved logs are counted below
  for (const t of ROW_TABLES) {
    if (step29 && ['engrams', 'entries', 'relations', 'engram_tags', 'engram_subjects'].includes(t)) continue
    if (before.rows[t] !== after.rows[t]) problems.push(`${t}: ${before.rows[t]} rows before, ${after.rows[t]} after`)
  }
  if (after.schema !== CURRENT_BRAIN_SCHEMA_VERSION) problems.push(`schema ${after.schema}, expected ${CURRENT_BRAIN_SCHEMA_VERSION}`)
  if (after.schema >= 28) {
    if ((after.scopes.project ?? 0) > 0) problems.push(`${after.scopes.project} engrams still in a project.<id> scope`)
    // schema 29: a log in a mission scope that went into a journal is no engram any more
    const movedInMissions = step29 ? before.logs.filter(l => /^(project|mission)\./.test(l.scope) && after.engramTypes[l.id] === undefined).length : 0
    const want = (before.scopes.project ?? 0) + (before.scopes.mission ?? 0) - movedInMissions
    if ((after.scopes.mission ?? 0) !== want) problems.push(`${after.scopes.mission ?? 0} engrams in a mission scope, expected ${want}`)
  }
  if (step29) {
    const logIds = new Set(before.logs.map(l => l.id))
    const moved = before.logs.filter(l => after.engramTypes[l.id] === undefined).map(l => l.id)
    const noted = before.logs.filter(l => after.engramTypes[l.id] === 'note').map(l => l.id)
    if (moved.length + noted.length !== before.logs.length) problems.push(`${before.logs.length - moved.length - noted.length} logs neither in a journal nor a note`)
    if (Object.values(after.engramTypes).includes('log')) problems.push('a log engram is left')
    const handoffs = new Set(after.handoffsFromLogs)
    const missing = moved.filter(id => !handoffs.has(id))
    if (missing.length > 0) problems.push(`${missing.length} moved logs without their handoff entry (${missing.slice(0, 3).join(', ')})`)
    if (after.rows.engrams !== before.rows.engrams - moved.length) problems.push(`engrams: ${before.rows.engrams} before, ${after.rows.engrams} after, ${moved.length} logs moved`)
    // every entry from before keeps its words, time, place and owner, but a moved log's own lines, which go with it
    let changed = 0
    let lost = 0
    for (const [id, row] of Object.entries(before.entryRows)) {
      const now = after.entryRows[id]
      if (!now) { if (!logIds.has(row.owner)) lost++; continue }
      if (now.owner !== row.owner || now.kind !== row.kind || now.at !== row.at || now.text !== row.text || now.ord !== row.ord) changed++
    }
    if (changed > 0) problems.push(`${changed} entries changed their words, time, place or owner in the step to 29`)
    if (lost > 0) problems.push(`${lost} entries lost in the step to 29`)
    if (after.entriesWithoutWriter !== 0) problems.push(`${after.entriesWithoutWriter} entries without a writer`)
  }
  if (after.labels) problems.push('labels tables still there')
  if (after.expired > 0) problems.push(`${after.expired} engrams still expired`)
  if (after.expiresAt > 0) problems.push(`${after.expiresAt} engrams still carry expires_at`)
  for (const [col, f] of Object.entries(after.formats)) {
    const bad = Object.entries(f).filter(([k]) => k !== 'iso-ms')
    if (bad.length > 0) problems.push(`${col}: ${bad.map(([k, n]) => `${n} ${k}`).join(', ')}`)
  }
  const badDue = Object.entries(after.reviewDueAt).filter(([k]) => k !== 'iso-ms')
  if (badDue.length > 0) problems.push(`review_due_at: ${badDue.map(([k, n]) => `${n} ${k}`).join(', ')}`)
  // type × status: only expired → invalidated may move; from 29 a log is gone (into a journal) or a note
  const moved = { ...before.byTypeStatus }
  if (step29) {
    for (const k of Object.keys(moved)) if (k.startsWith('log · ')) delete moved[k]
    for (const l of before.logs) if (after.engramTypes[l.id] === 'note') moved[`note · ${l.status}`] = (moved[`note · ${l.status}`] ?? 0) + 1
  }
  for (const [k, n] of Object.entries(moved)) {
    if (k.endsWith(' · expired')) {
      const inv = k.replace(' · expired', ' · invalidated')
      moved[inv] = (moved[inv] ?? 0) + n
      delete moved[k]
    }
  }
  for (const k of new Set([...Object.keys(moved), ...Object.keys(after.byTypeStatus)])) {
    if ((moved[k] ?? 0) !== (after.byTypeStatus[k] ?? 0)) problems.push(`${k}: ${moved[k] ?? 0} expected, ${after.byTypeStatus[k] ?? 0} after`)
  }
  if (after.integrity !== 'ok') problems.push(`integrity_check: ${after.integrity}`)
  if (after.fkViolations > 0) problems.push(`${after.fkViolations} foreign-key violations`)
  // The step to 21 creates the log (its genesis alone) and fills ord in rowid order. A brain from 21 on has a live log
  // and ord in write order: its step must leave a log that verifies and ends in the new schema's checkpoint.
  const ord = ordFacts(copy)
  if (before.schema <= 20) {
    problems.push(...genesisProblems(copy))
    for (const [t, f] of Object.entries(ord)) {
      if (f.rows > 0 && (f.distinct_ord !== f.rows || f.min_ord !== 1 || f.max_ord !== f.rows)) problems.push(`${t}.ord is not 1…${f.rows} without gaps or repeats`)
      if (f.out_of_rowid_order > 0) problems.push(`${t}.ord: ${f.out_of_rowid_order} rows out of rowid order`)
    }
  } else {
    problems.push(...liveLogProblems(copy, before.schema < after.schema))
    for (const [t, f] of Object.entries(ord)) {
      if (f.rows > 0 && f.distinct_ord !== f.rows) problems.push(`${t}.ord repeats a value`)
    }
  }
  // from 20, the one step to 21 adds the log and ord and turns a task's assignee into a list: nothing else may change
  if (before.schema === 20 && after.comparableHash !== before.comparableHash) problems.push('the state changed beyond what the step to 21 does (the op log, ord, assignee_ids)')

  console.log(JSON.stringify({ source, before, after, ord, problems }, null, 2))
  if (problems.length > 0) {
    console.error(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`)
    process.exit(1)
  }
  const kb = (n) => `${(n / 1024).toFixed(0)} KiB`
  console.error(`\nmigration audit ok: schema ${before.schema} → ${after.schema}, ${after.rows.engrams} engrams, ${before.expired} expired → invalidated, ${before.labels ? before.labels.engram_labels : 0} label rows dropped`)
  console.error(`sizes: file ${kb(before.sizes.file)} → ${kb(after.sizes.file)}, op_log ${kb(after.sizes.op_log)}, op_snapshots ${kb(after.sizes.op_snapshots)}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
