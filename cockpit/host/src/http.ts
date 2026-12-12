import { accountName, usualChoices } from './domain/subscription.js'
import { parseSpaceUse } from './domain/space-use.js'
import { DEFAULT_RUN } from './domain/space-run.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { registerWhenLive } from './workspace-registration.js'
import * as http from 'node:http'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { attachSpawnEvents, handleSpawnApi, routeDepsOf, type SpawnDeps } from './spawn-api.js'
import { routeToTaskHolder, takenSince } from './application/task-lease.js'
import { operationId, type RecentOperations } from './application/recent-operations.js'
import { handleJobsApi, type JobsApiDeps } from './jobs-api.js'
import { handleTasksApi, type TasksApiDeps } from './tasks-api.js'
import { handlePushApi, type PushApiDeps } from './push-api.js'
import { handleBridgeApi, type BridgeApiDeps } from './channel-bridge-api.js'
import { handleContactsApi, type ContactsApiDeps } from './contacts-api.js'
import { handleChatsApi, type ChatsApiDeps } from './chats-api.js'
import { handleSessionFilesApi, type SessionFilesApiDeps } from './session-files-api.js'
import type { DeviceLinks } from './application/device-links.js'
import { handleJobContract, type JobContractDeps } from './job-contract-api.js'
import type { StartWorker } from './application/start-worker.js'
import { renameRefusal, type SessionTask } from './application/session-task.js'
import { planArchive } from './application/archive-session.js'
import { attentionShown, needsAnswer, wasSpawned, worksAlone } from './domain/session-attention.js'
import { listAgentsContext, searchResult, searchSessions, type DirectoryEntry } from './domain/session-directory.js'
import { sessionName } from './domain/session-name.js'
import { sessionAddress } from './session-address.js'
import type { SpawnQueue, SpawnRequest } from './spawn-queue.js'
import type { Place } from './application/start-line.js'
import type { LineRoom, LineRow } from './domain/waiting-line.js'
import { CONFIG_DIR, FRONTEND_DIST, HOST_ROOT, COCKPIT_FOLDERS_DIR, COCKPIT_HOME } from './paths.js'
import { subscriptionFolders } from './infrastructure/subscription-folders.js'
import type { PtyBridge } from './pty-bridge.js'
import { SAFE_MODEL, type ChatBridge } from './chat-bridge.js'
import { spaceView, openBrainSpace, ownRuntimeOf, signInProblem, signedInFor, type BrainSpace, type BrainSpaces, sessionSpaceOf } from './brain-space.js'
import { subscriptionSignInTarget } from './agent-runtime.js'
import { SpaceUseError, type SpaceUseCase, type SpaceUseErrorCode } from './application/space-use.js'
import { isSpaceColor } from './domain/space-color.js'
import { homeHuman, provisionSpace, type AgentNames, type Human } from './provision.js'
import { cancelInvite, confirmInvite, createInvite, createTeamSpace, joinTeamSpace, brainOfInviteLink, nameOfInviteLink, removeLocalSpace, removeTeamSpace, crossSharedSpaces, spacesBehindRelay, teamSnapshot } from './team-space.js'
import {
  ProjectPathError,
  isCockpitOwnFolder,
  browseFolders,
  createFolder,
  brainIdFromProjectId,
  projectIdForBrain,
  type ProjectEntry,
  type ProjectRegistry,
} from './project-registry.js'
import { brainProjectOf, moveProject, planProjectMove } from './project-move.js'
import { BrainRenameError, type BrainProject } from './brain-projects.js'
import { HOOK_SESSION_HEADER, HOOK_TOKEN_HEADER, PROVIDER_IDS, sessionMessaging, type AgentProvider, type ProviderId, type SignInTarget } from './domain/agent-provider.js'
import { folderFor } from './domain/folder-set.js'
import type { ProviderRegistry } from './infrastructure/providers/registry.js'
import type { ReportedModels } from './reported-models.js'
import { chatModels } from './application/chat-models.js'
import { applySessionHook } from './application/apply-session-hook.js'
import { directoryQueryOf } from './application/session-tools.js'
import { isProviderId, writeDefaultProvider } from './provider-settings.js'
import { readLimits, writeLimits } from './session-limits.js'
import { readTerminalFallback, writeTerminalFallback } from './terminal-fallback.js'
// Settings › Agents and About still speak Claude Code's own
// shapes (login modes, its version); everything else about an agent CLI goes
// through /api/providers.
import { claudeVersion } from './infrastructure/providers/claude/isolation.js'
import type { TurnEvent, TurnTracker } from './turn-state.js'
import { isLocalRequest, requestGate } from './remote-access.js'
import { createBackup, listBackups, readBrainInfo, revealBrainFile } from './brain-info.js'
import { PasteImageError, pastedImageFile, savePastedImage } from './paste-images.js'
import { ChatFileError, type ChatFileStore } from './chat-files.js'
import { createRecentFiles, handleFilesApi, type FilesDeps } from './files-api.js'
import { acknowledgeUpdateStatus, readUpdateStatus } from './update-status.js'
import { applyUpdate, brainSchemaOf, changesBrainSchema, checkForUpdate, readAppUpdateStatus, releaseNotesBetween, rollbackUpdate, setUpdateChannel } from './app-update.js'
import { handleAccountApi } from './account.js'
import type { AccountGate } from './account-gate.js'
import { accountRequired } from './domain/account-gate.js'
import { handleNotesApi, type NotesChange } from './notes-api.js'
import { projectKey, type TimeTracker } from './time-tracking.js'
import { handlePluginsApi, mcpRelay, spacePlugins, type PluginsApiDeps, type TimeNames, type PortSession } from './plugins-api.js'
import type { SpaceSkillService } from './application/space-skills.js'
import { handleSkillsApi } from './skills-api.js'
import { catalogueSpaceOf, outsideOfFolder } from './outside-host.js'
import { readCockpitConfig, updateCockpitConfig } from './config.js'
import type { BrainHygiene } from './brain-hygiene.js'
import { HOOKS_PATH, MCP_PATH, sessionModel } from './brain-mcp.js'
import { COCKPIT_MCP_PATH } from './cockpit-mcp.js'
import { RELAY_PATH } from './infrastructure/plugins/mcp-relay.js'
import type { AgentBrains } from './agents.js'
import { agentFailure, handleAgentsApi } from './agents-api.js'
import { FirstRunError, type FirstRunSignIn } from './application/first-run-sign-in.js'
import { handleSubscriptionsApi, SIGN_IN_GONE, type SubscriptionsApiDeps } from './subscriptions-api.js'
import type { PlanUsage } from './application/plan-usage.js'
import { handleRuntimeMigrationApi, type RuntimeMigrationApiDeps } from './runtime-migration-api.js'
import { AgentError, type Agents } from './application/agents.js'
import { handleAgentTempApi, type AgentTempApiDeps } from './agent-temp-api.js'
import { isPageRoute, NOT_PASSED, SPACE_BRAIN_ROUTES } from './page-brain-routes.js'
import { sendJson } from './json-response.js'

/**
 * The host's public surface (loopback only): static Vite assets, the /api/brain
 * proxy (Bearer injected host-side — the browser never sees the token), the
 * project + session control-plane API the sidebar reads, the POST /api/pty nonce-mint, and the guarded /ws/shell
 * upgrade.
 */


// Settings › About: versions + the isolated config dir. Read once — none
// of it changes while the host runs, except the cockpit's Claude Code version
// (it updates itself; read per request). runMode is 'dev' when the host runs
// from source via `pnpm cockpit:dev` (EML_COCKPIT_DEV=1) — the header shows a
// DEV badge so a dev cockpit is never mistaken for the production one.
export const ABOUT = (() => {
  let version = '0.0.0'
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(HOST_ROOT, 'package.json'), 'utf8')) as { version?: string }
    if (typeof pkg.version === 'string') version = pkg.version
  } catch { /* keep the fallback */ }
  const runMode: 'dev' | 'prod' = process.env.EML_COCKPIT_DEV === '1' ? 'dev' : 'prod'
  return { version, runMode, configDir: CONFIG_DIR, node: process.version }
})()

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.map': 'application/json',
}

export interface HostDeps {
  /** Whether the cockpit is locked until an EML account signs in (account-gate.ts). */
  accountGate: AccountGate
  /**
   * The brain spaces (brain-space.ts). A request names its space in the
   * `x-cockpit-space` header; without one it means the main space.
   */
  spaces: BrainSpaces
  bridge: PtyBridge
  turns: TurnTracker
  /** The Time plugin's clocks (time-tracking.ts). */
  time?: TimeTracker
  /** The skills per space (application/space-skills.ts): a space made here opens with its off list; their API (skills-api.ts). */
  spaceSkills?: SpaceSkillService
  /** Why sessions run without a memory ceiling here; null when they get one (session-memory.ts). */
  memoryUnavailable?: string | null
  /** The sessions' own temp folders: their settings and where they live (agent-temp-api.ts). */
  agentTemp: AgentTempApiDeps
  /** The agent CLIs sessions run with. */
  providers: ProviderRegistry
  /** The models each agent's last chat offered (reported-models.ts); absent: none known. */
  reportedModels?: Pick<ReportedModels, 'read'>
  /** Per-boot secret the session hooks send (HOOK_TOKEN_HEADER) — POST /api/hook requires it. */
  hookToken: string
  /** The turn-state hook's config of this boot — a new space's session files name it. */
  turnHookConfig: string
  /** What the cockpit starts on its own: runner, split, its own sessions (spawn-queue.ts). */
  spawns: SpawnQueue
  workers: StartWorker
  /** A place in the waiting line for a queued start (application/start-line.ts). */
  place(request: SpawnRequest): Place | null
  /** The waiting line as Settings shows it. */
  waitingLine(): LineRoom & { waiting: LineRow[] }
  /** Per-boot secret a session's CLIs send the host (session title, messages, schedules). */
  spawnToken: string
  /** What an outside service sends with a message for a session (message-token.ts). */
  outsideToken: string
  deliver: SpawnDeps['deliver']
  /** The brain-hygiene offer of the open space (brain-hygiene.ts). */
  hygiene: BrainHygiene
  /** The home's agent brains (agents.ts); a new space binds the one it picks, else the main space's. */
  agents: AgentBrains
  /** The agents' use cases (application/agents.ts): a new agent, its login and switches, a space moved to another agent. */
  /** Settings › Subscriptions & APIs (subscriptions-api.ts). */
  subscriptions: SubscriptionsApiDeps['subscriptions']
  setupToken: SubscriptionsApiDeps['setupToken']
  /** The plan limits of each browser sign-in (application/plan-usage.ts): GET /api/subscriptions/usage, and `usage` on /api/events. */
  planUsage: SubscriptionsApiDeps['planUsage'] & Pick<PlanUsage, 'onChange'>
  agentAdmin: Pick<Agents, 'details' | 'createAgent' | 'moveSpaceToAgent'>
  /** The agent runtime migration (runtime-migration-api.ts). */
  runtimeMigration?: RuntimeMigrationApiDeps['migration']
  /** A sign-in from the page took the user's code and ended signed in (index.ts: the connector carry waiting for a signed-in folder tries again). */
  signedIn?: (provider: ProviderId) => void
  /** The first run's sign-in (application/first-run-sign-in.ts): what the card signs the agent in for. Absent: no first run. */
  firstRun?: Pick<FirstRunSignIn, 'target'>
  /** A space switches the subscriptions it runs on (application/space-use.ts). */
  spaceUse: Pick<SpaceUseCase, 'choose'>
  /** The brain MCP endpoint and the hook routes (brain-mcp.ts), and their URLs, which a new space's session files name. */
  brainMcp: { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>; handleHooks(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> }
  mcpUrl: string
  hooksUrl: string
  /** The cockpit's own session tools for terminal sessions (cockpit-mcp.ts), at COCKPIT_MCP_PATH; absent: not served. */
  cockpitMcp?: { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> }
  /** A session's process was stopped here, or the session archived or deleted: what the host kept for its running process goes (index.ts). */
  sessionGone?: (sessionId: string) => void
  /** The chat view's sessions (chat-bridge.ts), next to the terminal's `bridge`. */
  chat: ChatBridge
  /** The files attached to chat messages (chat-files.ts). */
  chatFiles: Pick<ChatFileStore, 'save'>
  /** Task system: a session's task at start, and its name (application/session-task.ts). */
  sessionTask?: SessionTask
  sessionNamed?: SpawnDeps['sessionNamed']
  /** One live session per task (domain/task-lease.ts): what a spawn on a held task and the claim's fencing read. */
  taskLease?: Pick<SpawnDeps, 'contextTokensOf' | 'putAway' | 'stale'>
  /** The outcomes of recent task runs from the page by their opId (POST /api/tasks/run); without it each one runs. */
  runOperations?: RecentOperations<{ status: number; payload: unknown }>
  /** Task system: the user answered a session, or it was archived — its wait on the task is over. */
  answered?: (sessionId: string) => void
  /** Jobs and their runs (jobs-api.ts); absent: no scheduler. */
  jobs?: JobsApiDeps
  /** The task board and its commands (tasks-api.ts); absent: no task system. */
  tasks?: TasksApiDeps
  /** Web push devices, the test and what the user is looking at (push-api.ts). */
  push?: PushApiDeps
  /** The channel bridge's /v1 routes (job-contract-api.ts). */
  jobContract?: JobContractDeps
  /** The channel bridge's draft routes for the page; absent, /api/bridge is not served. */
  channelBridge?: BridgeApiDeps
  /** The Inbox's new contacts for the page (contacts-api.ts); absent, /api/v1/contacts is not served. */
  contacts?: ContactsApiDeps
  /** A session's WhatsApp tools (chats-api.ts); absent, /api/v1/chats is not served. */
  chats?: ChatsApiDeps
  /** A file a plugin's process stores for the session it serves (session-files-api.ts); absent, /api/v1/session-files is not served. */
  sessionFiles?: SessionFilesApiDeps
  /** Linking a device-link sign-in (WhatsApp) through the bridge (application/device-links.ts). */
  deviceLinks?: Pick<DeviceLinks, 'status' | 'start' | 'unlink' | 'known'>
  /** The agent's reply texts in a session's transcript, for the files ⌘K finds (files-api.ts); absent, none are found. */
  replyTexts?: (sessionId: string) => Promise<string[] | null>
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req)
  if (!body.length) return {}
  try {
    const parsed: unknown = JSON.parse(body.toString('utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** The HTTP status of each refusal of a space switch. */
const SPACE_USE_STATUS: Record<SpaceUseErrorCode, number> = { NO_SUCH_SPACE: 404, NO_SUCH_SUBSCRIPTION: 400, SESSIONS_RUNNING: 409, RUNTIME_PROBLEM: 409, SWITCHING: 409 }

/** JSON answers of the host's own routes, gzipped for a client that takes it (json-response.ts). */
function json(res: http.ServerResponse, status: number, payload: unknown): void {
  sendJson(res, status, payload)
}

function fail(res: http.ServerResponse, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err)
  // The answer is out: nothing to change about it.
  if (res.writableEnded) {
    process.stderr.write(`[api] a request failed after its answer was sent: ${message}\n`)
    return
  }
  // The route had begun its answer: it can only be cut off.
  if (res.headersSent) {
    process.stderr.write(`[api] a request failed after its answer began, so it was cut off: ${message}\n`)
    res.destroy()
    return
  }
  if (err instanceof ProjectPathError) {
    const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'FOLDER_TAKEN' ? 409 : 400
    json(res, status, { error: { code: err.code, message: err.message } })
    return
  }
  json(res, 500, { error: { code: 'INTERNAL', message: (err as Error).message } })
}

/** Settings › Agents: every provider with its runtime, its sign-in in the space and its settings. */
async function providerViews(deps: HostDeps, space: BrainSpace) {
  const spaceId = space.id
  // The space's agent's "Starts with".
  const preferred = deps.providers.default(spaceId).id
  return Promise.all(deps.providers.all().map(async (provider) => ({
    id: provider.id,
    label: provider.label,
    version: provider.runtime.version(),
    problem: provider.runtime.problem(),
    problemHint: provider.runtime.problemHint,
    runtime: provider.runtime.state(),
    // On what the space runs on (a subscription, an API, its agent's sign-in); never in an unbound space.
    signedIn: await signedInFor(space, provider),
    isDefault: provider.id === preferred,
    settings: provider.settings?.read() ?? null,
    capabilities: provider.capabilities,
  })))
}

/**
 * Why an agent CLI is not offered, and may not start, in a space; null when it is: the space's agent has a runtime of
 * its own with a folder for that CLI (else its runtime's problem says why), and what the space runs on is signed in.
 */
async function notOfferedIn(space: BrainSpace, provider: AgentProvider): Promise<{ code: string; message: string } | null> {
  const own = ownRuntimeOf(space)
  if (own && !own.configDirs[provider.id]) {
    return { code: 'NOT_OFFERED', message: own.problem(provider.id) ?? `This agent has no ${provider.label} folder of its own.` }
  }
  if (!own) return { code: 'NOT_OFFERED', message: space.upgrade?.reason ?? 'Bind an agent with its own runtime in Settings › Spaces.' }
  const problem = await signInProblem(space, provider, subscriptionStore)
  return problem ? { code: 'NOT_SIGNED_IN', message: problem } : null
}


/**
 * Settings › Agents, without a terminal (AgentSignIn): POST starts an
 * attempt into the target's folder (loginTarget), GET <attempt> reads it, POST <attempt>/code
 * hands the pasted code to the CLI, DELETE <attempt> ends it. The code only
 * passes through; no answer carries it back.
 */
async function handleSignIn(req: http.IncomingMessage, res: http.ServerResponse, provider: AgentProvider, target: SignInTarget, attemptId: string | null, step: string | null, method: string, signedIn?: () => void): Promise<void> {
  const signIn = provider.signIn
  if (!signIn) { json(res, 404, { error: { code: 'NO_SIGN_IN', message: `${provider.label} does not sign in here` } }); return }
  // What a sign-in came to goes into the host log (never a code or a token): a first run that does not go on is read from it.
  const refuse = (err: unknown) => {
    console.log(`[sign-in] ${provider.id}: refused: ${(err as Error).message}`)
    json(res, 400, { error: { code: 'SIGN_IN_FAILED', message: (err as Error).message } })
  }
  if (!attemptId && method === 'POST') {
    if (provider.runtime.problem()) { json(res, 409, { error: { code: 'NOT_SET_UP', message: `${provider.label} is not set up yet.` } }); return }
    try {
      const attempt = await signIn.start(target)
      console.log(`[sign-in] ${provider.id}: started`)
      json(res, 200, attempt)
    } catch (err) { refuse(err) }
    return
  }
  const gone = () => json(res, 404, SIGN_IN_GONE)
  if (attemptId && step === 'code' && method === 'POST') {
    const body = await readJson(req)
    if (!signIn.read(attemptId, target)) { gone(); return }
    try {
      const attempt = await signIn.submitCode(attemptId, typeof body.code === 'string' ? body.code : '', target)
      console.log(`[sign-in] ${provider.id}: code handed over, ${attempt.state}${attempt.error ? `: ${attempt.error}` : ''}`)
      if (attempt.state === 'done') signedIn?.()
      json(res, 200, attempt)
    } catch (err) { refuse(err) }
    return
  }
  if (attemptId && !step && (method === 'GET' || method === 'DELETE')) {
    const attempt = method === 'GET' ? signIn.read(attemptId, target) : await signIn.cancel(attemptId, target)
    if (attempt) json(res, 200, attempt)
    else gone()
    return
  }
  json(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Not a sign-in route' } })
}

/** A project folder is opened by sessions of any provider — none of them should ask about trust. */
function trustProject(deps: Pick<HostDeps, 'providers'>, space: BrainSpace, projectPath: string): void {
  const sessionSpace = sessionSpaceOf(space)
  for (const provider of deps.providers.all()) {
    // A runtime's project stays out of the configs of the CLIs it does not run with.
    if (!folderFor(space, provider.id)) continue
    provider.trustProject(projectPath, sessionSpace)
  }
}

// ── Project + session views ───────────────────────
/** What the sidebar and the review pane do to a session. All are the page's own: the same-origin guard holds them. */
async function handleSessionActions(req: http.IncomingMessage, res: http.ServerResponse, deps: HostDeps, resource: string | undefined, id: string | undefined, action: string | undefined, method: string): Promise<boolean> {
  if (resource !== 'sessions' || method !== 'POST' || !id) return false
  const ledger = deps.bridge.ledger
  const stop = async (sessionId: string, reason: string) => {
    deps.bridge.killSession(sessionId)
    await deps.chat.end(sessionId, reason)
    // A terminal process takes no hook with it: its turn would count as cut off on the next start.
    ledger.setTurnInFlight(sessionId, false)
    deps.turns.forget(sessionId)
    deps.sessionGone?.(sessionId)
  }

  // Start a session by hand from the sidebar: on the host, so it needs no pane.
  if (id === 'start' && !action) {
    const body = await readJson(req)
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    const projectId = typeof body.projectId === 'string' ? body.projectId : ''
    if (!prompt || !projectId) { json(res, 400, { error: { code: 'INVALID', message: 'A project and a prompt are required' } }); return true }
    // The agent picker's choice; without one the user's default.
    const provider = body.provider === undefined || body.provider === null ? null : deps.providers.get(typeof body.provider === 'string' ? body.provider : '')
    if (provider === undefined) { json(res, 400, { error: { code: 'INVALID', message: 'This cockpit has no such agent' } }); return true }
    if (provider && !provider.capabilities.chat.supported) { json(res, 409, { error: { code: 'NOT_STARTED', message: provider.capabilities.chat.reason } }); return true }
    const space = deps.spaces.resolve(typeof body.spaceId === 'string' ? body.spaceId : null)
    const agent = provider ?? deps.providers.default(space.id)
    // A space without an agent of its own runtime starts nothing, nor one with a CLI its agent has no folder for, nor
    // one not signed in (notOfferedIn).
    const notOffered = await notOfferedIn(space, agent)
    if (notOffered) {
      json(res, 409, { error: notOffered })
      return true
    }
    const model = typeof body.model === 'string' && SAFE_MODEL.test(body.model) ? body.model : null
    const sessionId = randomUUID()
    const problem = deps.chat.startWorker({
      id: sessionId, projectId, prompt, promptBy: 'user', fromSessionId: null, createdAt: new Date().toISOString(),
      ...(provider ? { provider: provider.id } : {}),
      ...(model ? { model } : {}),
      // It names itself; until then the list shows its first prompt.
      title: null,
      ...(typeof body.spaceId === 'string' && body.spaceId ? { spaceId: body.spaceId } : {}),
    })
    if (problem) json(res, 409, { error: { code: 'NOT_STARTED', message: problem } })
    else json(res, 200, { id: sessionId, runtime: 'sdk' })
    return true
  }

  const entry = ledger.get(id)
  if (!action || !['read', 'unread', 'clear', 'archive', 'stop', 'answer', 'desk-main'].includes(action)) return false
  if (!entry) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'Session not found' } }); return true }

  if (action === 'read') {
    ledger.markRead(id)
  } else if (action === 'unread') {
    // Undo of Mark all read: the read state the page saw before it marked the session read.
    const body = await readJson(req)
    const stamp = (value: unknown) => value === null || (typeof value === 'string' && !Number.isNaN(Date.parse(value)))
    if (!('readAt' in body) || !('resultAt' in body) || !stamp(body.readAt) || !stamp(body.resultAt)) {
      json(res, 400, { error: { code: 'INVALID', message: 'readAt and resultAt must each be an ISO timestamp or null' } })
      return true
    }
    if (!ledger.restoreRead(id, { readAt: body.readAt as string | null, resultAt: body.resultAt as string | null })) {
      json(res, 409, { error: { code: 'CHANGED', message: 'That session answered again since. It stays unread.' } })
      return true
    }
  } else if (action === 'desk-main') {
    const body = await readJson(req)
    ledger.setDeskMain(id, body.main === true)
  } else if (action === 'clear') {
    ledger.setAttention(id, null)
    ledger.setResult(id, false)
    if (deps.turns.get(id)?.state === 'waiting') deps.turns.apply({ sessionId: id, state: 'done' })
  } else if (action === 'stop') {
    await stop(id, 'stopped')
  } else if (action === 'archive') {
    const plan = planArchive(id, ledger.list().map((session) => {
      const shown = shownAttention(deps, session)
      return {
        sessionId: session.sessionId, parentSessionId: session.parentSessionId,
        working: deps.turns.get(session.sessionId)?.state === 'working',
        background: deps.chat.backgroundTasks(session.sessionId) > 0,
        // A mark its task no longer holds asks nothing; a session without one may still wait in its turn.
        needsAnswer: session.attention ? Boolean(shown && needsAnswer(shown.kind)) : deps.turns.get(session.sessionId)?.state === 'waiting',
      }
    }))
    if ('blockedBy' in plan) {
      const message = plan.reason === 'working' ? 'Still working. Stop it or wait until it finishes.'
        : plan.reason === 'background' ? 'A background task is still running. Stop it or wait until it finishes.'
        : 'A worker of this session still needs an answer.'
      json(res, 409, { error: { code: 'BUSY', message, sessionId: plan.blockedBy } })
      return true
    }
    for (const sessionId of plan.archive) {
      await stop(sessionId, 'archived')
      ledger.archive(sessionId)
      deps.answered?.(sessionId)
    }
    json(res, 200, { success: true, archived: plan.archive })
    return true
  } else {
    const body = await readJson(req)
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) { json(res, 400, { error: { code: 'INVALID_TEXT', message: 'text is required' } }); return true }
    const outcome = await deps.deliver({ target: id, text, origin: 'user', from: null, caller: 'session' })
    json(res, outcome === 'delivered' || outcome === 'resumed' ? 200 : 409, { outcome })
    return true
  }
  json(res, 200, { success: true })
  return true
}

type LedgerEntry = ReturnType<PtyBridge['ledger']['list']>[number]

/** Why the session waits, as every list shows it: its task decides once the board read it (domain/session-attention.ts attentionShown). */
function shownAttention(deps: HostDeps, entry: LedgerEntry): LedgerEntry['attention'] {
  const task = entry.taskId ? deps.tasks?.board.waitsSeen(entry.spaceId, entry.taskId) ?? null : null
  return attentionShown(entry.attention, { unrouted: Boolean(entry.unrouted), task, sessionId: entry.sessionId })
}

function sessionView(deps: HostDeps, project: ProjectEntry | undefined, entry: ReturnType<PtyBridge['ledger']['list']>[number]) {
  const summary = deps.providers.forSession(entry.sessionId).summary(deps.bridge.sessionRef(entry.sessionId, project?.path ?? null))
  // The last real message, not the last reattach: a reload or a click on a
  // pane bumps lastAttached and would show every open session as "<1m".
  const lastActivity = summary.lastMessageAt ?? summary.lastActivity ?? entry.createdAt
  return {
    id: entry.sessionId,
    projectId: entry.projectId,
    // `summary` is the display name (domain/session-name.ts): the task's name when the session has a named task,
    // else the title the user chose, the one the agent gave, Claude Code's own session title, the first prompt.
    summary: sessionName(entry, entry.taskId ? deps.tasks?.board.nameOf(entry.taskId) ?? null : null, summary.aiTitle ?? summary.summary ?? ''),
    title: entry.title,
    createdAt: entry.createdAt,
    lastActivity,
    messageCount: summary.messageCount,
    lastMessageAt: summary.lastMessageAt,
    lastReply: summary.lastReply,
    model: summary.model,
    contextTokens: summary.contextTokens,
    isPinned: entry.pinned,
    paneId: entry.paneId,
    taskId: entry.taskId,
    jobId: entry.jobId ?? null,
    state: deps.chat.isRunning(entry.sessionId) ? deps.chat.sessionState(entry.sessionId) : deps.bridge.sessionState(entry.sessionId),
    runtime: entry.runtime,
    attention: shownAttention(deps, entry),
    worker: entry.worker,
    // It works on its own (domain/session-attention.ts worksAlone). The Unread fold leaves out a worker that does: its answer goes to its task or its starter.
    alone: worksAlone({ autonomous: entry.taskId ? deps.tasks?.board.autonomous(entry.taskId) ?? null : null, worker: entry.worker, spawned: wasSpawned(entry) }),
    deskMain: entry.deskMain,
    parentSessionId: entry.parentSessionId,
    readAt: entry.readAt,
    resultAt: entry.resultAt,
    archivedAt: entry.archivedAt,
    workdir: entry.workdir,
    backgroundTasks: deps.chat.backgroundTasks(entry.sessionId),
    turnState: deps.turns.get(entry.sessionId)?.state ?? 'idle',
    turnSince: deps.turns.get(entry.sessionId)?.since ?? null,
    __provider: deps.providers.forSession(entry.sessionId).id,
    __projectId: entry.projectId ?? undefined,
  }
}

/**
 * The sessions a session can message (domain/session-directory.ts): the ones
 * SendMessage reaches, so those of its own agent, without itself. Also what
 * the send_message and list_sessions tools go by (cockpit-mcp.ts).
 */
export function directoryEntries(deps: HostDeps, callerId: string): DirectoryEntry[] {
  const ledger = deps.bridge.ledger
  const agentOf = (spaceId: string | null) => deps.spaces.resolve(spaceId).agent
  const caller = ledger.get(callerId)
  if (!caller) return []
  const addressOf = (sessionId: string) => {
    const entry = ledger.get(sessionId)
    return entry ? sessionAddress(sessionId, entry.projectId) : null
  }
  return ledger.list()
    .filter((entry) => entry.sessionId !== callerId && agentOf(entry.spaceId) === agentOf(caller.spaceId))
    // A session that cannot be handed a message has no address to send to: one of a provider without messaging, or
    // one its provider takes messages for in the chat only that ran in a terminal (Codex).
    .filter((entry) => sessionMessaging(deps.providers.forSession(entry.sessionId), entry).supported)
    .map((entry) => {
      const project = entry.projectId ? deps.spaces.resolve(entry.spaceId).registry.get(entry.projectId) : undefined
      const view = sessionView(deps, project, entry)
      const asked = deps.providers.forSession(entry.sessionId).summary(deps.bridge.sessionRef(entry.sessionId, project?.path ?? null)).summary
      return {
        address: sessionAddress(entry.sessionId, entry.projectId),
        name: view.summary,
        outcome: entry.lastStatus?.reason ?? null,
        asked,
        project: project ? project.customName ?? project.displayName : null,
        state: entry.archivedAt ? 'archived' : view.state === 'ended' ? 'stopped' : 'running',
        lastActive: view.lastActivity,
        parent: entry.parentSessionId ? addressOf(entry.parentSessionId) : null,
        main: entry.pinned || entry.deskMain,
      }
    })
}

/** GET /api/session-directory: search (`q`, `state`, `project`, `archived`, `limit`), or `list=recent` for what ListAgents adds. */
function directoryAnswer(deps: HostDeps, callerId: string, url: URL): string {
  const entries = directoryEntries(deps, callerId)
  if (url.searchParams.get('list') === 'recent') return listAgentsContext(entries)
  // Read as the list_sessions tool's input is: one place for the bounds (application/session-tools.ts).
  const query = directoryQueryOf({
    words: url.searchParams.get('q') ?? '',
    state: url.searchParams.get('state'),
    project: url.searchParams.get('project'),
    archived: url.searchParams.get('archived') === '1',
    limit: url.searchParams.get('limit') ?? undefined,
  })
  return searchResult(searchSessions(entries, query), query)
}

/** What the cockpit's own plugins read from the host (plugins-api.ts). */
function pluginsDeps(deps: HostDeps, space: BrainSpace): PluginsApiDeps {
  return {
    projectFolder: (projectId) => space.registry.get(projectId)?.path ?? null,
    sessionProcesses: () => {
      const owners = new Map<number, PortSession>()
      for (const [pid, sessionId] of [...deps.bridge.processes(), ...deps.chat.processes()]) {
        const entry = deps.bridge.ledger.get(sessionId)
        const project = entry?.projectId ? deps.spaces.resolve(entry.spaceId).registry.get(entry.projectId) : undefined
        // The name the sidebar shows (sessionView's summary).
        const name = entry ? sessionView(deps, project, { ...entry, sessionId }).summary || null : null
        owners.set(pid, { id: sessionId, name, projectId: entry?.projectId ?? null })
      }
      return owners
    },
    ownPorts: () => new Map(deps.spaces.list().flatMap((s) => {
      const port = Number(new URL(s.url).port)
      return port ? [[port, 'EML brain server'] as const] : []
    })),
    endShell: (id) => deps.bridge.endShell(id),
    endShells: () => deps.bridge.endShells(),
    spaceIds: () => deps.spaces.list().map((s) => s.id),
    catalogue: { spaces: () => Promise.all(deps.spaces.list().map((open) => catalogueSpaceOf(open, deps.spaces.list(), new URL(deps.mcpUrl).origin))) },
    get outside() { return outsideOfFolder(sessionSpaceOf(space)) ?? undefined },
    outsideIn: (spaceId) => {
      const target = deps.spaces.get(spaceId)
      return target ? outsideOfFolder(sessionSpaceOf(target)) : null
    },
    time: deps.time,
    sessionName: (sessionId) => {
      const entry = deps.bridge.ledger.get(sessionId)
      if (!entry) return null
      const project = entry.projectId ? deps.spaces.resolve(entry.spaceId).registry.get(entry.projectId) : undefined
      return sessionView(deps, project, { ...entry, sessionId }).summary || null
    },
    timeNames: (refs) => timeNames(deps, refs),
    ...(deps.deviceLinks ? { deviceLinks: deps.deviceLinks } : {}),
    ...(deps.spaceSkills ? { claudePlugins: deps.spaceSkills.claudePluginsIn.bind(deps.spaceSkills), checkClaudePlugins: deps.spaceSkills.checkAgain.bind(deps.spaceSkills) } : {}),
  }
}

/** Where a project's folder comes from: linked by the user, made by the cockpit, or none yet. */
function folderKind(project: ProjectEntry): 'user' | 'cockpit' | 'none' {
  if (!project.path) return 'none'
  const rel = path.relative(COCKPIT_FOLDERS_DIR, project.path)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? 'cockpit' : 'user'
}

function projectView(deps: HostDeps, space: BrainSpace, project: ProjectEntry, brain: BrainProject | null = null) {
  const sessions = deps.bridge.ledger.list(project.projectId, space.ledgerKey)
    .filter((entry) => !entry.archivedAt)
    .map((entry) => sessionView(deps, project, entry))
    .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity))
  return {
    projectId: project.projectId,
    kind: project.kind,
    brainProjectId: project.brainProjectId,
    brainStatus: brain?.status ?? null,
    goal: brain?.goal ?? null,
    // The registry's displayName is a copy that only refreshes on session
    // start (ensureBrain) — the live brain name wins unless the user renamed.
    displayName: project.customName ?? brain?.name ?? project.displayName,
    customName: project.customName,
    fullPath: project.path,
    path: project.path,
    folderKind: folderKind(project),
    // A folder-only project of the user's: it is linked to a brain project or removed (decision cockpit-brain-project-model).
    linkable: project.kind === 'folder' && !isCockpitOwnFolder(project),
    isStarred: project.starred,
    hidden: project.hidden,
    createdAt: project.createdAt,
    sessions,
    sessionMeta: { total: sessions.length, hasMore: false },
  }
}

/**
 * The Time view's names (plugins-api.ts), each in its own space: a project as
 * the sidebar names it (renamed, else the brain's name, else the registry's),
 * a task by its brain title. One brain read per space; what can't be read stays null.
 */
async function timeNames(
  deps: HostDeps,
  refs: { projects: Array<{ spaceId: string | null; projectId: string | null }>; tasks: Array<{ spaceId: string | null; taskId: string }> },
): Promise<TimeNames> {
  const names: TimeNames = { spaces: {}, projects: {}, tasks: {} }
  const spaceIds = new Set([...refs.projects, ...refs.tasks].map((ref) => ref.spaceId ?? ''))
  await Promise.all([...spaceIds].map(async (spaceId) => {
    const space = deps.spaces.resolve(spaceId || null)
    names.spaces[spaceId] = space.name
    const inSpace = <T extends { spaceId: string | null }>(list: T[]) => list.filter((ref) => (ref.spaceId ?? '') === spaceId)
    const projects = inSpace(refs.projects).filter((ref) => ref.projectId)
    const brain: BrainProject[] = projects.length > 0 ? await space.projects.list().catch(() => []) : []
    for (const ref of projects) {
      const entry = space.registry.get(ref.projectId!)
      const live = brain.find((bp) => projectIdForBrain(bp.id) === ref.projectId)
      names.projects[projectKey(ref)] = entry?.customName ?? live?.name ?? entry?.displayName ?? null
    }
    await Promise.all(inSpace(refs.tasks).map(async ({ taskId }) => {
      try {
        const res = await fetch(`${space.url}/engram/${encodeURIComponent(taskId)}`, { headers: { Authorization: `Bearer ${space.token}`, Accept: 'application/json' } })
        names.tasks[taskId] = res.ok ? ((await res.json()) as { title?: string }).title ?? null : null
      } catch {
        names.tasks[taskId] = null
      }
    }))
  }))
  return names
}

/** A brain project the registry hasn't touched yet: listed, not persisted. */
function virtualBrainEntry(brain: BrainProject): ProjectEntry {
  return {
    projectId: projectIdForBrain(brain.id),
    kind: 'brain',
    brainProjectId: brain.id,
    path: null,
    displayName: brain.name,
    customName: null,
    starred: false,
    hidden: false,
    createdAt: '',
  }
}

/**
 * The merged project list (decision cockpit-brain-project-model): every brain
 * project (with its local state, if any) + folder-only projects. When the
 * brain can't be read, the registry alone is served so the sidebar degrades
 * instead of emptying.
 */
async function listProjects(deps: HostDeps, space: BrainSpace) {
  let brain: BrainProject[] = []
  try { brain = await space.projects.list() } catch (err) {
    process.stderr.write(`[projects] brain list unavailable: ${(err as Error).message}\n`)
  }
  const byBrainId = new Map(brain.map((p) => [p.id, p]))
  const views = []
  const seen = new Set<string>()
  for (const bp of brain) {
    const entry = space.registry.get(projectIdForBrain(bp.id)) ?? virtualBrainEntry(bp)
    seen.add(entry.projectId)
    views.push(projectView(deps, space, entry, bp))
  }
  for (const entry of space.registry.list()) {
    if (seen.has(entry.projectId)) continue
    // Brain entries whose project is gone from the brain stay listed only if
    // they hold a folder (sessions may live there); folder projects always.
    if (entry.kind === 'brain' && !entry.path) continue
    views.push(projectView(deps, space, entry, entry.brainProjectId ? byBrainId.get(entry.brainProjectId) ?? null : null))
  }
  return views
}

/** Resolve a project id for PATCH: brain projects get their local entry on first touch. */
async function resolveEntry(space: BrainSpace, projectId: string): Promise<{ entry: ProjectEntry | undefined; brain: BrainProject | null }> {
  const existing = space.registry.get(projectId)
  const brainId = brainIdFromProjectId(projectId)
  if (!brainId) return { entry: existing, brain: null }
  let brain: BrainProject | null = null
  try { brain = (await space.projects.list()).find((p) => p.id === brainId) ?? null } catch { /* registry only */ }
  if (existing) return { entry: existing, brain }
  if (!brain) return { entry: undefined, brain: null }
  return { entry: space.registry.ensureBrain(brain.id, brain.name), brain }
}

/**
 * A session's link_folder tool (index.ts linkFolderFor): the mission's working folder, as the Folder… dialog sets it
 * (PATCH /api/projects/:id): the registry takes the folder and the agent CLIs trust it. Refused for a mission the
 * brain does not know, a folder that does not exist, and the computer's root or the home folder itself, which hold
 * far more than one mission's work. null when linked, else why not, in words for the agent.
 */
export async function linkMissionFolder(deps: Pick<HostDeps, 'providers'>, space: BrainSpace, mission: string, folder: string): Promise<string | null> {
  if (!path.isAbsolute(folder)) return 'path is an absolute path, e.g. /Users/name/Documents/acme'
  const resolved = path.resolve(folder)
  if (resolved === path.parse(resolved).root || resolved === os.homedir()) return 'that is the whole computer or the home folder, not a mission\'s folder: ask the user for the folder that holds this mission\'s work'
  const { entry, brain } = await resolveEntry(space, projectIdForBrain(mission))
  if (!entry || !brain) return `there is no mission "${mission}" in this space: use its id, as in scope mission.<id>`
  let linked: string | null
  try {
    linked = space.registry.update(entry.projectId, { path: resolved }).path
  } catch (err) {
    return err instanceof ProjectPathError ? err.message : `the cockpit could not link it (${(err as Error).message})`
  }
  // Linked either way: a CLI that does not take the trust asks for it at its first session there.
  try { if (linked) trustProject(deps, space, linked) } catch (err) { console.log(`[link-folder] trusting the folder failed: ${(err as Error).message}`) }
  // Brain schema 28: the folder is the mission's workspace in the brain (tried again at the next start when it fails)
  if (linked) registerWhenLive(space, (line) => console.log(`[link-folder] ${line}`))
  return null
}

const SPACE_NAME_MAX = 40

type SpaceError = { error: { code: string; message: string } }

/** A space name as the UI may set it: present, short, unique among the spaces (except `self`). */
function validSpaceName(deps: HostDeps, name: string, self?: BrainSpace): { name: string } | SpaceError {
  const trimmed = name.trim()
  if (!trimmed) return { error: { code: 'NAME_REQUIRED', message: 'A space needs a name.' } }
  if (trimmed.length > SPACE_NAME_MAX) return { error: { code: 'NAME_TOO_LONG', message: `At most ${SPACE_NAME_MAX} characters.` } }
  if (deps.spaces.list().some((s) => s !== self && s.name.toLowerCase() === trimmed.toLowerCase())) {
    return { error: { code: 'NAME_TAKEN', message: 'A space with this name exists.' } }
  }
  return { name: trimmed }
}

/** `name`, cut to the limit, with a number when a space has it already: the name an invite link brought. */
function freeSpaceName(deps: HostDeps, name: string): string {
  const taken = (candidate: string) => deps.spaces.list().some((s) => s.name.toLowerCase() === candidate.toLowerCase())
  const base = name.trim().slice(0, SPACE_NAME_MAX - 3)
  if (!taken(base)) return base
  let n = 2
  while (taken(`${base} ${n}`)) n += 1
  return `${base} ${n}`
}

/**
 * The binding a new space gets: the agent it picks (`agentId`), else the main
 * space's, and the home's handle, with the display names as the agent brain
 * knows them.
 */
async function newSpaceBinding(deps: HostDeps, agentId?: string): Promise<{ agent: AgentNames; human: Human } | SpaceError> {
  const agent = deps.agents.get(agentId ?? deps.spaces.main.agent)
  const human = homeHuman(await readCockpitConfig())
  if (agentId !== undefined && !agent) return { error: { code: 'NO_SUCH_AGENT', message: 'No such agent' } }
  if (!agent || !human) return { error: { code: 'NO_AGENT', message: 'The main space has no agent bound; a new space needs one.' } }
  const info = readBrainInfo(agent.token)
  return {
    agent: { id: agent.id, name: info.agents.find((a) => a.id === agent.id)?.name ?? agent.id },
    human,
  }
}

/** A space made just now joins the registry with its session files. */
async function openNewSpace(deps: HostDeps, opts: { id: string; name: string; agent: string; token: string; shared: boolean }): Promise<BrainSpace> {
  const usual = usualChoices(subscriptionStore.list(), deps.spaces.list().map((space) => ({ use: space.use ?? null })), false)
  // Every CLI with a sign-in of its own runs on a subscription: a browser sign-in to sign in to where the home has none.
  const use = { ...usual.use }
  for (const cli of ['claude', 'codex'] as const) {
    if (use[cli]) continue
    const name = accountName(cli, null).name
    const unsigned = subscriptionStore.list().find((sub) => sub.cli === cli && sub.kind === 'signin' && sub.who === null && sub.name === name)
    use[cli] = (unsigned ?? subscriptionStore.add({ cli, kind: 'signin', name, label: null, who: null }, {})).id
  }
  const subscriptions = subscriptionStore.list()
  // The folder of every subscription it runs on, of any kind: its files are written there once it opens (onAdd).
  for (const sub of subscriptions) {
    if (use[sub.cli] === sub.id) subscriptionFolders(COCKPIT_HOME).ensureSubscriptionFolder(sub.id, sub.cli)
  }
  // What its sessions start with and may do: as in its agent's other space, else the defaults.
  const run = structuredClone(deps.spaces.list().find((other) => other.agent === opts.agent && other.run)?.run ?? DEFAULT_RUN)
  await updateCockpitConfig((config) => config && ({
    ...config, spaces: config.spaces?.map((item) => item.token === opts.token ? { ...item, use, run } : item),
  }))
  // The skills on in new spaces are on in it, as after a restart; a skills.json that cannot be read leaves every skill on.
  const skills = await deps.spaceSkills?.onSpaceCreated(opts.id).catch((err: Error) => {
    process.stderr.write(`[skills] space ${opts.name}: ${err.message}; its sessions start with every skill on\n`)
    return undefined
  })
  const space = openBrainSpace({
    use,
    run,
    id: opts.id, name: opts.name, agent: opts.agent, main: false, shared: opts.shared, url: deps.spaces.main.url, token: opts.token, ownRuntime: deps.agents.expectsRuntime(opts.agent),
    turnHookConfig: deps.turnHookConfig, mcpUrl: deps.mcpUrl, hooksUrl: deps.hooksUrl, ...(skills ? { skills } : {}),
  })
  deps.spaces.add(space)
  // It starts with the main space's panes; servers only once switched on for it.
  void spacePlugins.adoptSpace(space.id, deps.spaces.main.id).catch(() => undefined)
  return space
}

/**
 * Settings › Spaces › New space: a further local brain, bound to the agent it
 * picks (an agent the home has, or one made with it: newAgent), else the main
 * space's agent. The space gets no identity of its own — that is the agent
 * brain's — only the agent and user objects, so engrams in their scopes can
 * be written there. The name is checked before an agent is made for it.
 */
async function createSpace(deps: HostDeps, name: string, pick: { agent?: string; newAgent?: { name: unknown; login?: unknown } } = {}): Promise<{ space: BrainSpace } | SpaceError> {
  const valid = validSpaceName(deps, name)
  if ('error' in valid) return valid
  if (pick.agent !== undefined && !deps.agents.get(pick.agent)) return { error: { code: 'NO_SUCH_AGENT', message: 'No such agent' } }
  const agentId = pick.newAgent ? (await deps.agentAdmin.createAgent(pick.newAgent)).id : pick.agent
  const binding = await newSpaceBinding(deps, agentId)
  if ('error' in binding) return binding
  const { brainId, token } = await provisionSpace(valid.name, binding.agent, binding.human)
  return { space: await openNewSpace(deps, { id: brainId, name: valid.name, agent: binding.agent.id, token, shared: false }) }
}

/** What POST /api/spaces answers for a shared space: the space it made (201), the space it re-joined (200), or what refused it, passed through. */
type SharedSpaceResult = { status: number; body: Record<string, unknown> }

/**
 * v0.21: POST /api/spaces {name, shared: {handle?}} — a new shared brain —
 * and {name?, join: {link, handle?}} — joining one with an invite link, under
 * the name the link brings unless one is given
 * (team-space.ts). Bound like a local space: the main space's agent, the
 * member handle defaulting to the home's handle. A join whose link names a
 * brain this cockpit has already (a new link after a stopped join) goes to
 * that space; the space's name stays.
 */
async function createSharedSpace(deps: HostDeps, body: Record<string, unknown>): Promise<SharedSpaceResult> {
  const variant = body.shared ?? body.join
  const given = variant && typeof variant === 'object' ? (variant as Record<string, unknown>) : {}
  const link = typeof given.link === 'string' ? given.link : ''
  const existing = body.join ? deps.spaces.list().find((s) => s.id === brainOfInviteLink(link)) : undefined
  const asked = typeof body.name === 'string' ? body.name : ''
  const name = body.join && !asked.trim() ? freeSpaceName(deps, nameOfInviteLink(link) ?? 'Shared space') : asked
  const valid = existing ? { name: existing.name } : validSpaceName(deps, name)
  if ('error' in valid) return { status: 400, body: valid }
  const binding = await newSpaceBinding(deps)
  if ('error' in binding) return { status: 400, body: binding }
  const handle = typeof given.handle === 'string' && given.handle.trim() ? given.handle.trim() : binding.human.handle
  const ctx = { url: deps.spaces.main.url, agent: binding.agent, handle }
  const result = body.join ? await joinTeamSpace(ctx, valid.name, link, existing) : await createTeamSpace(ctx, valid.name)
  if ('refused' in result) return result.refused
  const space = existing ?? await openNewSpace(deps, { id: result.brainId, name: valid.name, agent: binding.agent.id, token: result.token, shared: true })
  return { status: existing ? 200 : 201, body: { space: spaceView(space), team: result.answer.body } }
}

// The media viewer's files (files-api.ts): one per host, so the recent-files cache lives as long as it.
const filesApis = new WeakMap<HostDeps, { deps: FilesDeps; recent: ReturnType<typeof createRecentFiles> }>()
function filesApiOf(deps: HostDeps): { deps: FilesDeps; recent: ReturnType<typeof createRecentFiles> } {
  const known = filesApis.get(deps)
  if (known) return known
  const files: FilesDeps = {
    cwdOf: (sessionId) => {
      const entry = deps.bridge.ledger.get(sessionId)
      if (!entry) return null
      const project = entry.projectId ? deps.spaces.resolve(entry.spaceId).registry.get(entry.projectId) : undefined
      return entry.workdir ?? project?.path ?? null
    },
    recentSessions: () => deps.bridge.ledger.list()
      .map((entry) => {
        const owner = deps.spaces.resolve(entry.spaceId)
        const view = sessionView(deps, entry.projectId ? owner.registry.get(entry.projectId) : undefined, entry)
        return { sessionId: entry.sessionId, title: view.summary || 'Session', projectId: entry.projectId, spaceId: owner.id, lastActivity: view.lastActivity }
      })
      .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity)),
    replyTexts: (sessionId) => deps.replyTexts?.(sessionId) ?? Promise.resolve(null),
  }
  const api = { deps: files, recent: createRecentFiles(files) }
  filesApis.set(deps, api)
  return api
}

/** A task run without a desk (POST /api/tasks/run): its answer, from the request body. */
async function runTask(deps: HostDeps, space: BrainSpace | null, body: Record<string, unknown>): Promise<{ status: number; payload: unknown }> {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const projectId = str(body.projectId), prompt = str(body.prompt), taskId = str(body.taskId)
  if (!space || !projectId || !prompt || !taskId) return { status: 400, payload: { error: { code: 'INVALID_RUN', message: 'projectId, prompt and taskId are required' } } }
  if (!space.registry.get(projectId)) return { status: 404, payload: { error: { code: 'NO_SUCH_PROJECT', message: `No project ${projectId} in this space` } } }
  // One live session per task (application/task-lease.ts): a task that has its session gets the run's prompt there,
  // as a worker of a session would; a session still starting on it, or a holder that cannot take it, refuses.
  // The user wrote a line of it.
  const promptBy = body.promptByUser === true ? 'user' as const : 'brief' as const
  const lease = routeDepsOf({ spawns: deps.spawns, ledger: deps.bridge.ledger, deliver: deps.deliver, ...deps.taskLease })
  const route = await routeToTaskHolder(lease, { taskId, prompt, promptBy, fromSessionId: null, from: null })
  if (route.kind === 'refused') return { status: 409, payload: { error: route.refusal } }
  if (route.kind === 'routed') return { status: 200, payload: { id: route.session.sessionId, routed: true } }
  const taken = takenSince(lease, taskId, route.replaced)
  if (taken) return { status: 409, payload: { error: taken } }
  const request = deps.spawns.add({
    projectId, prompt, promptBy, title: str(body.title), fromSessionId: null, origin: 'runner', taskId,
    ...(space.main ? {} : { spaceId: space.id }),
  })
  return { status: 202, payload: { id: request.id } }
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, deps: HostDeps): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const method = req.method ?? 'GET'
  const parts = url.pathname.split('/').filter(Boolean) // ['api', ...]
  if (parts[0] !== 'api') return false
  const [, resource, id] = parts
  if (await handleSpawnApi(req, res, { workers: deps.workers, place: deps.place, outsideToken: deps.outsideToken, deliver: deps.deliver, spawns: deps.spawns, spawnToken: deps.spawnToken, spaces: deps.spaces, ledger: deps.bridge.ledger, sessionNamed: deps.sessionNamed, ...deps.taskLease }, url.pathname, method, json, readJson)) return true
  // The subscriptions and APIs agents run on (subscriptions-api.ts).
  if (await handleSubscriptionsApi(req, res, { subscriptions: deps.subscriptions, setupToken: deps.setupToken, planUsage: deps.planUsage }, url.pathname, method, json, readJson)) return true
  // The home's agents and the agent upgrade's leftovers (agents-api.ts).
  if (await handleAgentsApi(req, res, { agents: deps.agents, spaces: deps.spaces, admin: deps.agentAdmin }, url.pathname, method, json, readJson)) return true
  if (deps.runtimeMigration && handleRuntimeMigrationApi(res, { migration: deps.runtimeMigration }, url.pathname, method, json)) return true
  // Whether new sessions keep their temp files in a folder of their own, and where (agent-temp-api.ts).
  if (await handleAgentTempApi(req, res, deps.agentTemp, url.pathname, method, json, readJson)) return true
  if (deps.contacts && await handleContactsApi(req, res, deps.contacts, url, method, json, readJson)) return true
  if (deps.chats && await handleChatsApi(req, res, deps.chats, url.pathname, method, json, readJson)) return true
  if (deps.sessionFiles && await handleSessionFilesApi(req, res, deps.sessionFiles, url, method, json)) return true
  if (deps.jobs && await handleJobsApi(req, res, deps.jobs, url.pathname, method, json, readJson)) return true
  if (deps.tasks && await handleTasksApi(req, res, deps.tasks, url.pathname, method, json, readJson)) return true
  if (deps.push && await handlePushApi(req, res, deps.push, url, method, json, readJson)) return true
  if (url.pathname === '/api/file' || url.pathname.startsWith('/api/files/')) {
    const files = filesApiOf(deps)
    if (await handleFilesApi(req, res, files.deps, files.recent, url, method, json, readJson)) return true
  }

  // v0.19: the model a cockpit session runs on, for the EML MCP server's
  // provenance stamp (it calls this per write, /model can switch mid-session).
  // Same token as spawning: only sessions of this cockpit carry it.
  if (resource === 'session-model' && id && method === 'GET') {
    if (req.headers['x-cockpit-token'] !== deps.spawnToken) {
      json(res, 403, { error: { code: 'FORBIDDEN', message: 'Only a cockpit session can ask for its model' } })
      return true
    }
    const entry = deps.bridge.ledger.get(id)
    if (!entry) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'Session not found' } }); return true }
    const model = sessionModel({ spaces: deps.spaces, ledger: deps.bridge.ledger, providers: deps.providers }, id)
    json(res, 200, { model, provider: entry.provider })
    return true
  }

  // The EML account (Settings › Account): sign-in by email code, the account
  // and its team brains, sign-out. The session stays in the host (account.ts).
  if (resource === 'account' && await handleAccountApi(req, res, url, method, json, readJson, deps.accountGate)) return true

  // Spaces: the list in the user's order, the order itself (dragged in the
  // header), and a new local one (Settings › Spaces).
  if (resource === 'spaces' && !id && method === 'GET') {
    json(res, 200, { spaces: deps.spaces.ordered().map(spaceView) })
    return true
  }
  if (resource === 'spaces' && id === 'order' && parts.length === 3 && method === 'PUT') {
    const { ids } = await readJson(req)
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) {
      json(res, 400, { error: { code: 'BAD_ORDER', message: 'ids must be a list of space ids' } })
      return true
    }
    try {
      await deps.spaces.setOrder(ids)
      json(res, 200, { spaces: deps.spaces.ordered().map(spaceView) })
    } catch (err) {
      json(res, 500, { error: { code: 'SPACE_ORDER_FAILED', message: (err as Error).message } })
    }
    return true
  }
  if (resource === 'spaces' && !id && method === 'POST') {
    const body = await readJson(req)
    try {
      if (body.shared || body.join) {
        const answer = await createSharedSpace(deps, body)
        json(res, answer.status, answer.body)
        return true
      }
      // The agent it binds: one the home has (agent), one made with it (newAgent: { name }), else the main space's.
      if (body.agent !== undefined && body.newAgent !== undefined) {
        json(res, 400, { error: { code: 'INVALID_INPUT', message: 'Give an agent or a new agent, not both.' } })
        return true
      }
      if ((body.agent !== undefined && typeof body.agent !== 'string') || (body.newAgent !== undefined && (!body.newAgent || typeof body.newAgent !== 'object' || Array.isArray(body.newAgent)))) {
        json(res, 400, { error: { code: 'INVALID_INPUT', message: 'agent is an agent\'s id; newAgent is { name }.' } })
        return true
      }
      const newAgent = body.newAgent as Record<string, unknown> | undefined
      let result: { space: BrainSpace } | SpaceError
      try {
        result = await createSpace(deps, typeof body.name === 'string' ? body.name : '', {
          ...(typeof body.agent === 'string' ? { agent: body.agent } : {}),
          ...(newAgent ? { newAgent: { name: newAgent.name } } : {}),
        })
      } catch (err) {
        if (err instanceof AgentError) { agentFailure(res, json, err, {}, 'SPACE_CREATE_FAILED'); return true }
        throw err
      }
      if ('error' in result) { json(res, 400, { error: result.error }); return true }
      json(res, 201, { space: spaceView(result.space) })
    } catch (err) {
      json(res, 500, { error: { code: 'SPACE_CREATE_FAILED', message: (err as Error).message } })
    }
    return true
  }

  // v0.21: a shared space's team — the brain server's view (team-space.ts),
  // the invites an owner makes and confirms, and the removal of a space: a
  // shared one that never came to life, a local one with its name typed. The
  // server's answers pass through.
  if (resource === 'spaces' && id && (method === 'DELETE' || parts[3] === 'team' || parts[3] === 'invites')) {
    const target = deps.spaces.get(id)
    if (!target) { json(res, 404, { error: { code: 'NO_SUCH_SPACE', message: 'No such brain space' } }); return true }
    const [, , , sub, inviteId, action] = parts
    let answer: { status: number; body: unknown } | null = null
    try {
      if (method === 'DELETE' && parts.length === 3) {
        if (target.main) { json(res, 409, { error: { code: 'MAIN_SPACE', message: 'The main space cannot be deleted.' } }); return true }
        if (target.shared === null) { json(res, 409, { error: { code: 'SPACE_UNKNOWN', message: 'The brain server did not say what this space is. Try again.' } }); return true }
        if (target.shared) answer = await removeTeamSpace(target, (space) => deps.spaces.remove(space))
        else {
          if (deps.spaces.isAgentMain(target)) { json(res, 409, { error: { code: 'AGENT_MAIN', message: "This is its agent's main space and cannot be deleted." } }); return true }
          if ((await readJson(req)).confirm !== target.name) { json(res, 400, { error: { code: 'CONFIRM_NAME', message: 'Type the name of the space to delete it.' } }); return true }
          const sessions = deps.bridge.ledger.list(undefined, target.ledgerKey)
          if (sessions.some((s) => deps.bridge.isRunning(s.sessionId) || deps.chat.isRunning(s.sessionId))) {
            json(res, 409, { error: { code: 'SESSIONS_RUNNING', message: 'Sessions are running in this space. Stop them first.' } })
            return true
          }
          answer = await removeLocalSpace(target, createBackup, (space) => deps.spaces.remove(space))
          if (answer.status === 200) for (const s of sessions) deps.bridge.ledger.remove(s.sessionId)
        }
      } else if (sub === 'team' && parts.length === 4 && method === 'GET') {
        answer = await teamSnapshot(target)
      } else if (sub === 'invites' && parts.length === 4 && method === 'POST') {
        answer = await createInvite(target, (await readJson(req)).role, target.name)
      } else if (sub === 'invites' && parts.length === 6 && inviteId && method === 'POST' && (action === 'accept' || action === 'cancel')) {
        answer = action === 'accept' ? await confirmInvite(target, inviteId) : await cancelInvite(target, inviteId)
      }
    } catch (err) {
      json(res, 500, { error: { code: 'TEAM_FAILED', message: (err as Error).message } })
      return true
    }
    if (!answer) return false
    if (answer.status === 204) { res.writeHead(204); res.end(); return true }
    json(res, answer.status, answer.body)
    return true
  }

  if (resource === 'spaces' && id && method === 'PATCH') {
    const target = deps.spaces.get(id)
    if (!target) { json(res, 404, { error: { code: 'NO_SUCH_SPACE', message: 'No such brain space' } }); return true }
    const body = await readJson(req)
    // One change per request: a body naming more would see only the first applied.
    if (['agent', 'use', 'run', 'color', 'name'].filter((key) => body[key] !== undefined).length > 1) {
      json(res, 400, { error: { code: 'INVALID_INPUT', message: 'Change one of agent, use, run, color or name at a time.' } })
      return true
    }
    // The agent it binds: its chats move along (application/agents.ts moveSpaceToAgent), refused while sessions run.
    if (body.agent !== undefined) {
      if (typeof body.agent !== 'string') { json(res, 400, { error: { code: 'INVALID_INPUT', message: 'agent must be an agent\'s id.' } }); return true }
      try {
        await deps.agentAdmin.moveSpaceToAgent(target.id, body.agent)
        json(res, 200, { space: spaceView(target) })
      } catch (err) {
        agentFailure(res, json, err, { space: true }, 'SPACE_AGENT_FAILED')
      }
      return true
    }
    if (body.use !== undefined) {
      const raw = body.use as Partial<Record<ProviderId, unknown>> | undefined
      const use = parseSpaceUse(raw)
      if (!use || PROVIDER_IDS.some((provider) => use[provider] !== raw?.[provider])) {
        json(res, 400, { error: { code: 'INVALID_INPUT', message: 'Choose a subscription or None for each CLI.' } })
        return true
      }
      try {
        await deps.spaceUse.choose(target.id, use)
        // A switch moves no chat any more: none is ever kept behind (the field stays for the page's reader).
        json(res, 200, { space: spaceView(target), kept: 0 })
      } catch (err) {
        const code = err instanceof SpaceUseError ? err.code : 'RUNTIME_PROBLEM'
        json(res, SPACE_USE_STATUS[code], { error: { code, message: (err as Error).message } })
      }
      return true
    }
    // What its sessions start with and may do (domain/space-run.ts): a part of it at a time.
    if (body.run !== undefined) {
      try {
        // Its session files are written again with its plugins: when they can't be read, nothing changes.
        const changed = await deps.spaces.changeRun(target, body.run, async () => (await spacePlugins.snapshot()).filesFor(target.id))
        if ('problem' in changed) { json(res, 400, { error: { code: 'INVALID_INPUT', message: changed.problem } }); return true }
        json(res, 200, { space: spaceView(target) })
      } catch (err) {
        json(res, 500, { error: { code: 'SPACE_RUN_FAILED', message: (err as Error).message } })
      }
      return true
    }
    if (body.color !== undefined) {
      if (!isSpaceColor(body.color)) { json(res, 400, { error: { code: 'NO_SUCH_COLOR', message: 'No such space colour' } }); return true }
      try {
        await deps.spaces.setColor(target, body.color)
        json(res, 200, { space: spaceView(target) })
      } catch (err) {
        json(res, 500, { error: { code: 'SPACE_COLOR_FAILED', message: (err as Error).message } })
      }
      return true
    }
    const valid = validSpaceName(deps, typeof body.name === 'string' ? body.name : '', target)
    if ('error' in valid) { json(res, 400, valid); return true }
    try {
      await deps.spaces.rename(target, valid.name)
      json(res, 200, { space: spaceView(target) })
    } catch (err) {
      json(res, 500, { error: { code: 'SPACE_RENAME_FAILED', message: (err as Error).message } })
    }
    return true
  }

  // The sessions of every space (the sidebar's All view), each resolved in its own space.
  if (resource === 'sessions' && id === 'all' && method === 'GET') {
    const sessions = deps.bridge.ledger.list()
      .map((entry) => {
        const owner = deps.spaces.resolve(entry.spaceId)
        return { ...sessionView(deps, entry.projectId ? owner.registry.get(entry.projectId) : undefined, entry), spaceId: owner.id }
      })
      .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity))
    // Workers waiting for a place have no entry yet: their parents count them.
    const queued = deps.spawns.list().flatMap((request) => (request.fromSessionId && !request.open ? [{ id: request.id, parentSessionId: request.fromSessionId }] : []))
    json(res, 200, { sessions, queued })
    return true
  }

  // What a session reads to find another one by what its user calls it: its CLI and ListAgents hook.
  if (resource === 'session-directory' && !id && method === 'GET') {
    const caller = req.headers['x-cockpit-session']
    if (req.headers['x-cockpit-token'] !== deps.spawnToken || typeof caller !== 'string') {
      json(res, 403, { error: { code: 'FORBIDDEN', message: 'Only a cockpit session can list the sessions' } })
      return true
    }
    json(res, 200, { text: directoryAnswer(deps, caller, url) })
    return true
  }

  // A task run without a desk (task-run.tsx, "No desk"): the page asks, the host starts it unattended
  // like a runner step; it shows next to its task and in Your turn when it asks. Page Origin only.
  // One Start names one operation (`opId`): the same id again answers what the first did (application/recent-operations.ts).
  if (resource === 'tasks' && id === 'run' && method === 'POST') {
    const space = deps.spaces.fromHeader(req.headers['x-cockpit-space'])
    const body = await readJson(req)
    const run = () => runTask(deps, space, body)
    const opId = operationId(body)
    const answer = await (deps.runOperations && opId ? deps.runOperations.once(`${space?.id ?? ''}:${opId}`, run) : run())
    json(res, answer.status, answer.payload)
    return true
  }

  // A session's task at start, from its task hook (task-hook.ts).
  if (resource === 'session-task' && !id && method === 'POST') {
    const caller = req.headers['x-cockpit-session']
    if (req.headers['x-cockpit-token'] !== deps.spawnToken || typeof caller !== 'string') {
      json(res, 403, { error: { code: 'FORBIDDEN', message: 'Only a cockpit session can ask for its task' } })
      return true
    }
    try {
      json(res, 200, { text: deps.sessionTask ? await deps.sessionTask.context(caller) : '' })
    } catch (err) {
      json(res, 502, { error: { code: 'TASK_FAILED', message: (err as Error).message } })
    }
    return true
  }

  if (await handleSessionActions(req, res, deps, resource, id, parts[3], method)) return true

  // Every other route works in one space.
  const space = deps.spaces.fromHeader(req.headers['x-cockpit-space'])
  if (!space) { json(res, 404, { error: { code: 'NO_SUCH_SPACE', message: 'No such brain space' } }); return true }

  try {
    // The cockpit's own plugins: their switches, Worktrees' reads, and Notes refused while off (plugins-api.ts).
    if (await handlePluginsApi(req, res, pluginsDeps(deps, space), url, method, json, readJson)) return true
    // The skills per space: their catalogue and switches (skills-api.ts).
    if (deps.spaceSkills && await handleSkillsApi(req, res, { skills: deps.spaceSkills }, url, method, json, readJson)) return true
    if (await handleNotesApi(req, res, { loopbackUrl: space.url, brainToken: space.token }, url, method, json, readJson, space.notes)) return true

    // The first-run setup server answers { needed: true } (setup.ts). Here:
    // signIn = right after the setup, before Claude is signed in — the page
    // then shows its sign-in card (onboarding.ts).
    if (resource === 'setup' && !id && method === 'GET') {
      const pending = (await readCockpitConfig())?.onboarding === 'pending'
      const claude = deps.providers.get('claude')
      json(res, 200, { needed: false, signIn: pending && !(claude && await signedInFor(space, claude)) })
      return true
    }
    // The card's sign-in: the agent and the browser subscription of its own it signs in for ({ agent, subscription }),
    // or { signedIn: true } once the main space runs on one. Only while the first run is on.
    if (resource === 'setup' && id === 'sign-in' && !parts[3] && method === 'POST') {
      if (!deps.firstRun || (await readCockpitConfig())?.onboarding !== 'pending') {
        json(res, 409, { error: { code: 'NOT_FIRST_RUN', message: 'The first run is over; sign in under Settings › Subscriptions & APIs.' } })
        return true
      }
      try {
        json(res, 200, await deps.firstRun.target())
      } catch (err) {
        if (err instanceof FirstRunError) json(res, 409, { error: { code: err.code, message: err.message } })
        else json(res, 500, { error: { code: 'SIGN_IN_FAILED', message: (err as Error).message } })
      }
      return true
    }

    // Brain hygiene of this space: GET = the banner's offer (null = none),
    // POST start = findings.json + a session. The banner stays until started.
    if (resource === 'brain-hygiene') {
      if (!id && method === 'GET') {
        json(res, 200, { offer: await deps.hygiene.view(space) })
        return true
      }
      if (id === 'start' && method === 'POST') {
        json(res, 200, await deps.hygiene.start(space))
        return true
      }
    }

    if (resource === 'about' && !id && method === 'GET') {
      json(res, 200, { ...ABOUT, claudeVersion: claudeVersion() })
      return true
    }

    // Settings › Spaces: the local brain (file, id, schema, identity) and its
    // backups. Paths are display-only; the token never leaves the host.
    if (resource === 'brain-info' && !id && method === 'GET') {
      json(res, 200, readBrainInfo(space.token))
      return true
    }
    if (resource === 'brain-info' && id === 'reveal' && method === 'POST') {
      const file = readBrainInfo(space.token).brainFile
      if (!file) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'No local brain file' } }); return true }
      await revealBrainFile(file)
      json(res, 200, { success: true })
      return true
    }
    if (resource === 'brain-backups' && !id && method === 'GET') {
      // This space's backups only: manual and pre-migration copies both start with the brain id.
      json(res, 200, { backups: listBackups(space.id) })
      return true
    }
    if (resource === 'brain-backups' && !id && method === 'POST') {
      json(res, 200, { backup: await createBackup(space.token) })
      return true
    }

    // Terminal image paste: store the clipboard image, hand back its path.
    if (resource === 'paste-image' && !id && method === 'POST') {
      try {
        json(res, 200, { path: await savePastedImage(req) })
      } catch (error) {
        if (!(error instanceof PasteImageError)) throw error
        json(res, error.status, { error: { code: 'BAD_IMAGE', message: error.message } })
      }
      return true
    }

    // A file of any type attached to a chat message: stored in the session's folder, named by its upload id.
    if (resource === 'sessions' && id && parts[3] === 'files' && parts.length === 4 && method === 'POST') {
      const name = url.searchParams.get('name') ?? ''
      const refuse = (status: number, code: string, message: string) => { req.resume(); json(res, status, { error: { code, message } }) }
      // A new chat is not in the ledger until its first message: a view that has it open knows it.
      if (!deps.bridge.ledger.has(id) && !deps.chat.has(id)) { refuse(404, 'NOT_FOUND', 'Session not found'); return true }
      if (!name.trim()) { refuse(400, 'INVALID_INPUT', 'The file needs a name.'); return true }
      try {
        json(res, 200, await deps.chatFiles.save(id, name, req))
      } catch (error) {
        // A write that failed mid-file (a full disk) left the rest of the body unread.
        req.resume()
        if (!(error instanceof ChatFileError)) throw error
        json(res, error.status, { error: { code: error.code, message: error.message } })
      }
      return true
    }

    // A pasted image as the chat view shows it.
    if (resource === 'paste-image' && id && method === 'GET') {
      const image = pastedImageFile(id)
      if (!image) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'Image not found' } }); return true }
      res.writeHead(200, { 'Content-Type': image.mediaType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400' })
      fs.createReadStream(image.file).pipe(res)
      return true
    }

    // Settings › Preferences › Sessions: memory ceiling, idle stop, running cap (session-limits.ts).
    if (resource === 'limits' && !id && method === 'GET') {
      json(res, 200, { limits: readLimits(), ceilingUnavailable: deps.memoryUnavailable ?? null, line: deps.waitingLine() })
      return true
    }
    if (resource === 'limits' && !id && method === 'PATCH') {
      const body = (await readJson(req)) as unknown
      const result = body && typeof body === 'object' && !Array.isArray(body) ? writeLimits(body as Record<string, unknown>) : 'expected an object'
      if (typeof result === 'string') json(res, 400, { error: { code: 'INVALID_INPUT', message: result } })
      else json(res, 200, { limits: result, ceilingUnavailable: deps.memoryUnavailable ?? null, line: deps.waitingLine() })
      return true
    }

    // Settings › Advanced › Terminal fallback (terminal-fallback.ts): whether an agent session may open in a terminal.
    if (resource === 'terminal-fallback' && !id && method === 'GET') {
      json(res, 200, readTerminalFallback())
      return true
    }
    if (resource === 'terminal-fallback' && !id && method === 'PATCH') {
      const result = writeTerminalFallback(await readJson(req))
      if (typeof result === 'string') json(res, 400, { error: { code: 'INVALID_INPUT', message: result } })
      else json(res, 200, result)
      return true
    }

    // Update banner (v0.14 Cluster 0): per brain the newest migration report,
    // and the in-app update this host runs. The page shows the active space's
    // brain; dismissing and revealing act on the requesting space's brain.
    // Dismissing a failure is refused until the brain has caught up.
    if (resource === 'update-status' && !id && method === 'GET') {
      json(res, 200, readUpdateStatus((brainId) => deps.spaces.get(brainId)?.name))
      return true
    }
    if (resource === 'update-status' && id === 'ack' && method === 'POST') {
      const result = acknowledgeUpdateStatus(space.id)
      if (result.ok) json(res, 200, { success: true })
      else json(res, 409, { error: { code: 'NOT_RESOLVED', message: result.reason } })
      return true
    }
    if (resource === 'update-status' && id === 'reveal-backup' && method === 'POST') {
      const backup = readUpdateStatus().brains[space.id]?.report.backupPath
      if (!backup || !fs.existsSync(backup)) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'No backup for this report' } }); return true }
      await revealBrainFile(backup)
      json(res, 200, { success: true })
      return true
    }

    // App updates (Settings › About › Updates, the update banner): status, a
    // check against the account service's releases, install + restart, go
    // back, and the update channel (stable | beta | alpha, one the account may
    // use: 400 for another value, 403 for a channel not open to it; checked
    // again right away).
    // The banner after an update reads the "What's new" of the releases it brought.
    if (resource === 'app-update') {
      if (!id && method === 'GET') { json(res, 200, readAppUpdateStatus()); return true }
      if (id === 'notes' && method === 'GET') {
        try {
          json(res, 200, await releaseNotesBetween(url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? ''))
        } catch (err) {
          json(res, 502, { error: { code: 'NOTES_UNAVAILABLE', message: (err as Error).message } })
        }
        return true
      }
      if (id === 'check' && method === 'POST') { json(res, 200, await checkForUpdate()); return true }
      if ((id === 'apply' || id === 'rollback') && method === 'POST') {
        try {
          const body = id === 'apply' ? ((await readJson(req)) as { version?: unknown }) : {}
          // a shared brain takes every entry of the older schema before the update migrates it
          if (id === 'apply' && changesBrainSchema(body?.version)) {
            const behind = await spacesBehindRelay(deps.spaces.list())
            if (behind.length > 0) throw new Error(`This update changes the brain format, and ${behind.length === 1 ? `the shared space "${behind[0]}" is` : `the shared spaces ${behind.map(n => `"${n}"`).join(', ')} are`} not in sync with the relay yet. Update once ${behind.length === 1 ? 'it is' : 'they are'} connected and caught up.`)
          }
          // once the release is ready to switch to, every shared brain moves to its schema: the other members' older cockpits stop writing into it
          const schema = id === 'apply' && changesBrainSchema(body?.version) ? brainSchemaOf(body?.version) : null
          const cross = schema === null ? undefined : async () => {
            const failed = await crossSharedSpaces(deps.spaces.list(), schema)
            if (failed.length > 0) throw new Error(`This update changes the brain format, and the shared ${failed.length === 1 ? 'space' : 'spaces'} ${failed.join(', ')} could not be moved to it. The update was not switched to; try again once ${failed.length === 1 ? 'it is' : 'they are'} live.`)
          }
          json(res, 200, id === 'apply' ? await applyUpdate(body?.version, cross) : await rollbackUpdate())
        } catch (err) {
          json(res, 409, { error: { code: 'UPDATE_FAILED', message: (err as Error).message } })
        }
        return true
      }
      if (id === 'channel' && method === 'PUT') {
        const body = (await readJson(req)) as { channel?: unknown }
        const refusal = setUpdateChannel(body?.channel)
        if (refusal) { json(res, refusal.code === 'INVALID_INPUT' ? 400 : 403, { error: refusal }); return true }
        json(res, 200, await checkForUpdate())
        return true
      }
    }

    // Settings › Agents: the agent CLIs sessions can run with — which one new
    // sessions start with, each one's cockpit-owned runtime (version, background
    // updates, check now, roll back) and its own settings.
    // The launchers' agent picker: the models each chat-capable agent offers a new chat (application/chat-models.ts).
    // Only the agents offered in the space (notOfferedIn).
    if (resource === 'providers' && id === 'models' && !parts[3] && method === 'GET') {
      const refusals = await Promise.all(deps.providers.all().map((p) => notOfferedIn(space, p)))
      const offered = deps.providers.all().filter((_, i) => refusals[i] === null)
      json(res, 200, { providers: await chatModels({ providers: offered, reported: (provider) => deps.reportedModels?.read(provider) ?? [], space: sessionSpaceOf(space) }) })
      return true
    }

    if (resource === 'providers') {
      const provider = id ? deps.providers.get(id) : undefined
      if (id && !provider) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'Unknown provider' } }); return true }
      const [, , , section, action] = parts
      // `?subscription=` names the browser subscription a sign-in is for: its one folder on this computer, which every
      // agent and space on it uses, so one sign-in serves them all (an `agent` beside it is not read). Absent: the
      // request's space. A step of a sign-in already started names its target too, and finds only that target's
      // attempt: one for a folder that is gone is no longer open. `?login=` and `?agent=` alone are retired.
      const attempt = provider && section === 'sign-in' && action
      const subscriptionId = url.searchParams.get('subscription')
      if (subscriptionId !== null) {
        try {
          const subscription = subscriptionStore.get(subscriptionId)
          if (!provider || section !== 'sign-in' || subscription?.kind !== 'signin' || subscription.cli !== provider.id) {
            json(res, 404, attempt ? SIGN_IN_GONE : { error: { code: 'NOT_FOUND', message: 'No matching browser subscription.' } })
            return true
          }
          const target = subscriptionSignInTarget({ provider: provider.id, id: subscriptionId, create: !action && method === 'POST' })
          if (!action && method === 'GET') {
            const folders = target.runtime
            const signedIn = Boolean(folders?.configDirs[provider.id]) && !!folders && await provider.auth.signedIn(folders)
            // Who is signed in there, and who the subscription names: a sign-in to another account is shown, never blocked.
            const account = signedIn && folders ? (await provider.auth.account(folders).catch(() => null))?.email ?? null : null
            json(res, 200, { signedIn, account, expected: subscription.who })
            return true
          }
          if (!target.runtime?.configDirs[provider.id]) {
            json(res, 404, attempt ? SIGN_IN_GONE : { error: { code: 'NOT_FOUND', message: 'This subscription has no folder on this computer yet.' } })
            return true
          }
          await handleSignIn(req, res, provider, target, action ?? null, parts[5] ?? null, method, () => deps.signedIn?.(provider.id))
        } catch (err) {
          json(res, 400, { error: { code: 'SIGN_IN_FAILED', message: (err as Error).message } })
        }
        return true
      }
      if (url.searchParams.has('login') || url.searchParams.has('agent')) {
        json(res, attempt ? 404 : 400, attempt ? SIGN_IN_GONE : {
          error: { code: 'INVALID_INPUT', message: 'Choose a browser subscription and sign in in Settings › Subscriptions & APIs.' },
        })
        return true
      }
      const target = sessionSpaceOf(space)
      if (provider && section === 'sign-in') {
        await handleSignIn(req, res, provider, target, action ?? null, parts[5] ?? null, method, () => deps.signedIn?.(provider.id))
        return true
      }
      let handled = false
      if (!id && method === 'GET') {
        // Settings › Agents asks for a fresh look at the sign-ins (?refresh=1); the menus take the cached answer.
        if (url.searchParams.get('refresh') === '1') for (const p of deps.providers.all()) p.auth.invalidate()
        handled = true
      }
      if (!id && method === 'PATCH') {
        const body = (await readJson(req)) as { default?: unknown }
        if (!isProviderId(body.default) || !deps.providers.get(body.default)) {
          json(res, 400, { error: { code: 'INVALID_INPUT', message: 'default must be a known provider id' } })
          return true
        }
        writeDefaultProvider(body.default)
        handled = true
      }
      if (provider && section === 'runtime' && !action && method === 'PATCH') {
        const body = (await readJson(req)) as { autoUpdate?: unknown }
        if (typeof body?.autoUpdate !== 'boolean') {
          json(res, 400, { error: { code: 'INVALID_INPUT', message: 'autoUpdate must be true or false' } })
          return true
        }
        provider.runtime.setAutoUpdate(body.autoUpdate)
        handled = true
      }
      if (provider && section === 'runtime' && action === 'check' && method === 'POST') {
        await provider.runtime.check()
        handled = true
      }
      if (provider && section === 'runtime' && action === 'rollback' && method === 'POST') {
        try {
          await provider.runtime.rollback()
        } catch (e) {
          json(res, 409, { error: { code: 'NO_PREVIOUS', message: (e as Error).message } })
          return true
        }
        handled = true
      }
      if (provider && section === 'settings' && !action && method === 'PATCH') {
        const error = provider.settings
          ? provider.settings.write(await readJson(req))
          : `${provider.label} has no settings here`
        if (error) { json(res, 400, { error: { code: 'INVALID_INPUT', message: error } }); return true }
        handled = true
      }
      if (handled) {
        // The space's own view reads the sign-ins where its sessions keep them: its agent's folders, when it has its own.
        json(res, 200, { providers: await providerViews(deps, space) })
        return true
      }
    }


    // Session hook → turn state (see turn-state.ts). turn-hook.ts from the agent CLI,
    // no Origin; the per-boot token in the hook header is the guard.
    if (resource === 'hook' && !id && method === 'POST') {
      if (req.headers[HOOK_TOKEN_HEADER] !== deps.hookToken) {
        json(res, 403, { error: { code: 'FORBIDDEN', message: 'Bad hook token' } })
        return true
      }
      // The hook names the cockpit session it runs in; the payload carries the
      // provider's own id, which the ledger keeps for resume and transcripts.
      const named = req.headers[HOOK_SESSION_HEADER]
      applySessionHook(
        {
          providers: deps.providers, ledger: deps.bridge.ledger, turns: deps.turns,
          waitsOnHelpers: (sessionId: string) => deps.chat.holdTurnOpen(sessionId),
          reportsTurns: (sessionId: string) => deps.chat.reportsTurns(sessionId),
        },
        typeof named === 'string' && named ? named : null,
        await readJson(req),
      )
      json(res, 200, { ok: true })
      return true
    }

    // Server-sent turn events for the UI: a full snapshot on (re)connect,
    // then one `turn` event per change; keep-alive comment every 25s.
    if (resource === 'events' && !id && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      res.write('retry: 2000\n\n')
      send('snapshot', deps.turns.snapshot())
      const onTurn = (event: TurnEvent) => send('turn', event)
      deps.turns.on('turn', onTurn)
      const detachSpawns = attachSpawnEvents(deps.spawns, send)
      // Note changes of every space, each tagged with its space (null = main,
      // as the pane store keys it) — including spaces added while connected.
      const detachNotes: Array<() => void> = []
      const followNotes = (s: BrainSpace) => {
        detachNotes.push(s.notes.subscribe((change: NotesChange) => send('notes', { ...change, spaceId: s.ledgerKey })))
      }
      for (const s of deps.spaces.list()) followNotes(s)
      detachNotes.push(deps.spaces.onAdd(followNotes))
      // The task board moved: which tasks changed whose turn (application/task-board.ts).
      if (deps.tasks) detachNotes.push(deps.tasks.board.onChange((changes) => send('tasks', { changes })))
      // The plan limits of a subscription changed: the page reads them again (GET /api/subscriptions/usage).
      detachNotes.push(deps.planUsage.onChange(() => send('usage', {})))
      const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 25_000)
      req.on('close', () => {
        clearInterval(keepAlive)
        deps.turns.off('turn', onTurn)
        detachSpawns()
        for (const detach of detachNotes) detach()
      })
      return true
    }

    // Projects
    if (resource === 'projects' && !id && method === 'GET') {
      json(res, 200, { projects: await listProjects(deps, space) })
      return true
    }
    // Every project is a brain project (decision cockpit-brain-project-model): a folder is added as a brain
    // project's folder (PATCH path), no longer on its own.
    if (resource === 'projects' && !id && method === 'POST') {
      json(res, 410, { error: { code: 'FOLDER_PROJECTS_GONE', message: 'A folder is added as the folder of a brain project: create the brain project, then set its folder.' } })
      return true
    }
    // A folder-only project joins a brain project of this space: the brain project takes the folder and its sessions.
    if (resource === 'projects' && id && parts[3] === 'link' && method === 'POST') {
      const body = await readJson(req)
      const brainId = typeof body.project === 'string' ? body.project.trim() : ''
      let brain: BrainProject | undefined
      try { brain = (await space.projects.list()).find((p) => p.id === brainId && p.status !== 'archived') } catch {
        json(res, 502, { error: { code: 'BRAIN_UNAVAILABLE', message: 'The brain did not answer. Nothing was changed; try again.' } })
        return true
      }
      if (!brain) { json(res, 404, { error: { code: 'NO_SUCH_PROJECT', message: `No open brain project "${brainId}" in this space.` } }); return true }
      const project = space.registry.link(id, brain.id, brain.name)
      deps.bridge.ledger.reassignProject(id, project.projectId, space.ledgerKey)
      if (project.path) {
        trustProject(deps, space, project.path)
        // Brain schema 28: the folder is the mission's workspace in the brain (tried again at the next start when it fails)
        registerWhenLive(space, (line) => console.log(`[projects] ${line}`))
      }
      json(res, 200, { success: true, project: projectView(deps, space, project, brain) })
      return true
    }
    // Moving a project into a shared space (project-move.ts): the plan, then
    // the run against the plan's hash. The source is this space, the target a
    // space of this cockpit; the brain server does the move and its refusals.
    if (resource === 'projects' && id && parts[3] === 'move-plan' && method === 'GET') {
      const target = deps.spaces.get(url.searchParams.get('target') ?? '')
      if (!target) { json(res, 404, { error: { code: 'NO_SUCH_SPACE', message: 'No such brain space' } }); return true }
      const answer = await planProjectMove(space, target, brainProjectOf(id))
      json(res, answer.status, answer.body)
      return true
    }
    if (resource === 'projects' && id && parts[3] === 'move' && method === 'POST') {
      const body = await readJson(req)
      const target = deps.spaces.get(typeof body.target === 'string' ? body.target : '')
      if (!target) { json(res, 404, { error: { code: 'NO_SUCH_SPACE', message: 'No such brain space' } }); return true }
      const answer = await moveProject(space, target, brainProjectOf(id), typeof body.plan_hash === 'string' ? body.plan_hash : '')
      // Brain schema 28: the moved missions' folders become workspaces in the target's brain (tried again at the next start when it fails)
      if (answer.status === 200) {
        registerWhenLive(target, (line) => console.log(`[move] ${line}`))
      }
      json(res, answer.status, answer.body)
      return true
    }
    if (resource === 'projects' && id && method === 'PATCH') {
      const body = await readJson(req)
      const { entry, brain } = await resolveEntry(space, id)
      if (!entry) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'Project not found' } }); return true }
      // A session started without a folder gets its cockpit folder at spawn
      // (pty-bridge), not through this route.
      const requestedPath: string | null | undefined =
        typeof body.path === 'string' ? body.path : body.path === null ? null : undefined
      // Renaming a brain project renames it in the brain, not in the local
      // registry: a local name would drift from the one agents see. The local
      // name stays for folder projects, and for a brain entry whose project is
      // gone from the brain (404).
      let displayName: string | null | undefined = typeof body.displayName === 'string' ? body.displayName : undefined
      let renamedBrain: BrainProject | null = brain
      let brainName: string | null = null
      if (displayName !== undefined && entry.kind === 'brain' && entry.brainProjectId) {
        const name = (displayName ?? '').trim()
        if (!name) {
          json(res, 400, { error: { code: 'NAME_REQUIRED', message: 'A brain project needs a name.' } })
          return true
        }
        try {
          await space.projects.rename(entry.brainProjectId, name)
          renamedBrain = brain ? { ...brain, name } : null
          brainName = name
          displayName = null
        } catch (err) {
          if (!(err instanceof BrainRenameError) || err.status !== 404) {
            json(res, 502, { error: { code: 'BRAIN_UNAVAILABLE', message: 'The brain did not take the new name — nothing was changed.' } })
            return true
          }
        }
      }
      let project = space.registry.update(id, {
        displayName,
        starred: typeof body.isStarred === 'boolean' ? body.isStarred : undefined,
        hidden: typeof body.hidden === 'boolean' ? body.hidden : undefined,
        path: requestedPath,
        brainName: renamedBrain?.name,
      })
      // The registry keeps a copy of the brain name for when the brain is unreachable.
      if (brainName !== null && entry.brainProjectId) project = space.registry.ensureBrain(entry.brainProjectId, brainName)
      if (typeof requestedPath === 'string' && project.path) {
        trustProject(deps, space, project.path)
        // Brain schema 28: the folder is the mission's workspace in the brain (tried again at the next start when it fails)
        registerWhenLive(space, (line) => console.log(`[projects] ${line}`))
      }
      json(res, 200, { success: true, project: projectView(deps, space, project, renamedBrain) })
      return true
    }
    if (resource === 'projects' && id && method === 'DELETE') {
      const project = space.registry.get(id)
      if (!project) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'Project not found' } }); return true }
      const deleteData = url.searchParams.get('deleteData') === '1'
      deps.bridge.killProjectSessions(id, space.ledgerKey)
      deps.chat.killProjectSessions(id, space.ledgerKey)
      for (const entry of deps.bridge.ledger.list(id, space.ledgerKey)) {
        if (deleteData) deps.providers.forSession(entry.sessionId).deleteTranscript(deps.bridge.sessionRef(entry.sessionId, project.path))
        deps.bridge.ledger.remove(entry.sessionId)
      }
      space.registry.remove(id)
      json(res, 200, { success: true })
      return true
    }

    // Sessions
    if (resource === 'sessions' && !id && method === 'GET') {
      const projectId = url.searchParams.get('projectId') ?? undefined
      const sessions = deps.bridge.ledger.list(projectId, space.ledgerKey)
        .filter((entry) => !entry.archivedAt)
        .map((entry) => sessionView(deps, entry.projectId ? space.registry.get(entry.projectId) : undefined, entry))
        .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity))
      json(res, 200, { sessions })
      return true
    }
    if (resource === 'sessions' && id && method === 'PATCH') {
      const body = await readJson(req)
      // A session with a task is called by its task: renaming the session renames the task.
      // A brain that refuses the name leaves both as they were.
      // The task is then the only one holding the name: the session's own title is cleared, not kept as a second copy.
      const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : ''
      let taskNamed = false
      if (title && deps.bridge.ledger.get(id)?.taskId && deps.sessionTask) {
        try {
          taskNamed = await deps.sessionTask.renamed(id, title)
        } catch (err) {
          const refusal = renameRefusal(err)
          json(res, refusal.status, { error: { code: refusal.code, message: refusal.message } })
          return true
        }
        if (taskNamed) await deps.tasks?.board.refresh().catch(() => {})
      }
      const entry = deps.bridge.ledger.update(id, {
        title: taskNamed ? null : typeof body.title === 'string' ? body.title : undefined,
        pinned: typeof body.isPinned === 'boolean' ? body.isPinned : undefined,
      })
      if (!entry) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'Session not found' } }); return true }
      // The session's own space, not the shown one: the All view acts on any space's sessions.
      const project = entry.projectId ? deps.spaces.resolve(entry.spaceId).registry.get(entry.projectId) : undefined
      json(res, 200, { success: true, session: sessionView(deps, project, { sessionId: id, ...entry }) })
      return true
    }
    if (resource === 'sessions' && id && method === 'DELETE') {
      const entry = deps.bridge.ledger.get(id)
      if (!entry) { json(res, 404, { error: { code: 'NOT_FOUND', message: 'Session not found' } }); return true }
      deps.bridge.killSession(id)
      await deps.chat.kill(id)
      deps.turns.forget(id)
      deps.sessionGone?.(id)
      const project = entry.projectId ? deps.spaces.resolve(entry.spaceId).registry.get(entry.projectId) : undefined
      deps.providers.forSession(id).deleteTranscript(deps.bridge.sessionRef(id, project?.path ?? null))
      deps.bridge.ledger.remove(id)
      json(res, 200, { success: true })
      return true
    }

    // Folder listing + creation for the add-project and set-folder dialogs (directories only)
    if (resource === 'folders' && !id && method === 'GET') {
      json(res, 200, browseFolders(url.searchParams.get('path') ?? '~'))
      return true
    }
    if (resource === 'folders' && !id && method === 'POST') {
      const body = await readJson(req)
      const created = createFolder(typeof body.path === 'string' ? body.path : '')
      json(res, 200, { success: true, path: created })
      return true
    }

    // PTY attach handshake
    if (resource === 'pty' && method === 'POST') {
      json(res, 200, deps.bridge.mintNonce())
      return true
    }

    // Chat view attach handshake
    if (resource === 'chat' && method === 'POST') {
      json(res, 200, deps.chat.mintNonce())
      return true
    }
  } catch (err) {
    fail(res, err)
    return true
  }
  return false
}

async function proxyBrain(req: http.IncomingMessage, res: http.ServerResponse, deps: HostDeps) {
  const space = deps.spaces.fromHeader(req.headers['x-cockpit-space'])
  if (!space) { json(res, 404, { error: { code: 'NO_SUCH_SPACE', message: 'No such brain space' } }); return }
  const rel = (req.url ?? '').slice('/api/brain'.length) || '/'
  const method = req.method ?? 'GET'
  // Only the routes the page uses pass (page-brain-routes.ts); a query only on a read.
  if (!isPageRoute(SPACE_BRAIN_ROUTES, method, rel.split('?')[0]) || (method !== 'GET' && rel.includes('?'))) {
    json(res, 403, { error: NOT_PASSED })
    return
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${space.token}`,
    Accept: 'application/json',
  }
  let body: Buffer | undefined
  if (method !== 'GET' && method !== 'HEAD') {
    body = await readBody(req)
    if (body.length) headers['Content-Type'] = req.headers['content-type'] ?? 'application/json'
  }
  try {
    const upstream = await fetch(`${space.url}${rel}`, {
      method, headers, body: body ? new Uint8Array(body) : undefined,
    })
    const text = await upstream.text()
    // A project created/patched through the proxy must show up in the next
    // GET /api/projects, not after the 5s cache lapses (a new project used to
    // appear only after a reload). v0.19: the wizard creates and the detail
    // updates through /object/project (POST, PUT /object/project/:id) — those
    // invalidate too.
    if (upstream.ok && method !== 'GET' && method !== 'HEAD' && /^\/(object\/)?projects?(\/|\?|$)/.test(rel)) {
      space.projects.invalidate()
    }
    res.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
    })
    res.end(text)
  } catch {
    res.writeHead(502, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'Failed to reach the brain API.' }))
  }
}

// A reply can name any image URL, and an image loads with no click: only the page's own
// images may load (pasted ones, data: and blob: previews). The chat view turns the others
// into links (reply-markdown.ts); this holds for every view. Images only for now: a full
// policy would have to list what the terminal, the notes editor and the Brain views need.
export const CONTENT_SECURITY_POLICY = "img-src 'self' data: blob:"

export function serveStatic(req: http.IncomingMessage, res: http.ServerResponse) {
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY)
  const urlPath = (req.url ?? '/').split('?')[0]
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '')
  const filePath = path.join(FRONTEND_DIST, rel)
  // Prevent path traversal outside dist.
  if (!filePath.startsWith(FRONTEND_DIST)) { res.writeHead(403); res.end(); return }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] ?? 'application/octet-stream' })
    fs.createReadStream(filePath).pipe(res)
    return
  }
  // SPA fallback → index.html
  const indexPath = path.join(FRONTEND_DIST, 'index.html')
  if (fs.existsSync(indexPath)) {
    res.writeHead(200, { 'Content-Type': MIME['.html'] })
    fs.createReadStream(indexPath).pipe(res)
    return
  }
  // No frontend built yet (host-only milestones): placeholder.
  res.writeHead(200, { 'Content-Type': MIME['.html'] })
  res.end('<!doctype html><meta charset=utf-8><title>EML Cockpit</title>' +
    '<body style="font-family:monospace;padding:2rem"><h1>EML Cockpit host</h1>' +
    '<p>Host is up. Frontend not built yet — run the frontend build.</p>')
}

/**
 * The write routes a session reaches with its own per-boot token instead of
 * the page's Origin: /api/hook, /api/jobs (a session scheduling), /api/v1/chats/* (a session's WhatsApp tools),
 * /api/v1/session-files (a plugin process storing a file for its session),
 * /api/session-task, /api/session-title/<id>, /api/sessions/<target>/message. Every
 * other write — a project's move into a shared space among them — needs the
 * cockpit page's Origin.
 */
export function isTokenEndpoint(url: string): boolean {
  return /^\/api\/(hook|jobs|session-task|session-title\/[0-9a-f-]{36}|sessions\/[a-zA-Z0-9_.:-]+\/message|v1\/chats\/(send|read|contacts|link)|v1\/session-files)(\?|$)/.test(url)
}

/**
 * The reads that need the cockpit page like a write does: GET /api/account/referral lists the emails of the people
 * who joined through the user's link, and /api/v1/contacts shows a stranger's messages and number; no session and no
 * other page may read them. Every other read is open (createHostServer).
 */
export function isOriginRead(url: string): boolean {
  return /^\/api\/account\/referral(\?|$)/.test(url) || /^\/api\/v1\/contacts\//.test(url)
}

/**
 * Whether a request comes from the cockpit page: an allowlisted Origin, or, on a GET, Sec-Fetch-Site same-origin.
 * Browsers send no Origin on a same-origin GET (Fetch spec), so the page's own read carries only the second; a
 * page of another origin can set neither, and a client outside a browser that forges one is a session working
 * around the guard on purpose, as it could forge the Origin.
 */
export function fromPage(req: http.IncomingMessage, origins: string[]): boolean {
  const origin = req.headers.origin
  if (origin !== undefined) return origins.includes(origin)
  return (req.method === 'GET' || req.method === 'HEAD') && req.headers['sec-fetch-site'] === 'same-origin'
}

export function createHostServer(deps: HostDeps, allowedOrigins: string[]): http.Server {
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/'
    if (url === '/health') {
      json(res, 200, { status: 'ok' })
      return
    }
    // Who may reach the cockpit at all: this machine, or a tailnet user remote
    // access lets in (remote-access.ts) — and from which origins they may write.
    const gate = requestGate(req, allowedOrigins)
    if (!gate.allowed) {
      json(res, 403, { error: { code: 'FORBIDDEN', message: 'Not allowed from here' } })
      return
    }
    // The brain MCP endpoint (brain-mcp.ts): local agent sessions only, no
    // Origin; the space's MCP token and a known session are its guard.
    if (url === MCP_PATH || url.startsWith(`${MCP_PATH}?`)) { void deps.brainMcp.handle(req, res); return }
    // The cockpit MCP endpoint (cockpit-mcp.ts): the cockpit's own tools for terminal sessions, behind the same guard.
    if (deps.cockpitMcp && (url === COCKPIT_MCP_PATH || url.startsWith(`${COCKPIT_MCP_PATH}?`))) { void deps.cockpitMcp.handle(req, res); return }
    // The hook routes (brain-mcp.ts HOOKS_PATH): the session hooks' reads, the space's MCP token as the bearer.
    if (url.startsWith(`${HOOKS_PATH}/`)) { void deps.brainMcp.handleHooks(req, res); return }
    // The relay to remote MCP servers the user signed in to here (mcp-relay.ts): sessions on this
    // machine, no Origin; the sign-in's own key in its header is the guard.
    if (url.startsWith(`${RELAY_PATH}/`)) { void mcpRelay.handle(req, res).catch((err) => fail(res, err)); return }
    // CSRF guard for the whole API surface, including the brain proxy (the host
    // injects the brain token, so a cross-origin write would otherwise reach the
    // real brain): every state-changing /api/* call must carry an allowlisted
    // Origin — the cockpit's own page. The token-authenticated machine endpoints
    // carry no Origin and are exempt: /api/hook (session hooks, per-boot token in
    // the x-cockpit-hook header), /api/session-title/<id> (a session naming itself) and
    // /api/sessions/<target>/message and /api/jobs (a session scheduling), all X-Cockpit-Token. Reads
    // (GET/HEAD) are open; a cross-origin page still can't read the response.
    // One read is not (isOriginRead): the referral, which lists the emails of
    // the people who joined, would otherwise be one curl away for any session
    // on this machine. It needs the page as a write does (fromPage).
    if (url.startsWith('/api/')) {
      const method = req.method ?? 'GET'
      const write = method !== 'GET' && method !== 'HEAD'
      const refused = write ? !isTokenEndpoint(url) && !gate.origins.includes(req.headers.origin ?? '') : isOriginRead(url) && !fromPage(req, gate.origins)
      if (refused) {
        json(res, 403, { error: { code: 'FORBIDDEN', message: 'Cross-origin request refused' } })
        return
      }
    }
    // Locked without an EML account login: only the account routes and the page answer,
    // so the page shows the sign-in.
    if (deps.accountGate.locked() && (accountRequired(url) || url.startsWith('/v1/'))) {
      json(res, 401, { error: { code: 'ACCOUNT_REQUIRED', message: 'Sign in to your EML account to use this cockpit.' } })
      return
    }
    // The channel bridge, with a space's token (job-contract-api.ts); no page calls these.
    if (url.startsWith('/v1/') && deps.jobContract) {
      void handleJobContract(req, res, deps.jobContract, json, readJson).catch((err) => fail(res, err))
      return
    }
    // A job's drafts in the channel bridge, for the review card (channel-bridge-api.ts).
    if (/^\/api\/bridge(\/|\?|$)/.test(url) && deps.channelBridge) {
      void handleBridgeApi(req, res, deps.channelBridge).catch((err) => fail(res, err))
      return
    }
    // Only /api/brain and /api/brain/… — not host routes like /api/brain-info.
    if (/^\/api\/brain(\/|\?|$)/.test(url)) { void proxyBrain(req, res, deps); return }
    if (url.startsWith('/api/')) {
      void handleApi(req, res, deps).then((handled) => {
        if (!handled) json(res, 404, { error: { code: 'NOT_FOUND', message: 'No such endpoint' } })
      }).catch((err) => fail(res, err))
      return
    }
    serveStatic(req, res)
  })

  // Guarded WS upgrade on /ws/shell?nonce= — the session identity travels in
  // the `init` frame so a pane can reattach to its running PTY.
  // perMessageDeflate off: loopback (or the tailnet), compression is pure CPU waste.
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false })
  server.on('upgrade', (req, socket, head) => {
    const { pathname, searchParams } = new URL(req.url ?? '', 'http://127.0.0.1')
    if (pathname !== '/ws/shell' && pathname !== '/ws/chat') { socket.destroy(); return }
    if (deps.accountGate.locked()) { socket.destroy(); return }
    const gate = requestGate(req, allowedOrigins)
    const origin = req.headers.origin
    if (!gate.allowed || !origin || !gate.origins.includes(origin)) { socket.destroy(); return }
    const nonce = searchParams.get('nonce') ?? ''
    const side = pathname === '/ws/chat' ? deps.chat : deps.bridge
    if (!side.consumeNonce(nonce)) { socket.destroy(); return }
    // Whether the client is on this machine: the Shell plugin's terminal opens for it alone, unless remote access allows more.
    const local = isLocalRequest(req)
    wss.handleUpgrade(req, socket, head, (ws) => {
      // Disable Nagle on loopback — it only delays small frames.
      const tcp = (ws as unknown as { _socket?: { setNoDelay?: (f: boolean) => void } })._socket
      tcp?.setNoDelay?.(true)
      if (side === deps.bridge) deps.bridge.attach(ws, local)
      else deps.chat.attach(ws)
    })
  })

  return server
}
