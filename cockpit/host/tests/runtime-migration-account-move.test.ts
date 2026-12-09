import { describe, it, expect } from 'vitest'
import {
  migrationReport,
  planRuntimeMigration,
  type HomeAgent,
  type HomeLogin,
  type HomeSession,
  type HomeSpace,
  type MigrationAccount,
  type MigrationHome,
  type MigrationOp,
  type MigrationPlan,
} from '../src/domain/runtime-migration.js'
import { newAgentRecord, type AgentRecordV2 } from '../src/domain/agent-runtime.js'
import type { Subscription } from '../src/domain/subscription.js'
import { planSpaceSubscriptions } from './helpers/alpha1-step-plan.js'

// alpha.1's sign-in move (tests/helpers/alpha1-step-plan.ts, as alpha.1 planned it): a browser sign-in in an agent's main
// folder moves by rename into agents/<id>/accounts/<sub>/<cli>-config with its chats; the main folder starts fresh and
// serves setup-token and API spaces only. This version plans no such run any more; it resumes, takes back and undoes
// the runs alpha.1 left, which the tests below make with that planner.

const H = '/h'
const A = `${H}/agents`
const homeLogin: HomeLogin = { id: 'home', label: 'My login', configDirs: { claude: `${H}/claude-config`, codex: `${H}/codex-config`, qwen: `${H}/qwen-config` }, signedIn: [] }
const added = (id: string): HomeLogin => ({ id, label: id[0].toUpperCase() + id.slice(1), configDirs: { claude: `${H}/logins/${id}/claude-config`, codex: `${H}/logins/${id}/codex-config`, qwen: `${H}/logins/${id}/qwen-config` }, signedIn: ['claude'] })
const agent = (id: string, record: AgentRecordV2 | null = null): HomeAgent => ({ id, name: id[0].toUpperCase() + id.slice(1), runtime: record !== null, record })
const space = (id: string, agentId: string | null, extra: Partial<HomeSpace> = {}): HomeSpace => ({ id, name: id.toUpperCase(), main: false, agent: agentId, login: null, ...extra })
const session = (sessionId: string, spaceId: string | null, extra: Partial<HomeSession> = {}): HomeSession => ({ sessionId, spaceId, provider: 'claude', providerSessionId: `p-${sessionId}`, loginId: null, ...extra })
/** A record as 0.26/0.27 left it: the main folders under agents/<id>, running on their own sign-ins. */
const record27 = (id: string, extra: Partial<AgentRecordV2> = {}): AgentRecordV2 => ({ ...newAgentRecord({ agentId: id, folder: `${A}/${id}`, skills: 'all', use: { claude: 'own', codex: 'own', qwen: null } }), ...extra })
const accountDir = (id: string, sub: string, cli = 'claude') => `${A}/${id}/accounts/${sub}/${cli}-config`
const SINCE = '2026-12-09T00:00:00Z'

function home(extra: Partial<MigrationHome>): MigrationHome {
  return {
    os: 'linux', agentsDir: A, logins: [homeLogin], defaultLogin: 'home', agents: [], spaces: [], sessions: [], chrome: true,
    existing: [], taken: [], held: [], ...extra,
  }
}
const opsOf = <K extends MigrationOp['op']>(plan: MigrationPlan, op: K) => plan.ops.filter((o): o is Extract<MigrationOp, { op: K }> => o.op === op)
const signedIn = (email: string | null, plan: string | null = 'max'): MigrationAccount => ({ email, plan })
const subOf = (plan: MigrationPlan, cli: 'claude' | 'codex') => opsOf(plan, 'subscription').find((o) => o.subscription.cli === cli)!.subscription
const recordOf = (plan: MigrationPlan, id: string) => opsOf(plan, 'record').find((o) => o.record.agentId === id)!.record
/** The home after a plan: records, subscriptions and the spaces' choices as its ops leave them; its agents stepped. */
function after(state: MigrationHome, plan: MigrationPlan, subscriptions: Subscription[] = []): { home: MigrationHome; subscriptions: Subscription[] } {
  const records = new Map(opsOf(plan, 'record').map((o) => [o.record.agentId, o.record]))
  const uses = new Map(opsOf(plan, 'space-use').map((o) => [o.space, o.use]))
  return {
    home: {
      ...state,
      held: [],
      stepped: state.agents.filter((a) => a.record?.version === 2).map((a) => a.id),
      agents: state.agents.map((a) => (records.has(a.id) ? { ...a, record: records.get(a.id)! } : a)),
      spaces: state.spaces.map((s) => (uses.has(s.id) ? { ...s, use: uses.get(s.id)! } : s)),
      sessions: state.sessions.map((s) => ({ ...s, loginId: null })),
    },
    subscriptions: [...subscriptions, ...opsOf(plan, 'subscription').map((o) => o.subscription)],
  }
}

describe('the sign-in move: plan', () => {
  it('a 0.27 home signed in to Claude Code and Codex: one account-folder and one main-folder per CLI, the accounts under accounts/', () => {
    const state = home({ agents: [agent('ada', record27('ada'))], spaces: [space('m', 'ada', { main: true })], sessions: [session('c1', null)] })
    const plan = planSpaceSubscriptions(state, [], (cli) => signedIn(cli === 'claude' ? 'ada@example.com' : 'ada@example.org'), SINCE)
    const claude = subOf(plan, 'claude')
    const codex = subOf(plan, 'codex')
    expect(opsOf(plan, 'account-folder')).toEqual([
      { op: 'account-folder', agent: 'ada', provider: 'claude', subscription: claude.id, from: `${A}/ada/claude-config`, to: accountDir('ada', claude.id) },
      { op: 'account-folder', agent: 'ada', provider: 'codex', subscription: codex.id, from: `${A}/ada/codex-config`, to: accountDir('ada', codex.id, 'codex') },
    ])
    expect(opsOf(plan, 'main-folder')).toEqual([
      { op: 'main-folder', agent: 'ada', provider: 'claude', dir: `${A}/ada/claude-config`, account: accountDir('ada', claude.id) },
      { op: 'main-folder', agent: 'ada', provider: 'codex', dir: `${A}/ada/codex-config`, account: accountDir('ada', codex.id, 'codex') },
    ])
    expect(opsOf(plan, 'copy-config')).toEqual([
      { op: 'copy-config', provider: 'claude', from: accountDir('ada', claude.id), to: `${A}/ada/claude-config` },
      { op: 'copy-config', provider: 'codex', from: accountDir('ada', codex.id, 'codex'), to: `${A}/ada/codex-config` },
    ])
    expect(recordOf(plan, 'ada').accounts).toEqual({ claude: { [claude.id]: { configDir: accountDir('ada', claude.id) } }, codex: { [codex.id]: { configDir: accountDir('ada', codex.id, 'codex') } } })
    expect(recordOf(plan, 'ada').harnesses.claude?.configDir).toBe(`${A}/ada/claude-config`)
    // Its chats went with the folder: nothing moves one by one.
    expect(opsOf(plan, 'move-session')).toEqual([])
    expect(opsOf(plan, 'space-use')[0].use).toEqual({ claude: claude.id, codex: codex.id, qwen: null })
    // The order a crash can cut anywhere: subscriptions, renames, fresh folders, copies, chats, records, choices.
    const order = plan.ops.map((o) => o.op)
    expect(order).toEqual(['subscription', 'subscription', 'account-folder', 'account-folder', 'main-folder', 'main-folder', 'copy-config', 'copy-config', 'record', 'space-use'])
    expect(plan.accounts).toEqual([
      { agent: 'ada', agentName: 'Ada', cli: 'claude', subscription: claude.id, name: claude.name, moved: true, from: `${A}/ada/claude-config`, to: accountDir('ada', claude.id), signInNeeded: false },
      { agent: 'ada', agentName: 'Ada', cli: 'codex', subscription: codex.id, name: codex.name, moved: true, from: `${A}/ada/codex-config`, to: accountDir('ada', codex.id, 'codex'), signInNeeded: false },
    ])
  })

  it('a token space of the same agent: its chats go back to the fresh main folder', () => {
    const token: Subscription = { id: 'sub-token00001', cli: 'claude', kind: 'token', name: 'Token', label: null, who: null, since: SINCE }
    const state = home({
      agents: [agent('ada', record27('ada'))],
      spaces: [space('m', 'ada', { main: true }), space('t', 'ada', { use: { claude: token.id, codex: null, qwen: null } })],
      sessions: [session('c1', null), session('t1', 't')],
    })
    const plan = planSpaceSubscriptions(state, [token], (cli) => (cli === 'claude' ? signedIn('ada@example.com') : null), SINCE)
    const claude = subOf(plan, 'claude')
    expect(opsOf(plan, 'move-session')).toEqual([
      { op: 'move-session', sessionId: 't1', spaceId: 't', provider: 'claude', providerSessionId: 'p-t1', loginId: null, from: accountDir('ada', claude.id), to: `${A}/ada/claude-config` },
    ])
    expect(opsOf(plan, 'space-use').map((o) => o.space)).toEqual(['m'])
  })

  it('a 0.25 home with two logins, straight to the new model: two accounts under accounts/, main at agents/<id>, each space on its own', () => {
    const work = added('work')
    const prior = home({
      logins: [homeLogin, work], agents: [agent('ada')],
      spaces: [space('m', 'ada', { main: true }), space('w', 'ada', { login: 'work' })],
      sessions: [session('c1', null), session('w1', 'w', { loginId: 'work' })],
    })
    const base = planRuntimeMigration(prior)
    const record = opsOf(base, 'record')[0].record
    expect(record.harnesses.claude?.configDir).toBe(homeLogin.configDirs.claude)
    const state = { ...prior, agents: [agent('ada', record)] }
    const plan = planSpaceSubscriptions(state, [], (cli, dir) => (cli !== 'claude' ? null : signedIn(dir === work.configDirs.claude ? 'work@example.com' : 'me@example.com')), SINCE)
    const subs = opsOf(plan, 'subscription').map((o) => o.subscription)
    expect(subs.map((s) => s.who)).toEqual(['me@example.com', 'work@example.com'])
    expect(opsOf(plan, 'account-folder').map((o) => [o.from, o.to])).toEqual([
      [homeLogin.configDirs.claude, accountDir('ada', subs[0].id)],
      [work.configDirs.claude, accountDir('ada', subs[1].id)],
    ])
    expect(opsOf(plan, 'main-folder')).toEqual([{ op: 'main-folder', agent: 'ada', provider: 'claude', dir: `${A}/ada/claude-config`, account: accountDir('ada', subs[0].id) }])
    const next = recordOf(plan, 'ada')
    expect(next.harnesses.claude?.configDir).toBe(`${A}/ada/claude-config`)
    expect(next.harnesses.codex?.configDir).toBe(homeLogin.configDirs.codex)
    expect(opsOf(plan, 'space-use').map((o) => [o.space, o.use.claude])).toEqual([['m', subs[0].id], ['w', subs[1].id]])
    // The work chat went with its login's folder.
    expect(opsOf(plan, 'move-session')).toEqual([])
    expect(opsOf(plan, 'ledger')).toEqual([{ op: 'ledger', sessionId: 'w1', loginId: null }])
  })

  it('a held space is moved into an account of its own and waits no more', () => {
    const work = added('work')
    const held = [{ space: 'w', spaceName: 'W', agent: 'ada', logins: ['home', 'work'] }]
    const state = home({
      logins: [homeLogin, work], held, agents: [agent('ada', record27('ada'))],
      spaces: [space('m', 'ada', { main: true, use: { claude: null, codex: null, qwen: null } }), space('w', 'ada', { login: 'work' })],
      sessions: [session('w1', 'w', { loginId: 'work' })],
    })
    const plan = planSpaceSubscriptions(state, [], (cli, dir) => (cli === 'claude' && dir === work.configDirs.claude ? signedIn('work@example.com') : null), SINCE)
    const sub = subOf(plan, 'claude')
    expect(plan.held).toEqual([])
    expect(opsOf(plan, 'account-folder')).toEqual([{ op: 'account-folder', agent: 'ada', provider: 'claude', subscription: sub.id, from: work.configDirs.claude, to: accountDir('ada', sub.id) }])
    expect(opsOf(plan, 'main-folder')).toEqual([])
    expect(opsOf(plan, 'space-use')).toEqual([expect.objectContaining({ space: 'w', use: { claude: sub.id, codex: null, qwen: null } })])
  })

  it('the dev home an earlier build adopted in place: its account in the main folder is moved', () => {
    const sub: Subscription = { id: 'sub-devhome0001', cli: 'claude', kind: 'signin', name: 'Claude Max · me@example.com', label: 'Claude Max', who: 'me@example.com', since: SINCE }
    const record = record27('ada', { accounts: { claude: { [sub.id]: { configDir: `${A}/ada/claude-config` } } } })
    const state = home({
      agents: [agent('ada', record)],
      spaces: [space('m', 'ada', { main: true, use: { claude: sub.id, codex: null, qwen: null } })],
      sessions: [session('c1', null)],
    })
    const probes: string[] = []
    const plan = planSpaceSubscriptions(state, [sub], (cli, dir) => { probes.push(`${cli} ${dir}`); return signedIn(null) }, SINCE)
    expect(probes).toEqual([])
    expect(opsOf(plan, 'subscription')).toEqual([])
    expect(opsOf(plan, 'account-folder')).toEqual([{ op: 'account-folder', agent: 'ada', provider: 'claude', subscription: sub.id, from: `${A}/ada/claude-config`, to: accountDir('ada', sub.id) }])
    expect(opsOf(plan, 'main-folder')).toHaveLength(1)
    expect(recordOf(plan, 'ada').accounts?.claude).toEqual({ [sub.id]: { configDir: accountDir('ada', sub.id) } })
    expect(opsOf(plan, 'space-use')).toEqual([])
  })

  it('a target that is there already: the chats move there, the folder is not renamed', () => {
    const state = home({
      agents: [agent('ada', record27('ada'))], spaces: [space('m', 'ada', { main: true })], sessions: [session('c1', null)],
    })
    const probe = () => signedIn('ada@example.com')
    const first = planSpaceSubscriptions(state, [], (cli) => (cli === 'claude' ? probe() : null), SINCE)
    const sub = subOf(first, 'claude')
    const plan = planSpaceSubscriptions({ ...state, existing: [accountDir('ada', sub.id)] }, [], (cli) => (cli === 'claude' ? probe() : null), SINCE)
    expect(opsOf(plan, 'account-folder')).toEqual([])
    expect(opsOf(plan, 'main-folder')).toEqual([])
    expect(opsOf(plan, 'move-session')).toEqual([expect.objectContaining({ sessionId: 'c1', from: `${A}/ada/claude-config`, to: accountDir('ada', sub.id) })])
    expect(recordOf(plan, 'ada').accounts?.claude).toEqual({ [sub.id]: { configDir: accountDir('ada', sub.id) } })
    expect(plan.notes.join(' ')).toContain('stays in its main folder')
    expect(plan.accounts?.[0]).toMatchObject({ moved: false })
  })

  it('a folder another agent took is not moved: the space gets the same subscription and has to sign in', () => {
    const work = added('work')
    const bo = record27('bo', { harnesses: { ...record27('bo').harnesses, claude: { configDir: work.configDirs.claude } } })
    const state = home({
      os: 'linux', logins: [homeLogin, work],
      agents: [agent('ada', record27('ada')), agent('bo', bo)],
      spaces: [space('m', 'ada', { main: true, use: { claude: null, codex: null, qwen: null } }), space('w', 'ada', { login: 'work' }), space('b', 'bo', { use: { claude: null, codex: null, qwen: null } })],
      held: [{ space: 'w', spaceName: 'W', agent: 'ada', logins: ['home', 'work'] }],
      sessions: [session('w1', 'w', { loginId: 'work' })],
    })
    const plan = planSpaceSubscriptions(state, [], (cli, dir) => (cli === 'claude' && dir === work.configDirs.claude ? signedIn('work@example.com') : null), SINCE)
    const sub = subOf(plan, 'claude')
    expect(opsOf(plan, 'account-folder')).toEqual([])
    expect(opsOf(plan, 'mkdir')).toEqual([{ op: 'mkdir', agent: 'ada', provider: 'claude', dir: accountDir('ada', sub.id) }])
    expect(opsOf(plan, 'space-use')).toEqual([expect.objectContaining({ space: 'w', use: { claude: sub.id, codex: null, qwen: null } })])
    expect(opsOf(plan, 'move-session')).toEqual([expect.objectContaining({ sessionId: 'w1', from: work.configDirs.claude, to: accountDir('ada', sub.id) })])
    expect(plan.accounts).toEqual([expect.objectContaining({ agent: 'ada', subscription: sub.id, moved: false, signInNeeded: true })])
  })

  it('on macOS a moved Claude Code account signs in once more; a moved Codex one keeps its sign-in (a file)', () => {
    const state = home({ os: 'darwin', agents: [agent('ada', record27('ada'))], spaces: [space('m', 'ada', { main: true })] })
    const plan = planSpaceSubscriptions(state, [], () => signedIn('ada@example.com'), SINCE)
    expect(plan.accounts?.map((a) => [a.cli, a.signInNeeded])).toEqual([['claude', true], ['codex', false]])
  })

  it('an account the CLI cannot name is moved under a placeholder subscription', () => {
    const state = home({ agents: [agent('ada', record27('ada'))], spaces: [space('m', 'ada', { main: true })] })
    const plan = planSpaceSubscriptions(state, [], (cli) => (cli === 'claude' ? undefined : signedIn(null, null)), SINCE)
    expect(opsOf(plan, 'subscription').map((o) => [o.subscription.cli, o.subscription.name, o.subscription.who])).toEqual([
      ['claude', 'Claude Code subscription', null],
      ['codex', 'Codex subscription', null],
    ])
    expect(opsOf(plan, 'account-folder')).toHaveLength(2)
  })

  it('a folder that is not signed in stays the main folder', () => {
    const state = home({ agents: [agent('ada', record27('ada'))], spaces: [space('m', 'ada', { main: true })] })
    const plan = planSpaceSubscriptions(state, [], () => null, SINCE)
    expect(opsOf(plan, 'account-folder')).toEqual([])
    expect(opsOf(plan, 'space-use')[0].use).toEqual({ claude: null, codex: null, qwen: null })
  })

  it('a second plan is empty, even with the fresh main folder answering signed in without an email (macOS keychain)', () => {
    const state = home({
      os: 'darwin', agents: [agent('ada', record27('ada'))],
      spaces: [space('m', 'ada', { main: true }), space('x', 'ada')], sessions: [session('c1', null), session('x1', 'x', { provider: 'codex' })],
    })
    const first = planSpaceSubscriptions(state, [], () => signedIn('ada@example.com'), SINCE)
    const next = after(state, first)
    const probes: string[] = []
    const second = planSpaceSubscriptions(next.home, next.subscriptions, (cli, dir) => { probes.push(`${cli} ${dir}`); return signedIn(null) }, SINCE)
    expect(second.ops).toEqual([])
    expect(second.accounts ?? []).toEqual([])
    expect(probes).toEqual([])
  })

  it('a space bound after the step, with no choice: the fresh main folder is neither probed nor moved again (macOS keychain)', () => {
    const state = home({
      os: 'darwin', agents: [agent('ada', record27('ada'))],
      spaces: [space('m', 'ada', { main: true }), space('x', null)], sessions: [session('c1', null)],
    })
    const first = planSpaceSubscriptions(state, [], () => signedIn('ada@example.com'), SINCE)
    const next = after(state, first)
    const bound = { ...next.home, spaces: next.home.spaces.map((s) => (s.id === 'x' ? { ...s, agent: 'ada' } : s)), sessions: [...next.home.sessions, session('x1', 'x')] }
    const probes: string[] = []
    // The old keychain entry answers at the main folder's path: signed in, no email.
    const second = planSpaceSubscriptions(bound, next.subscriptions, (cli, dir) => { probes.push(`${cli} ${dir}`); return signedIn(null) }, SINCE)
    expect(probes).toEqual([])
    expect(second.ops).toEqual([{
      op: 'space-use', space: 'x', use: { claude: null, codex: null, qwen: null },
      before: { claude: `${A}/ada/claude-config`, codex: `${A}/ada/codex-config`, qwen: `${A}/ada/qwen-config` },
      after: { claude: `${A}/ada/claude-config`, codex: `${A}/ada/codex-config`, qwen: `${A}/ada/qwen-config` },
    }])
    expect(second.accounts ?? []).toEqual([])
  })

  it("a space bound after the step keeps the record's choice that is not its own sign-in", () => {
    const token: Subscription = { id: 'sub-token00001', cli: 'claude', kind: 'token', name: 'Token', label: null, who: null, since: SINCE }
    const state = home({ os: 'darwin', agents: [agent('ada', record27('ada', { use: { claude: token.id, codex: 'own', qwen: null } }))], spaces: [space('m', 'ada', { main: true }), space('x', null)] })
    const first = planSpaceSubscriptions(state, [token], () => signedIn('ada@example.com'), SINCE)
    const next = after(state, first, [token])
    const bound = { ...next.home, spaces: next.home.spaces.map((s) => (s.id === 'x' ? { ...s, agent: 'ada' } : s)) }
    const second = planSpaceSubscriptions(bound, next.subscriptions, () => signedIn(null), SINCE)
    expect(second.ops).toEqual([expect.objectContaining({ op: 'space-use', space: 'x', use: { claude: token.id, codex: null, qwen: null } })])
  })

  for (const order of ['ada first', 'bo first']) {
    it(`a folder another agent moves into its account folder: the chats of the space that ran there are read where it went (${order})`, () => {
      const work = added('work')
      const bo = record27('bo', { harnesses: { ...record27('bo').harnesses, claude: { configDir: work.configDirs.claude } } })
      const agents = [agent('ada', record27('ada')), agent('bo', bo)]
      const state = home({
        logins: [homeLogin, work],
        agents: order === 'ada first' ? agents : [...agents].reverse(),
        spaces: [space('m', 'ada', { main: true, use: { claude: null, codex: null, qwen: null } }), space('w', 'ada', { login: 'work' }), space('b', 'bo')],
        held: [{ space: 'w', spaceName: 'W', agent: 'ada', logins: ['home', 'work'] }],
        sessions: [session('w1', 'w', { loginId: 'work' }), session('b1', 'b')],
      })
      const plan = planSpaceSubscriptions(state, [], (cli, dir) => (cli === 'claude' && dir === work.configDirs.claude ? signedIn('work@example.com') : null), SINCE)
      const sub = subOf(plan, 'claude')
      expect(opsOf(plan, 'account-folder')).toEqual([{ op: 'account-folder', agent: 'bo', provider: 'claude', subscription: sub.id, from: work.configDirs.claude, to: accountDir('bo', sub.id) }])
      expect(opsOf(plan, 'mkdir')).toEqual([{ op: 'mkdir', agent: 'ada', provider: 'claude', dir: accountDir('ada', sub.id) }])
      // Ada's chat is in Bo's account folder once the rename ran: read there, never where the folder was.
      expect(opsOf(plan, 'move-session')).toEqual([expect.objectContaining({ sessionId: 'w1', from: accountDir('bo', sub.id), to: accountDir('ada', sub.id) })])
    })
  }

  it('the report lists the moved accounts', () => {
    const state = home({ os: 'darwin', agents: [agent('ada', record27('ada'))], spaces: [space('m', 'ada', { main: true })] })
    const plan = planSpaceSubscriptions(state, [], (cli) => (cli === 'claude' ? signedIn('ada@example.com') : null), SINCE)
    expect(migrationReport({ state: 'applied', plan }).accounts).toEqual([expect.objectContaining({ agent: 'ada', cli: 'claude', moved: true, signInNeeded: true })])
  })
})

// --- apply and undo, on disk --------------------------------------------------------------------------------------

describe('the sign-in move: apply and undo on disk', () => {
  type Disk = Awaited<ReturnType<typeof disk>>
  const TOKEN: Subscription = { id: 'sub-token00001', cli: 'claude', kind: 'token', name: 'Token', label: null, who: null, since: SINCE }

  async function disk(opts: { failMainFolder?: boolean; otherDisk?: boolean; cutAt?: number; keychain?: boolean } = {}) {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-account-move-'))
    process.env.EML_COCKPIT_HOME = root
    const { createRuntimeMigration } = await import('../src/application/runtime-migration.js')
    const files = await import('../src/infrastructure/runtime-migration-files.js')
    const records = await import('../src/infrastructure/agent-records.js')
    const agentsDir = path.join(root, 'agents')
    const write = (file: string, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
    const main = path.join(agentsDir, 'ada', 'claude-config')
    const codexMain = path.join(agentsDir, 'ada', 'codex-config')
    write(path.join(main, '.credentials.json'), 'secret')
    write(path.join(main, 'settings.json'), '{"theme":"dark"}')
    write(path.join(main, 'skills/review/SKILL.md'), 'review')
    write(path.join(main, 'projects/p/c1.jsonl'), 'c1')
    write(path.join(main, 'projects/p/t1.jsonl'), 't1')
    write(path.join(codexMain, 'auth.json'), 'secret')
    fs.mkdirSync(path.join(agentsDir, 'ada', 'qwen-config'), { recursive: true })
    const record = { ...newAgentRecord({ agentId: 'ada', folder: path.join(agentsDir, 'ada'), skills: 'all', use: { claude: 'own', codex: 'own', qwen: null } }) }
    records.writeAgentRuntime(record)
    const configFile = path.join(root, 'config.json')
    const ledgerFile = path.join(root, 'sessions.json')
    type Config = { mainUse?: unknown; spaces: Array<{ token: string; use?: unknown }> }
    const config = (): Config => JSON.parse(fs.readFileSync(configFile, 'utf8')) as Config
    fs.writeFileSync(configFile, JSON.stringify({ spaces: [{ token: 'tok-t', use: { claude: TOKEN.id, codex: null, qwen: null } }] }))
    const sessions: HomeSession[] = [session('c1', null, { providerSessionId: 'c1' }), session('t1', 't', { providerSessionId: 't1' })]
    const writeLedger = () => fs.writeFileSync(ledgerFile, JSON.stringify({ sessions: Object.fromEntries(sessions.map((s) => [s.sessionId, { loginId: s.loginId }])) }))
    writeLedger()
    const subs = new Map<string, Subscription>([[TOKEN.id, TOKEN]])
    const useOf = (spaceId: string) => {
      const c = config()
      const raw = spaceId === 'm' ? c.mainUse : c.spaces.find((s) => s.token === 'tok-t')?.use
      return raw ? raw as HomeSpace['use'] : undefined
    }
    const accountDirs = () => {
      const base = path.join(agentsDir, 'ada', 'accounts')
      return fs.existsSync(base) ? fs.readdirSync(base).flatMap((sub) => fs.readdirSync(path.join(base, sub)).map((cli) => path.join(base, sub, cli))) : []
    }
    /** Spaces bound to ada since, without a choice. */
    const later: HomeSpace[] = []
    const homeNow = (): MigrationHome => {
      const current = records.readAgentRuntime('ada') as AgentRecordV2
      return home({
        agentsDir,
        agents: [agent('ada', current)],
        spaces: [space('m', 'ada', { main: true, use: useOf('m') }), space('t', 'ada', { use: useOf('t') }), ...later],
        sessions: sessions.map((s) => ({ ...s })),
        existing: accountDirs(),
      })
    }
    // keychain: as on macOS, the main folder still answers signed in (no email) through the entry of the folder that left.
    const probe = (cli: 'claude' | 'codex', folder: string): MigrationAccount | null =>
      fs.existsSync(path.join(folder, cli === 'claude' ? '.credentials.json' : 'auth.json')) ? signedIn(`ada@${cli}.example`)
        : opts.keychain && (folder === main || folder === codexMain) ? signedIn(null) : null
    const base = files.diskMigrationFiles(opts.otherDisk ? { deviceOf: (file) => (/-config$/.test(file) ? 2 : 1) } : {})
    const runs = files.diskMigrationRuns({
      root: path.join(root, 'backups'), home: root, configFile, ledgerFile,
      files: () => [configFile, ledgerFile, records.agentRuntimeFile('ada')],
      spaceIdOf: (token) => (token === 'tok-t' ? 't' : null),
    })
    let cut = opts.cutAt
    const runsCut = {
      ...runs,
      append: (run: Parameters<typeof runs.append>[0], line: Parameters<typeof runs.append>[1]) => {
        // The host dies right after op `cut` ran, before its journal line: the next start runs it again.
        if (cut !== undefined && 'step' in line && line.step === cut) { cut = undefined; throw new Error('the host died') }
        runs.append(run, line)
      },
    }
    const service = (withRuns = runsCut) => createRuntimeMigration({
      runs: withRuns,
      effects: {
        ...base,
        freshMainFolder: (provider, dir, account) => {
          if (opts.failMainFolder) throw new Error('EACCES')
          base.freshMainFolder!(provider, dir, account)
        },
        putSubscription: (sub) => { subs.set(sub.id, sub) },
        removeSubscription: async (id) => { subs.delete(id) },
        async setSpaceUse(spaceId, use) {
          const c = config()
          if (spaceId === 'm') { if (use) c.mainUse = use; else delete c.mainUse }
          else c.spaces = c.spaces.map((s) => (s.token === 'tok-t' ? (use ? { ...s, use } : { token: s.token }) : s))
          fs.writeFileSync(configFile, JSON.stringify(c))
        },
        addLogin: async () => {}, removeLogin: async () => {}, setRuntime: async () => {}, provision: async () => {}, forget: async () => {}, bind: async () => {},
        ledger: { sessions: () => sessions.map((s) => ({ ...s })), setLogin: (id, loginId) => { const s = sessions.find((x) => x.sessionId === id); if (s) s.loginId = loginId; writeLedger() } },
      },
      home: async () => homeNow(),
      memory: null, appVersion: '0.28.0', now: () => new Date('2026-12-09T10:00:00.000Z'), running: () => false, log: () => {},
    })
    /** Every file under the agent's folder with its content, links shown as links. */
    const tree = () => {
      const out: Record<string, string> = {}
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name)
          const rel = path.relative(agentsDir, full)
          if (entry.isSymbolicLink()) out[rel] = `-> ${path.relative(agentsDir, fs.readlinkSync(full))}`
          else if (entry.isDirectory()) walk(full)
          else if (!rel.endsWith('agent.json')) out[rel] = fs.readFileSync(full, 'utf8')
        }
      }
      walk(agentsDir)
      return out
    }
    const cleanup = () => fs.rmSync(root, { recursive: true, force: true })
    /** alpha.1's step as it planned it on this home. */
    const planStep = () => planSpaceSubscriptions({ ...homeNow(), stepped: [] }, [...subs.values()], probe, SINCE)
    /** The run alpha.1 wrote before it applied anything: the next start of this version applies it. */
    const step = () => {
      runs.create({ version: 1, stamp: '20261209T090000Z', appVersion: '0.28.0-alpha.1', at: '2026-12-09T09:00:00.000Z', mainSpace: 'm', plan: planStep(), decisions: {}, kind: 'space-subscriptions' })
    }
    return { fs, path, root, main, codexMain, agentsDir, service, runs, tree, config, useOf, sessions, subs, records, write, cleanup, writeLedger, later, step, planStep, preflight: base.preflight }
  }

  const accountOf = (d: Disk, cli: 'claude' | 'codex') => {
    const record = d.records.readAgentRuntime('ada') as AgentRecordV2
    const [sub, entry] = Object.entries(record.accounts?.[cli] ?? {})[0]
    return { sub, dir: entry.configDir }
  }

  it('moves each sign-in with its chats into an account folder; the main folder starts fresh with the config and the skills', async () => {
    const d = await disk()
    try {
      d.step()
      const report = await d.service().atStart()
      expect(report.accounts.map((a) => [a.cli, a.moved])).toEqual([['claude', true], ['codex', true]])
      const claude = accountOf(d, 'claude')
      const codex = accountOf(d, 'codex')
      expect(claude.dir).toBe(d.path.join(d.agentsDir, 'ada', 'accounts', claude.sub, 'claude-config'))
      expect(d.fs.readFileSync(d.path.join(claude.dir, '.credentials.json'), 'utf8')).toBe('secret')
      expect(d.fs.existsSync(d.path.join(codex.dir, 'auth.json'))).toBe(true)
      expect(d.fs.existsSync(d.path.join(claude.dir, 'projects/p/c1.jsonl'))).toBe(true)
      // The token space's chat went back to the fresh main folder, which holds the user's config and no credential.
      expect(d.fs.existsSync(d.path.join(d.main, 'projects/p/t1.jsonl'))).toBe(true)
      expect(d.fs.existsSync(d.path.join(d.main, '.credentials.json'))).toBe(false)
      expect(d.fs.existsSync(d.path.join(d.codexMain, 'auth.json'))).toBe(false)
      expect(d.fs.existsSync(d.codexMain)).toBe(true)
      expect(d.fs.readFileSync(d.path.join(d.main, 'settings.json'), 'utf8')).toContain('dark')
      expect(d.fs.lstatSync(d.path.join(d.main, 'skills')).isDirectory()).toBe(true)
      expect(d.fs.existsSync(d.path.join(claude.dir, 'skills'))).toBe(false)
      expect(d.useOf('m')).toEqual({ claude: claude.sub, codex: codex.sub, qwen: null })
      expect(d.useOf('t')).toEqual({ claude: TOKEN.id, codex: null, qwen: null })
      // A second start plans nothing more.
      const before = d.tree()
      await d.service().atStart()
      expect(d.tree()).toEqual(before)
    } finally { d.cleanup() }
  })

  it('a cut after any op, then a start, ends in the same state; an op run twice changes nothing more', async () => {
    const whole = await disk()
    let expected: Record<string, string>
    let count: number
    try {
      whole.step()
      await whole.service().atStart()
      expected = whole.tree()
      count = whole.runs.list().find((r) => r.file.kind === 'space-subscriptions')!.file.plan.ops.length
    } finally { whole.cleanup() }
    const normal = (tree: Record<string, string>) => JSON.stringify(Object.entries(tree).sort())
    const subOf2 = (tree: Record<string, string>) => normal(tree).replace(/sub-[a-z0-9]+/g, 'sub')
    for (let cut = 0; cut < count; cut++) {
      const d = await disk({ cutAt: cut })
      try {
        d.step()
        await expect(d.service().atStart()).rejects.toThrow('the host died')
        await d.service().atStart()
        expect(subOf2(d.tree())).toBe(subOf2(expected))
      } finally { d.cleanup() }
    }
  })

  it('a failing op takes back that run alone: every folder where it was', async () => {
    const d = await disk({ failMainFolder: true })
    try {
      const before = d.tree()
      d.step()
      await d.service().atStart()
      expect(d.tree()).toEqual(before)
      expect(d.useOf('m')).toBeUndefined()
      expect((d.records.readAgentRuntime('ada') as AgentRecordV2).accounts).toBeUndefined()
    } finally { d.cleanup() }
  })

  it("a target on another disk: the preflight refuses the run's renames", async () => {
    const d = await disk({ otherDisk: true })
    try {
      expect(d.preflight(d.planStep().ops).join(' ')).toMatch(/is on another disk than .*; the migration renames, it never copies a folder across disks\./)
    } finally { d.cleanup() }
  })

  it('the undo puts the folders back, skills a real folder again, every chat in the restored folder, later accounts kept', async () => {
    const d = await disk()
    try {
      d.step()
      await d.service().atStart()
      const claude = accountOf(d, 'claude')
      // What alpha.1's boot made of the account folder: its skills folder a link to the main folder's.
      d.fs.symlinkSync(d.path.join(d.main, 'skills'), d.path.join(claude.dir, 'skills'), process.platform === 'win32' ? 'junction' : 'dir')
      // Since the run: a chat started in the account folder, one in the main folder, and an account added with a chat.
      d.write(d.path.join(claude.dir, 'projects/p/n1.jsonl'), 'n1')
      d.write(d.path.join(d.main, 'projects/p/n2.jsonl'), 'n2')
      const later = d.path.join(d.agentsDir, 'ada', 'accounts', 'sub-later000001', 'claude-config')
      d.write(d.path.join(later, 'projects/p/l1.jsonl'), 'l1')
      const record = d.records.readAgentRuntime('ada') as AgentRecordV2
      d.records.writeAgentRuntime({ ...record, accounts: { ...record.accounts, claude: { ...record.accounts?.claude, 'sub-later000001': { configDir: later } } } })
      d.sessions.push(session('n1', null, { providerSessionId: 'n1' }), session('n2', 't', { providerSessionId: 'n2' }), session('l1', null, { providerSessionId: 'l1' }))

      const report = await d.service().undo()
      expect(report.problems.join(' ')).toContain('n2, l1')
      for (const chat of ['c1', 't1', 'n1', 'n2', 'l1']) expect(d.fs.existsSync(d.path.join(d.main, `projects/p/${chat}.jsonl`))).toBe(true)
      expect(d.fs.readFileSync(d.path.join(d.main, '.credentials.json'), 'utf8')).toBe('secret')
      expect(d.fs.existsSync(d.path.join(d.codexMain, 'auth.json'))).toBe(true)
      expect(d.fs.lstatSync(d.path.join(d.main, 'skills')).isDirectory()).toBe(true)
      expect(d.fs.lstatSync(d.path.join(d.main, 'skills')).isSymbolicLink()).toBe(false)
      expect(d.fs.existsSync(claude.dir)).toBe(false)
      const after = d.records.readAgentRuntime('ada') as AgentRecordV2
      expect(after.accounts).toEqual({ claude: { 'sub-later000001': { configDir: later } } })
      expect(after.harnesses.claude?.configDir).toBe(d.main)
      expect(d.useOf('m')).toBeUndefined()
      expect(d.useOf('t')).toEqual({ claude: TOKEN.id, codex: null, qwen: null })
    } finally { d.cleanup() }
  })

  it('a home undone for going back to an older version is not moved into account folders again: this version plans no such run', async () => {
    const d = await disk()
    try {
      d.step()
      await d.service().atStart()
      await d.service().undo({ forRollback: true })
      expect(d.fs.existsSync(d.path.join(d.main, '.credentials.json'))).toBe(true)
      const undone = d.tree()
      await d.service().atStart()
      expect(d.tree()).toEqual(undone)
      expect(d.runs.list().map((run) => run.file.kind)).toEqual(['space-subscriptions'])
    } finally { d.cleanup() }
  })
})
