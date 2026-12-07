import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The agents API (agents-api.ts): the home's agents with the spaces they
// work in, a GET-only read of an agent's brain with the token staying in the
// host, the handle the upgrade waits for (taken once), the report folder.

const home = mkdtempSync(join(tmpdir(), 'cockpit-agents-api-test-'))
process.env.EML_COCKPIT_HOME = home

let brain: http.Server
let host: http.Server
let base: string
const seen: Array<{ method: string; url: string; auth?: string }> = []
const revealed: string[] = []
const calls: unknown[][] = []
let admin: Record<string, unknown>
let agents: InstanceType<typeof import('../src/agents.js')['AgentBrains']>

const listen = (server: http.Server) =>
  new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

beforeAll(async () => {
  const { handleAgentsApi } = await import('../src/agents-api.js')
  const { AgentBrains } = await import('../src/agents.js')
  // The agent's display name comes from its brain's agents table (readBrainInfo); a stand-in here.
  const info = () => ({ agents: [{ id: 'juno', name: 'Juno' }], users: [{ id: 'alex', name: 'Alex' }] })
  const reveal = async (file: string) => { revealed.push(file) }
  writeFileSync(join(home, 'config'), JSON.stringify({ token: 't', spaces: [{ token: 'u', name: 'Life', agent: 'juno' }], agents: [{ id: 'juno', token: 'j' }] }))

  brain = http.createServer((req, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ count: 1, engrams: [{ id: 'p1', type: 'profile', scope: 'agent.juno' }] }))
  })
  const brainUrl = `http://127.0.0.1:${await listen(brain)}`
  agents = new AgentBrains([{ id: 'juno', brainId: 'brain-juno', url: brainUrl, token: 'brain-token-juno' }])
  const { AgentError } = await import('../src/application/agents.js')
  const { LoginError } = await import('../src/application/logins.js')
  // The agents' use cases (application/agents.ts) as stand-ins: what each route asks them, and their refusals.
  admin = {
    details: async (id: string) => (id === 'juno'
      ? { ownRuntime: true, login: 'home', chrome: true, skills: 'all', signedIn: { claude: true, codex: false, qwen: false }, problem: null }
      : { ownRuntime: true, login: 'work', chrome: true, skills: 'all', signedIn: { claude: false }, problem: null }),
    createAgent: async (input: { name: unknown; login: unknown }) => {
      calls.push(['create', input])
      if (input.name === '') throw new AgentError('INVALID_NAME', 'An agent\'s name has 1–60 characters.')
      if (input.name === 'Juno') throw new AgentError('AGENT_EXISTS', 'There is already an agent or a person named "juno".')
      if (input.login === 'gone') throw new AgentError('NO_SUCH_LOGIN', 'There is no such login.')
      agents.add({ id: 'kira', brainId: 'brain-kira', url: brainUrl, token: 'brain-token-kira', runtime: true })
      return { id: 'kira', name: 'Kira' }
    },
    setAgentLogin: async (id: string, login: string) => {
      calls.push(['login', id, login])
      if (login === 'gone') throw new LoginError('NO_SUCH_LOGIN', 'There is no such login.')
      if (id === 'old') throw new LoginError('NO_OWN_RUNTIME', 'no runtime')
    },
    setAgentChoices: async (id: string, choices: Record<string, unknown>) => {
      calls.push(['choices', id, choices])
      if (choices.start === 'gemini') throw new AgentError('INVALID_INPUT', 'start must be one of claude, codex, qwen.')
      if ((choices.use as Record<string, unknown> | undefined)?.claude === 'sub-gone00') throw new AgentError('NO_SUCH_SUBSCRIPTION', 'There is no such subscription.')
    },
    setAgentSwitches: async (id: string, switches: Record<string, unknown>) => {
      calls.push(['switches', id, switches])
      if (switches.chrome === 'yes') throw new AgentError('INVALID_INPUT', 'chrome must be true or false.')
    },
  }
  const main = { id: 'brain-main', name: 'Main', main: true, agent: 'juno', upgrade: null }
  const life = { id: 'brain-life', name: 'Life', main: false, agent: null, upgrade: { reason: 'the brain needs intervention first (status needs_intervention)', report: '/tmp/reports/x' } }
  const spaces = {
    list: () => [main, life],
    fromHeader: (h: string | string[] | undefined) => (h === 'brain-life' ? life : h === undefined || h === '' ? main : null),
  }
  host = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const json = (r: http.ServerResponse, status: number, payload: unknown) => { r.writeHead(status, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(payload)) }
    const readJson = async (r: http.IncomingMessage) => {
      let raw = ''
      for await (const c of r) raw += c
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    }
    void handleAgentsApi(req, res, { agents, spaces, info, reveal, admin } as never, url.pathname, req.method ?? 'GET', json, readJson)
      .then((handled) => { if (!handled) json(res, 404, { error: 'no route' }) })
  })
  base = `http://127.0.0.1:${await listen(host)}`
})

afterAll(async () => {
  await new Promise((r) => host.close(r))
  await new Promise((r) => brain.close(r))
  rmSync(home, { recursive: true, force: true })
})

describe('agents API', () => {
  it('lists the agents with their names and the spaces they work in', async () => {
    const res = await fetch(`${base}/api/agents`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ handle: null, name: null, agents: [{
      id: 'juno', name: 'Juno', brainId: 'brain-juno', spaces: [{ id: 'brain-main', name: 'Main' }],
      ownRuntime: true, login: 'home', chrome: true, skills: 'all', signedIn: { claude: true, codex: false, qwen: false }, problem: null,
    }] })
  })

  const send = (method: string, path: string, body: unknown) =>
    fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const errorOf = async (res: Response) => [res.status, ((await res.json()) as { error: { code: string } }).error.code]

  it('creates an agent with its name and login (201), and says why it cannot', async () => {
    expect(await errorOf(await send('POST', '/api/agents', { name: '', login: 'home' }))).toEqual([400, 'INVALID_NAME'])
    expect(await errorOf(await send('POST', '/api/agents', { name: 'Juno', login: 'home' }))).toEqual([409, 'AGENT_EXISTS'])
    expect(await errorOf(await send('POST', '/api/agents', { name: 'Kira', login: 'gone' }))).toEqual([400, 'NO_SUCH_LOGIN'])
    const made = await send('POST', '/api/agents', { name: 'Kira', login: 'work' })
    expect(made.status).toBe(201)
    expect(await made.json()).toEqual({ agent: {
      id: 'kira', name: 'Kira', brainId: 'brain-kira', spaces: [],
      ownRuntime: true, login: 'work', chrome: true, skills: 'all', signedIn: { claude: false }, problem: null,
    } })
    expect(calls.filter((c) => c[0] === 'create').at(-1)).toEqual(['create', { name: 'Kira', login: 'work' }])
  })

  it('changes an agent\'s login and switches, and says why it cannot', async () => {
    const res = await send('PATCH', '/api/agents/juno', { login: 'work', chrome: false, skills: ['mine'] })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ agent: { id: 'juno', login: 'home' } })
    expect(calls.slice(-2)).toEqual([['login', 'juno', 'work'], ['switches', 'juno', { chrome: false, skills: ['mine'] }]])
    expect(await errorOf(await send('PATCH', '/api/agents/ghost', { chrome: true }))).toEqual([404, 'NO_SUCH_AGENT'])
    expect(await errorOf(await send('PATCH', '/api/agents/juno', {}))).toEqual([400, 'INVALID_INPUT'])
    expect(await errorOf(await send('PATCH', '/api/agents/juno', { login: 42 }))).toEqual([400, 'INVALID_INPUT'])
    expect(await errorOf(await send('PATCH', '/api/agents/juno', { login: 'gone' }))).toEqual([400, 'NO_SUCH_LOGIN'])
    expect(await errorOf(await send('PATCH', '/api/agents/juno', { chrome: 'yes' }))).toEqual([400, 'INVALID_INPUT'])
    agents.add({ id: 'old', brainId: 'brain-old', url: 'http://127.0.0.1:1', token: 't-old' })
    expect(await errorOf(await send('PATCH', '/api/agents/old', { login: 'work' }))).toEqual([409, 'NO_OWN_RUNTIME'])
  })

  it('changes what an agent runs on, the CLI it starts with and whether it asks', async () => {
    const res = await send('PATCH', '/api/agents/juno', { use: { claude: 'sub-abcdef' }, start: 'codex', ask: false })
    expect(res.status).toBe(200)
    expect(calls.at(-1)).toEqual(['choices', 'juno', { use: { claude: 'sub-abcdef' }, start: 'codex', ask: false }])
    await send('PATCH', '/api/agents/juno', { ask: true })
    expect(calls.at(-1)).toEqual(['choices', 'juno', { ask: true }])
    await send('PATCH', '/api/agents/juno', { codex: { sandboxNetwork: true } })
    expect(calls.at(-1)).toEqual(['choices', 'juno', { codex: { sandboxNetwork: true } }])
    expect(await errorOf(await send('PATCH', '/api/agents/juno', { start: 'gemini' }))).toEqual([400, 'INVALID_INPUT'])
    expect(await errorOf(await send('PATCH', '/api/agents/juno', { use: { claude: 'sub-gone00' } }))).toEqual([400, 'NO_SUCH_SUBSCRIPTION'])
  })

  it('creates an agent with a name only: the page names no login', async () => {
    const made = await send('POST', '/api/agents', { name: 'Kira' })
    expect(made.status).toBe(201)
    expect(calls.filter((c) => c[0] === 'create').at(-1)).toEqual(['create', { name: 'Kira' }])
  })

  it('reads an agent brain on the host\'s token, GET only, and knows no other agent', async () => {
    seen.length = 0
    const res = await fetch(`${base}/api/agents/juno/brain/list?type=profile&scope=agent.juno`)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ count: 1 })
    expect(seen).toEqual([{ method: 'GET', url: '/list?type=profile&scope=agent.juno', auth: 'Bearer brain-token-juno' }])
    expect((await fetch(`${base}/api/agents/juno/brain/engram/x`, { method: 'POST', body: '{}' })).status).toBe(405)
    expect((await fetch(`${base}/api/agents/scout/brain/list`)).status).toBe(404)
    expect(seen).toHaveLength(1)
  })

  it('reads only what Settings › Agent reads (page-brain-routes.ts): another GET is not passed', async () => {
    seen.length = 0
    for (const path of ['/team', '/hygiene', '/stats', '/engram/x', '']) {
      const res = await fetch(`${base}/api/agents/juno/brain${path}`)
      expect(res.status, path).toBe(403)
      expect((await res.json()).error.code).toBe('NOT_PASSED')
    }
    expect(seen).toEqual([])
  })

  it('takes the handle once, checked, and says the upgrade runs at the next start', async () => {
    const post = (body: unknown) => fetch(`${base}/api/agent-upgrade/handle`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    expect((await post({ handle: 'Not A Handle' })).status).toBe(400)
    expect((await post({})).status).toBe(400)
    const ok = await post({ handle: ' alex ' })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ handle: 'alex', restart: true })
    const { readCockpitConfig } = await import('../src/config.js')
    expect((await readCockpitConfig())?.handle).toBe('alex')
    const again = await post({ handle: 'bob' })
    expect(again.status).toBe(409)
    expect((await readCockpitConfig())?.handle).toBe('alex')
  })

  it('reveals the active space\'s report folder, and has none for a bound space', async () => {
    expect((await fetch(`${base}/api/agent-upgrade/reveal`, { method: 'POST', headers: { 'x-cockpit-space': 'brain-life' } })).status).toBe(200)
    expect(revealed).toEqual(['/tmp/reports/x'])
    expect((await fetch(`${base}/api/agent-upgrade/reveal`, { method: 'POST' })).status).toBe(404)
  })
})
