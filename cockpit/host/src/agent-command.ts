import { cockpitWideChoices } from './infrastructure/legacy-choices.js'
import { createRequire } from 'node:module'
import * as fs from 'node:fs'
import * as net from 'node:net'
import * as path from 'node:path'
import { readCockpitConfig, updateCockpitConfig, type CockpitConfig } from './config.js'
import { forgetAgent, homeHuman, provisionAgent, type Core as ProvisionCore } from './provision.js'
import { createAgents, type AgentSpace } from './application/agents.js'
import { BRAIN_MCP_SERVER, allowedMcpServers, type AgentRecord } from './domain/agent-runtime.js'
import { HOME_LOGIN_ID } from './domain/login.js'
import { agentMcpFile, agentRuntimeFile, diskAgentRecords, readAgentRuntime } from './infrastructure/agent-records.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { importAgentMcpServers } from './infrastructure/plugins/mcp-import.js'
import { copyAgentSkills, agentLoginStatus } from './infrastructure/providers/claude/isolation.js'
import { diskTranscripts } from './infrastructure/session-transcripts.js'
import { bookOf } from './login-book.js'
import { AGENTS_DIR, CONFIG_DIR, CORE_INDEX, DATA_DIR, loginById } from './paths.js'
import { SessionLedger } from './session-ledger.js'

/**
 * `eml-cockpit agent create|status|sync-skills` and `eml-cockpit rotate-brain-token`:
 * set up an agent's own runtime (domain/agent-runtime.ts) and replace a brain token. No
 * command prints a credential or the value of an MCP definition.
 *
 * agent create <name> [--space <name|brain id>]
 *              [--mcp <a,b> --mcp-from <json file>] [--skills <x,y>] [--skills-from <folder>]
 *   A new agent with its own runtime (application/agents.ts createAgent): its
 *   folders (one per agent CLI and a temp folder), its v2 record on the login
 *   named (default: the home login), its brain and its entry in the cockpit
 *   config. A name the home has is refused. --space moves that space to it with
 *   its chats; --mcp makes the listed servers plugins switched on in that space
 *   (never part of the record). With a cockpit running, the cockpit does it and
 *   opens the agent live; without one, it is done here and the next start opens
 *   it. Then sign the agent in once (Settings › Agents).
 *
 * agent status [<id>]
 *   Reads the agent's files only. Never starts `claude`: a short-lived CLI process
 *   may begin a token refresh and exit before saving it, which blanks the login.
 *
 * rotate-brain-token <main|name|brain id>
 *   With the cockpit stopped: issues a new token under the old one's name, stores
 *   it in the cockpit config and revokes the old one.
 */

const require = createRequire(import.meta.url)
const say = (line: string) => process.stdout.write(`${line}\n`)

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}

const names = (raw: string | undefined) => (raw ?? '').split(',').map((n) => n.trim()).filter(Boolean)

interface ControlDb {
  prepare(sql: string): { run(...args: unknown[]): { changes: number }; get(...args: unknown[]): unknown }
  close(): void
}

interface Core {
  initControlDatabase(file: string): ControlDb
  verifyToken(control: ControlDb, token: string): { tokenId: string; userId: string; brainId: string; caller: string | null } | null
  issueToken(control: ControlDb, opts: { userId: string; brainId: string; name?: string | null }): { plaintext: string }
  revokeToken(control: ControlDb, tokenId: string): boolean
}

const loadCore = () => require(CORE_INDEX) as Core & ProvisionCore & { slugifyIdentityName: (name: string) => string }
const controlPath = () => path.join(DATA_DIR, 'control.db')

/** The token and display name of a further space, by its display name or brain id. */
function findSpace(config: CockpitConfig, control: ControlDb, core: Core, wanted: string) {
  for (const space of config.spaces ?? []) {
    const verified = core.verifyToken(control, space.token)
    if (verified && (verified.brainId === wanted || space.name === wanted)) return { ...space, verified }
  }
  return null
}

function parseCreate(argv: string[]) {
  const name = argv[0]
  if (!name || name.startsWith('--')) throw new Error('agent create <name> [--space <name|brain id>] [--mcp <a,b> --mcp-from <json file>] [--skills <x,y>]')
  if (argv.some((arg) => arg === '--login' || arg.startsWith('--login='))) throw new Error('Choose subscriptions in Settings › Spaces.')
  const mcp = names(flag(argv, 'mcp'))
  const space = flag(argv, 'space')
  if (mcp.length > 0 && !space) throw new Error('agent create: --mcp needs --space: the servers become plugins of that space')
  return {
    name,
    login: HOME_LOGIN_ID,
    space,
    mcp,
    mcpFrom: flag(argv, 'mcp-from'),
    skills: names(flag(argv, 'skills')),
    skillsFrom: flag(argv, 'skills-from') ?? path.join(CONFIG_DIR, 'skills'),
  }
}

type CreateOptions = ReturnType<typeof parseCreate>

/** The definitions of the allowed servers out of --mcp-from; the file itself is left alone. */
function chosenDefinitions(allowed: string[], from: string | undefined): Record<string, unknown> {
  if (allowed.length === 0) return {}
  if (!from) throw new Error('agent create: --mcp needs --mcp-from <json file with mcpServers>')
  let parsed: { mcpServers?: Record<string, unknown> }
  try {
    parsed = JSON.parse(fs.readFileSync(from, 'utf8')) as { mcpServers?: Record<string, unknown> }
  } catch {
    throw new Error(`agent create: ${from} cannot be read as JSON`)
  }
  return allowedMcpServers(allowed, parsed.mcpServers ?? {})
}

/** The --mcp servers become plugins switched on in the space (plugins/mcp-import.ts); the record never lists them. */
async function importMcp(agentId: string, opts: CreateOptions, definitions: Record<string, unknown>, space: { id: string; name: string }): Promise<void> {
  if (opts.mcp.length === 0) return
  const { pluginRegistry, pluginStore } = await import('./plugins-api.js')
  const result = await importAgentMcpServers({ id: agentId, allowed: opts.mcp, definitions }, [space.id], { registry: pluginRegistry, store: pluginStore })
  const made = result.imported.map((i) => i.serverName)
  if (made.length) say(`space ${space.name}: ${made.length} MCP ${made.length === 1 ? 'server became a plugin' : 'servers became plugins'} switched on here: ${made.join(', ')}`)
  for (const skipped of result.skipped) say(`space ${space.name}: ${skipped.serverName} not imported — ${skipped.reason}`)
}

/** Copy the --skills list into the agent's Claude Code folder: real files, its record holds it to the list. */
function copySkills(agentId: string, opts: CreateOptions): void {
  if (opts.skills.length === 0) return
  const configDir = readAgentRuntime(agentId).harnesses.claude?.configDir
  if (configDir) copyAgentSkills(opts.skills, opts.skillsFrom, configDir)
}

/** A cockpit answers on this port: the agent is made there, opened live, and its spaces work without a restart. */
async function createThroughHost(port: number, opts: CreateOptions, definitions: Record<string, unknown>): Promise<void> {
  const origin = `http://127.0.0.1:${port}`
  const call = async (method: string, route: string, body?: unknown): Promise<Record<string, unknown>> => {
    const res = await fetch(`${origin}${route}`, {
      method,
      // The cockpit's own page writes with its origin; this command runs as the same user on the same machine.
      headers: { origin, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const answer = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok) {
      const error = answer.error as { message?: string } | undefined
      throw new Error(`agent create: ${error?.message ?? `the cockpit answered ${res.status}`}`)
    }
    return answer
  }
  let space: { id: string; name: string } | undefined
  if (opts.space) {
    const listed = ((await call('GET', '/api/spaces')).spaces ?? []) as Array<{ id: string; name: string }>
    space = listed.find((s) => s.id === opts.space || s.name === opts.space)
    if (!space) throw new Error(`agent create: no space "${opts.space}"`)
  }
  const agent = (await call('POST', '/api/agents', { name: opts.name })).agent as { id: string }
  say(`agent ${agent.id}: created in the running cockpit, with its own folders for claude, codex, qwen on login ${opts.login}`)
  if (opts.skills.length > 0) {
    copySkills(agent.id, opts)
    await call('PATCH', `/api/agents/${encodeURIComponent(agent.id)}`, { skills: opts.skills })
  }
  if (space) {
    await importMcp(agent.id, opts, definitions, space)
    await call('PATCH', `/api/spaces/${encodeURIComponent(space.id)}`, { agent: agent.id })
    say(`space ${space.name}: now runs as ${agent.id}`)
  }
}

/** No cockpit answers: the use cases run here, on the files; the next start opens the agent. */
async function createHere(opts: CreateOptions, definitions: Record<string, unknown>, core: Core & ProvisionCore & { slugifyIdentityName: (name: string) => string }): Promise<void> {
  const config = await readCockpitConfig()
  if (!config) throw new Error('agent create: this home has no cockpit config')
  const known = (config.agents ?? []).map((a) => ({ id: a.id, name: a.id, ownRuntime: a.runtime === true }))
  const book = bookOf(config)

  // The spaces as the config and control.db know them: main and the further ones, by brain id.
  const control = core.initControlDatabase(controlPath())
  const spaces = new Map<string, AgentSpace & { token: string; main: boolean }>()
  try {
    const mainBrain = core.verifyToken(control, config.token)
    if (mainBrain) {
      spaces.set(mainBrain.brainId, { id: mainBrain.brainId, name: config.mainName ?? 'Main', agent: config.agent ?? null, ledgerKey: null, loginId: config.mainLogin ?? book.defaultId, token: config.token, main: true })
    }
    for (const extra of config.spaces ?? []) {
      const verified = core.verifyToken(control, extra.token)
      if (verified) spaces.set(verified.brainId, { id: verified.brainId, name: extra.name ?? verified.brainId, agent: extra.agent ?? null, ledgerKey: verified.brainId, loginId: extra.login ?? book.defaultId, token: extra.token, main: false })
    }
  } finally {
    control.close()
  }
  const space = opts.space ? [...spaces.values()].find((s) => s.id === opts.space || s.name === opts.space) : undefined
  if (opts.space && !space) throw new Error(`agent create: no space "${opts.space}"`)

  const ledger = new SessionLedger()
  const agents = createAgents({
    records: diskAgentRecords,
    subscriptions: subscriptionStore,
    brains: {
      taken: async () => [...known.map((a) => a.id), ...(config.handle ? [config.handle] : [])],
      provision: async (agent) => {
        const human = homeHuman(config)
        if (!human) throw new Error('this home does not know its human yet; start the cockpit once so the agent upgrade sets it')
        const brain = await provisionAgent(agent, human, core, { runtime: true })
        known.push({ id: agent.id, name: agent.name, ownRuntime: true })
        return brain
      },
      forget: forgetAgent,
      list: () => known,
    },
    // No cockpit runs: the next start opens the agent and writes its spaces' files.
    live: { open: () => {}, reopen: async () => {}, signedIn: async () => ({}), accounts: async () => ({}), qwenEndpoint: () => null },
    spaces: {
      get: (id) => spaces.get(id),
      // No cockpit runs, so no session does.
      running: () => false,
      bind: async (id, agentId) => {
        const target = spaces.get(id)
        await updateCockpitConfig((current) => current && (target?.main
          ? { ...current, agent: agentId }
          : { ...current, spaces: (current.spaces ?? []).map((s) => (s.token === target?.token ? { ...s, agent: agentId } : s)) }))
      },
    },
    sessions: {
      sessions: (ledgerKey) => ledger.list(undefined, ledgerKey).map((s) => ({ sessionId: s.sessionId, provider: s.provider, providerSessionId: s.providerSessionId, loginId: s.loginId ?? null })),
      setLogin: (sessionId, loginId) => ledger.setLoginId(sessionId, loginId),
      transcripts: diskTranscripts,
    },
    logins: {
      catalog: async () => ({ logins: [HOME_LOGIN_ID, ...book.added.map((l) => l.id)].map((id) => loginById(id)), defaultId: book.defaultId }),
      assignAgent: async () => { throw new Error('agent create gives a login at creation only') },
    },
    loginFolders: (id) => loginById(id),
    slugify: core.slugifyIdentityName,
    cockpitWide: cockpitWideChoices,
  })
  let made: { id: string }
  try {
    made = await agents.createAgent({ name: opts.name, login: opts.login, ...(opts.skills.length ? { skills: opts.skills } : {}) })
  } catch (err) {
    throw new Error(`agent create: ${(err as Error).message}`)
  }
  copySkills(made.id, opts)
  say(`agent ${made.id}: created with its own folders for claude, codex, qwen on login ${opts.login}`)
  if (space) {
    await importMcp(made.id, opts, definitions, space)
    const before = space.agent
    await agents.moveSpaceToAgent(space.id, made.id)
    say(`space ${space.name}: ${before ? `was bound to ${before}, now` : 'now'} runs as ${made.id}`)
  }
  say('Start the cockpit, then sign the agent in once (Settings › Agents).')
}

async function createAgentCommand(argv: string[], core: Core & ProvisionCore & { slugifyIdentityName: (name: string) => string }): Promise<void> {
  const opts = parseCreate(argv)
  if (opts.mcp.includes(BRAIN_MCP_SERVER)) throw new Error(`agent create: the brain's server "${BRAIN_MCP_SERVER}" is always there and cannot be listed`)
  const definitions = chosenDefinitions(opts.mcp, opts.mcpFrom)
  for (const skill of opts.skills) {
    if (!fs.existsSync(path.join(opts.skillsFrom, skill, 'SKILL.md'))) throw new Error(`agent create: no skill "${skill}" in ${opts.skillsFrom}`)
  }
  const port = cockpitPort()
  if (await hostRunning(port)) await createThroughHost(port, opts, definitions)
  else await createHere(opts, definitions, core)
}

/** The spaces that bind an agent, by name. */
function boundSpaces(config: CockpitConfig | null, agentId: string): string[] {
  return [
    ...(config?.agent === agentId ? [config.mainName ?? 'Main'] : []),
    ...(config?.spaces ?? []).filter((s) => s.agent === agentId).map((s) => s.name ?? '?'),
  ]
}

function statusLines(record: AgentRecord, spaces: string[]): string[] {
  const configDir = record.harnesses.claude?.configDir
  const lines = [
    `agent ${record.agentId}`,
    `  spaces: ${spaces.join(', ') || '(none)'}`,
    ...(record.version === 1
      ? [
          `  MCP allowlist: ${record.mcpServers.join(', ') || '(only the brain)'}`,
          `  MCP file: ${fs.existsSync(agentMcpFile(record.agentId)) ? 'present' : 'MISSING'}`,
        ]
      : [`  login: ${record.login}`, '  MCP: the plugins on in each of its spaces']),
    `  skill list: ${record.skills === 'all' ? 'all' : record.skills.join(', ') || '(only the managed ones)'}`,
  ]
  if (!configDir) return [...lines, '  config folder: none for Claude Code']
  lines.push(`  config folder: ${configDir}${fs.existsSync(configDir) ? '' : ' (MISSING)'}`)
  try {
    lines.push(`  skills in the folder: ${fs.readdirSync(path.join(configDir, 'skills')).length}`)
  } catch {
    lines.push('  skills in the folder: none yet')
  }
  const login = agentLoginStatus(configDir)
  lines.push(`  login: ${login.state}${login.expiresAt ? `, access token expires ${login.expiresAt}` : ''}${login.changedAt ? `, stored ${login.changedAt}` : ''}`)
  return lines
}

async function showStatus(wanted: string | undefined): Promise<void> {
  const config = await readCockpitConfig()
  let ids: string[] = []
  if (wanted) ids = [wanted]
  else {
    try { ids = fs.readdirSync(AGENTS_DIR).filter((id) => fs.existsSync(agentRuntimeFile(id))) } catch { /* no agents yet */ }
  }
  if (ids.length === 0) say('no agents in this home')
  for (const id of ids) {
    try {
      for (const line of statusLines(readAgentRuntime(id), boundSpaces(config, id))) say(line)
    } catch (err) {
      say(`agent ${id}: ${(err as Error).message}`)
    }
  }
}

function syncSkills(argv: string[]): void {
  const agentId = argv[0]
  if (!agentId) throw new Error('agent sync-skills <id> [--skills-from <folder>]')
  const record = readAgentRuntime(agentId)
  if (record.skills === 'all') throw new Error(`agent sync-skills: ${agentId} keeps the skills its folder has; it has no list to copy`)
  const skills = record.skills
  const configDir = record.harnesses.claude?.configDir
  if (!configDir || !fs.existsSync(configDir)) throw new Error(`agent sync-skills: the config folder of ${agentId} is missing`)
  const from = flag(argv, 'skills-from') ?? path.join(CONFIG_DIR, 'skills')
  for (const skill of skills) {
    if (!fs.existsSync(path.join(from, skill, 'SKILL.md'))) throw new Error(`agent sync-skills: no skill "${skill}" in ${from}`)
  }
  copyAgentSkills(skills, from, configDir)
  say(`agent ${agentId}: ${skills.length} skills copied. The next cockpit start removes what is not on the list.`)
}

/** Whether a host answers on this cockpit's port: its running brain clients hold the token in memory. */
function hostRunning(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

const cockpitPort = () => Number(process.env.COCKPIT_PORT) || 4317

async function refuseRunningHost(command: string): Promise<void> {
  const port = cockpitPort()
  if (await hostRunning(port)) throw new Error(`${command}: a cockpit answers on port ${port}. Stop it first (COCKPIT_PORT names another port).`)
}

async function rotateBrainToken(argv: string[]): Promise<void> {
  const wanted = argv[0]
  if (!wanted) throw new Error('rotate-brain-token <main|name|brain id>')
  await refuseRunningHost('rotate-brain-token')
  const config = await readCockpitConfig()
  if (!config) throw new Error('rotate-brain-token: this home has no cockpit config')

  const core = loadCore()
  const control = core.initControlDatabase(controlPath())
  try {
    const main = wanted === 'main'
    const verified = main ? core.verifyToken(control, config.token) : findSpace(config, control, core, wanted)?.verified
    const oldToken = main ? config.token : findSpace(config, control, core, wanted)?.token
    if (!verified || !oldToken) throw new Error(`rotate-brain-token: no space "${wanted}" with a valid token`)
    const issued = core.issueToken(control, { userId: verified.userId, brainId: verified.brainId, name: verified.caller })
    await updateCockpitConfig((current) => current && (main
      ? { ...current, token: issued.plaintext }
      : { ...current, spaces: (current.spaces ?? []).map((s) => (s.token === oldToken ? { ...s, token: issued.plaintext } : s)) }))
    // Only once the new token is stored: a failed write must not leave a brain without one.
    core.revokeToken(control, verified.tokenId)
    say(`brain ${verified.brainId}: new token stored in the cockpit config, old token revoked. The next cockpit start writes it to the session files.`)
  } finally {
    control.close()
  }
}

export async function runAgentCommand(argv: string[], core?: Core & ProvisionCore & { slugifyIdentityName: (name: string) => string }): Promise<boolean> {
  if (argv[0] === 'rotate-brain-token') {
    await rotateBrainToken(argv.slice(1))
    return true
  }
  if (argv[0] !== 'agent') return false
  const [, sub, ...rest] = argv
  if (sub === 'create') await createAgentCommand(rest, core ?? loadCore())
  else if (sub === 'status') await showStatus(rest[0])
  else if (sub === 'sync-skills') syncSkills(rest)
  else throw new Error('usage: eml-cockpit agent create|status|sync-skills')
  return true
}

