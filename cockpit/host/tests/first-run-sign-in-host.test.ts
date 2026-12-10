import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-first-run-host-'))
process.env.EML_COCKPIT_HOME = home

const { AGENTS_DIR, COCKPIT_HOME, SUBSCRIPTIONS_FILE } = await import('../src/paths.js')
const { subscriptionFolderOf } = await import('../src/domain/subscription-folders.js')
const { hostFirstRunSignIn } = await import('../src/onboarding.js')
const { createSubscriptions } = await import('../src/application/subscriptions.js')
const { fileSubscriptionStore } = await import('../src/infrastructure/subscription-store.js')
const { diskAgentRecords, readAgentRuntime } = await import('../src/infrastructure/agent-records.js')
const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
const { openSpaceRuntime } = await import('../src/agent-runtime.js')
const { signedInFor } = await import('../src/brain-space.js')
import type { AgentProvider } from '../src/domain/agent-provider.js'
import type { FolderSet } from '../src/domain/folder-set.js'
import type { SpaceUse } from '../src/domain/space-use.js'
import type { SpaceRuntime } from '../src/agent-runtime.js'

// A fresh home's first sign-in, on the real agent folders and subscription store: it lands in the folder of a new
// browser subscription (subscriptions/<sub>/claude-config), never in the agent's main folder, and the main space then
// runs on it. The agent's record is not written.

const AGENT = 'juno'
const SIGNED_IN = 'signed-in.test'
// Claude Code as the test sees it: a folder is signed in when it holds the marker a sign-in leaves.
const claude = {
  id: 'claude',
  auth: {
    signedIn: async (folders: FolderSet) => !!folders.configDirs.claude && existsSync(join(folders.configDirs.claude, SIGNED_IN)),
    account: async (folders: FolderSet) => (folders.configDirs.claude && existsSync(join(folders.configDirs.claude, SIGNED_IN)) ? { email: 'you@example.com', plan: 'max' } : null),
    invalidate: () => {},
  },
} as unknown as AgentProvider

afterAll(() => rmSync(home, { recursive: true, force: true }))

describe('the first run\'s sign-in on a fresh home', () => {
  it('signs in in subscriptions/<id>, names the subscription, sets the main space on it and leaves the main folder and the record alone', async () => {
    const folder = join(AGENTS_DIR, AGENT)
    diskAgentRecords.create(newAgentRecord({ agentId: AGENT, folder, skills: 'all' }))
    const mainFolder = join(folder, 'claude-config')
    const store = fileSubscriptionStore(SUBSCRIPTIONS_FILE)
    const subscriptions = createSubscriptions({ store, agents: { list: async () => [], accounts: async () => ({}) }, profile: async () => null })
    const generated = (_: string, configDir: string) => configDir
    const main: { agent: string; use?: SpaceUse; runtime: SpaceRuntime } = {
      agent: AGENT, runtime: openSpaceRuntime(AGENT, generated, store),
    }
    const uses: SpaceUse[] = []
    const firstRun = hostFirstRunSignIn({
      main: () => main,
      claude: () => claude,
      store,
      subscriptions,
      // What BrainSpaces.setUse does to the space: its runtime opened on the selection.
      async setMainUse(use) { uses.push(use); main.use = use; main.runtime = openSpaceRuntime(AGENT, generated, store, use) },
      log: () => {},
    })

    const target = await firstRun.target()
    if (!('subscription' in target)) throw new Error('expected a sign-in target')
    const accountFolder = subscriptionFolderOf(COCKPIT_HOME, target.subscription, 'claude')
    expect(target.agent).toBe(AGENT)
    expect(existsSync(accountFolder)).toBe(true)
    expect(readAgentRuntime(AGENT)).not.toHaveProperty('accounts')
    expect(store.get(target.subscription)).toMatchObject({ cli: 'claude', kind: 'signin' })
    expect(await firstRun.settle()).toBe(false)
    expect(uses).toEqual([])

    // The sign-in (provider.signIn on the agent's target for this subscription) leaves its sign-in in the account folder.
    writeFileSync(join(accountFolder, SIGNED_IN), '')
    expect(await firstRun.settle()).toBe(true)
    expect(store.get(target.subscription)).toMatchObject({ name: 'Claude Max · you@example.com', label: 'Claude Max', who: 'you@example.com' })
    // Codex runs on a subscription too: a browser sign-in to sign in to.
    const codex = store.list().find((sub) => sub.cli === 'codex')!
    expect(codex).toMatchObject({ kind: 'signin', who: null })
    expect(uses).toEqual([{ claude: target.subscription, codex: codex.id, qwen: null }])
    // The main space runs Claude Code in the subscription's folder, signed in; the main folder holds no sign-in.
    expect(main.runtime.configDirs.claude).toBe(accountFolder)
    expect(await signedInFor(main, claude)).toBe(true)
    expect(existsSync(join(mainFolder, SIGNED_IN))).toBe(false)
  })
})
