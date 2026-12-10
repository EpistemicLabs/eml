import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { MigrationReport } from '../src/domain/runtime-migration.js'

// `eml-cockpit migrate-runtimes` (runtime-migration-cli.ts): its report, and the host it refuses to change a home
// under.

let host: http.Server
beforeAll(async () => {
  host = http.createServer((_req, res) => res.end('ok'))
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve))
  // The CLI reads the host's port when it loads.
  process.env.COCKPIT_PORT = String((host.address() as AddressInfo).port)
  process.env.EML_COCKPIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-migration-cli-'))
})
afterAll(() => host.close())

describe('migrate-runtimes', () => {
  it('reports the agents, what to sign in to, the notes and the problems', async () => {
    const { renderMigrationReport } = await import('../src/runtime-migration-cli.js')
    const report: MigrationReport = {
      state: 'applied', at: '2026-12-06T10:00:00.000Z',
      agents: [{ id: 'ada', name: 'Ada', kind: 'A', from: 'login "My login"', to: '/h/agents/ada', signInNeeded: [] }, { id: 'juno', name: 'Juno', kind: 'B', from: 'login "My login"', to: '/h/agents/juno', signInNeeded: ['claude'] }],
      held: [], accounts: [], subscriptions: [], memoryNotes: 2, unmatched: ['/h/x.md'], problems: ['One chat whose space is gone stays where it is, with the main agent: c1.'],
    }
    expect(renderMigrationReport(report)).toBe([
      'state: applied (2026-12-06T10:00:00.000Z)',
      '  A  Ada (ada): login "My login" → /h/agents/ada',
      '  B  Juno (juno): login "My login" → /h/agents/juno; sign in once: claude',
      'memory notes: 2',
      '  no space for: /h/x.md',
      '  One chat whose space is gone stays where it is, with the main agent: c1.',
    ].join('\n'))
  })

  it('refuses to apply while the cockpit host answers; leaves other commands alone', async () => {
    const { runMigrateRuntimesCommand } = await import('../src/runtime-migration-cli.js')
    await expect(runMigrateRuntimesCommand(['migrate-runtimes'])).rejects.toThrow(/answers on port .* stop it first/)
    expect(await runMigrateRuntimesCommand(['upgrade-agents'])).toBe(false)
  })

  it('has no undo: it names the backup made before the update', async () => {
    const { runMigrateRuntimesCommand } = await import('../src/runtime-migration-cli.js')
    await expect(runMigrateRuntimesCommand(['migrate-runtimes', '--undo'])).rejects.toThrow('There is no undo of the migration. Restore the home from a backup made before the update: the release notes of 0.28.0-alpha.3 have the steps.')
  })
})
