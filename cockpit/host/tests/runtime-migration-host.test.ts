import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The home the migration plans on this disk (runtime-migration-host.ts readMigrationHome): the account folders an
// agent has already are among what exists, so the step takes the chats there instead of renaming onto them.

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-migration-host-test-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

describe('the home the step plans on', () => {
  it('an agent already signed in to that subscription in its account folder before the step: the chats move there, nothing is renamed onto it', async () => {
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { planSpaceSubscriptions } = await import('../src/domain/runtime-migration.js')
    const { writeAgentRuntime } = await import('../src/infrastructure/agent-records.js')
    const { diskMigrationFiles } = await import('../src/infrastructure/runtime-migration-files.js')
    const { readMigrationHome } = await import('../src/runtime-migration-host.js')
    const agents = join(home, 'agents')
    const main = join(agents, 'ada', 'claude-config')
    const sub = 'sub-adaaccount01'
    const account = join(agents, 'ada', 'accounts', sub, 'claude-config')
    mkdirSync(main, { recursive: true })
    writeFileSync(join(main, '.credentials.json'), 'secret')
    mkdirSync(account, { recursive: true })
    writeFileSync(join(account, '.credentials.json'), 'secret')
    writeAgentRuntime({
      ...newAgentRecord({ agentId: 'ada', login: 'home', folder: join(agents, 'ada'), skills: 'all', use: { claude: 'own', codex: null, qwen: null } }),
      accounts: { claude: { [sub]: { configDir: account } } },
    })
    writeFileSync(join(home, 'config'), JSON.stringify({ token: 'main-token', agent: 'ada', agents: [{ id: 'ada', token: 'ada-token', runtime: true }] }))

    const state = await readMigrationHome({ list: () => [], setLoginId: () => {} })
    expect(state.existing).toContain(account)
    const subscription = { id: sub, cli: 'claude' as const, kind: 'signin' as const, name: 'Claude Max · ada@example.com', label: 'Claude Max', who: 'ada@example.com', since: '2026-12-09T00:00:00Z' }
    const plan = planSpaceSubscriptions(state, [subscription], (cli) => (cli === 'claude' ? { email: 'ada@example.com', plan: 'max' } : null), '2026-12-09T00:00:00Z')
    expect(plan.ops.filter((op) => op.op === 'account-folder')).toEqual([])
    expect(diskMigrationFiles().preflight(plan.ops)).toEqual([])
  })
})
