import { describe, it, expect } from 'vitest'
import { join } from 'node:path'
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
import type { CredentialFacts } from '../src/domain/subscription-folders.js'
import type { Subscription } from '../src/domain/subscription.js'

// The layout run (domain/runtime-migration.ts planSubscriptionFolders): from any layout of before (the login model, 0.27's
// main folders, alpha.1's account folders) one folder per subscription and CLI, its sign-in carried from the freshest
// old folder, every old folder's chats shared, each space without a choice given one. Nothing is renamed or moved.

const H = '/h'
const A = `${H}/agents`
const SINCE = '2026-12-09T00:00:00Z'
const dirsOf = (base: string): Record<ProviderId, string> => ({ claude: `${base}/claude-config`, codex: `${base}/codex-config`, qwen: `${base}/qwen-config` })
const homeLogin: HomeLogin = { id: 'home', label: 'My login', configDirs: dirsOf(H), signedIn: ['claude', 'codex'] }
const workLogin: HomeLogin = { id: 'work', label: 'Work', configDirs: dirsOf(`${H}/logins/work`), signedIn: ['claude'] }
const subDir = (sub: string, cli: ProviderId) => join(H, 'subscriptions', sub, `${cli}-config`)
const accountDir = (agent: string, sub: string, cli: ProviderId = 'claude') => `${A}/${agent}/accounts/${sub}/${cli}-config`
const space = (id: string, agent: string | null, extra: Partial<HomeSpace> = {}): HomeSpace => ({ id, name: id.toUpperCase(), main: false, agent, login: null, ...extra })
const signin = (id: string, cli: 'claude' | 'codex', who: string): Subscription => ({ id, cli, kind: 'signin', name: who, label: null, who, since: SINCE })

/** A v2 record; its main folders under agents/<id> unless `main` names others. */
function record(id: string, extra: Partial<AgentRecordV2> = {}, main?: Record<ProviderId, string>): AgentRecordV2 {
  const made = newAgentRecord({ agentId: id, folder: `${A}/${id}`, skills: 'all', use: { claude: 'own', codex: 'own', qwen: null } })
  return { ...made, ...(main ? { harnesses: { claude: { configDir: main.claude }, codex: { configDir: main.codex }, qwen: { configDir: main.qwen } } } : {}), ...extra }
}
const agent = (r: AgentRecordV2): HomeAgent => ({ id: r.agentId, name: r.agentId[0].toUpperCase() + r.agentId.slice(1), runtime: true, record: r })

function home(extra: Partial<MigrationHome>): MigrationHome {
  return { os: 'linux', agentsDir: A, logins: [homeLogin], defaultLogin: 'home', agents: [], spaces: [], sessions: [], chrome: false, existing: [], taken: [], held: [], ...extra }
}

/** Folders with their chat folders, as the home lists what is there. */
const withChats = (...dirs: string[]) => dirs.flatMap((dir) => [dir, `${dir}/projects`, `${dir}/sessions`])

/** The CLI names an account for a folder in `who`; any other folder is not signed in. */
const probeOf = (who: Record<string, string>) => (_cli: 'claude' | 'codex', folder: string): MigrationAccount | null =>
  who[folder] ? { email: who[folder], plan: 'max' } : null
/** A credential in each folder named, with its refresh time. */
const factsOf = (refreshed: Record<string, number>) => (_cli: ProviderId, folder: string): CredentialFacts | null =>
  folder in refreshed ? { refreshedAt: refreshed[folder], mtime: refreshed[folder] } : null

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
      carried: [...(state.carried ?? []), ...opsOf(plan, 'subscription-folder').map((o) => o.dir)],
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
    expect(records.ops.filter((o) => o.op === 'mkdir').map((o) => (o as { dir: string }).dir)).toEqual(Object.values(dirsOf(`${A}/bo`)))
    const written = records.ops.flatMap((o) => (o.op === 'record' ? [o.record] : []))

    const state = home({
      ...before,
      agents: written.map(agent),
      // The base run in force moved Bo off the home login onto folders of its own.
      fromLogin: { bo: 'home' },
      existing: [...before.existing, ...Object.values(dirsOf(`${A}/bo`))],
    })
    const plan = planSubscriptionFolders(state, [], probeOf({ [homeLogin.configDirs.claude]: 'me@example.com' }), factsOf({ [homeLogin.configDirs.claude]: 10 }), SINCE)
    const sub = subscriptionOf(plan, 'claude', 'me@example.com')
    expect(opsOf(plan, 'subscription')).toHaveLength(1)
    expect(opsOf(plan, 'subscription-folder').filter((o) => o.provider === 'claude')).toEqual([
      { op: 'subscription-folder', subscription: sub.id, provider: 'claude', dir: subDir(sub.id, 'claude'), signInFrom: homeLogin.configDirs.claude, configFrom: [homeLogin.configDirs.claude] },
    ])
    expect(opsOf(plan, 'space-use').map((o) => [o.space, o.use.claude])).toEqual([['m', sub.id], ['b', sub.id]])
    expect(opsOf(plan, 'space-use').find((o) => o.space === 'b')).toMatchObject({ before: { claude: homeLogin.configDirs.claude }, after: { claude: subDir(sub.id, 'claude') } })
    neverMoves(plan)
  })

  it("a kind-B agent's empty folders get the user's config of its login's folders, once", () => {
    const bo = record('bo')
    const state = home({
      agents: [agent(record('ada', {}, homeLogin.configDirs)), agent(bo)],
      spaces: [space('m', 'ada', { main: true, use: { claude: null, codex: null, qwen: null } }), space('b', 'bo', { use: { claude: null, codex: null, qwen: null } })],
      fromLogin: { bo: 'home' },
      existing: [...Object.values(homeLogin.configDirs), ...Object.values(bo.harnesses).map((h) => h.configDir)],
    })
    const plan = planSubscriptionFolders(state, [], probeOf({}), factsOf({}), SINCE)
    expect(opsOf(plan, 'carry-config')).toEqual((['claude', 'codex', 'qwen'] as const).map((cli) => ({ op: 'carry-config', provider: cli, from: [homeLogin.configDirs[cli]], to: bo.harnesses[cli]!.configDir })))
    const again = planSubscriptionFolders({ ...state, carried: Object.values(bo.harnesses).map((h) => h.configDir) }, [], probeOf({}), factsOf({}), SINCE)
    expect(opsOf(again, 'carry-config')).toEqual([])
  })

  it('a 0.27 home: the main folder is the source and the space gets its choice', () => {
    const ada = record('ada')
    const main = ada.harnesses.claude!.configDir
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true })], existing: withChats(main) })
    const plan = planSubscriptionFolders(state, [], probeOf({ [main]: 'ada@example.com' }), factsOf({ [main]: 1 }), SINCE)
    const sub = subscriptionOf(plan, 'claude', 'ada@example.com')
    expect(opsOf(plan, 'space-use')).toEqual([{ op: 'space-use', space: 'm', use: { claude: sub.id, codex: null, qwen: null }, before: { claude: main, codex: ada.harnesses.codex!.configDir, qwen: ada.harnesses.qwen!.configDir }, after: { claude: subDir(sub.id, 'claude') } }])
    expect(opsOf(plan, 'subscription-folder')).toEqual([{ op: 'subscription-folder', subscription: sub.id, provider: 'claude', dir: subDir(sub.id, 'claude'), signInFrom: main, configFrom: [main] }])
    expect(opsOf(plan, 'share-chats')).toEqual([{ op: 'share-chats', provider: 'claude', from: main }])
    neverMoves(plan)
  })

  it("an alpha.1 home: two agents' account folders of one subscription become one folder with the freshest sign-in", () => {
    const sub = signin('sub-aaaaaaaaaaaa', 'claude', 'me@example.com')
    const use = { claude: sub.id, codex: null, qwen: null }
    const ada = record('ada', { accounts: { claude: { [sub.id]: { configDir: accountDir('ada', sub.id) } } } })
    const bo = record('bo', { accounts: { claude: { [sub.id]: { configDir: accountDir('bo', sub.id) } } } })
    const state = home({
      agents: [agent(ada), agent(bo)],
      spaces: [space('m', 'ada', { main: true, use }), space('b', 'bo', { use })],
      existing: withChats(accountDir('ada', sub.id), accountDir('bo', sub.id)),
    })
    const plan = planSubscriptionFolders(state, [sub], probeOf({}), factsOf({ [accountDir('ada', sub.id)]: 100, [accountDir('bo', sub.id)]: 200 }), SINCE)
    expect(opsOf(plan, 'subscription-folder')).toEqual([{
      op: 'subscription-folder', subscription: sub.id, provider: 'claude', dir: subDir(sub.id, 'claude'), signInFrom: accountDir('bo', sub.id), configFrom: [accountDir('ada', sub.id), accountDir('bo', sub.id)],
    }])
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
    const plan = planSubscriptionFolders(state, [sub], probeOf({ [boMain]: 'bo@example.com' }), factsOf({ [accountDir('ada', sub.id)]: 1, [boMain]: 1 }), SINCE)
    const boSub = subscriptionOf(plan, 'claude', 'bo@example.com')
    expect(opsOf(plan, 'subscription-folder').map((o) => [o.subscription, o.signInFrom])).toEqual([[sub.id, accountDir('ada', sub.id)], [boSub.id, boMain]])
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
    const plan = planSubscriptionFolders(state, [sub], probeOf({ [boMain]: 'Me@Example.com' }), factsOf({ [accountDir('ada', sub.id)]: 1, [boMain]: 5 }), SINCE)
    expect(opsOf(plan, 'subscription')).toEqual([])
    expect(opsOf(plan, 'subscription-folder')).toEqual([{ op: 'subscription-folder', subscription: sub.id, provider: 'claude', dir: subDir(sub.id, 'claude'), signInFrom: boMain, configFrom: [accountDir('ada', sub.id), boMain] }])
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
    const plan = planSubscriptionFolders(state, [], probeOf({ [homeLogin.configDirs.claude]: 'me@example.com', [work]: 'work@example.com' }), factsOf({ [homeLogin.configDirs.claude]: 1, [work]: 1 }), SINCE)
    const workSub = subscriptionOf(plan, 'claude', 'work@example.com')
    expect(opsOf(plan, 'space-use').find((o) => o.space === 'wk')?.use.claude).toBe(workSub.id)
    expect(opsOf(plan, 'subscription-folder').find((o) => o.subscription === workSub.id)?.signInFrom).toBe(work)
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
    const plan = planSubscriptionFolders(state, [token, api], probeOf({}), factsOf({ [ada.harnesses.claude!.configDir]: 1 }), SINCE)
    expect(opsOf(plan, 'subscription-folder')).toEqual([
      { op: 'subscription-folder', subscription: token.id, provider: 'claude', dir: subDir(token.id, 'claude'), signInFrom: null, configFrom: [ada.harnesses.claude!.configDir] },
      { op: 'subscription-folder', subscription: api.id, provider: 'qwen', dir: subDir(api.id, 'qwen'), signInFrom: null, configFrom: [ada.harnesses.qwen!.configDir] },
    ])
    expect(plan.subscriptions?.every((s) => !s.signInNeeded)).toBe(true)
  })

  it('Codex and Qwen get the same ops as Claude Code', () => {
    const api: Subscription = { id: 'sub-api000000001', cli: 'qwen', kind: 'api', name: 'Qwen', label: null, who: null, since: SINCE, endpoint: { baseUrl: 'https://example.com', model: 'q' } }
    const ada = record('ada', { use: { claude: 'own', codex: 'own', qwen: api.id } })
    const codex = ada.harnesses.codex!.configDir
    const qwen = ada.harnesses.qwen!.configDir
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true })], existing: withChats(codex, qwen) })
    const plan = planSubscriptionFolders(state, [api], probeOf({ [codex]: 'ada@example.org' }), factsOf({ [codex]: 3 }), SINCE)
    const codexSub = subscriptionOf(plan, 'codex', 'ada@example.org')
    expect(opsOf(plan, 'space-use')[0].use).toEqual({ claude: null, codex: codexSub.id, qwen: api.id })
    expect(opsOf(plan, 'subscription-folder')).toEqual([
      { op: 'subscription-folder', subscription: api.id, provider: 'qwen', dir: subDir(api.id, 'qwen'), signInFrom: null, configFrom: [qwen] },
      { op: 'subscription-folder', subscription: codexSub.id, provider: 'codex', dir: subDir(codexSub.id, 'codex'), signInFrom: codex, configFrom: [codex] },
    ])
    expect(opsOf(plan, 'share-chats')).toEqual([{ op: 'share-chats', provider: 'codex', from: codex }, { op: 'share-chats', provider: 'qwen', from: qwen }])
  })

  it('on macOS a Claude Code subscription signs in once more (its keychain entry names the folder); a Codex one does not', () => {
    const ada = record('ada')
    const claude = ada.harnesses.claude!.configDir
    const codex = ada.harnesses.codex!.configDir
    const state = home({ os: 'darwin', agents: [agent(ada)], spaces: [space('m', 'ada', { main: true })], existing: withChats(claude, codex) })
    const plan = planSubscriptionFolders(state, [], probeOf({ [claude]: 'ada@example.com', [codex]: 'ada@example.org' }), factsOf({ [codex]: 1 }), SINCE)
    expect(plan.subscriptions?.map((s) => [s.cli, s.agent, s.signInNeeded])).toEqual([['claude', 'ada', true], ['codex', 'ada', false]])
  })

  it('a subscription that is gone: its old folder is still shared, it gets no folder', () => {
    const gone = 'sub-gone00000001'
    const ada = record('ada', { accounts: { claude: { [gone]: { configDir: accountDir('ada', gone) } } } })
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true, use: { claude: null, codex: null, qwen: null } })], existing: withChats(accountDir('ada', gone), accountDir('ada', 'sub-gone00000002')) })
    const plan = planSubscriptionFolders(state, [], probeOf({}), factsOf({}), SINCE)
    expect(opsOf(plan, 'share-chats').map((o) => o.from)).toEqual([accountDir('ada', gone), accountDir('ada', 'sub-gone00000002')])
    expect(opsOf(plan, 'subscription-folder')).toEqual([])
  })

  it('a space bound after an alpha.1 step: the fresh main folder is never probed (macOS answers through the keychain of the folder that left)', () => {
    const ada = record('ada')
    const main = ada.harnesses.claude!.configDir
    const probes: string[] = []
    const state = home({ os: 'darwin', agents: [agent(ada)], spaces: [space('x', 'ada')], stepped: ['ada'], existing: withChats(main) })
    const plan = planSubscriptionFolders(state, [], (cli, folder) => { probes.push(`${cli} ${folder}`); return { email: null, plan: null } }, factsOf({}), SINCE)
    expect(probes).toEqual([])
    expect(opsOf(plan, 'space-use')).toEqual([expect.objectContaining({ space: 'x', use: { claude: null, codex: null, qwen: null } })])
  })

  it('a subscription with no old folder (one added on this version) needs no run: the boot makes its folder', () => {
    const token: Subscription = { id: 'sub-token0000001', cli: 'claude', kind: 'token', name: 'Max', label: null, who: null, since: SINCE }
    const fresh = signin('sub-fresh0000001', 'codex', 'new@example.org')
    const ada = record('ada')
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true, use: { claude: null, codex: null, qwen: null } })] })
    expect(planSubscriptionFolders(state, [token, fresh], probeOf({}), factsOf({}), SINCE).ops).toEqual([])
  })

  it('a subscription folder the boot made empty still gets its sign-in and config: only a run in force that carried into it counts', () => {
    const ada = record('ada')
    const main = ada.harnesses.claude!.configDir
    const probe = probeOf({ [main]: 'ada@example.com' })
    const facts = factsOf({ [main]: 1 })
    const first = planSubscriptionFolders(home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true })], existing: withChats(main) }), [], probe, facts, SINCE)
    const sub = subscriptionOf(first, 'claude', 'ada@example.com')
    // The first run was refused or undone: the space has no choice again; the boot made the folder empty since.
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true })], existing: [...withChats(main), subDir(sub.id, 'claude')] })
    expect(opsOf(planSubscriptionFolders(state, [sub], probe, facts, SINCE), 'subscription-folder')).toEqual([
      { op: 'subscription-folder', subscription: sub.id, provider: 'claude', dir: subDir(sub.id, 'claude'), signInFrom: main, configFrom: [main] },
    ])
    expect(opsOf(planSubscriptionFolders({ ...state, carried: [subDir(sub.id, 'claude')] }, [sub], probe, facts, SINCE), 'subscription-folder')).toEqual([])
  })

  it('a subscription chosen after the layout run gets nothing of the main folder: no old sign-in on a new account', () => {
    const work = signin('sub-work00000001', 'claude', 'work@example.com')
    const token: Subscription = { id: 'sub-token0000001', cli: 'claude', kind: 'token', name: 'Max', label: null, who: null, since: SINCE }
    const ada = record('ada')
    const main = ada.harnesses.claude!.configDir
    const facts = factsOf({ [main]: 1 })
    const state = home({
      agents: [agent(ada)],
      spaces: [space('m', 'ada', { main: true, use: { claude: work.id, codex: null, qwen: null } }), space('t', 'ada', { use: { claude: token.id, codex: null, qwen: null } })],
      existing: withChats(main),
      laidOut: true,
    })
    expect(opsOf(planSubscriptionFolders(state, [work, token], probeOf({}), facts, SINCE), 'subscription-folder')).toEqual([])
    // Before any layout run a browser sign-in never ran in the main folder either (alpha.1 ran it in an account folder).
    expect(opsOf(planSubscriptionFolders({ ...state, laidOut: false }, [work, token], probeOf({}), facts, SINCE), 'subscription-folder').map((o) => o.subscription)).toEqual([token.id])
  })

  it('a folder without chats is not shared', () => {
    const ada = record('ada')
    const state = home({ agents: [agent(ada)], spaces: [space('m', 'ada', { main: true, use: { claude: null, codex: null, qwen: null } })], existing: Object.values(ada.harnesses).map((h) => h.configDir) })
    expect(planSubscriptionFolders(state, [], probeOf({}), factsOf({}), SINCE).ops).toEqual([])
  })

  it('a second plan is empty; a space bound since shares the folder it ran in again', () => {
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
    const facts = factsOf({ [accountDir('ada', sub.id)]: 1, [boMain]: 1 })
    const first = planSubscriptionFolders(state, [sub], probe, facts, SINCE)
    const next = after(state, [sub], first)
    expect(planSubscriptionFolders(next.home, next.subscriptions, probe, facts, SINCE).ops).toEqual([])

    const bound = { ...next.home, spaces: [...next.home.spaces, space('c', 'bo')] }
    const again = planSubscriptionFolders(bound, next.subscriptions, probe, facts, SINCE)
    const boSub = subscriptionOf(first, 'claude', 'bo@example.com')
    expect(again.ops).toEqual([
      { op: 'share-chats', provider: 'claude', from: boMain },
      { op: 'space-use', space: 'c', use: { claude: boSub.id, codex: null, qwen: null }, before: { claude: boMain, codex: bo.harnesses.codex!.configDir, qwen: bo.harnesses.qwen!.configDir }, after: { claude: subDir(boSub.id, 'claude') } },
    ])
  })
})
