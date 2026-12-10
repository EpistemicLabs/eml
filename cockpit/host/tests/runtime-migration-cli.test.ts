import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { MigrationReport } from '../src/domain/runtime-migration.js'

// `eml-cockpit migrate-runtimes` (runtime-migration-cli.ts): its report, and the host it refuses to change a home
// under; the hold of a space that waits for an answer (runtime-migration-host.ts holdSpace).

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
  it('reports the agents, what to sign in to, the held spaces, the notes and the problems', async () => {
    const { renderMigrationReport } = await import('../src/runtime-migration-cli.js')
    const report: MigrationReport = {
      state: 'held', at: '2026-12-06T10:00:00.000Z',
      agents: [{ id: 'ada', name: 'Ada', kind: 'A', from: 'login "My login"', to: '/h/agents/ada', signInNeeded: [] }, { id: 'juno', name: 'Juno', kind: 'B', from: 'login "My login"', to: '/h/agents/juno', signInNeeded: ['claude'] }],
      held: [{ space: 'w', spaceName: 'Work', logins: ['home', 'work'] }], memoryNotes: 2, unmatched: ['/h/x.md'], problems: ['One chat whose space is gone stays where it is, with the main agent: c1.'],
    }
    expect(renderMigrationReport(report)).toBe([
      'state: held (2026-12-06T10:00:00.000Z)',
      '  A  Ada (ada): login "My login" → /h/agents/ada',
      '  B  Juno (juno): login "My login" → /h/agents/juno; sign in once: claude',
      '  held: Work (w), logins home / work: answer split or merge in Settings',
      'memory notes: 2',
      '  no space for: /h/x.md',
      '  One chat whose space is gone stays where it is, with the main agent: c1.',
    ].join('\n'))
  })

  it('refuses to apply or undo while the cockpit host answers; leaves other commands alone', async () => {
    const { runMigrateRuntimesCommand } = await import('../src/runtime-migration-cli.js')
    await expect(runMigrateRuntimesCommand(['migrate-runtimes'])).rejects.toThrow(/answers on port .* stop it first/)
    await expect(runMigrateRuntimesCommand(['migrate-runtimes', '--undo'])).rejects.toThrow(/stop it first/)
    expect(await runMigrateRuntimesCommand(['upgrade-agents'])).toBe(false)
  })
})

describe('a space held for an answer', () => {
  it('runs no session until the answer, with the reason', async () => {
    const { holdSpace } = await import('../src/runtime-migration-host.js')
    const problems: string[] = []
    const space = (id: string, kind: 'own' | 'home') => ({ id, runtime: { kind, setProblem: (why: string) => { problems.push(`${id}: ${why}`) } } }) as unknown as Parameters<typeof holdSpace>[0]
    const held = [{ space: 'w', spaceName: 'Work', agent: 'ada', logins: ['home', 'work'] }]
    holdSpace(space('w', 'own'), held)
    holdSpace(space('m', 'own'), held)
    holdSpace(space('w', 'home'), held)
    expect(problems).toEqual(['w: space "Work" runs on login "work", its agent on "home"; split it into an agent of its own or merge it into its agent in Settings › Agents first'])
  })
})
