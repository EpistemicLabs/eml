import * as net from 'node:net'
import type { MigrationReport } from './domain/runtime-migration.js'
import { hostRuntimeMigration, RUNTIME_MIGRATION_DIR } from './runtime-migration-host.js'
import { SessionLedger } from './session-ledger.js'

/**
 * `eml-cockpit migrate-runtimes [--dry-run]`: the agent runtime migration by hand (runtime-migration-host.ts), on the
 * home EML_COCKPIT_HOME names. --dry-run plans and checks (nothing changes); no flag applies it as the host does at
 * start, which needs the host down: it changes the folders its sessions run in. There is no undo: the way back is the
 * backup made before the update. The Claude memory files become notes at the next start, which has the brain server.
 */

const PORT = Number(process.env.COCKPIT_PORT) || 4317

function portResponds(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1')
    sock.once('connect', () => { sock.destroy(); resolve(true) })
    sock.once('error', () => resolve(false))
  })
}

export function renderMigrationReport(report: MigrationReport): string {
  const lines = [`state: ${report.state}${report.at ? ` (${report.at})` : ''}`]
  for (const agent of report.agents) {
    lines.push(`  ${agent.kind}  ${agent.name} (${agent.id}): ${agent.from} → ${agent.to}${agent.signInNeeded.length ? `; sign in once: ${agent.signInNeeded.join(', ')}` : ''}`)
  }
  for (const held of report.held) lines.push(`  held: ${held.spaceName} (${held.space}), logins ${held.logins.join(' / ')}: the cockpit will recheck sign-ins on restart`)
  lines.push(`memory notes: ${report.memoryNotes}`)
  for (const file of report.unmatched) lines.push(`  no space for: ${file}`)
  for (const problem of report.problems) lines.push(`  ${problem}`)
  return lines.join('\n')
}

export async function runMigrateRuntimesCommand(argv: string[]): Promise<boolean> {
  if (argv[0] !== 'migrate-runtimes') return false
  if (argv.includes('--undo')) throw new Error('There is no undo of the migration. Restore the home from a backup made before the update: the release notes of 0.28.0-alpha.4 have the steps.')
  const dry = argv.includes('--dry-run')
  if (!dry && await portResponds(PORT)) throw new Error(`the cockpit host answers on port ${PORT} — stop it first (the migration changes folders used by sessions)`)
  const migration = hostRuntimeMigration({ ledger: new SessionLedger(), log: (line) => process.stderr.write(`${line}\n`), running: () => false })
  const report = dry ? await migration.dryRun() : await migration.apply()
  process.stdout.write(`${renderMigrationReport(report)}\n${dry ? '(dry run — the home is unchanged; run without --dry-run to apply)\n' : `runs, snapshots and journals: ${RUNTIME_MIGRATION_DIR}\n`}`)
  return true
}
