import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createFirstRunSignIn, type FirstRunFolders } from '../src/application/first-run-sign-in.js'
import { createSubscriptions } from '../src/application/subscriptions.js'
import { fileSubscriptionStore } from '../src/infrastructure/subscription-store.js'
import type { SpaceUse } from '../src/domain/space-use.js'

// The first run's sign-in: the agent signs in to Claude Code for a browser subscription in that subscription's folder,
// never in its main folder; once it is signed in the subscription is named from the account and the main space runs on it.

type Account = { email: string | null; plan: string | null }

function setup(opts: { mainSignedIn?: boolean; agent?: string | null; recordUse?: SpaceUse; chosen?: SpaceUse } = {}) {
  const store = fileSubscriptionStore(join(mkdtempSync(join(tmpdir(), 'cockpit-first-run-')), 'subscriptions.json'))
  const subscriptions = createSubscriptions({ store, agents: { list: async () => [], accounts: async () => ({}) }, profile: async () => null })
  const folders = new Map<string, string>()
  const signedIn = new Map<string, Account | null>()
  const opened: string[] = []
  const subscriptionFolders: FirstRunFolders = {
    has: (id) => folders.has(id),
    open(id) { opened.push(id); folders.set(id, `/subscriptions/${id}/claude-config`) },
    async signedIn(id) {
      return folders.has(id) && signedIn.has(id) ? { account: signedIn.get(id) ?? null } : null
    },
  }
  let use: SpaceUse | null = opts.chosen ?? null
  const uses: SpaceUse[] = []
  const logs: string[] = []
  const firstRun = createFirstRunSignIn({
    store,
    subscriptions,
    folders: subscriptionFolders,
    main: {
      agent: () => (opts.agent === undefined ? 'juno' : opts.agent),
      signedIn: async () => opts.mainSignedIn === true || (use?.claude != null && signedIn.has(use.claude)),
      use: () => use ?? opts.recordUse ?? { claude: null, codex: null, qwen: null },
      chosen: () => use !== null,
      async setUse(next) { use = next; uses.push(next) },
    },
    log: (line) => logs.push(line),
  })
  const signIn = (id: string, account: Account | null) => signedIn.set(id, account)
  return { store, firstRun, opened, folders, uses, logs, signIn }
}

describe('the first run\'s sign-in', () => {
  it('makes a browser subscription, opens its folder, and reuses it on the next try', async () => {
    const { store, firstRun, opened, folders, uses } = setup()
    const target = await firstRun.target()
    expect(target).toEqual({ agent: 'juno', subscription: expect.stringMatching(/^sub-/) })
    const id = (target as { subscription: string }).subscription
    expect(store.get(id)).toMatchObject({ cli: 'claude', kind: 'signin', name: 'Claude Code subscription', label: null, who: null })
    expect(opened).toEqual([id])
    expect(folders.get(id)).toBe(`/subscriptions/${id}/claude-config`)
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
    signIn(subscription, { email: 'you@example.com', plan: 'max' })
    expect(await firstRun.settle()).toBe(true)
    expect(store.get(subscription)).toMatchObject({ name: 'Claude Max · you@example.com', label: 'Claude Max', who: 'you@example.com' })
    // Claude Code on the new subscription, Codex on a browser sign-in to sign in to (every CLI with a sign-in of its own
    // runs on a subscription); what the agent's record names for Qwen Code stays.
    const codex = store.list().find((sub) => sub.cli === 'codex')
    expect(codex).toMatchObject({ kind: 'signin', name: 'Codex subscription', who: null })
    expect(uses).toEqual([{ claude: subscription, codex: codex!.id, qwen: 'sub-qwen01' }])
    expect(logs.join('\n')).toContain(subscription)
    expect(logs.join('\n')).toContain('juno')
    expect(logs.join('\n')).not.toContain('you@example.com')
    // Settled once: the next look finds the main space signed in and changes nothing.
    expect(await firstRun.settle()).toBe(true)
    expect(uses).toHaveLength(1)
    expect(await firstRun.target()).toEqual({ signedIn: true })
  })

  it('keeps Codex off where the main space chose none for it', async () => {
    const { store, firstRun, uses, signIn } = setup({ chosen: { claude: null, codex: null, qwen: null } })
    const { subscription } = (await firstRun.target()) as { subscription: string }
    signIn(subscription, { email: 'you@example.com', plan: 'max' })
    expect(await firstRun.settle()).toBe(true)
    expect(uses).toEqual([{ claude: subscription, codex: null, qwen: null }])
    expect(store.list().some((sub) => sub.cli === 'codex')).toBe(false)
  })

  it('names it "Claude Code subscription" when Claude Code reports no account', async () => {
    const { store, firstRun, signIn } = setup()
    const { subscription } = (await firstRun.target()) as { subscription: string }
    signIn(subscription, null)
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
