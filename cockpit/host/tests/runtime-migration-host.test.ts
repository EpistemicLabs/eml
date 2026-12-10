import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The home the migration plans on this disk (runtime-migration-host.ts readMigrationHome): an agent's alpha.1 account
// folders and the chat folders in its folders are among what exists, so the layout run reads them where they are.

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-migration-host-test-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

describe('the home the layout run plans on', () => {
  it('an agent with an account folder of alpha.1 and a main folder: one folder for the subscription, the account folder\'s chats shared, nothing renamed', async () => {
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { planSubscriptionFolders } = await import('../src/domain/runtime-migration.js')
    const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
    const { writeAgentRuntime } = await import('../src/infrastructure/agent-records.js')
    const { diskMigrationFiles } = await import('../src/infrastructure/runtime-migration-files.js')
    const { readMigrationHome } = await import('../src/runtime-migration-host.js')
    const agents = join(home, 'agents')
    const main = join(agents, 'ada', 'claude-config')
    const sub = 'sub-adaaccount01'
    const account = join(agents, 'ada', 'accounts', sub, 'claude-config')
    mkdirSync(main, { recursive: true })
    writeFileSync(join(main, '.credentials.json'), 'secret')
    mkdirSync(join(account, 'projects'), { recursive: true })
    writeFileSync(join(account, '.credentials.json'), 'secret')
    writeAgentRuntime({
      ...newAgentRecord({ agentId: 'ada', folder: join(agents, 'ada'), skills: 'all', use: { claude: 'own', codex: null, qwen: null } }),
      accounts: { claude: { [sub]: { configDir: account } } },
    })
    writeFileSync(join(home, 'config'), JSON.stringify({ token: 'main-token', agent: 'ada', agents: [{ id: 'ada', token: 'ada-token', runtime: true }] }))

    const state = await readMigrationHome({ list: () => [], setLoginId: () => {} })
    expect(state.existing).toContain(account)
    expect(state.existing).toContain(join(account, 'projects'))
    const subscription = { id: sub, cli: 'claude' as const, kind: 'signin' as const, name: 'Claude Max · ada@example.com', label: 'Claude Max', who: 'ada@example.com', since: '2026-12-09T00:00:00Z' }
    const folders = subscriptionFolders(home)
    const plan = planSubscriptionFolders(state, [subscription], (cli) => (cli === 'claude' ? { email: 'ada@example.com', plan: 'max' } : null), '2026-12-09T00:00:00Z')
    expect(plan.ops.filter((op) => op.op === 'account-folder' || op.op === 'rename' || op.op === 'move-session')).toEqual([])
    expect(plan.ops.find((op) => op.op === 'subscription-folder')).toEqual({ op: 'subscription-folder', subscription: sub, provider: 'claude', dir: join(home, 'subscriptions', sub, 'claude-config') })
    expect(plan.ops.filter((op) => op.op === 'share-chats')).toEqual([{ op: 'share-chats', provider: 'claude', from: account }])
    expect(diskMigrationFiles({ folders }).preflight(plan.ops)).toEqual([])
  })
})

describe('a laid-out home, read from disk', () => {
  it('plans nothing more: its subscription folders are there, its spaces chose, its old folders were shared', async () => {
    const { planSubscriptionFolders } = await import('../src/domain/runtime-migration.js')
    const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
    const { subscriptionStore } = await import('../src/infrastructure/subscription-store.js')
    const { readMigrationHome } = await import('../src/runtime-migration-host.js')
    const claude = subscriptionStore.add({ cli: 'claude', kind: 'signin', name: 'Work', label: null, who: null }, {})
    const codex = subscriptionStore.add({ cli: 'codex', kind: 'signin', name: 'ChatGPT', label: null, who: null }, {})
    const folders = subscriptionFolders(home)
    folders.ensureSubscriptionFolder(claude.id, 'claude')
    folders.ensureSubscriptionFolder(codex.id, 'codex')
    writeFileSync(join(home, 'config'), JSON.stringify({ token: 'main-token', agent: 'ada', agents: [{ id: 'ada', token: 'ada-token', runtime: true }], mainUse: { claude: claude.id, codex: codex.id, qwen: null } }))
    const state = await readMigrationHome({ list: () => [], setLoginId: () => {} })
    const shared = ['claude', 'codex', 'qwen'].flatMap((cli) => state.existing.filter((dir) => /-config$/.test(dir)).map((dir) => `${cli}:${dir}`))
    const plan = planSubscriptionFolders({ ...state, shared }, subscriptionStore.list(), () => null, '2026-12-10T00:00:00Z')
    expect(plan.ops).toEqual([])
  })
})
