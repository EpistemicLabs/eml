import { describe, it, expect } from 'vitest'
import {
  matchMemoryFiles,
  migrationReport,
  planRuntimeMigration,
  planSpaceSubscriptions,
  type HomeAgent,
  type HomeLogin,
  type HomeSession,
  type HomeSpace,
  type MigrationHome,
  type MigrationOp,
} from '../src/domain/runtime-migration.js'
import { DEFAULT_CHOICES, DEFAULT_CODEX, type AgentRecordV1, type AgentRecordV2 } from '../src/domain/agent-runtime.js'

// The plan of the agent runtime migration (domain/runtime-migration.ts): which agent takes which login's folders by
// rename, which gets new folders and its chats moved, which v1 record becomes v2, which space waits for an answer.

const H = '/h'
const homeLogin: HomeLogin = { id: 'home', label: 'My login', configDirs: { claude: `${H}/claude-config`, codex: `${H}/codex-config`, qwen: `${H}/qwen-config` }, signedIn: ['claude', 'codex'] }
const added = (id: string): HomeLogin => ({ id, label: id[0].toUpperCase() + id.slice(1), configDirs: { claude: `${H}/logins/${id}/claude-config`, codex: `${H}/logins/${id}/codex-config`, qwen: `${H}/logins/${id}/qwen-config` }, signedIn: ['claude'] })
const v1 = (id: string, mcp: string[] = []): AgentRecordV1 => ({
  version: 1, ...DEFAULT_CHOICES, codex: DEFAULT_CODEX, agentId: id, login: null, mcpServers: mcp, skills: ['x'], chrome: true, tempDir: `${H}/agents/${id}/tmp`, harnesses: { claude: { configDir: `${H}/agents/${id}/claude-config` } },
})
const agent = (id: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ id, name: id[0].toUpperCase() + id.slice(1), runtime: false, record: null, ...extra })
const space = (id: string, agentId: string | null, extra: Partial<HomeSpace> = {}): HomeSpace => ({ id, name: id.toUpperCase(), main: false, agent: agentId, login: null, ...extra })
const session = (sessionId: string, spaceId: string | null, extra: Partial<HomeSession> = {}): HomeSession => ({ sessionId, spaceId, provider: 'claude', providerSessionId: `p-${sessionId}`, loginId: null, ...extra })

function home(extra: Partial<MigrationHome>): MigrationHome {
  const logins = extra.logins ?? [homeLogin]
  return {
    os: 'linux',
    agentsDir: `${H}/agents`,
    logins,
    defaultLogin: 'home',
    agents: [],
    spaces: [],
    sessions: [],
    chrome: true,
    existing: logins.flatMap((l) => Object.values(l.configDirs)),
    taken: ['sam'],
    held: [],
    decisions: {},
    ...extra,
  }
}

const opsOf = (ops: MigrationOp[], op: MigrationOp['op']) => ops.filter((o) => o.op === op)

describe('the runtime migration plan', () => {
  it('gives each moved agent the choices of before and the subscriptions its login\'s sign-in and endpoint became', () => {
    const plan = planRuntimeMigration(home({
      agents: [agent('ada'), agent('bo', { runtime: true, record: v1('bo', []) })],
      spaces: [space('m', 'ada', { main: true }), space('b', 'bo')],
      sessions: [],
      choices: { start: 'codex', ask: false, claudeByLogin: { home: 'sub-token1' }, qwenByLogin: { home: 'sub-api001' } },
    }))
    const records = opsOf(plan.ops, 'record').map((o) => (o as { record: AgentRecordV2 }).record)
    expect(records.find((r) => r.agentId === 'ada')).toMatchObject({ use: { claude: 'sub-token1', codex: 'own', qwen: 'sub-api001' }, start: 'codex', ask: false })
    // A v1 record's agent keeps its own sign-ins: its folder holds them.
    expect(records.find((r) => r.agentId === 'bo')).toMatchObject({ use: { claude: 'own', codex: 'own', qwen: null }, start: 'codex', ask: false })
  })

  it('kind A: the only agent on a login takes its folders by rename, the login gets fresh ones', () => {
    const plan = planRuntimeMigration(home({
      agents: [agent('ada')],
      spaces: [space('m', 'ada', { main: true }), space('notes', 'ada')],
      sessions: [session('s1', null), session('s2', 'notes', { loginId: 'home' })],
    }))
    expect(plan.problems).toEqual([])
    expect(plan.agents).toEqual([expect.objectContaining({ id: 'ada', kind: 'A', login: 'home', signInNeeded: [] })])
    expect(opsOf(plan.ops, 'rename')).toEqual([
      { op: 'rename', agent: 'ada', login: 'home', from: `${H}/claude-config`, to: `${H}/agents/ada/claude-config` },
      { op: 'rename', agent: 'ada', login: 'home', from: `${H}/codex-config`, to: `${H}/agents/ada/codex-config` },
      { op: 'rename', agent: 'ada', login: 'home', from: `${H}/qwen-config`, to: `${H}/agents/ada/qwen-config` },
    ])
    expect(opsOf(plan.ops, 'fresh-folder').map((o) => (o as { dir: string }).dir)).toEqual([`${H}/claude-config`, `${H}/codex-config`, `${H}/qwen-config`])
    const record = (opsOf(plan.ops, 'record')[0] as { record: AgentRecordV2 }).record
    expect(record).toMatchObject({ version: 2, agentId: 'ada', login: 'home', skills: 'all', chrome: true, use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude', ask: true })
    expect(opsOf(plan.ops, 'runtime')).toEqual([{ op: 'runtime', agent: 'ada' }])
    // Its chats move with the folder; the ledger forgets the login that kept them (null: its own runtime).
    expect(opsOf(plan.ops, 'move-session')).toEqual([])
    expect(opsOf(plan.ops, 'ledger')).toEqual([{ op: 'ledger', sessionId: 's2', loginId: null }])
    // Renames come first, the records after them, the config last.
    const kinds = plan.ops.map((o) => o.op)
    expect(kinds.indexOf('rename')).toBe(0)
    expect(kinds.indexOf('rename')).toBeLessThan(kinds.indexOf('record'))
    expect(kinds.lastIndexOf('rename')).toBeLessThan(kinds.indexOf('runtime'))
  })

  it('renames first: a chat from another login moves into the renamed folder, read where a rename put its source', () => {
    const work = added('work')
    const plan = planRuntimeMigration(home({
      logins: [homeLogin, work],
      existing: [...Object.values(homeLogin.configDirs), ...Object.values(work.configDirs)],
      agents: [agent('ada'), agent('juno'), agent('kira')],
      spaces: [space('m', 'ada', { main: true, login: 'work' }), space('l', 'juno'), space('k', 'kira')],
      sessions: [session('s1', null), session('s2', 'l', { loginId: 'home' })],
    }))
    const kinds = plan.ops.map((o) => o.op)
    expect(kinds.lastIndexOf('rename')).toBeLessThan(kinds.indexOf('mkdir'))
    expect(kinds.lastIndexOf('rename')).toBeLessThan(kinds.indexOf('move-session'))
    // ada takes work's folders; s1 ran on the home login, whose folders juno took by rename before the move reads them
    expect(opsOf(plan.ops, 'move-session')).toContainEqual(
      { op: 'move-session', sessionId: 's1', provider: 'claude', providerSessionId: 'p-s1', from: `${H}/agents/juno/claude-config`, to: `${H}/agents/ada/claude-config` },
    )
    // kira copies its config from the home login's folders where they are then
    expect(opsOf(plan.ops, 'copy-config').every((o) => (o as { from: string }).from.startsWith(`${H}/agents/juno/`))).toBe(true)
    expect(opsOf(plan.ops, 'rename')[0]).toMatchObject({ login: expect.any(String) })
  })

  it("kind A on an added login: its logins/<id> folders; a missing CLI folder is made, not renamed", () => {
    const work = added('work')
    const plan = planRuntimeMigration(home({
      logins: [homeLogin, work],
      existing: [...Object.values(homeLogin.configDirs), work.configDirs.claude],
      agents: [agent('ada'), agent('juno')],
      spaces: [space('m', 'ada', { main: true }), space('w', 'juno', { login: 'work' })],
    }))
    expect(plan.agents.map((a) => [a.id, a.kind, a.login])).toEqual([['ada', 'A', 'home'], ['juno', 'A', 'work']])
    expect(opsOf(plan.ops, 'rename').filter((o) => (o as { agent: string }).agent === 'juno')).toEqual([
      { op: 'rename', agent: 'juno', login: 'work', from: `${H}/logins/work/claude-config`, to: `${H}/agents/juno/claude-config` },
    ])
    expect(opsOf(plan.ops, 'mkdir').map((o) => (o as { dir: string }).dir)).toEqual([`${H}/agents/juno/codex-config`, `${H}/agents/juno/qwen-config`])
  })

  it("kind B: the main space's agent takes the rename, the other gets new folders, its chats and a sign-in to do", () => {
    const plan = planRuntimeMigration(home({
      agents: [agent('juno'), agent('ada')],
      spaces: [space('m', 'ada', { main: true }), space('life', 'juno')],
      sessions: [session('s1', null), session('s2', 'life'), session('s3', 'life', { provider: 'codex' })],
    }))
    expect(plan.agents.map((a) => [a.id, a.kind, a.signInNeeded])).toEqual([['ada', 'B', []], ['juno', 'B', ['claude', 'codex']]])
    expect(opsOf(plan.ops, 'rename').every((o) => (o as { agent: string }).agent === 'ada')).toBe(true)
    expect(opsOf(plan.ops, 'mkdir')).toEqual([
      { op: 'mkdir', agent: 'juno', provider: 'claude', dir: `${H}/agents/juno/claude-config`, giveBackTo: `${H}/claude-config`, login: 'home' },
      { op: 'mkdir', agent: 'juno', provider: 'codex', dir: `${H}/agents/juno/codex-config`, giveBackTo: `${H}/codex-config`, login: 'home' },
      { op: 'mkdir', agent: 'juno', provider: 'qwen', dir: `${H}/agents/juno/qwen-config`, giveBackTo: `${H}/qwen-config`, login: 'home' },
    ])
    expect(opsOf(plan.ops, 'copy-config')).toHaveLength(3)
    expect(opsOf(plan.ops, 'move-session')).toEqual([
      { op: 'move-session', sessionId: 's2', provider: 'claude', providerSessionId: 'p-s2', from: `${H}/agents/ada/claude-config`, to: `${H}/agents/juno/claude-config` },
      { op: 'move-session', sessionId: 's3', provider: 'codex', providerSessionId: 'p-s3', from: `${H}/agents/ada/codex-config`, to: `${H}/agents/juno/codex-config` },
    ])
    // The renames come first; the moves read the login's folders where the rename put them.
    const kinds = plan.ops.map((o) => o.op)
    expect(kinds.lastIndexOf('rename')).toBeLessThan(kinds.indexOf('move-session'))
  })

  it('an added login used by two agents: the first in space order renames, the other gets new folders', () => {
    const work = added('work')
    const plan = planRuntimeMigration(home({
      logins: [homeLogin, work],
      existing: [...Object.values(homeLogin.configDirs), ...Object.values(work.configDirs)],
      agents: [agent('ada'), agent('juno'), agent('kira')],
      spaces: [space('m', 'ada', { main: true }), space('a', 'kira', { login: 'work' }), space('b', 'juno', { login: 'work' })],
    }))
    expect(plan.agents.map((a) => [a.id, a.kind])).toEqual([['ada', 'A'], ['kira', 'B'], ['juno', 'B']])
    expect(opsOf(plan.ops, 'rename').filter((o) => (o as { agent: string }).agent === 'kira')).toHaveLength(3)
    expect(opsOf(plan.ops, 'mkdir').every((o) => (o as { agent: string }).agent === 'juno')).toBe(true)
    expect(plan.agents.find((a) => a.id === 'juno')?.signInNeeded).toEqual(['claude'])
  })

  it('kind C: a v1 record becomes v2 with its skills and chrome, on a login of its own, with empty Codex and Qwen folders and no tools', () => {
    const plan = planRuntimeMigration(home({
      agents: [agent('ada'), agent('bo', { runtime: true, record: { ...v1('bo', ['gmail']), chrome: false } })],
      spaces: [space('m', 'ada', { main: true }), space('s', 'bo')],
    }))
    const bo = plan.agents.find((a) => a.id === 'bo')
    expect(bo).toMatchObject({ kind: 'C', login: 'bo', signInNeeded: [], v1McpServers: ['gmail'] })
    expect(opsOf(plan.ops, 'login')).toEqual([{ op: 'login', id: 'bo', label: 'Bo' }])
    const record = (opsOf(plan.ops, 'record').find((o) => (o as { record: AgentRecordV2 }).record.agentId === 'bo') as { record: AgentRecordV2 }).record
    expect(record).toEqual({
      version: 2, use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude', ask: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' }, agentId: 'bo', login: 'bo', skills: ['x'], chrome: false, tempDir: `${H}/agents/bo/tmp`,
      harnesses: { claude: { configDir: `${H}/agents/bo/claude-config` }, codex: { configDir: `${H}/agents/bo/codex-config` }, qwen: { configDir: `${H}/agents/bo/qwen-config` } },
    })
    expect(opsOf(plan.ops, 'mkdir').filter((o) => (o as { agent: string }).agent === 'bo').map((o) => (o as { dir: string }).dir))
      .toEqual([`${H}/agents/bo/codex-config`, `${H}/agents/bo/qwen-config`])
    // Nothing of its folder moves, its config entry is marked already, and it carries no connectors.
    expect(plan.ops.filter((o) => 'agent' in o && o.agent === 'bo' && (o.op === 'rename' || o.op === 'runtime'))).toEqual([])
    expect(plan.agents.find((a) => a.id === 'bo')?.connectors).toBe(false)
    expect(plan.agents.find((a) => a.id === 'ada')?.connectors).toBe(true)
  })

  it("a mixed home: one agent on the home login with Main (no id in the ledger) and two more spaces, and three v1 agents", () => {
    const plan = planRuntimeMigration(home({
      agents: [agent('ada'), ...['bo', 'cy', 'di'].map((id) => agent(id, { runtime: true, record: v1(id) }))],
      spaces: [space('main-space', 'ada', { main: true, name: 'Main' }), space('notes', 'ada'), space('garden', 'ada'), space('bo-s', 'bo'), space('cy-s', 'cy'), space('di-s', 'di')],
      sessions: [session('m1', null), session('e1', 'notes'), session('p1', 'garden', { loginId: 'home' })],
    }))
    expect(plan.problems).toEqual([])
    expect(plan.held).toEqual([])
    expect(plan.agents.map((a) => [a.id, a.kind])).toEqual([['ada', 'A'], ['bo', 'C'], ['cy', 'C'], ['di', 'C']])
    expect(opsOf(plan.ops, 'login').map((o) => (o as { id: string }).id)).toEqual(['bo', 'cy', 'di'])
    expect(opsOf(plan.ops, 'rename')).toHaveLength(3)
    expect(opsOf(plan.ops, 'move-session')).toEqual([])
    expect(plan.orphans).toEqual([])
  })

  it('one agent whose spaces name different logins: it takes its first space\'s login, the other space is held, that login untouched', () => {
    const work = added('work')
    const plan = planRuntimeMigration(home({
      logins: [homeLogin, work],
      existing: [...Object.values(homeLogin.configDirs), ...Object.values(work.configDirs)],
      agents: [agent('ada'), agent('kira')],
      spaces: [space('m', 'ada', { main: true }), space('w', 'ada', { login: 'work' }), space('k', 'kira', { login: 'work' })],
      sessions: [session('w1', 'w', { loginId: 'work' })],
    }))
    expect(plan.held).toEqual([{ space: 'w', spaceName: 'W', agent: 'ada', logins: ['home', 'work'] }])
    expect(plan.agents.map((a) => a.id)).toEqual(['ada'])
    // Nothing touches the work login's folders, nor the held space's chats; kira waits with it.
    expect(JSON.stringify(plan.ops)).not.toContain('/logins/work')
    expect(plan.ops.some((o) => o.op === 'ledger' && o.sessionId === 'w1')).toBe(false)
    expect(plan.notes.join(' ')).toContain('Kira')
  })

  it('merge: the held space joins its agent, its chats move into the agent\'s folders', () => {
    const work = added('work')
    const ada: AgentRecordV2 = { version: 2, use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude', ask: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' }, agentId: 'ada', login: 'home', skills: 'all', chrome: true, tempDir: `${H}/agents/ada/tmp`, harnesses: { claude: { configDir: `${H}/agents/ada/claude-config` }, codex: { configDir: `${H}/agents/ada/codex-config` }, qwen: { configDir: `${H}/agents/ada/qwen-config` } } }
    const plan = planRuntimeMigration(home({
      logins: [homeLogin, work],
      agents: [agent('ada', { runtime: true, record: ada })],
      spaces: [space('m', 'ada', { main: true }), space('w', 'ada', { login: 'work' })],
      sessions: [session('w1', 'w', { loginId: 'work' })],
      held: [{ space: 'w', spaceName: 'W', agent: 'ada', logins: ['home', 'work'] }],
      decisions: { w: 'merge' },
    }))
    expect(plan.held).toEqual([])
    expect(plan.ops).toEqual([
      { op: 'move-session', sessionId: 'w1', provider: 'claude', providerSessionId: 'p-w1', from: `${H}/logins/work/claude-config`, to: `${H}/agents/ada/claude-config` },
      { op: 'ledger', sessionId: 'w1', loginId: null },
    ])
  })

  it('split: the held space gets an agent of its own on its login, which takes that login\'s folders', () => {
    const work = added('work')
    const ada: AgentRecordV2 = { version: 2, use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude', ask: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' }, agentId: 'ada', login: 'home', skills: 'all', chrome: true, tempDir: `${H}/agents/ada/tmp`, harnesses: { claude: { configDir: `${H}/agents/ada/claude-config` } } }
    const plan = planRuntimeMigration(home({
      logins: [homeLogin, work],
      existing: Object.values(work.configDirs),
      agents: [agent('ada', { runtime: true, record: ada })],
      spaces: [space('m', 'ada', { main: true }), space('w', 'ada', { login: 'work', name: 'Work' })],
      sessions: [session('w1', 'w', { loginId: 'work' })],
      held: [{ space: 'w', spaceName: 'Work', agent: 'ada', logins: ['home', 'work'] }],
      decisions: { w: 'split' },
    }))
    expect(plan.held).toEqual([])
    expect(plan.agents).toEqual([expect.objectContaining({ id: 'ada-work', kind: 'A', login: 'work' })])
    const kinds = plan.ops.map((o) => o.op)
    expect(kinds).toContain('provision')
    expect(plan.ops).toContainEqual({ op: 'bind', space: 'w', agent: 'ada-work' })
    expect(opsOf(plan.ops, 'rename')).toHaveLength(3)
    expect(kinds.indexOf('record')).toBeLessThan(kinds.indexOf('provision'))
    expect(kinds).not.toContain('runtime')
    expect(plan.ops).toContainEqual({ op: 'ledger', sessionId: 'w1', loginId: null })
  })

  it('refuses when a target folder is there already, and plans nothing', () => {
    const plan = planRuntimeMigration(home({
      existing: [...Object.values(homeLogin.configDirs), `${H}/agents/ada/claude-config`],
      agents: [agent('ada')],
      spaces: [space('m', 'ada', { main: true })],
    }))
    expect(plan.problems).toEqual([`${H}/agents/ada/claude-config is there already; the migration renames into a free place only.`])
    expect(plan.ops).toEqual([])
  })

  it('waits while a space has no agent', () => {
    const plan = planRuntimeMigration(home({ agents: [agent('ada')], spaces: [space('m', null, { main: true })] }))
    expect(plan.waits[0]).toContain('no agent yet')
    expect(plan.ops).toEqual([])
  })

  it('a session whose space is gone stays with the main agent and is listed', () => {
    const plan = planRuntimeMigration(home({
      agents: [agent('ada')],
      spaces: [space('m', 'ada', { main: true })],
      sessions: [session('gone1', 'deleted-space', { loginId: 'home' })],
    }))
    expect(plan.orphans).toEqual(['gone1'])
    expect(plan.ops.some((o) => o.op === 'ledger' && o.sessionId === 'gone1')).toBe(false)
  })

  it('on macOS the renamed Claude folder needs a sign-in: the keychain keeps it by the folder\'s path', () => {
    const plan = planRuntimeMigration(home({ os: 'darwin', agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })] }))
    expect(plan.agents[0].signInNeeded).toEqual(['claude'])
  })

  it('a second plan of a migrated home, and a fresh home, plan nothing', () => {
    const first = home({
      agents: [agent('ada'), agent('bo', { runtime: true, record: v1('bo') })],
      spaces: [space('m', 'ada', { main: true }), space('s', 'bo')],
    })
    const plan = planRuntimeMigration(first)
    const records = new Map(opsOf(plan.ops, 'record').map((o) => [(o as { record: AgentRecordV2 }).record.agentId, (o as { record: AgentRecordV2 }).record]))
    const after = planRuntimeMigration({ ...first, agents: first.agents.map((a) => ({ ...a, runtime: true, record: records.get(a.id) ?? null })) })
    expect(after.ops).toEqual([])
    expect(after.agents).toEqual([])
    expect(after.held).toEqual([])
    const fresh: AgentRecordV2 = { version: 2, use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude', ask: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' }, agentId: 'ada', login: 'home', skills: 'all', chrome: true, tempDir: `${H}/agents/ada/tmp`, harnesses: { claude: { configDir: `${H}/agents/ada/claude-config` } } }
    expect(planRuntimeMigration(home({ agents: [agent('ada', { runtime: true, record: fresh })], spaces: [space('m', 'ada', { main: true })] })).ops).toEqual([])
  })
})

describe('the Claude memory files as brain notes', () => {
  it('a project matched by its folder or by its chats becomes a note in that space; the rest is listed', () => {
    const projects = [
      { name: '-work-eml', files: ['/c/projects/-work-eml/memory/MEMORY.md'], transcripts: [] },
      { name: '-tmp-x', files: ['/c/projects/-tmp-x/memory/a.md'], transcripts: ['p-e1'] },
      { name: '-nowhere', files: ['/c/projects/-nowhere/memory/b.md'], transcripts: [] },
    ]
    const result = matchMemoryFiles(projects, [{ space: 'main-space', folder: '/work/eml', scope: 'project.p1' }], [session('e1', 'notes')], 'main-space')
    expect(result.notes).toEqual([
      { space: 'main-space', scope: 'project.p1', title: 'Claude memory: -work-eml/MEMORY.md', file: '/c/projects/-work-eml/memory/MEMORY.md' },
      { space: 'notes', scope: 'global', title: 'Claude memory: -tmp-x/a.md', file: '/c/projects/-tmp-x/memory/a.md' },
    ])
    expect(result.unmatched).toEqual(['/c/projects/-nowhere/memory/b.md'])
  })
})

describe('the migration report', () => {
  it('lists the agents, the held spaces and what needs doing', () => {
    const plan = planRuntimeMigration(home({ agents: [agent('juno'), agent('ada')], spaces: [space('m', 'ada', { main: true }), space('life', 'juno')] }))
    const report = migrationReport({ state: 'applied', at: '2026-12-06T10:00:00.000Z', plan, memory: { notes: 2, unmatched: ['x.md'] } })
    expect(report).toEqual({
      state: 'applied',
      at: '2026-12-06T10:00:00.000Z',
      agents: [
        { id: 'ada', name: 'Ada', kind: 'B', from: 'login "My login"', to: `${H}/agents/ada`, signInNeeded: [] },
        { id: 'juno', name: 'Juno', kind: 'B', from: 'login "My login"', to: `${H}/agents/juno`, signInNeeded: ['claude', 'codex'] },
      ],
      held: [],
      accounts: [],
      memoryNotes: 2,
      unmatched: ['x.md'],
      problems: [],
    })
  })
})

describe('subscriptions per space migration', () => {
  it('moves the signed-in folders of two logins into two account folders of the same agent, one per space', () => {
    const work = added('work')
    const prior = home({
      adoptInPlace: true, os: 'darwin', logins: [homeLogin, work], agents: [agent('ada')],
      spaces: [space('m', 'ada', { main: true }), space('work', 'ada', { login: 'work' }), space('unbound', null)],
      sessions: [session('work-chat', 'work', { loginId: 'work' })],
    })
    const base = planRuntimeMigration(prior)
    const record = base.ops.find((op) => op.op === 'record')?.record
    expect(record?.harnesses.claude?.configDir).toBe(homeLogin.configDirs.claude)
    expect(base.held).toEqual([])
    expect(base.ops.some((op) => op.op === 'rename')).toBe(false)

    const step = planSpaceSubscriptions(home({ ...prior, agents: [agent('ada', { runtime: true, record })] }), [], (cli, dir) => {
      if (cli !== 'claude') return null
      return { email: dir === work.configDirs.claude ? 'work@example.com' : 'private@example.com', plan: null }
    }, '2026-01-01T00:00:00Z')
    const selections = step.ops.filter((op) => op.op === 'space-use')
    expect(selections).toHaveLength(2)
    const [mainSelection, workSelection] = selections
    expect(mainSelection.use.claude).not.toBe(workSelection.use.claude)
    const migrated = step.ops.find((op) => op.op === 'record')?.record
    const workAccount = `${H}/agents/ada/accounts/${workSelection.use.claude}/claude-config`
    expect(migrated?.accounts?.claude?.[workSelection.use.claude!]?.configDir).toBe(workAccount)
    expect(step.ops).toContainEqual({ op: 'account-folder', agent: 'ada', provider: 'claude', subscription: workSelection.use.claude, from: work.configDirs.claude, to: workAccount })
    expect(step.ops.some((op) => op.op === 'move-session')).toBe(false)
    expect(step.ops).toContainEqual({ op: 'ledger', sessionId: 'work-chat', loginId: null })
  })

  it('moves a held space\'s Codex folder under a placeholder subscription when its account cannot be read', () => {
    const work = added('work')
    const base = planRuntimeMigration(home({ adoptInPlace: true, agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })] }))
    const record = base.ops.find((op) => op.op === 'record')?.record
    const held = [{ space: 'work', spaceName: 'Work', agent: 'ada', logins: ['home', 'work'] }]
    const state = home({
      logins: [homeLogin, work], held,
      agents: [agent('ada', { runtime: true, record })],
      spaces: [space('work', 'ada', { login: 'work' })],
    })
    const step = planSpaceSubscriptions(state, [], (cli) => cli === 'codex' ? undefined : null, '2026-01-01T00:00:00Z')
    expect(step.held).toEqual([])
    const placeholder = step.ops.find((op) => op.op === 'subscription')
    expect(placeholder?.subscription).toMatchObject({ cli: 'codex', name: 'Codex subscription', who: null })
    expect(step.ops).toContainEqual(expect.objectContaining({ op: 'account-folder', provider: 'codex', from: work.configDirs.codex }))
  })

  it('adopts a named browser subscription for the same account and moves only its transcripts', () => {
    const base = planRuntimeMigration(home({ adoptInPlace: true, agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })] }))
    const record = base.ops.find((op) => op.op === 'record')!.record
    const id = 'sub-browser'
    const folder = '/h/agents/ada/accounts/sub-browser/claude-config'
    const existing = { ...record, accounts: { claude: { [id]: { configDir: folder } } } }
    const state = home({
      agents: [agent('ada', { runtime: true, record: existing })],
      spaces: [space('m', 'ada', { main: true })],
      sessions: [session('chat', null)],
      existing: [...Object.values(homeLogin.configDirs), folder],
    })
    const plan = planSpaceSubscriptions(state, [{
      id, cli: 'claude', kind: 'signin', name: 'Browser', who: 'user@example.com', label: null, since: '2026-01-01',
    }], (cli) => cli === 'claude' ? { email: 'user@example.com', plan: null } : null, '2026-01-01')
    expect(plan.ops.find((op) => op.op === 'space-use')?.use.claude).toBe(id)
    expect(plan.ops.find((op) => op.op === 'move-session')).toMatchObject({ from: homeLogin.configDirs.claude, to: folder })
    expect(plan.ops.some((op) => op.op === 'subscription' || op.op === 'rename')).toBe(false)
  })

})
