import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAccountGate } from './helpers/account-gate.js'
import { withRuntime } from './helpers/space-runtime.js'

// A space picks its agent (http.ts): a new space binds an agent the home has, or one made with it, or the main
// space's; a space moves to another agent through the agents' use case (application/agents.ts), which refuses
// while its sessions run.

const home = mkdtempSync(join(tmpdir(), 'cockpit-spaces-agent-api-test-'))
process.env.EML_COCKPIT_HOME = home

const provisioned: Array<[string, string]> = []
vi.mock('../src/provision.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/provision.js')>()),
  homeHuman: () => ({ handle: 'alex', name: 'Alex' }),
  provisionSpace: async (name: string, agent: { id: string }) => { provisioned.push([name, agent.id]); return { brainId: `brain-${provisioned.length}`, token: `token-new-${provisioned.length}` } },
}))
vi.mock('../src/brain-info.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/brain-info.js')>()),
  readBrainInfo: () => ({ agents: [{ id: 'juno', name: 'Juno' }, { id: 'kira', name: 'Kira' }] }),
}))

const ORIGIN = 'http://cockpit.test'
const fakeSpace = (id: string, agent: string, main = false) => withRuntime({
  id, name: id, main, agent, upgrade: null, shared: false, color: 'slate', token: `token-${id}`,
  ledgerKey: main ? null : id, url: 'http://127.0.0.1:1',
  files: { mcpConfig: '/m.json', settings: '/s.json', emlConfig: '/e' },
})

describe('a space and its agent over HTTP', () => {
  let server: Server
  let base: string
  let openSpaces: { get(id: string): { skillsOff?: unknown } | undefined }
  const known = new Set(['juno', 'kira'])
  const calls: unknown[][] = []

  beforeAll(async () => {
    const config = await import('../src/config.js')
    const { BrainSpaces } = await import('../src/brain-space.js')
    const { createHostServer } = await import('../src/http.js')
    const { SessionLedger } = await import('../src/session-ledger.js')
    const { TurnTracker } = await import('../src/turn-state.js')
    const { AgentError } = await import('../src/application/agents.js')
    await config.writeCockpitConfig({ token: 'token-main', agent: 'juno', spaces: [{ token: 'token-life', agent: 'juno' }] })
    const spaces = new BrainSpaces(fakeSpace('main', 'juno', true) as never)
    spaces.add(fakeSpace('life', 'juno') as never)
    const admin = {
      details: async () => ({ ownRuntime: false, chrome: null, skills: null, signedIn: null, problem: null }),
      createAgent: async (input: { name: unknown; login: unknown }) => {
        calls.push(['create', input])
        if (input.name === 'Juno') throw new AgentError('AGENT_EXISTS', 'There is already an agent or a person named "juno".')
        known.add('nova')
        return { id: 'nova', name: 'Nova' }
      },
      moveSpaceToAgent: async (spaceId: string, agentId: string) => {
        calls.push(['move', spaceId, agentId])
        if (agentId === 'ghost') throw new AgentError('NO_SUCH_AGENT', 'No such agent')
        if (spaceId === 'busy') throw new AgentError('SESSIONS_RUNNING', 'Sessions are running in this space. Stop them first.')
        const space = spaces.get(spaceId)
        if (space) space.agent = agentId
      },
      setAgentSwitches: async () => {},
    }
    spaces.add(fakeSpace('busy', 'juno') as never)
    openSpaces = spaces
    // The skills per space: one off in every space but life and on in new ones, one off in new ones.
    const { SpaceSkillService } = await import('../src/application/space-skills.js')
    const { SkillStore } = await import('../src/infrastructure/plugins/skill-store.js')
    const skillStore = new SkillStore(join(home, 'plugins', 'skills.json'))
    await skillStore.update(() => ({ version: 1, skills: { 'lib:review': { on: ['life'], newSpaces: true }, 'lib:notes': { on: ['life'], newSpaces: false } }, done: [] }))
    const deps = {
      spaceSkills: new SpaceSkillService(skillStore, () => []),
      spaces,
      turns: new TurnTracker(),
      providers: { all: () => [], get: () => undefined, default: () => undefined, forSession: () => undefined },
      bridge: { ledger: new SessionLedger(), sessionState: () => 'ended', processes: () => [], isRunning: () => false },
      chat: { isRunning: () => false, processes: () => [] },
      agents: {
        get: (id: string | null) => (id && known.has(id) ? { id, name: id, token: `agent-token-${id}` } : undefined),
        expectsRuntime: () => false,
        list: () => [],
      },
      agentAdmin: admin,
      spaceUse: { choose: async (spaceId: string, use: unknown) => { calls.push(['use', spaceId, use]) }, apply: async () => {} },
      mcpUrl: 'http://127.0.0.1:1/mcp',
      hooksUrl: 'http://127.0.0.1:1/hooks',
      spawns: { on: () => {}, off: () => {}, list: () => [] },
      spawnToken: 'spawn-token',
      hookToken: 'hook-token',
      turnHookConfig: '',
    }
    server = createHostServer(Object.assign(deps, { accountGate: openAccountGate }) as never, [ORIGIN])
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve))
    rmSync(home, { recursive: true, force: true })
  })

  const call = async (method: string, route: string, body?: unknown) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) as Record<string, any> : null }
  }

  it('binds a new space to the main space\'s agent when it names none, as before', async () => {
    const made = await call('POST', '/api/spaces', { name: 'Plain' })
    expect(made.status).toBe(201)
    expect(made.body?.space).toMatchObject({ name: 'Plain', agent: 'juno' })
    expect(provisioned.at(-1)).toEqual(['Plain', 'juno'])
  })

  it('opens a new space with the skills a new space gets, as it would after a restart', async () => {
    const made = await call('POST', '/api/spaces', { name: 'Skilled' })
    expect(made.status).toBe(201)
    const off = { claude: { skillOverrides: { notes: 'off' }, enabledPlugins: {} }, codex: ['notes'], qwen: ['notes'] }
    expect(openSpaces.get(made.body?.space.id)?.skillsOff).toEqual(off)
  })

  it('binds a new space to the agent it picks, and refuses one the home does not have', async () => {
    const made = await call('POST', '/api/spaces', { name: 'Shop', agent: 'kira' })
    expect(made.status).toBe(201)
    expect(made.body?.space).toMatchObject({ name: 'Shop', agent: 'kira' })
    expect(provisioned.at(-1)).toEqual(['Shop', 'kira'])
    const refused = await call('POST', '/api/spaces', { name: 'Ghost town', agent: 'ghost' })
    expect([refused.status, refused.body?.error.code]).toEqual([400, 'NO_SUCH_AGENT'])
    const both = await call('POST', '/api/spaces', { name: 'Both', agent: 'kira', newAgent: { name: 'Nova', login: 'home' } })
    expect([both.status, both.body?.error.code]).toEqual([400, 'INVALID_INPUT'])
    expect(provisioned.map(([name]) => name)).not.toContain('Ghost town')
  })

  it('makes the agent a new space asks for, then binds the space to it; a bad name makes no agent, a login it names is ignored', async () => {
    const before = calls.length
    const unnamed = await call('POST', '/api/spaces', { name: '', newAgent: { name: 'Nova', login: 'home' } })
    expect([unnamed.status, unnamed.body?.error.code]).toEqual([400, 'NAME_REQUIRED'])
    expect(calls.length).toBe(before)
    const taken = await call('POST', '/api/spaces', { name: 'Taken', newAgent: { name: 'Juno', login: 'home' } })
    expect([taken.status, taken.body?.error.code]).toEqual([409, 'AGENT_EXISTS'])
    const bad = await call('POST', '/api/spaces', { name: 'Bad', newAgent: 'Nova' })
    expect([bad.status, bad.body?.error.code]).toEqual([400, 'INVALID_INPUT'])
    const made = await call('POST', '/api/spaces', { name: 'Garden', newAgent: { name: 'Nova', login: 'home' } })
    expect(made.status).toBe(201)
    expect(made.body?.space).toMatchObject({ name: 'Garden', agent: 'nova' })
    // Agents no longer run on logins (subscription per space): the login the body names never reaches the agent.
    expect(calls.at(-1)).toEqual(['create', { name: 'Nova' }])
    expect(provisioned.at(-1)).toEqual(['Garden', 'nova'])
  })

  it('gives a new space a subscription for Claude Code and Codex: a browser sign-in to sign in to where the home has none', async () => {
    const { subscriptionStore } = await import('../src/infrastructure/subscription-store.js')
    const made = await call('POST', '/api/spaces', { name: 'Fresh' })
    expect(made.status).toBe(201)
    const use = made.body?.space.use as { claude: string | null; codex: string | null; qwen: string | null } | undefined
    expect(use?.qwen).toBeNull()
    expect(subscriptionStore.get(use!.claude!)).toMatchObject({ cli: 'claude', kind: 'signin', who: null })
    expect(subscriptionStore.get(use!.codex!)).toMatchObject({ cli: 'codex', kind: 'signin', who: null })
    // The next new space takes the same ones: they are the ones the spaces use.
    const count = subscriptionStore.list().length
    await call('POST', '/api/spaces', { name: 'Fresh two' })
    expect(subscriptionStore.list()).toHaveLength(count)
    for (const sub of subscriptionStore.list()) subscriptionStore.remove(sub.id)
  })

  it('makes the folder of every subscription a new space runs on, of any kind, so it starts without a restart', async () => {
    const { existsSync } = await import('node:fs')
    const { subscriptionStore } = await import('../src/infrastructure/subscription-store.js')
    const token = subscriptionStore.add({ cli: 'claude', kind: 'token', name: 'Max', label: null, who: null }, { token: 'sk-ant-oat01-test' })
    const made = await call('POST', '/api/spaces', { name: 'Tokens' })
    expect(made.status).toBe(201)
    expect(existsSync(join(home, 'subscriptions', token.id, 'claude-config', 'projects'))).toBe(true)
    subscriptionStore.remove(token.id)
  })

  it('answers a switch of its subscriptions with the space and kept 0: no chat is kept behind any more', async () => {
    const switched = await call('PATCH', '/api/spaces/life', { use: { claude: null, codex: null, qwen: null } })
    expect(switched.status).toBe(200)
    expect(Object.keys(switched.body ?? {}).sort()).toEqual(['kept', 'space'])
    expect(switched.body?.kept).toBe(0)
    expect(switched.body?.space).toMatchObject({ id: 'life' })
    expect(calls.at(-1)).toEqual(['use', 'life', { claude: null, codex: null, qwen: null }])
  })

  it('changes what a space\'s sessions start with and may do, a part at a time, and refuses what is not a setting', async () => {
    const config = await import('../src/config.js')
    const changed = await call('PATCH', '/api/spaces/life', { run: { ask: false, codex: { reasoningEffort: 'high' } } })
    expect(changed.status).toBe(200)
    const run = { start: 'claude', ask: false, chrome: true, codex: { sandboxNetwork: false, reasoningEffort: 'high' } }
    expect(changed.body?.space).toMatchObject({ id: 'life', run })
    expect((await config.readCockpitConfig())?.spaces?.find((s) => s.token === 'token-life')?.run).toEqual(run)
    const main = await call('PATCH', '/api/spaces/main', { run: { start: 'codex', chrome: false } })
    expect(main.body?.space).toMatchObject({ run: { start: 'codex', ask: true, chrome: false } })
    expect((await config.readCockpitConfig())?.mainRun).toMatchObject({ start: 'codex', chrome: false })
    const refused = await call('PATCH', '/api/spaces/life', { run: { start: 'gpt' } })
    expect([refused.status, refused.body?.error]).toEqual([400, { code: 'INVALID_INPUT', message: 'start must be one of claude, codex, qwen' }])
  })

  it('gives a new space the session settings of its agent\'s other space, else the defaults', async () => {
    const made = await call('POST', '/api/spaces', { name: 'Like life', agent: 'juno' })
    expect(made.body?.space.run).toMatchObject({ start: 'codex', chrome: false })
    const fresh = await call('POST', '/api/spaces', { name: 'Fresh agent', newAgent: { name: 'Nova' } })
    expect(fresh.body?.space.run).toEqual({ start: 'claude', ask: true, chrome: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' } })
  })

  it('refuses a body that changes more than one thing at a time', async () => {
    const refused = await call('PATCH', '/api/spaces/life', { name: 'Elsewhere', run: { ask: false } })
    expect([refused.status, refused.body?.error]).toEqual([400, { code: 'INVALID_INPUT', message: 'Change one of agent, use, run, color or name at a time.' }])
  })

  it('moves a space to another agent, and says why it cannot', async () => {
    const moved = await call('PATCH', '/api/spaces/life', { agent: 'kira' })
    expect(moved.status).toBe(200)
    expect(moved.body?.space).toMatchObject({ id: 'life', agent: 'kira' })
    expect(calls.at(-1)).toEqual(['move', 'life', 'kira'])
    const busy = await call('PATCH', '/api/spaces/busy', { agent: 'kira' })
    expect([busy.status, busy.body?.error.code]).toEqual([409, 'SESSIONS_RUNNING'])
    const ghost = await call('PATCH', '/api/spaces/life', { agent: 'ghost' })
    expect([ghost.status, ghost.body?.error.code]).toEqual([400, 'NO_SUCH_AGENT'])
    const wrong = await call('PATCH', '/api/spaces/life', { agent: 42 })
    expect([wrong.status, wrong.body?.error.code]).toEqual([400, 'INVALID_INPUT'])
    const gone = await call('PATCH', '/api/spaces/gone', { agent: 'kira' })
    expect([gone.status, gone.body?.error.code]).toEqual([404, 'NO_SUCH_SPACE'])
  })
})
