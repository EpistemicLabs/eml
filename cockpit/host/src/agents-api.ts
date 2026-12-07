import type * as http from 'node:http'
import type { AgentBrain, AgentBrains } from './agents.js'
import { AgentError, type Agents } from './application/agents.js'
import { LoginError } from './application/logins.js'
import type { BrainSpaces } from './brain-space.js'
import { readBrainInfo, revealBrainFile, type BrainInfo } from './brain-info.js'
import { HANDLE, readCockpitConfig, updateCockpitConfig } from './config.js'
import { homeHuman } from './provision.js'
import { AGENT_BRAIN_ROUTES, isPageRoute, NOT_PASSED } from './page-brain-routes.js'

/**
 * The agents of this home for the UI (Settings › Agents, Settings › Spaces):
 *
 *   GET  /api/agents                     → { handle, agents: [{ id, name, brainId, spaces: [{ id, name }], ownRuntime,
 *                                          login, chrome, skills, signedIn: { <cli>: boolean }, qwenEndpoint, use,
 *                                          start, ask, codex, ready, accounts, problem }]
 *                                          (application/agents.ts AgentDetails; null where the agent has no runtime
 *                                          of its own, or no readable record; `login` is internal, the page shows none)
 *   POST /api/agents { name, login? }    → 201 { agent }: a new agent with its own runtime on the usual
 *                                          subscriptions, opened live
 *   PATCH /api/agents/:id { use?, start?, ask?, codex?, chrome?, skills?, login? } → { agent }: what it runs on per agent
 *                                          CLI, the CLI it starts with, whether it asks before risky actions
 *   GET  /api/agents/:id/brain/<path>    → a read of that agent's brain, as /api/brain reads a space's
 *                                          (GET only: an agent writes its own identity in a session;
 *                                          the brain token stays in the host)
 *   POST /api/agent-upgrade/handle       → { handle }: the home's human when the agent upgrade could
 *                                          not tell it; taken only while the config has none; the
 *                                          upgrade then runs at the next start
 *   POST /api/agent-upgrade/reveal       → opens the report folder of the active space's upgrade state
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

export interface AgentsApiDeps {
  agents: AgentBrains
  spaces: BrainSpaces
  /** The agents' use cases (application/agents.ts). */
  admin: Pick<Agents, 'details' | 'createAgent' | 'setAgentLogin' | 'setAgentSwitches' | 'setAgentChoices'>
  /** Who is in a brain, by its token (brain-info.ts); tests pass a stand-in. */
  info?: (token: string) => Pick<BrainInfo, 'agents' | 'users'>
  reveal?: (file: string) => Promise<void>
}

const BRAIN_PREFIX = /^\/api\/agents\/([^/]+)\/brain(\/.*)?$/
const AGENT_PATH = /^\/api\/agents\/([^/]+)$/

/** HTTP status of a refusal of the agents' or the logins' use cases; `inPath`: the route's path names the agent or space. */
const AGENT_STATUS: Record<string, number> = {
  INVALID_NAME: 400, INVALID_INPUT: 400, NO_SUCH_LOGIN: 400, NO_SUCH_SUBSCRIPTION: 400, AGENT_EXISTS: 409,
  NO_OWN_RUNTIME: 409, RECORD_V1: 409, RUNTIME_PROBLEM: 409, SESSIONS_RUNNING: 409,
}

/**
 * A refusal of the agents' use cases (or the logins', for an agent's login) as HTTP: what the route's path names is
 * not there (404), what the body named is not there or can't be taken (400), or what it asked can't be done now
 * (409). Anything else is the server's own failure (500, `fallback`).
 */
export function agentFailure(res: http.ServerResponse, json: Json, err: unknown, inPath: { agent?: boolean; space?: boolean }, fallback: string): void {
  if (err instanceof AgentError || err instanceof LoginError) {
    const status = (err.code === 'NO_SUCH_AGENT' && inPath.agent) || (err.code === 'NO_SUCH_SPACE' && inPath.space) ? 404
      : err.code === 'NO_SUCH_AGENT' || err.code === 'NO_SUCH_SPACE' ? 400
      : AGENT_STATUS[err.code] ?? 409
    json(res, status, { error: { code: err.code, message: err.message } })
    return
  }
  json(res, 500, { error: { code: fallback, message: (err as Error).message } })
}

export async function handleAgentsApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AgentsApiDeps,
  pathname: string,
  method: string,
  json: Json,
  readJson: ReadJson,
): Promise<boolean> {
  const info = deps.info ?? readBrainInfo
  const view = async (agent: AgentBrain, name?: string) => ({
    id: agent.id,
    name: name ?? info(agent.token).agents.find((a) => a.id === agent.id)?.name ?? agent.id,
    brainId: agent.brainId,
    spaces: deps.spaces.list().filter((s) => s.agent === agent.id).map((s) => ({ id: s.id, name: s.name })),
    ...(await deps.admin.details(agent.id)),
  })

  if (pathname === '/api/agents' && method === 'GET') {
    const config = await readCockpitConfig()
    const agents = await Promise.all(deps.agents.list().map((agent) => view(agent)))
    json(res, 200, { handle: config?.handle ?? null, name: homeHuman(config)?.name ?? null, agents })
    return true
  }

  if (pathname === '/api/agents' && method === 'POST') {
    const body = await readJson(req)
    try {
      const made = await deps.admin.createAgent({ name: body.name, ...(body.login !== undefined ? { login: body.login } : {}) })
      const agent = deps.agents.get(made.id)
      if (!agent) throw new Error(`agent ${made.id} was made but is not open`)
      json(res, 201, { agent: await view(agent, made.name) })
    } catch (err) {
      agentFailure(res, json, err, {}, 'AGENT_CREATE_FAILED')
    }
    return true
  }

  const one = AGENT_PATH.exec(pathname)
  if (one && method === 'PATCH') {
    const agent = deps.agents.get(decodeURIComponent(one[1]))
    // /api/agents/login is Claude Code's sign-in (http.ts), unless an agent goes by that id.
    if (!agent && one[1] === 'login') return false
    if (!agent) { json(res, 404, { error: { code: 'NO_SUCH_AGENT', message: 'No such agent' } }); return true }
    const body = await readJson(req)
    const { login, chrome, skills, use, start, ask, codex } = body
    if (login === undefined && chrome === undefined && skills === undefined && use === undefined && start === undefined && ask === undefined && codex === undefined) {
      json(res, 400, { error: { code: 'INVALID_INPUT', message: 'Give use, start, ask, codex, chrome or skills.' } })
      return true
    }
    if (login !== undefined && typeof login !== 'string') {
      json(res, 400, { error: { code: 'INVALID_INPUT', message: 'login must be a login\'s id.' } })
      return true
    }
    try {
      if (login !== undefined) await deps.admin.setAgentLogin(agent.id, login)
      if (use !== undefined || start !== undefined || ask !== undefined || codex !== undefined) {
        await deps.admin.setAgentChoices(agent.id, { ...(use !== undefined ? { use } : {}), ...(start !== undefined ? { start } : {}), ...(ask !== undefined ? { ask } : {}), ...(codex !== undefined ? { codex } : {}) })
      }
      if (chrome !== undefined || skills !== undefined) {
        await deps.admin.setAgentSwitches(agent.id, { ...(chrome !== undefined ? { chrome } : {}), ...(skills !== undefined ? { skills } : {}) })
      }
      json(res, 200, { agent: await view(agent) })
    } catch (err) {
      agentFailure(res, json, err, { agent: true }, 'AGENT_UPDATE_FAILED')
    }
    return true
  }

  const brain = BRAIN_PREFIX.exec(pathname)
  if (brain) {
    if (method !== 'GET') { json(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'An agent brain is read here; the agent writes it in a session.' } }); return true }
    const agent = deps.agents.get(decodeURIComponent(brain[1]))
    if (!agent) { json(res, 404, { error: { code: 'NO_SUCH_AGENT', message: 'No such agent' } }); return true }
    if (!isPageRoute(AGENT_BRAIN_ROUTES, method, brain[2] || '/')) { json(res, 403, { error: NOT_PASSED }); return true }
    const query = (req.url ?? '').includes('?') ? (req.url ?? '').slice((req.url ?? '').indexOf('?')) : ''
    const rel = `${brain[2] || '/'}${query}`
    try {
      const upstream = await fetch(`${agent.url}${rel}`, { headers: { Authorization: `Bearer ${agent.token}`, Accept: 'application/json' } })
      const text = await upstream.text()
      res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' })
      res.end(text)
    } catch {
      json(res, 502, { error: 'Failed to reach the brain API.' })
    }
    return true
  }

  if (pathname === '/api/agent-upgrade/handle' && method === 'POST') {
    const body = await readJson(req)
    const handle = typeof body.handle === 'string' ? body.handle.trim() : ''
    if (!HANDLE.test(handle)) {
      json(res, 400, { error: { code: 'INVALID_INPUT', message: 'A handle is 1–63 characters of a-z, 0-9, _ and -.' } })
      return true
    }
    const written = await updateCockpitConfig((config) => {
      if (!config) throw new Error('no cockpit config')
      if (config.handle) return null
      return { ...config, handle }
    })
    if (!written) { json(res, 409, { error: { code: 'HANDLE_SET', message: 'This cockpit has its handle already.' } }); return true }
    json(res, 200, { handle, restart: true })
    return true
  }

  if (pathname === '/api/agent-upgrade/reveal' && method === 'POST') {
    const space = deps.spaces.fromHeader(req.headers['x-cockpit-space'])
    const report = space?.upgrade?.report
    if (!report) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'No upgrade report for this space' } }); return true }
    await (deps.reveal ?? revealBrainFile)(report)
    json(res, 200, { success: true })
    return true
  }

  return false
}
