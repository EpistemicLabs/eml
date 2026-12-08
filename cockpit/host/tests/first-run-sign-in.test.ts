import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createFirstRunSignIn, type FirstRunAccounts } from '../src/application/first-run-sign-in.js'
import { createSubscriptions } from '../src/application/subscriptions.js'
import { fileSubscriptionStore } from '../src/infrastructure/subscription-store.js'
import type { SpaceUse } from '../src/domain/space-use.js'

// The first run's sign-in: the agent signs in to Claude Code for a browser subscription of its own (an account folder),
// never in its main folder; once it is signed in the subscription is named from the account and the main space runs on it.

type Account = { email: string | null; plan: string | null }

function setup(opts: { mainSignedIn?: boolean; agent?: string | null; recordUse?: SpaceUse } = {}) {
  const store = fileSubscriptionStore(join(mkdtempSync(join(tmpdir(), 'cockpit-first-run-')), 'subscriptions.json'))
  const subscriptions = createSubscriptions({ store, agents: { list: async () => [], accounts: async () => ({}) }, profile: async () => null })
  const folders = new Map<string, string>()
  const signedIn = new Map<string, Account | null>()
  const opened: string[] = []
  const accounts: FirstRunAccounts = {
    has: (agent, id) => folders.has(`${agent}/${id}`),
    open(agent, id) { opened.push(`${agent}/${id}`); folders.set(`${agent}/${id}`, `/agents/${agent}/accounts/${id}/claude-config`) },
    async signedIn(agent, id) {
      const key = `${agent}/${id}`
      return folders.has(key) && signedIn.has(key) ? { account: signedIn.get(key) ?? null } : null
    },
  }
  let use: SpaceUse | null = null
  const uses: SpaceUse[] = []
  const logs: string[] = []
  const firstRun = createFirstRunSignIn({
    store,
    subscriptions,
    accounts,
    main: {
      agent: () => (opts.agent === undefined ? 'juno' : opts.agent),
      signedIn: async () => opts.mainSignedIn === true || (use?.claude != null && signedIn.has(`juno/${use.claude}`)),
      use: () => use ?? opts.recordUse ?? { claude: null, codex: null, qwen: null },
      async setUse(next) { use = next; uses.push(next) },
    },
    log: (line) => logs.push(line),
  })
  const signIn = (agent: string, id: string, account: Account | null) => signedIn.set(`${agent}/${id}`, account)
  return { store, firstRun, opened, folders, uses, logs, signIn }
}

describe('the first run\'s sign-in', () => {
  it('makes a browser subscription with an account folder for the agent, and reuses it on the next try', async () => {
    const { store, firstRun, opened, folders, uses } = setup()
    const target = await firstRun.target()
    expect(target).toEqual({ agent: 'juno', subscription: expect.stringMatching(/^sub-/) })
    const id = (target as { subscription: string }).subscription
    expect(store.get(id)).toMatchObject({ cli: 'claude', kind: 'signin', name: 'Claude Code subscription', label: null, who: null })
    expect(opened).toEqual([`juno/${id}`])
    expect(folders.get(`juno/${id}`)).toBe(`/agents/juno/accounts/${id}/claude-config`)
    // The card shown again (a reload, an abandoned try) signs in for the same subscription: no second placeholder.
    expect(await firstRun.target()).toEqual(target)
    expect(store.list()).toHaveLength(1)
    expect(opened).toHaveLength(1)
    // Nothing is selected for the main space before the sign-in ends.
    expect(await firstRun.settle()).toBe(false)
    expect(uses).toEqual([])
  })

  it('once signed in: names it from the account, sets the main space on it, and logs ids only', async () => {
    const { store, firstRun, uses, logs, signIn } = setup({ recordUse: { claude: null, codex: null, qwen: 'sub-qwen01' } })
    const { subscription } = (await firstRun.target()) as { subscription: string }
    signIn('juno', subscription, { email: 'you@example.com', plan: 'max' })
    expect(await firstRun.settle()).toBe(true)
    expect(store.get(subscription)).toMatchObject({ name: 'Claude Max · you@example.com', label: 'Claude Max', who: 'you@example.com' })
    // Claude Code on the new subscription; what the agent's record names for the other CLIs stays.
    expect(uses).toEqual([{ claude: subscription, codex: null, qwen: 'sub-qwen01' }])
    expect(logs.join('\n')).toContain(subscription)
    expect(logs.join('\n')).toContain('juno')
    expect(logs.join('\n')).not.toContain('you@example.com')
    // Settled once: the next look finds the main space signed in and changes nothing.
    expect(await firstRun.settle()).toBe(true)
    expect(uses).toHaveLength(1)
    expect(await firstRun.target()).toEqual({ signedIn: true })
  })

  it('names it "Claude Code subscription" when Claude Code reports no account', async () => {
    const { store, firstRun, signIn } = setup()
    const { subscription } = (await firstRun.target()) as { subscription: string }
    signIn('juno', subscription, null)
    expect(await firstRun.settle()).toBe(true)
    expect(store.get(subscription)).toMatchObject({ name: 'Claude Code subscription', label: null, who: null })
  })

  it('leaves a home whose main space is signed in already as it is', async () => {
    const { store, firstRun, uses, opened } = setup({ mainSignedIn: true })
    expect(await firstRun.settle()).toBe(true)
    expect(await firstRun.target()).toEqual({ signedIn: true })
    expect(store.list()).toEqual([])
    expect(opened).toEqual([])
    expect(uses).toEqual([])
  })

  it('refuses without an agent in the main space', async () => {
    const { firstRun, store } = setup({ agent: null })
    await expect(firstRun.target()).rejects.toMatchObject({ code: 'NO_AGENT' })
    expect(await firstRun.settle()).toBe(false)
    expect(store.list()).toEqual([])
  })
})
