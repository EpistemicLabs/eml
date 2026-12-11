import type * as http from 'node:http'
import * as path from 'node:path'
import type { SpawnQueue, SpawnRequest } from './spawn-queue.js'
import { unattended } from './domain/spawn-request.js'
import type { StartWorker } from './application/start-worker.js'
import type { MessageRequest } from './application/deliver-message.js'
import type { DeliveryOutcome } from './domain/session-delivery.js'
import type { Place } from './application/start-line.js'
import { projectIdForBrain } from './project-registry.js'
import { type BrainSpace, type BrainSpaces } from './brain-space.js'
import type { SessionLedger } from './session-ledger.js'
import type { LeaseRefusal, RouteDeps } from './application/task-lease.js'

/**
 * Starts the cockpit queues for itself (the runner, a split, the host's own sessions) and the session-side requests
 * that share the per-boot spawn token. Sessions do not start sessions: an agent hands out work as a task the runner
 * starts (decision agents-start-tasks-not-sessions).
 *   POST /api/spawns/<id>/claim  from the cockpit page (same-origin guarded in
 *                                http.ts); the first tab wins and opens the pane,
 *                                with the request id as the session id.
 *                                A chat session starts here; the answer's `runtime` says so.
 *                                While its space switches subscriptions: 409 SWITCHING, it stays queued.
 * plus the `spawns` / `spawn` / `claimed` / `revoked` events on /api/events.
 *
 *   POST /api/sessions/<target>/message  a message for a session, by id or address; with the
 *                                spawn token, or from outside with the message token (message-token.ts)
 * The same token and inbox carry a session naming itself (session-title-cli.ts):
 *   PUT /api/session-title/<id> body: title — or the inbox request with kind 'session-title'.
 */

export interface SpawnDeps {
  spawns: SpawnQueue
  spawnToken: string
  /** The worker runs in the requesting session's space (ledger), else main. */
  spaces: BrainSpaces
  ledger: SessionLedger
  /** The message endpoint's use case (application/deliver-message.ts). */
  deliver: (request: MessageRequest) => Promise<DeliveryOutcome>
  /** A session named itself: its placeholder task takes the name (application/session-task.ts). */
  sessionNamed?: (sessionId: string, title: string) => void
  /** How full a session's context is, from its provider's summary; null when unknown. Without it a holder is never replaced. */
  contextTokensOf?: (sessionId: string) => number | null
  /** Put a session away (stop it and archive it); an error text when it cannot be now, e.g. it is in a turn. */
  putAway?: (sessionId: string) => Promise<string | null>
  /** Why a queued request must not start any more (domain/task-lease.ts staleRunnerRequest), or null when it may. */
  stale?: (request: SpawnRequest) => string | null
}

const MAX_PROMPT = 50_000
const MAX_TITLE = 60

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

/**
 * A project as a session names it: the registry id, a brain project id or
 * name, or a folder path the cockpit already knows.
 */
export async function resolveProject(space: BrainSpace, input: string): Promise<string | null> {
  if (space.registry.get(input)) return input
  if (path.isAbsolute(input) || input === '~' || /^~[\\/]/.test(input)) {
    return space.registry.getByPath(input)?.projectId ?? null
  }
  const bare = input.startsWith('bp-') ? input.slice(3) : input
  const brain = await space.projects.list().catch(() => [])
  const match = brain.find((p) => p.id === bare) ?? brain.find((p) => p.name.toLowerCase() === input.toLowerCase())
  return match ? projectIdForBrain(match.id) : null
}

export interface SpawnOutcome {
  status: number
  /**
   * `address`: the worker's address for SendMessage (session-address.ts) — absent when its provider has no such messaging.
   * `routed`: no worker was queued; the task's session (`id`) got the prompt as a message (`queued` is then false).
   */
  payload: { id: string; projectId: string; queued: boolean; address?: string; taskId?: string; routed?: true } | { error: { code: string; message: string; retry?: boolean } }
}

/** A refusal of the task's lease (application/task-lease.ts): 409, with whether trying again later can help. */
export const leaseRefused = ({ code, message, retry }: LeaseRefusal): SpawnOutcome => ({ status: 409, payload: { error: { code, message, retry } } })

/** What routing a start on a task to its holder reads from the spawn deps. */
export const routeDepsOf = (deps: Pick<SpawnDeps, 'spawns' | 'ledger' | 'deliver' | 'contextTokensOf' | 'putAway'>): RouteDeps => ({
  pending: () => deps.spawns.list(), sessions: () => deps.ledger.list(), deliver: deps.deliver,
  ...(deps.contextTokensOf ? { contextTokensOf: deps.contextTokensOf } : {}), ...(deps.putAway ? { putAway: deps.putAway } : {}),
})

/**
 * A session names itself — the one rule for both ways a request arrives (PUT
 * /api/session-title/<id>, the spawn inbox). The caller has checked the token.
 * Without a task the title goes into the ledger's agentTitle (a title the user chose wins); with one it can only
 * name a placeholder task.
 */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/** What the agent of a session with a task learns when it names itself: the name lives on the task. */
export const TASKED_TITLE_NOTE = 'This session goes by its task\'s name; the title names the task only while it has none. Rename the task with eml_track_task display_title.'

export function requestSessionTitle(deps: Pick<SpawnDeps, 'ledger' | 'sessionNamed'>, sessionId: unknown, body: Record<string, unknown>): SpawnOutcome | { status: 200; payload: { title: string; note?: string } } {
  const fail = (status: number, code: string, message: string): SpawnOutcome => ({ status, payload: { error: { code, message } } })
  // Control characters and bidi overrides would let a title disguise itself in the sidebar.
  const title = typeof body.title === 'string'
    ? body.title.replace(/\s+/g, ' ').replace(INVISIBLE, '').trim()
    : ''
  if (!title || title.length > MAX_TITLE) return fail(400, 'INVALID_TITLE', `title is required (max ${MAX_TITLE} chars)`)
  const known = typeof sessionId === 'string' && sessionId ? deps.ledger.get(sessionId) : undefined
  if (!known) return fail(404, 'NOT_FOUND', 'Session not found')
  // A session with a task is called by its task: the title can only name a task that
  // has no name yet (session-task.ts named), and is not kept as the session's own.
  if (!known.taskId) deps.ledger.setAgentTitle(sessionId as string, title)
  deps.sessionNamed?.(sessionId as string, title)
  return { status: 200, payload: known.taskId ? { title, note: TASKED_TITLE_NOTE } : { title } }
}

const DELIVERY_STATUS: Record<DeliveryOutcome, number> = { delivered: 200, resumed: 200, busy: 409, unknown: 404, refused: 403, running: 409, waits: 202 }

/**
 * A message for a session — the one rule for all ways it arrives (POST
 * /api/sessions/<target>/message, the spawn inbox). The caller has checked the token.
 */
export async function requestMessage(
  deps: Pick<SpawnDeps, 'deliver'>, caller: MessageRequest['caller'], target: unknown, body: Record<string, unknown>,
): Promise<{ status: number; payload: { outcome: DeliveryOutcome } | { error: { code: string; message: string } } }> {
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text || text.length > MAX_PROMPT) return { status: 400, payload: { error: { code: 'INVALID_TEXT', message: `text is required (max ${MAX_PROMPT} chars)` } } }
  if (typeof target !== 'string' || !target) return { status: 400, payload: { error: { code: 'INVALID_TARGET', message: 'target is required' } } }
  const from = typeof body.from === 'string' ? body.from.replace(INVISIBLE, '').trim().slice(0, MAX_TITLE) : ''
  const outcome = await deps.deliver({ target, text, origin: caller, from: from || null, caller, line: 'keep', ...(typeof body.onlyIfStoppedFor === 'string' ? { onlyIfStoppedFor: body.onlyIfStoppedFor } : {}) })
  return { status: DELIVERY_STATUS[outcome], payload: { outcome } }
}

export async function handleSpawnApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: SpawnDeps & { workers: Pick<StartWorker, 'start'>; place(request: SpawnRequest): Place | null; outsideToken: string },
  pathname: string,
  method: string,
  json: Json,
  readJson: ReadJson,
): Promise<boolean> {
  const message = pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_.:-]+)\/message$/)
  if (message && method === 'POST') {
    const token = req.headers['x-cockpit-token']
    const caller = token === deps.spawnToken ? 'session' : token === deps.outsideToken ? 'outside' : null
    if (!caller) {
      json(res, 403, { error: { code: 'FORBIDDEN', message: 'Only a cockpit session or a service holding the message token can send this' } })
      return true
    }
    const result = await requestMessage(deps, caller, message[1], await readJson(req))
    json(res, result.status, result.payload)
    return true
  }

  const named = pathname.match(/^\/api\/session-title\/([0-9a-f-]{36})$/)
  if (named && method === 'PUT') {
    if (req.headers['x-cockpit-token'] !== deps.spawnToken) {
      json(res, 403, { error: { code: 'FORBIDDEN', message: 'Only a cockpit session can name itself' } })
      return true
    }
    const result = requestSessionTitle(deps, named[1], await readJson(req))
    json(res, result.status, result.payload)
    return true
  }

  const claim = pathname.match(/^\/api\/spawns\/([0-9a-f-]{36})\/claim$/)
  if (claim && method === 'POST') {
    // Without room it stays queued, and the host starts it once there is (worker-start.ts).
    const waiting = deps.spawns.list().find((candidate) => candidate.id === claim[1])
    // Fencing: a runner request whose task someone took over meanwhile is revoked, not handed out (domain/task-lease.ts).
    const stale = waiting ? deps.stale?.(waiting) ?? null : null
    if (waiting && stale) {
      deps.spawns.revoke(waiting.id, stale)
      json(res, 409, { error: { code: 'REVOKED', message: `No longer needed: ${stale}`, retry: false } })
      return true
    }
    // A space switching subscriptions starts nothing (launchProblem): the request waits for a later claim, the
    // worker starter's next round, instead of being taken and lost.
    if (waiting && deps.spaces.resolve(waiting.spaceId ?? null).switching === true) {
      json(res, 409, { error: { code: 'SWITCHING', message: 'Its space is switching subscriptions; it starts once that is done', retry: true } })
      return true
    }
    const place = waiting && unattended(waiting) ? deps.place(waiting) : null
    if (waiting && unattended(waiting) && !place) {
      json(res, 409, { error: { code: 'NO_ROOM', message: 'It waits for a free place and starts when its turn comes' } })
      return true
    }
    const request = deps.spawns.claim(claim[1])
    if (!request) {
      json(res, 409, { error: { code: 'ALREADY_CLAIMED', message: 'Taken by another tab or expired' } })
      return true
    }
    // It runs in the chat on the host from here on; the tab only opens a pane on it. No terminal fallback: a start
    // that fails answers with why.
    let problem: string | null = 'it did not start'
    try {
      problem = deps.workers.start(request)
    } finally {
      place?.done(problem === null)
    }
    if (problem === null) json(res, 200, { ...request, runtime: 'sdk' })
    else json(res, 500, { error: { code: 'NOT_STARTED', message: `${request.title ?? 'The session'} could not start: ${problem}` } })
    return true
  }
  return false
}

/** Wire spawn requests into an /api/events stream; returns the detach function. */
export function attachSpawnEvents(spawns: SpawnQueue, send: (event: string, data: unknown) => void): () => void {
  const leave = spawns.watch()
  send('spawns', spawns.list())
  const onSpawn = (request: SpawnRequest) => send('spawn', request)
  const onClaimed = (id: string) => send('claimed', { id })
  // A revoked request is gone like a claimed one: tabs drop it.
  const onRevoked = (id: string) => send('revoked', { id })
  spawns.on('spawn', onSpawn)
  spawns.on('claimed', onClaimed)
  spawns.on('revoked', onRevoked)
  return () => {
    leave()
    spawns.off('spawn', onSpawn)
    spawns.off('claimed', onClaimed)
    spawns.off('revoked', onRevoked)
  }
}
