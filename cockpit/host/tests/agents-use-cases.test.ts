import { describe, it, expect, beforeEach } from 'vitest'
import { AgentError, createAgents, recordLogins, type AgentBrainStore, type AgentRecords, type AgentSpace, type LiveAgents, type SpaceSession } from '../src/application/agents.js'
import type { AgentRecord, AgentRecordV1 } from '../src/domain/agent-runtime.js'
import { HOME_LOGIN_ID, type SessionLogin } from '../src/domain/login.js'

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
  const uses = createAgents({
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
  })
  records.set('juno', { version: 2, agentId: 'juno', login: HOME_LOGIN_ID, skills: 'all', chrome: true, tempDir: '/home/agents/juno/tmp', harnesses: { claude: { configDir: '/home/agents/juno/claude-config' } } })
  return {
    uses, loginAgents, records, removed, log, brains, live, spaces, running, bound, moves, setLogins, sessions,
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
      version: 2, agentId: 'kira', login: 'work', skills: 'all', chrome: true, tempDir: '/home/agents/kira/tmp',
      harnesses: { claude: { configDir: '/home/agents/kira/claude-config' }, codex: { configDir: '/home/agents/kira/codex-config' }, qwen: { configDir: '/home/agents/kira/qwen-config' } },
    })
    // Folders and record first: what can be undone on the disk comes before the brain.
    expect(f.log).toEqual(['create kira', 'provision kira'])
    expect(f.live.opened).toEqual(['kira:brain-kira'])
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
    const v1: AgentRecordV1 = { version: 1, agentId: 'old', login: null, mcpServers: [], skills: [], chrome: false, tempDir: '/t', harnesses: {} }
    f.records.set('old', v1)
    f.brains.list()[1].ownRuntime = true
    expect(await code(f.uses.setAgentSwitches('old', { chrome: true }))).toBe('RECORD_V1')
    expect(f.live.reopened).toEqual([])
  })

  it('says what the UI shows of an agent: its login, switches, sign-in per CLI and problem', async () => {
    expect(await f.uses.details('juno')).toEqual({
      ownRuntime: true, login: HOME_LOGIN_ID, chrome: true, skills: 'all', signedIn: { claude: true, codex: false },
      qwenEndpoint: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3.8:9b' }, problem: null,
    })
    expect(await f.uses.details('old')).toEqual({ ownRuntime: false, login: null, chrome: null, skills: null, signedIn: null, qwenEndpoint: null, problem: null })
    f.records.set('juno', { ...(f.records.get('juno') as AgentRecord), login: 'gone' } as AgentRecord)
    expect((await f.uses.details('juno')).problem).toBe('Its login "gone" is gone; pick another one in Settings › Agents.')
    f.records.delete('juno')
    expect(await f.uses.details('juno')).toMatchObject({ ownRuntime: true, login: null, signedIn: null, qwenEndpoint: null, problem: '/home/agents/juno/agent.json is missing' })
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
