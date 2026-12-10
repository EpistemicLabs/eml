import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSubscriptions, SubscriptionError, type SubscriptionAgentView } from '../src/application/subscriptions.js'
import { fileSubscriptionStore } from '../src/infrastructure/subscription-store.js'

// Settings › Subscriptions & APIs: each subscription with the agents on it, the agents' own sign-ins, adding one and
// removing one only when no agent runs on it. The token and the key never reach a view.

const TOKEN = `sk-ant-oat01-${'b'.repeat(40)}`

type Account = { email: string | null; plan: string | null }

function setup(agents: SubscriptionAgentView[], profile: Account | null = { email: 'a@example.com', plan: 'max' }, spacesUsing?: (id: string) => string[]) {
  const store = fileSubscriptionStore(join(mkdtempSync(join(tmpdir(), 'cockpit-subs-uc-')), 'subscriptions.json'))
  const setAside: string[] = []
  const subscriptions = createSubscriptions({
    store,
    agents: { list: async () => agents },
    profile: async () => profile,
    folders: { setAside: (id) => { setAside.push(id) } },
    ...(spacesUsing ? { spacesUsing } : {}),
  })
  return { store, subscriptions, setAside }
}

describe('the subscriptions', () => {
  it('lists the spaces that use a subscription, and keeps it from being removed while they do', async () => {
    let using: string[] = ['Main', 'test 2']
    const { subscriptions } = setup([], undefined, () => using)
    const made = await subscriptions.addBrowserSignIn('claude', 'Lasse Max')
    expect(made).toMatchObject({ spaces: ['Main', 'test 2'], removable: false, removalProblem: 'Main and test 2 still run on Lasse Max. Switch them to another subscription first.' })
    await expect(subscriptions.remove(made.id)).rejects.toMatchObject({ code: 'IN_USE' })
    using = []
    expect((await subscriptions.list()).find((s) => s.id === made.id)).toMatchObject({ spaces: [], removable: true, removalProblem: null })
    await subscriptions.remove(made.id)
  })

  it('names the spaces that keep a subscription from being removed in words: one, two, or a list ending in "and"', async () => {
    let using: string[] = ['Main']
    const { subscriptions } = setup([], undefined, () => using)
    const made = await subscriptions.addBrowserSignIn('claude', 'Lasse Max')
    expect(made.removalProblem).toBe('Main still runs on Lasse Max. Switch it to another subscription first.')
    using = ['Main', 'test 2', 'Research']
    expect((await subscriptions.list()).find((s) => s.id === made.id)?.removalProblem).toBe('Main, test 2 and Research still run on Lasse Max. Switch them to another subscription first.')
  })

  it('adds a Claude Code subscription from a setup-token under the name given, without the token in the view', async () => {
    const { store, subscriptions } = setup([])
    const made = await subscriptions.addClaudeToken(` ${TOKEN} `, ' Work Max ')
    expect(made).toMatchObject({ cli: 'claude', kind: 'token', name: 'Work Max', label: 'Claude Max', who: 'a@example.com', agents: [], removable: true })
    expect(JSON.stringify(await subscriptions.list())).not.toContain(TOKEN)
    expect(store.secretOf(made.id)).toEqual({ token: TOKEN })
    await expect(subscriptions.addClaudeToken('nope', 'x')).rejects.toBeInstanceOf(SubscriptionError)
  })

  it('adds a Claude Code API on Microsoft Foundry, named by its service and host, its key kept out of the view', async () => {
    const { store, subscriptions } = setup([])
    const made = await subscriptions.addClaudeApi({ service: 'foundry', baseUrl: 'my-res', apiKey: 'azure-key-1', model: 'claude-sonnet' })
    expect(made).toMatchObject({
      cli: 'claude', kind: 'api', name: 'Microsoft Foundry · claude-sonnet · my-res.services.ai.azure.com', who: 'my-res.services.ai.azure.com',
      endpoint: { baseUrl: 'https://my-res.services.ai.azure.com/anthropic', model: 'claude-sonnet', service: 'foundry' },
    })
    expect(JSON.stringify(await subscriptions.list())).not.toContain('azure-key-1')
    expect(store.secretOf(made.id)).toEqual({ apiKey: 'azure-key-1' })
    // The store reads its service back.
    expect(store.get(made.id)?.endpoint?.service).toBe('foundry')
    await expect(subscriptions.addClaudeApi({ service: 'anthropic', apiKey: TOKEN })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('adds a Codex API on Azure OpenAI, named by its service, deployment and host, its key kept out of the view', async () => {
    const { store, subscriptions } = setup([])
    const made = await subscriptions.addCodexApi({ service: 'azure', baseUrl: 'my-res', apiKey: 'az-key-9', model: 'gpt-5-codex' })
    expect(made).toMatchObject({ cli: 'codex', kind: 'api', name: 'Azure OpenAI · gpt-5-codex · my-res.openai.azure.com', endpoint: { service: 'azure', model: 'gpt-5-codex' } })
    expect(JSON.stringify(await subscriptions.list())).not.toContain('az-key-9')
    expect(store.secretOf(made.id)).toEqual({ apiKey: 'az-key-9' })
    expect(store.get(made.id)?.endpoint?.service).toBe('azure')
  })

  it('names a token by its plan and email when Claude Code says them and no name is given, and asks for one when it does not', async () => {
    expect((await setup([]).subscriptions.addClaudeToken(TOKEN)).name).toBe('Claude Max · a@example.com')
    expect(await setup([]).subscriptions.nameFor(TOKEN)).toBe('Claude Max · a@example.com')
    const silent = setup([], null).subscriptions
    expect(await silent.nameFor(TOKEN)).toBeNull()
    await expect(silent.addClaudeToken(TOKEN)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: 'Give it a name, such as its plan and email.' })
  })

  it('makes the token a sign-in holds a subscription, and lets go of it only once it is one', async () => {
    const { store, subscriptions } = setup([])
    let held: string | null = TOKEN
    const signIn = { heldToken: (id: string) => (id === 'a1' ? held : null), dropToken: () => { held = null } }
    // A refused name keeps the token: the page asks again, no new sign-in.
    await expect(subscriptions.addFromSignIn(signIn, 'a1', ' ')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(held).toBe(TOKEN)
    const made = await subscriptions.addFromSignIn(signIn, 'a1', 'Team Max')
    expect(made.name).toBe('Team Max')
    expect(store.secretOf(made.id)).toEqual({ token: TOKEN })
    expect(held).toBeNull()
    await expect(subscriptions.addFromSignIn(signIn, 'a1', 'Again')).rejects.toMatchObject({ code: 'INVALID_INPUT', message: 'This sign-in is no longer open. Sign in again.' })
  })

  it('renames a subscription, and refuses an empty name or an unknown one', async () => {
    const { subscriptions } = setup([])
    const made = await subscriptions.addClaudeToken(TOKEN, 'Old')
    expect(await subscriptions.rename(made.id, ' Team Max ')).toMatchObject({ id: made.id, name: 'Team Max' })
    await expect(subscriptions.rename(made.id, ' ')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(subscriptions.rename('sub-nothere0', 'x')).rejects.toMatchObject({ code: 'NO_SUCH_SUBSCRIPTION' })
    await expect(subscriptions.rename('own:claude:atlas', 'x')).rejects.toMatchObject({ code: 'NO_SUCH_SUBSCRIPTION' })
  })

  it('names a browser sign-in from the account it signed in to, else by its CLI, and only a browser sign-in', async () => {
    const { store, subscriptions } = setup([])
    const made = await subscriptions.addBrowserSignIn('claude', 'Claude Code subscription')
    expect(await subscriptions.nameFromAccount(made.id, { email: 'you@example.com', plan: 'max' }))
      .toMatchObject({ id: made.id, kind: 'signin', name: 'Claude Max · you@example.com', label: 'Claude Max', who: 'you@example.com' })
    const silent = await subscriptions.addBrowserSignIn('claude', 'Placeholder')
    expect((await subscriptions.nameFromAccount(silent.id, null)).name).toBe('Claude Code subscription')
    const token = await subscriptions.addClaudeToken(TOKEN, 'Team')
    await expect(subscriptions.nameFromAccount(token.id, { email: 'b@example.com', plan: 'pro' })).rejects.toMatchObject({ code: 'NO_SUCH_SUBSCRIPTION' })
    expect(store.get(token.id)?.name).toBe('Team')
    await expect(subscriptions.nameFromAccount('sub-nothere0', null)).rejects.toMatchObject({ code: 'NO_SUCH_SUBSCRIPTION' })
  })

  it('adds a Qwen Code API by its host and model', async () => {
    const { subscriptions } = setup([])
    const made = await subscriptions.addApi({ baseUrl: 'https://maas.example.com/compatible-mode/v1', model: 'qwen3', apiKey: 'sk-q' })
    expect(made).toMatchObject({ cli: 'qwen', kind: 'api', name: 'qwen3 · maas.example.com', label: 'qwen3', who: 'maas.example.com', endpoint: { baseUrl: 'https://maas.example.com/compatible-mode/v1', model: 'qwen3' } })
    expect(JSON.stringify(made)).not.toContain('sk-q')
    await expect(subscriptions.addApi({ baseUrl: 'x', model: 'm' })).rejects.toThrow('http(s)')
    expect((await subscriptions.addApi({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'm', name: 'Local' })).name).toBe('Local')
  })

  it('sets the folder of a subscription it removes aside, with its sign-in; one still in use keeps it', async () => {
    let using = ['Main']
    const { subscriptions, setAside } = setup([], undefined, () => using)
    const made = await subscriptions.addBrowserSignIn('claude', 'Work')
    await expect(subscriptions.remove(made.id)).rejects.toMatchObject({ code: 'IN_USE' })
    expect(setAside).toEqual([])
    using = []
    await subscriptions.remove(made.id)
    expect(setAside).toEqual([made.id])
  })

  it('refuses the removal, changing nothing, when its folder can\'t be set aside', async () => {
    const store = fileSubscriptionStore(join(mkdtempSync(join(tmpdir(), 'cockpit-subs-uc-')), 'subscriptions.json'))
    const subscriptions = createSubscriptions({
      store, agents: { list: async () => [] }, profile: async () => null,
      folders: { setAside: () => { throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' }) } },
    })
    const made = await subscriptions.addBrowserSignIn('claude', 'Work')
    await expect(subscriptions.remove(made.id)).rejects.toMatchObject({ code: 'FOLDER_BUSY', message: expect.stringMatching(/its folder with its sign-in could not be moved.*resource busy or locked/) })
    expect(store.get(made.id)).toBeTruthy()
  })

  it('lists the agents on each, and removes one only when none runs on it', async () => {
    const agents: SubscriptionAgentView[] = [{ id: 'atlas', name: 'atlas', use: { claude: null, codex: 'own', qwen: null }, start: 'claude' }]
    const { subscriptions } = setup(agents)
    const made = await subscriptions.addClaudeToken(TOKEN, 'Max')
    agents[0].use = { claude: made.id, codex: 'own', qwen: null }
    const [listed] = (await subscriptions.list()).filter((s) => s.id === made.id)
    expect(listed).toMatchObject({ agents: [{ id: 'atlas', name: 'atlas' }], removable: false })
    await expect(subscriptions.remove(made.id)).rejects.toMatchObject({ code: 'IN_USE' })
    agents[0].use = { claude: null, codex: 'own', qwen: null }
    await subscriptions.remove(made.id)
    expect(await subscriptions.list()).toEqual([])
    await expect(subscriptions.remove(made.id)).rejects.toMatchObject({ code: 'NO_SUCH_SUBSCRIPTION' })
  })

  it('lists no sign-in of an agent\'s own folders: those are old folders, and no session runs there', async () => {
    const agents: SubscriptionAgentView[] = [{ id: 'atlas', name: 'atlas', use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude' }]
    const { subscriptions } = setup(agents)
    expect(await subscriptions.list()).toEqual([])
  })
})
