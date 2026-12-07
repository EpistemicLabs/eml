import { describe, it, expect, beforeEach } from 'vitest'
import { AgentError, createAgents, recordLogins, recordSubscriptionAgents, type AgentBrainStore, type AgentRecords, type AgentSpace, type LiveAgents, type SpaceSession } from '../src/application/agents.js'
import { DEFAULT_CODEX, type AgentRecord, type AgentRecordV1 } from '../src/domain/agent-runtime.js'
import { HOME_LOGIN_ID, type SessionLogin } from '../src/domain/login.js'
import type { Subscription } from '../src/domain/subscription.js'

// The agents of a home as use cases (application/agents.ts): a new agent with its brain, its own folders, its v2
// record and its config entry, opened live; its login and switches; a space moved to another agent with its chats.

const loginOf = (id: string): SessionLogin => ({ id, label: id, configDirs: { claude: `/logins/${id}/claude`, codex: `/logins/${id}/codex`, qwen: `/logins/${id}/qwen` } })

function fakes() {
  const records = new Map<string, AgentRecord>()
  const removed: string[] = []
  const log: string[] = []
  let failCreate = false
  const store: AgentRecords = {
    folderOf: (id) => `/home/agents/${id}`,
    exists: (id) => records.has(id),
    read: (id) => {
      const record = records.get(id)
      if (!record) throw new Error(`/home/agents/${id}/agent.json is missing`)
      return record
    },
    create: (record) => {
      if (failCreate) throw new Error('disk full')
      records.set(record.agentId, record)
      log.push(`create ${record.agentId}`)
    },
    write: (record) => { records.set(record.agentId, record); log.push(`write ${record.agentId}`) },
    remove: (id) => { records.delete(id); removed.push(id) },
  }
  const agents = [{ id: 'juno', name: 'Juno', ownRuntime: true }, { id: 'old', name: 'Old', ownRuntime: false }]
  let failProvision = false
  const brains: AgentBrainStore & { forgotten: string[] } = {
    forgotten: [],
    taken: async () => [...agents.map((a) => a.id), 'alex'],
    provision: async (agent) => {
      if (failProvision) throw new Error('control.db locked')
      agents.push({ ...agent, ownRuntime: true })
      log.push(`provision ${agent.id}`)
      return { brainId: `brain-${agent.id}`, token: `token-${agent.id}` }
    },
    forget: async (id) => { brains.forgotten.push(id); agents.splice(agents.findIndex((a) => a.id === id), 1) },
    list: () => agents,
  }
  let failOpen = false
  const live: LiveAgents & { opened: string[]; reopened: string[] } = {
    opened: [],
    reopened: [],
    open: (id, brain) => {
      if (failOpen) throw new Error('prepare failed')
      live.opened.push(`${id}:${brain.brainId}`)
    },
    reopen: async (id) => { live.reopened.push(id) },
    signedIn: async (record) => ({ claude: record.agentId === 'juno', codex: false }),
    accounts: async (record) => ({ claude: record.agentId === 'juno' ? { email: 'juno@example.test', plan: 'max' } : null }),
    qwenEndpoint: (record) => (record.agentId === 'juno' ? { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3.8:9b' } : null),
  }
  const spaces = new Map<string, AgentSpace>([
    ['life', { id: 'life', name: 'Life', agent: 'juno', ledgerKey: 'life', loginId: HOME_LOGIN_ID }],
    ['work', { id: 'work', name: 'Work', agent: 'old', ledgerKey: 'work', loginId: 'work' }],
  ])
  const running = new Set<string>()
  const bound: Array<[string, string]> = []
  let failBind = false
  const sessions: Array<SpaceSession & { space: string }> = [
    { sessionId: 'a', provider: 'claude', providerSessionId: null, loginId: null, space: 'life' },
    { sessionId: 'b', provider: 'claude', providerSessionId: null, loginId: 'work', space: 'work' },
  ]
  const moves: string[] = []
  const setLogins: Array<[string, string | null]> = []
  const logins = { catalog: async () => ({ logins: [loginOf(HOME_LOGIN_ID), loginOf('work')], defaultId: HOME_LOGIN_ID }) }
  const loginAgents = recordLogins({ records: store, brains, live })
  const subscriptionAgents = recordSubscriptionAgents({ records: store, brains, live })
  // The home's subscriptions: a Claude Code one and a Qwen Code API.
  const subs: Subscription[] = [
    { id: 'sub-claude', cli: 'claude', kind: 'token', name: 'Claude Max', label: 'Claude Max', who: 'a@example.test', since: '1' },
    { id: 'sub-qwen01', cli: 'qwen', kind: 'api', name: 'qwen3', label: 'qwen3', who: 'h.example', endpoint: { baseUrl: 'https://h.example/v1', model: 'qwen3' }, since: '2' },
  ]
  // What an agent without a runtime of its own runs on: the cockpit-wide choices (agents.json).
  const wide: { start: 'claude' | 'codex' | 'qwen'; ask: boolean } = { start: 'qwen', ask: true }
  const wideWrites: unknown[] = []
  const uses = createAgents({
    subscriptions: { list: () => subs, get: (id) => subs.find((s) => s.id === id) },
    records: store,
    brains,
    live,
    spaces: {
      get: (id) => spaces.get(id),
      running: (id) => running.has(id),
      bind: async (id, agent) => {
        if (failBind) throw new Error('config unwritable')
        bound.push([id, agent])
        const space = spaces.get(id)
        if (space) space.agent = agent
      },
    },
    sessions: {
      sessions: (key) => sessions.filter((s) => s.space === key),
      setLogin: (id, login) => { setLogins.push([id, login]) },
      transcripts: {
        find: (session, configDir) => [`${configDir}/projects/p/${session.sessionId}.jsonl`],
        move: (file, fromDir, toDir) => { moves.push(`${file} -> ${toDir}`); return true },
      },
    },
    logins: {
      ...logins,
      assignAgent: async (agentId, loginId) => {
        const login = (await logins.catalog()).logins.find((l) => l.id === loginId)
        if (!login) throw new AgentError('NO_SUCH_LOGIN', 'There is no such login.')
        await loginAgents.assign(agentId, login)
        return login
      },
    },
    loginFolders: (id) => loginOf(id),
    slugify: (name) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
    cockpitWide: { read: () => ({ ...wide }), write: (change) => { Object.assign(wide, change); wideWrites.push(change) } },
  })
  records.set('juno', { version: 2, agentId: 'juno', login: HOME_LOGIN_ID, use: { claude: 'own', codex: 'own', qwen: 'sub-qwen01' }, start: 'claude', ask: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' }, skills: 'all', chrome: true, tempDir: '/home/agents/juno/tmp', harnesses: { claude: { configDir: '/home/agents/juno/claude-config' } } })
  return {
    wide, wideWrites, uses, loginAgents, subscriptionAgents, subs, records, removed, log, brains, live, spaces, running, bound, moves, setLogins, sessions,
    failCreate: () => { failCreate = true }, failProvision: () => { failProvision = true }, failOpen: () => { failOpen = true }, failBind: () => { failBind = true },
  }
}

const code = async (run: Promise<unknown>) => {
  try { await run } catch (err) { return err instanceof AgentError ? err.code : String(err) }
  return null
}

describe('creating an agent', () => {
  let f: ReturnType<typeof fakes>
  beforeEach(() => { f = fakes() })

  it('makes its folders and v2 record, its brain with the runtime marked in the config, and opens it live', async () => {
    expect(await f.uses.createAgent({ name: ' Kira ', login: 'work' })).toEqual({ id: 'kira', name: 'Kira' })
    expect(f.records.get('kira')).toEqual({
      version: 2, agentId: 'kira', login: 'work', skills: 'all', chrome: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' }, tempDir: '/home/agents/kira/tmp',
      // The usual subscriptions: Claude Code's own sign-in (Juno's, over a subscription no agent uses), Codex's own
      // sign-in, the API Juno runs on.
      use: { claude: 'own', codex: 'own', qwen: 'sub-qwen01' }, start: 'claude', ask: true,
      harnesses: { claude: { configDir: '/home/agents/kira/claude-config' }, codex: { configDir: '/home/agents/kira/codex-config' }, qwen: { configDir: '/home/agents/kira/qwen-config' } },
    })
    // Folders and record first: what can be undone on the disk comes before the brain.
    expect(f.log).toEqual(['create kira', 'provision kira'])
    expect(f.live.opened).toEqual(['kira:brain-kira'])
  })

  it('takes the default login when none is named: the page names none', async () => {
    await f.uses.createAgent({ name: 'Kira' })
    expect(f.records.get('kira')).toMatchObject({ login: HOME_LOGIN_ID })
  })

  it('refuses an id an agent, the human or a folder has, and makes nothing', async () => {
    expect(await code(f.uses.createAgent({ name: 'Juno', login: HOME_LOGIN_ID }))).toBe('AGENT_EXISTS')
    expect(await code(f.uses.createAgent({ name: 'Alex', login: HOME_LOGIN_ID }))).toBe('AGENT_EXISTS')
    f.records.set('nova', f.records.get('juno') as AgentRecord)
    expect(await code(f.uses.createAgent({ name: 'Nova', login: HOME_LOGIN_ID }))).toBe('AGENT_EXISTS')
    expect(f.log).toEqual([])
  })

  it('refuses a name it cannot take and a login that is not there', async () => {
    expect(await code(f.uses.createAgent({ name: '', login: HOME_LOGIN_ID }))).toBe('INVALID_NAME')
    expect(await code(f.uses.createAgent({ name: '!!!', login: HOME_LOGIN_ID }))).toBe('INVALID_NAME')
    expect(await code(f.uses.createAgent({ name: 'x'.repeat(61), login: HOME_LOGIN_ID }))).toBe('INVALID_NAME')
    expect(await code(f.uses.createAgent({ name: 'Kira', login: 'gone' }))).toBe('NO_SUCH_LOGIN')
    expect(f.log).toEqual([])
  })

  it('takes its folders and record away again when the brain cannot be made', async () => {
    f.failProvision()
    await expect(f.uses.createAgent({ name: 'Kira', login: HOME_LOGIN_ID })).rejects.toThrow('control.db locked')
    expect(f.records.has('kira')).toBe(false)
    expect(f.removed).toEqual(['kira'])
  })

  it('takes the config entry, the folders and the record away again when it cannot be opened live', async () => {
    f.failOpen()
    await expect(f.uses.createAgent({ name: 'Kira', login: HOME_LOGIN_ID })).rejects.toThrow('prepare failed')
    expect(f.brains.forgotten).toEqual(['kira'])
    expect(f.records.has('kira')).toBe(false)
  })

  it('leaves nothing when its folders cannot be made', async () => {
    f.failCreate()
    await expect(f.uses.createAgent({ name: 'Kira', login: HOME_LOGIN_ID })).rejects.toThrow('disk full')
    expect(f.removed).toEqual(['kira'])
    expect(f.log).toEqual([])
  })
})

describe('an agent\'s login and switches', () => {
  let f: ReturnType<typeof fakes>
  beforeEach(() => { f = fakes() })

  it('gives the agent a login in its record and reopens its spaces\' runtime', async () => {
    await f.uses.setAgentLogin('juno', 'work')
    expect(f.records.get('juno')).toMatchObject({ login: 'work' })
    expect(f.live.reopened).toEqual(['juno'])
    expect(await code(f.uses.setAgentLogin('juno', 'gone'))).toBe('NO_SUCH_LOGIN')
  })

  it('lists the agents with the login their record names; none for an agent without a v2 record', async () => {
    expect(await f.loginAgents.list()).toEqual([{ id: 'juno', name: 'Juno', login: HOME_LOGIN_ID }, { id: 'old', name: 'Old', login: null }])
    // What its own folders report, for the logins card; nothing for an agent without a readable record.
    expect(await f.loginAgents.accounts('juno')).toEqual({ claude: { email: 'juno@example.test', plan: 'max' } })
    expect(await f.loginAgents.accounts('ghost')).toEqual({})
  })

  it('switches chrome and the skills in the record and reopens its spaces\' runtime', async () => {
    await f.uses.setAgentSwitches('juno', { chrome: false, skills: ['mine'] })
    expect(f.records.get('juno')).toMatchObject({ chrome: false, skills: ['mine'] })
    await f.uses.setAgentSwitches('juno', { skills: 'all' })
    expect(f.records.get('juno')).toMatchObject({ chrome: false, skills: 'all' })
    expect(f.live.reopened).toEqual(['juno', 'juno'])
  })

  it('refuses switches it cannot take, an unknown agent and one without a v2 record', async () => {
    expect(await code(f.uses.setAgentSwitches('juno', { chrome: 'yes' }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentSwitches('juno', { skills: [''] }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentSwitches('juno', {}))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentSwitches('ghost', { chrome: true }))).toBe('NO_SUCH_AGENT')
    expect(await code(f.uses.setAgentSwitches('old', { chrome: true }))).toBe('NO_OWN_RUNTIME')
    const v1: AgentRecordV1 = { version: 1, agentId: 'old', login: null, mcpServers: [], skills: [], chrome: false, tempDir: '/t', harnesses: {}, use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude', ask: true, codex: { ...DEFAULT_CODEX } }
    f.records.set('old', v1)
    f.brains.list()[1].ownRuntime = true
    expect(await code(f.uses.setAgentSwitches('old', { chrome: true }))).toBe('RECORD_V1')
    expect(f.live.reopened).toEqual([])
  })

  it('says what the UI shows of an agent: what it runs on per CLI, whether each can start, its switches and its own sign-ins', async () => {
    expect(await f.uses.details('juno')).toEqual({
      ownRuntime: true, login: HOME_LOGIN_ID, chrome: true, skills: 'all', signedIn: { claude: true, codex: false },
      qwenEndpoint: { baseUrl: 'https://h.example/v1', model: 'qwen3' },
      use: { claude: 'own', codex: 'own', qwen: 'sub-qwen01' }, start: 'claude', ask: true,
      codex: { sandboxNetwork: false, reasoningEffort: 'default' },
      // Only the CLIs its record has a folder for.
      ready: { claude: true },
      accounts: { claude: { email: 'juno@example.test', plan: 'max' } },
      problem: null,
    })
    // An agent without a runtime of its own starts and asks as the cockpit-wide choices say.
    expect(await f.uses.details('old')).toEqual({ ownRuntime: false, login: null, chrome: null, skills: null, signedIn: null, qwenEndpoint: null, use: null, start: 'qwen', ask: true, codex: null, ready: null, accounts: null, problem: null })
    f.records.delete('juno')
    expect(await f.uses.details('juno')).toMatchObject({ ownRuntime: true, login: null, signedIn: null, qwenEndpoint: null, use: null, problem: '/home/agents/juno/agent.json is missing' })
  })

  it('is ready per CLI only on a subscription that is there or its own folder signed in', async () => {
    const juno = f.records.get('juno') as AgentRecord
    f.records.set('juno', { ...juno, harnesses: { claude: { configDir: '/c' }, codex: { configDir: '/x' }, qwen: { configDir: '/q' } }, use: { claude: 'sub-gone00', codex: 'own', qwen: 'sub-qwen01' } } as AgentRecord)
    expect((await f.uses.details('juno')).ready).toEqual({ claude: false, codex: false, qwen: true })
    f.records.set('juno', { ...juno, harnesses: { claude: { configDir: '/c' }, qwen: { configDir: '/q' } }, use: { claude: 'sub-claude', codex: 'own', qwen: null } } as AgentRecord)
    expect((await f.uses.details('juno')).ready).toEqual({ claude: true, qwen: false })
  })
})

describe('what an agent runs on', () => {
  let f: ReturnType<typeof fakes>
  beforeEach(() => { f = fakes() })

  it('sets the cockpit-wide start and ask for an agent without a runtime of its own', async () => {
    await f.uses.setAgentChoices('old', { start: 'codex', ask: false })
    expect(f.wideWrites).toEqual([{ start: 'codex', ask: false }])
    expect(await f.uses.details('old')).toMatchObject({ start: 'codex', ask: false })
    expect(await code(f.uses.setAgentChoices('old', { start: 'gemini' }))).toBe('INVALID_INPUT')
    expect(f.live.reopened).toEqual([])
  })

  it('puts it on a subscription per CLI, sets the CLI it starts with and whether it asks, and reopens its spaces\' runtime', async () => {
    await f.uses.setAgentChoices('juno', { use: { claude: 'sub-claude', qwen: null } })
    expect(f.records.get('juno')).toMatchObject({ use: { claude: 'sub-claude', codex: 'own', qwen: null }, start: 'claude', ask: true })
    await f.uses.setAgentChoices('juno', { start: 'codex', ask: false })
    expect(f.records.get('juno')).toMatchObject({ use: { claude: 'sub-claude', codex: 'own', qwen: null }, start: 'codex', ask: false })
    await f.uses.setAgentChoices('juno', { use: { claude: 'own' } })
    expect(f.records.get('juno')).toMatchObject({ use: { claude: 'own' } })
    await f.uses.setAgentChoices('juno', { codex: { sandboxNetwork: true } })
    await f.uses.setAgentChoices('juno', { codex: { reasoningEffort: 'high' } })
    expect(f.records.get('juno')).toMatchObject({ codex: { sandboxNetwork: true, reasoningEffort: 'high' } })
    expect(f.live.reopened).toEqual(['juno', 'juno', 'juno', 'juno', 'juno'])
  })

  it('refuses what it can\'t take: a subscription of another CLI or none, Codex on a subscription, Qwen Code on its own', async () => {
    expect(await code(f.uses.setAgentChoices('juno', { use: { claude: 'sub-qwen01' } }))).toBe('NO_SUCH_SUBSCRIPTION')
    expect(await code(f.uses.setAgentChoices('juno', { use: { claude: 'sub-nothere' } }))).toBe('NO_SUCH_SUBSCRIPTION')
    expect(await code(f.uses.setAgentChoices('juno', { use: { codex: 'sub-claude' } }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentChoices('juno', { use: { qwen: 'own' } }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentChoices('juno', { use: { gemini: null } }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentChoices('juno', { start: 'gemini' }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentChoices('juno', { ask: 'yes' }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentChoices('juno', {}))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentChoices('juno', { codex: { sandboxNetwork: 'yes' } }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentChoices('juno', { codex: { reasoningEffort: 'Very High' } }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentChoices('juno', { codex: { other: 1 } }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentChoices('juno', { codex: 'on' }))).toBe('INVALID_INPUT')
    expect(await code(f.uses.setAgentChoices('old', { use: { claude: null } }))).toBe('NO_OWN_RUNTIME')
    expect(await code(f.uses.setAgentChoices('old', { codex: { sandboxNetwork: true } }))).toBe('NO_OWN_RUNTIME')
    expect(f.wideWrites).toEqual([])
    expect(f.live.reopened).toEqual([])
  })

  it('lists the agents for the subscriptions with what each record names', async () => {
    expect(await f.subscriptionAgents.list()).toEqual([
      { id: 'juno', name: 'Juno', use: { claude: 'own', codex: 'own', qwen: 'sub-qwen01' }, start: 'claude' },
      { id: 'old', name: 'Old', use: null, start: null },
    ])
    expect(await f.subscriptionAgents.accounts('ghost')).toEqual({})
  })

})

describe('moving a space to another agent', () => {
  let f: ReturnType<typeof fakes>
  beforeEach(() => { f = fakes() })

  it('is refused while sessions run in the space, and nothing moves', async () => {
    f.running.add('life')
    expect(await code(f.uses.moveSpaceToAgent('life', 'old'))).toBe('SESSIONS_RUNNING')
    expect(f.bound).toEqual([])
    expect(f.moves).toEqual([])
  })

  it('moves only that space\'s transcripts, from the agent\'s folders to the other\'s login, and rebinds it', async () => {
    await f.uses.moveSpaceToAgent('life', 'old')
    // Life runs on the home login, which keeps old's sessions there.
    expect(f.moves).toEqual(['/home/agents/juno/claude-config/projects/p/a.jsonl -> /logins/home/claude'])
    expect(f.setLogins).toEqual([['a', HOME_LOGIN_ID]])
    expect(f.bound).toEqual([['life', 'old']])
  })

  it('moves a space of an agent without a runtime from each session\'s login into the agent\'s own folders', async () => {
    await f.uses.moveSpaceToAgent('work', 'juno')
    expect(f.moves).toEqual(['/logins/work/claude/projects/p/b.jsonl -> /home/agents/juno/claude-config'])
    expect(f.setLogins).toEqual([['b', null]])
  })

  it('moves the transcripts back when the binding cannot be written', async () => {
    f.failBind()
    await expect(f.uses.moveSpaceToAgent('work', 'juno')).rejects.toThrow('config unwritable')
    expect(f.moves).toEqual([
      '/logins/work/claude/projects/p/b.jsonl -> /home/agents/juno/claude-config',
      '/home/agents/juno/claude-config/projects/p/b.jsonl -> /logins/work/claude',
    ])
    expect(f.setLogins).toEqual([['b', null], ['b', 'work']])
  })

  it('does nothing for the agent it has, and refuses an unknown space or agent', async () => {
    await f.uses.moveSpaceToAgent('life', 'juno')
    expect(f.bound).toEqual([])
    expect(await code(f.uses.moveSpaceToAgent('gone', 'juno'))).toBe('NO_SUCH_SPACE')
    expect(await code(f.uses.moveSpaceToAgent('life', 'ghost'))).toBe('NO_SUCH_AGENT')
  })
})
