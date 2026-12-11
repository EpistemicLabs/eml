import { describe, it, expect } from 'vitest'
import { join, normalize } from 'node:path'
import {
  planRuntimeMigration,
  planSubscriptionFolders,
  type HomeAgent,
  type HomeLogin,
  type HomeSpace,
  type MigrationAccount,
  type MigrationHome,
  type MigrationOp,
  type MigrationPlan,
} from '../src/domain/runtime-migration.js'
import { newAgentRecord, type AgentRecordV2 } from '../src/domain/agent-runtime.js'
import type { ProviderId } from '../src/domain/agent-provider.js'
import type { Subscription } from '../src/domain/subscription.js'

// The layout run (domain/runtime-migration.ts planSubscriptionFolders): from any layout of before (the login model, 0.27's
// main folders, alpha.1's account folders) one folder per subscription and CLI, its sign-in carried from the freshest
// old folder, every old folder's chats shared, each space without a choice given one. Nothing is renamed or moved.

const H = '/h'
const A = normalize(`${H}/agents`)
const SINCE = '2026-12-09T00:00:00Z'
const dirsOf = (base: string): Record<ProviderId, string> => ({ claude: normalize(`${base}/claude-config`), codex: normalize(`${base}/codex-config`), qwen: normalize(`${base}/qwen-config`) })
const homeLogin: HomeLogin = { id: 'home', label: 'My login', configDirs: dirsOf(H), signedIn: ['claude', 'codex'] }
const workLogin: HomeLogin = { id: 'work', label: 'Work', configDirs: dirsOf(normalize(`${H}/logins/work`)), signedIn: ['claude'] }
const subDir = (sub: string, cli: ProviderId) => join(H, 'subscriptions', sub, `${cli}-config`)
const accountDir = (agent: string, sub: string, cli: ProviderId = 'claude') => normalize(`${A}/${agent}/accounts/${sub}/${cli}-config`)
const space = (id: string, agent: string | null, extra: Partial<HomeSpace> = {}): HomeSpace => ({ id, name: id.toUpperCase(), main: false, agent, login: null, ...extra })
const signin = (id: string, cli: 'claude' | 'codex', who: string): Subscription => ({ id, cli, kind: 'signin', name: who, label: null, who, since: SINCE })

/** A v2 record; its main folders under agents/<id> unless `main` names others. */
function record(id: string, extra: Partial<AgentRecordV2> = {}, main?: Record<ProviderId, string>): AgentRecordV2 {
  const made = newAgentRecord({ agentId: id, folder: normalize(`${A}/${id}`), skills: 'all', use: { claude: 'own', codex: 'own', qwen: null } })
  return { ...made, ...(main ? { harnesses: { claude: { configDir: main.claude }, codex: { configDir: main.codex }, qwen: { configDir: main.qwen } } } : {}), ...extra }
}
const agent = (r: AgentRecordV2): HomeAgent => ({ id: r.agentId, name: r.agentId[0].toUpperCase() + r.agentId.slice(1), runtime: true, record: r })

function home(extra: Partial<MigrationHome>): MigrationHome {
  return { os: 'linux', agentsDir: A, logins: [homeLogin], defaultLogin: 'home', agents: [], spaces: [], sessions: [], chrome: false, existing: [], taken: [], held: [], ...extra }
}

/** Folders with their chat folders, as the home lists what is there. */
const withChats = (...dirs: string[]) => dirs.flatMap((dir) => [dir, normalize(`${dir}/projects`), normalize(`${dir}/sessions`)])

/** The CLI names an account for a folder in `who`; any other folder is not signed in. */
const probeOf = (who: Record<string, string>) => (_cli: 'claude' | 'codex', folder: string): MigrationAccount | null =>
  who[folder] ? { email: who[folder], plan: 'max' } : null
const opsOf = <K extends MigrationOp['op']>(plan: MigrationPlan, op: K) => plan.ops.filter((o): o is Extract<MigrationOp, { op: K }> => o.op === op)
const subscriptionOf = (plan: MigrationPlan, cli: ProviderId, who: string) => opsOf(plan, 'subscription').find((o) => o.subscription.cli === cli && o.subscription.who === who)!.subscription

/** The home as a run of `plan` leaves it: its subscriptions, folders, choices and shared folders. */
function after(state: MigrationHome, subscriptions: Subscription[], plan: MigrationPlan): { home: MigrationHome; subscriptions: Subscription[] } {
  const uses = new Map(opsOf(plan, 'space-use').map((o) => [o.space, o.use]))
  return {
    home: {
      ...state,
      spaces: state.spaces.map((s) => (uses.has(s.id) ? { ...s, use: uses.get(s.id) } : s)),
      existing: [...state.existing, ...opsOf(plan, 'subscription-folder').map((o) => o.dir)],
      shared: [...(state.shared ?? []), ...opsOf(plan, 'share-chats').map((o) => `${o.provider}:${o.from}`)],
    },
    subscriptions: [...subscriptions, ...opsOf(plan, 'subscription').map((o) => o.subscription)],
  }
}

const neverMoves = (plan: MigrationPlan) => {
  for (const op of ['account-folder', 'main-folder', 'move-session', 'copy-config', 'rename', 'record', 'ledger'] as const) expect(opsOf(plan, op)).toEqual([])
}

describe('the layout run: one folder per subscription', () => {
  it('a login-model home, two agents on one login: one subscription, one folder, no chat moved, no config copied', () => {
    // The records run first: the main space's agent adopts the login's folders, the other gets empty ones of its own.
    const before = home({
      agents: [{ id: 'ada', name: 'Ada', runtime: false, record: null }, { id: 'bo', name: 'Bo', runtime: false, record: null }],
      spaces: [space('m', 'ada', { main: true }), space('b', 'bo')],
      sessions: [{ sessionId: 's1', spaceId: 'b', provider: 'claude', providerSessionId: 's1', loginId: null }],
      existing: withChats(...Object.values(homeLogin.configDirs)),
    })
    const records = planRuntimeMigration(before)
    expect(records.ops.filter((o) => o.op === 'copy-config' || o.op === 'move-session')).toEqual([])
    expect(records.agents.find((a) => a.id === 'bo')?.signInNeeded).toEqual([])
    expect(records.ops.filter((o) => o.op === 'mkdir').map((o) => (o as { dir: string }).dir)).toEqual(Object.values(dirsOf(normalize(`${A}/bo`))))
    const written = records.ops.flatMap((o) => (o.op === 'record' ? [o.record] : []))

    const state = home({
      ...before,
      agents: written.map(agent),
      // The base run in force moved Bo off the home login onto folders of its own.
      fromLogin: { bo: 'home' },
      existing: [...before.existing, ...Object.values(dirsOf(normalize(`${A}/bo`)))],
    })
    const plan = planSubscriptionFolders(state, [], probeOf({ [homeLogin.configDirs.claude]: 'me@example.com' }), SINCE)
    const sub = subscriptionOf(plan, 'claude', 'me@example.com')
    expect(opsOf(plan, 'subscription').filter((o) => o.subscription.cli === 'claude')).toHaveLength(1)
    expect(opsOf(plan, 'subscription-folder').filter((o) => o.provider === 'claude')).toEqual([
      { op: 'subscription-folder', subscription: sub.id, provider: 'claude', dir: subDir(sub.id, 'claude') },
    ])
    expect(opsOf(plan, 'space-use').map((o) => [o.space, o.use.claude])).toEqual([['m', sub.id], ['b', sub.id]])
    expect(opsOf(plan, 'space-use').find((o) => o.space === 'b')).toMatchObject({ before: { claude: homeLogin.configDirs.claude }, after: { claude: subDir(sub.id, 'claude') } })
    neverMoves(plan)
  })

  it('a 0.27 home: the main folder is the source and the space gets its choice', () => {
    const ada = record('ada')
    const main = ada.harnesses.claude!.configDir
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true })], existing: withChats(main) })
    const plan = planSubscriptionFolders(state, [], probeOf({ [main]: 'ada@example.com' }), SINCE)
    const sub = subscriptionOf(plan, 'claude', 'ada@example.com')
    expect(opsOf(plan, 'space-use')).toEqual([{ op: 'space-use', space: 'm', use: { claude: sub.id, codex: expect.stringMatching(/^sub-/), qwen: null }, before: { claude: main, codex: ada.harnesses.codex!.configDir, qwen: ada.harnesses.qwen!.configDir }, after: { claude: subDir(sub.id, 'claude'), codex: expect.stringContaining('codex-config') } }])
    expect(opsOf(plan, 'subscription-folder').filter((o) => o.provider === 'claude')).toEqual([{ op: 'subscription-folder', subscription: sub.id, provider: 'claude', dir: subDir(sub.id, 'claude') }])
    expect(opsOf(plan, 'share-chats')).toEqual([{ op: 'share-chats', provider: 'claude', from: main }])
    neverMoves(plan)
  })

  it("an alpha.1 home: two agents' account folders of one subscription become one folder; both share their chats", () => {
    const sub = signin('sub-aaaaaaaaaaaa', 'claude', 'me@example.com')
    const use = { claude: sub.id, codex: null, qwen: null }
    const ada = record('ada', { accounts: { claude: { [sub.id]: { configDir: accountDir('ada', sub.id) } } } })
    const bo = record('bo', { accounts: { claude: { [sub.id]: { configDir: accountDir('bo', sub.id) } } } })
    const state = home({
      agents: [agent(ada), agent(bo)],
      spaces: [space('m', 'ada', { main: true, use }), space('b', 'bo', { use })],
      existing: withChats(accountDir('ada', sub.id), accountDir('bo', sub.id)),
    })
    const plan = planSubscriptionFolders(state, [sub], probeOf({}), SINCE)
    expect(opsOf(plan, 'subscription-folder')).toEqual([{ op: 'subscription-folder', subscription: sub.id, provider: 'claude', dir: subDir(sub.id, 'claude') }])
    expect(opsOf(plan, 'share-chats').map((o) => o.from)).toEqual([accountDir('ada', sub.id), accountDir('bo', sub.id)])
    expect(opsOf(plan, 'space-use')).toEqual([])
    expect(opsOf(plan, 'subscription')).toEqual([])
    neverMoves(plan)
  })

  it('both layouts in one home: an alpha.1 account folder and a 0.27 main folder', () => {
    const sub = signin('sub-aaaaaaaaaaaa', 'claude', 'me@example.com')
    const ada = record('ada', { accounts: { claude: { [sub.id]: { configDir: accountDir('ada', sub.id) } } } })
    const bo = record('bo')
    const boMain = bo.harnesses.claude!.configDir
    const state = home({
      agents: [agent(ada), agent(bo)],
      spaces: [space('m', 'ada', { main: true, use: { claude: sub.id, codex: null, qwen: null } }), space('b', 'bo')],
      existing: withChats(accountDir('ada', sub.id), boMain),
    })
    const plan = planSubscriptionFolders(state, [sub], probeOf({ [boMain]: 'bo@example.com' }), SINCE)
    const boSub = subscriptionOf(plan, 'claude', 'bo@example.com')
    expect(opsOf(plan, 'subscription-folder').filter((o) => o.provider === 'claude').map((o) => o.subscription)).toEqual([sub.id, boSub.id])
    expect(opsOf(plan, 'space-use').map((o) => [o.space, o.use.claude])).toEqual([['b', boSub.id]])
  })

  it('the same account in two layouts is one subscription: the 0.27 folder joins the alpha.1 one', () => {
    const sub = signin('sub-aaaaaaaaaaaa', 'claude', 'me@example.com')
    const ada = record('ada', { accounts: { claude: { [sub.id]: { configDir: accountDir('ada', sub.id) } } } })
    const bo = record('bo')
    const boMain = bo.harnesses.claude!.configDir
    const state = home({
      agents: [agent(ada), agent(bo)],
      spaces: [space('m', 'ada', { main: true, use: { claude: sub.id, codex: null, qwen: null } }), space('b', 'bo')],
      existing: withChats(accountDir('ada', sub.id), boMain),
    })
    const plan = planSubscriptionFolders(state, [sub], probeOf({ [boMain]: 'Me@Example.com' }), SINCE)
    expect(opsOf(plan, 'subscription').filter((o) => o.subscription.cli === 'claude')).toEqual([])
    expect(opsOf(plan, 'subscription-folder').filter((o) => o.provider === 'claude')).toEqual([{ op: 'subscription-folder', subscription: sub.id, provider: 'claude', dir: subDir(sub.id, 'claude') }])
  })

  it("a space on another login than its agent's: that login's folder is its source", () => {
    const ada = record('ada', { login: 'home' }, homeLogin.configDirs)
    const work = workLogin.configDirs.claude
    const state = home({
      logins: [homeLogin, workLogin],
      agents: [agent(ada)],
      spaces: [space('m', 'ada', { main: true }), space('wk', 'ada', { login: 'work' })],
      existing: withChats(...Object.values(homeLogin.configDirs), ...Object.values(workLogin.configDirs)),
    })
    const plan = planSubscriptionFolders(state, [], probeOf({ [homeLogin.configDirs.claude]: 'me@example.com', [work]: 'work@example.com' }), SINCE)
    const workSub = subscriptionOf(plan, 'claude', 'work@example.com')
    expect(opsOf(plan, 'space-use').find((o) => o.space === 'wk')?.use.claude).toBe(workSub.id)
    expect(opsOf(plan, 'subscription-folder').map((o) => o.subscription)).toContain(workSub.id)
    expect(opsOf(plan, 'share-chats').map((o) => o.from)).toContain(work)
  })

  it('token and API subscriptions get a folder without a sign-in source, their config from the main folders', () => {
    const token: Subscription = { id: 'sub-token0000001', cli: 'claude', kind: 'token', name: 'Max', label: null, who: null, since: SINCE }
    const api: Subscription = { id: 'sub-api000000001', cli: 'qwen', kind: 'api', name: 'Qwen', label: null, who: null, since: SINCE, endpoint: { baseUrl: 'https://example.com', model: 'q' } }
    const ada = record('ada')
    const state = home({
      agents: [agent(ada)],
      spaces: [space('m', 'ada', { main: true, use: { claude: token.id, codex: null, qwen: api.id } })],
      existing: withChats(ada.harnesses.claude!.configDir, ada.harnesses.qwen!.configDir),
    })
    const plan = planSubscriptionFolders(state, [token, api], probeOf({}), SINCE)
    expect(opsOf(plan, 'subscription-folder')).toEqual([
      { op: 'subscription-folder', subscription: token.id, provider: 'claude', dir: subDir(token.id, 'claude') },
      { op: 'subscription-folder', subscription: api.id, provider: 'qwen', dir: subDir(api.id, 'qwen') },
    ])
    expect(plan.subscriptions?.every((s) => !s.signInNeeded)).toBe(true)
  })

  it('Codex and Qwen get the same ops as Claude Code', () => {
    const api: Subscription = { id: 'sub-api000000001', cli: 'qwen', kind: 'api', name: 'Qwen', label: null, who: null, since: SINCE, endpoint: { baseUrl: 'https://example.com', model: 'q' } }
    const ada = record('ada', { use: { claude: 'own', codex: 'own', qwen: api.id } })
    const codex = ada.harnesses.codex!.configDir
    const qwen = ada.harnesses.qwen!.configDir
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true })], existing: withChats(codex, qwen) })
    const plan = planSubscriptionFolders(state, [api], probeOf({ [codex]: 'ada@example.org' }), SINCE)
    const codexSub = subscriptionOf(plan, 'codex', 'ada@example.org')
    expect(opsOf(plan, 'space-use')[0].use).toEqual({ claude: expect.stringMatching(/^sub-/), codex: codexSub.id, qwen: api.id })
    expect(opsOf(plan, 'subscription-folder').filter((o) => o.provider !== 'claude')).toEqual([
      { op: 'subscription-folder', subscription: api.id, provider: 'qwen', dir: subDir(api.id, 'qwen') },
      { op: 'subscription-folder', subscription: codexSub.id, provider: 'codex', dir: subDir(codexSub.id, 'codex') },
    ])
    expect(opsOf(plan, 'share-chats')).toEqual([{ op: 'share-chats', provider: 'codex', from: codex }, { op: 'share-chats', provider: 'qwen', from: qwen }])
  })

  it('every browser sign-in signs in once in its new folder, on every OS: nothing is carried; a token or an API needs none', () => {
    const token: Subscription = { id: 'sub-token0000001', cli: 'claude', kind: 'token', name: 'Max', label: null, who: null, since: SINCE }
    const ada = record('ada')
    const bo = record('bo')
    const codex = ada.harnesses.codex!.configDir
    for (const os of ['linux', 'darwin', 'win32']) {
      const state = home({ os, agents: [agent(ada), agent(bo)], spaces: [space('m', 'ada', { main: true }), space('t', 'bo', { use: { claude: token.id, codex: null, qwen: null } })], existing: withChats(ada.harnesses.claude!.configDir, codex) })
      const plan = planSubscriptionFolders(state, [token], probeOf({ [ada.harnesses.claude!.configDir]: 'ada@example.com', [codex]: 'ada@example.org' }), SINCE)
      expect(plan.subscriptions?.map((s) => [s.cli, s.agent, s.signInNeeded])).toEqual([['claude', 'bo', false], ['claude', 'ada', true], ['codex', 'ada', true]])
    }
  })

  it('a subscription that is gone: its old folder is still shared, it gets no folder', () => {
    const gone = 'sub-gone00000001'
    const ada = record('ada', { accounts: { claude: { [gone]: { configDir: accountDir('ada', gone) } } } })
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true, use: { claude: null, codex: null, qwen: null } })], existing: withChats(accountDir('ada', gone), accountDir('ada', 'sub-gone00000002')) })
    const plan = planSubscriptionFolders(state, [], probeOf({}), SINCE)
    expect(opsOf(plan, 'share-chats').map((o) => o.from)).toEqual([accountDir('ada', gone), accountDir('ada', 'sub-gone00000002')])
    expect(opsOf(plan, 'subscription-folder')).toEqual([])
  })

  it('a space bound after an alpha.1 step gets a browser sign-in to sign in to, its fresh main folder never probed (macOS answers through the keychain of the folder that left)', () => {
    const ada = record('ada')
    const main = ada.harnesses.claude!.configDir
    const probes: string[] = []
    const state = home({ os: 'darwin', agents: [agent(ada)], spaces: [space('x', 'ada')], stepped: ['ada'], existing: withChats(main) })
    const plan = planSubscriptionFolders(state, [], (cli, folder) => { probes.push(`${cli} ${folder}`); return { email: null, plan: null } }, SINCE)
    expect(probes).toEqual([])
    const made = opsOf(plan, 'subscription').map((o) => o.subscription)
    expect(made.map((sub) => [sub.cli, sub.who])).toEqual([['claude', null], ['codex', null]])
    expect(opsOf(plan, 'space-use')).toEqual([expect.objectContaining({ space: 'x', use: { claude: made[0].id, codex: made[1].id, qwen: null } })])
  })

  it('a subscription with no old folder (one added on this version) needs no run: the boot makes its folder', () => {
    const token: Subscription = { id: 'sub-token0000001', cli: 'claude', kind: 'token', name: 'Max', label: null, who: null, since: SINCE }
    const fresh = signin('sub-fresh0000001', 'codex', 'new@example.org')
    const ada = record('ada')
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true, use: { claude: null, codex: null, qwen: null } })] })
    expect(planSubscriptionFolders(state, [token, fresh], probeOf({}), SINCE).ops).toEqual([])
  })

  it('every CLI a space ran without a subscription gets one: a sign-in nobody is signed in to becomes a browser sign-in to sign in to', () => {
    const api: Subscription = { id: 'sub-api000000001', cli: 'qwen', kind: 'api', name: 'Qwen', label: null, who: null, since: SINCE, endpoint: { baseUrl: 'https://example.com', model: 'q' } }
    const ada = record('ada', { use: { claude: 'own', codex: 'own', qwen: api.id } })
    const bo = record('bo', { use: { claude: 'own', codex: 'own', qwen: null } })
    const state = home({ agents: [agent(ada), agent(bo)], spaces: [space('m', 'ada', { main: true }), space('b', 'bo')] })
    // Claude Code can't say who is signed in (undefined), Codex is signed in to nothing (null).
    const plan = planSubscriptionFolders(state, [api], (cli) => (cli === 'claude' ? undefined : null), SINCE)
    const made = opsOf(plan, 'subscription').map((o) => o.subscription)
    // An account nobody can name is one placeholder per CLI, whichever folder it was in.
    expect(made.map((sub) => [sub.cli, sub.kind, sub.name, sub.who])).toEqual([
      ['claude', 'signin', 'Claude Code subscription', null], ['codex', 'signin', 'Codex subscription', null],
    ])
    const uses = Object.fromEntries(opsOf(plan, 'space-use').map((o) => [o.space, o.use]))
    expect(uses.m).toEqual({ claude: made[0].id, codex: made[1].id, qwen: api.id })
    // Qwen Code runs on an API only: one that names none has none to run on.
    expect(uses.b).toEqual({ claude: made[0].id, codex: made[1].id, qwen: null })
    expect(plan.subscriptions?.filter((need) => need.cli !== 'qwen').every((need) => need.signInNeeded)).toBe(true)
  })

  it('an alpha.1 home of three agents on their own Codex sign-ins, no account known: one Codex subscription for all their spaces, none left without a space', () => {
    const sub = signin('sub-aaaaaaaaaaaa', 'claude', 'me@example.com')
    const use = { claude: sub.id, codex: 'own', qwen: null }
    const records = ['ada', 'bo', 'cy'].map((id) => record(id, { use, accounts: { claude: { [sub.id]: { configDir: accountDir(id, sub.id) } } } }))
    const state = home({
      os: 'darwin',
      agents: records.map(agent),
      spaces: [space('m', 'ada', { main: true }), space('a2', 'ada'), space('b1', 'bo'), space('b2', 'bo'), space('c1', 'cy'), space('c2', 'cy')],
      // The alpha.1 step ran for all three: their main folders are fresh and never probed.
      stepped: ['ada', 'bo', 'cy'],
      existing: withChats(...records.map((r) => r.harnesses.codex!.configDir), ...records.map((r) => accountDir(r.agentId, sub.id))),
    })
    const plan = planSubscriptionFolders(state, [sub], () => null, SINCE)
    const made = opsOf(plan, 'subscription').map((o) => o.subscription)
    expect(made.map((item) => [item.cli, item.name, item.who])).toEqual([['codex', 'Codex subscription', null]])
    expect(opsOf(plan, 'space-use').map((o) => [o.space, o.use])).toEqual(
      ['m', 'a2', 'b1', 'b2', 'c1', 'c2'].map((id) => [id, { claude: sub.id, codex: made[0].id, qwen: null }]),
    )
    expect(opsOf(plan, 'subscription-folder').map((o) => [o.provider, o.subscription])).toEqual([['claude', sub.id], ['codex', made[0].id]])
    // No subscription the plan makes is left without a space.
    const named = new Set(opsOf(plan, 'space-use').flatMap((o) => Object.values(o.use)))
    expect(made.filter((item) => !named.has(item.id))).toEqual([])
  })

  it('a second plan reuses the one placeholder of a CLI for a space bound since', () => {
    const ada = record('ada')
    const bo = record('bo')
    const state = home({ agents: [agent(ada), agent(bo)], spaces: [space('m', 'ada', { main: true })], stepped: ['ada', 'bo'] })
    const first = planSubscriptionFolders(state, [], () => null, SINCE)
    const next = after(state, [], first)
    const bound = { ...next.home, spaces: [...next.home.spaces, space('b', 'bo')] }
    const again = planSubscriptionFolders(bound, next.subscriptions, () => null, SINCE)
    expect(opsOf(again, 'subscription')).toEqual([])
    expect(opsOf(again, 'space-use').map((o) => o.use)).toEqual(opsOf(first, 'space-use').map((o) => o.use))
  })

  it('a placeholder signed in since names its account: a later plan gives a space bound since a new placeholder, never that account', () => {
    const ada = record('ada')
    const bo = record('bo')
    const state = home({ agents: [agent(ada), agent(bo)], spaces: [space('m', 'ada', { main: true })], stepped: ['ada', 'bo'] })
    const first = planSubscriptionFolders(state, [], () => null, SINCE)
    const next = after(state, [], first)
    const codex = opsOf(first, 'subscription').find((o) => o.subscription.cli === 'codex')!.subscription
    // The user signed in to it since: the store names the account now.
    const subscriptions = next.subscriptions.map((sub) => (sub.id === codex.id ? { ...sub, who: 'me@example.org', name: 'ChatGPT Plus · me@example.org' } : sub))
    const bound = { ...next.home, spaces: [...next.home.spaces, space('b', 'bo')] }
    const again = planSubscriptionFolders(bound, subscriptions, () => null, SINCE)
    const made = opsOf(again, 'subscription').map((o) => o.subscription)
    expect(made.map((sub) => [sub.cli, sub.name, sub.who])).toEqual([['codex', 'Codex subscription', null]])
    expect(made[0].id).not.toBe(codex.id)
    const claude = opsOf(first, 'subscription').find((o) => o.subscription.cli === 'claude')!.subscription
    expect(opsOf(again, 'space-use').map((o) => o.use)).toEqual([{ claude: claude.id, codex: made[0].id, qwen: null }])
  })

  it('a folder without chats is not shared', () => {
    const ada = record('ada')
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true, use: { claude: null, codex: null, qwen: null } })], existing: Object.values(ada.harnesses).map((h) => h.configDir) })
    expect(planSubscriptionFolders(state, [], probeOf({}), SINCE).ops).toEqual([])
  })

  it('a second plan is empty; a space bound since gets its subscriptions, and no old folder is shared again', () => {
    const sub = signin('sub-aaaaaaaaaaaa', 'claude', 'me@example.com')
    const ada = record('ada', { accounts: { claude: { [sub.id]: { configDir: accountDir('ada', sub.id) } } } })
    const bo = record('bo')
    const boMain = bo.harnesses.claude!.configDir
    const state = home({
      agents: [agent(ada), agent(bo)],
      spaces: [space('m', 'ada', { main: true, use: { claude: sub.id, codex: null, qwen: null } }), space('b', 'bo')],
      existing: withChats(accountDir('ada', sub.id), boMain),
    })
    const probe = probeOf({ [boMain]: 'bo@example.com' })
    const first = planSubscriptionFolders(state, [sub], probe, SINCE)
    const next = after(state, [sub], first)
    expect(planSubscriptionFolders(next.home, next.subscriptions, probe, SINCE).ops).toEqual([])

    const bound = { ...next.home, spaces: [...next.home.spaces, space('c', 'bo')] }
    const again = planSubscriptionFolders(bound, next.subscriptions, probe, SINCE)
    const b = opsOf(first, 'space-use').find((o) => o.space === 'b')!
    expect(again.ops).toEqual([{ op: 'space-use', space: 'c', use: b.use, before: b.before, after: b.after }])
  })
})
