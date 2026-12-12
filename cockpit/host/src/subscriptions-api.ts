import type * as http from 'node:http'
import type { PlanUsage } from './application/plan-usage.js'
import { SubscriptionError, type Subscriptions } from './application/subscriptions.js'
import type { SetupTokenSignIn } from './infrastructure/providers/claude/setup-token.js'

/**
 * Settings › Subscriptions & APIs (application/subscriptions.ts):
 *
 *   GET    /api/subscriptions                          → { subscriptions: SubscriptionView[] } (never a token or key)
 *   POST   /api/subscriptions { cli: 'claude', token, name? } → 201 { subscription }: a token from `claude setup-token`
 *   POST   /api/subscriptions { cli: 'claude', attempt, name } → 201 { subscription }: the token a sign-in got
 *   POST   /api/subscriptions { cli: 'claude', service, baseUrl?, model?, apiKey?, name? } → 201 { subscription }: a Claude Code API
 *   POST   /api/subscriptions { cli: 'codex', service, baseUrl?, model?, apiKey, name? } → 201 { subscription }: a Codex API
 *   POST   /api/subscriptions { cli: 'qwen', baseUrl, model, apiKey?, name? } → 201 { subscription }: an API
 *   PATCH  /api/subscriptions/:id { name }             → { subscription }, renamed
 *   DELETE /api/subscriptions/:id                      → 204; 409 while a space runs on it, or its folder can't be set aside
 *   POST   /api/subscriptions/claude/sign-in           → the attempt: the host runs `claude setup-token`
 *   GET    /api/subscriptions/claude/sign-in/:attempt  → the attempt as it stands
 *   POST   /api/subscriptions/claude/sign-in/:attempt/code { code } → the attempt, done with its suggestedName; the
 *                                                        host holds the token until the page names it (above);
 *                                                        404 for an attempt no longer open, as GET and DELETE
 *   DELETE /api/subscriptions/claude/sign-in/:attempt  → the attempt, cancelled
 *   GET    /api/subscriptions/usage                    → { usage: SubscriptionUsage[] }: the plan limits of each browser
 *                                                        sign-in as known (application/plan-usage.ts); starts nothing
 *   POST   /api/subscriptions/usage/refresh            → the same, after reading the Claude Code sign-ins whose value is
 *                                                        not fresh (a POST: it starts processes; Codex's usage comes
 *                                                        from its sessions only). A read that fails is the state
 *                                                        'unavailable', never an error status
 *
 * A browser sign-in (Claude Code or Codex, kind signin) signs in once in its one folder on this computer, for every
 * agent and space on it (GET/POST /api/providers/:cli/sign-in?subscription=, http.ts).
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

export interface SubscriptionsApiDeps {
  subscriptions: Subscriptions
  setupToken: Pick<SetupTokenSignIn, 'start' | 'read' | 'submitCode' | 'cancel' | 'heldToken' | 'dropToken'>
  planUsage: Pick<PlanUsage, 'view' | 'refreshIdle'>
}

/**
 * The answer to a step of a sign-in the host does not know (any more), here and on the providers' sign-in routes
 * (http.ts handleSignIn). Kept here, not in http.ts: this module is loaded on its own, http.ts loads it.
 */
export const SIGN_IN_GONE = { error: { code: 'NOT_FOUND', message: 'This sign-in is no longer open.' } }

const STATUS: Record<string, number> = { INVALID_INPUT: 400, NO_SUCH_SUBSCRIPTION: 404, IN_USE: 409, FOLDER_BUSY: 409 }
const ONE = /^\/api\/subscriptions\/([^/]+)$/
const USAGE = /^\/api\/subscriptions\/usage(\/refresh)?$/
const SIGN_IN = /^\/api\/subscriptions\/claude\/sign-in(?:\/([^/]+)(?:\/(code))?)?$/

function failure(res: http.ServerResponse, json: Json, err: unknown): void {
  if (err instanceof SubscriptionError) json(res, STATUS[err.code] ?? 409, { error: { code: err.code, message: err.message } })
  else json(res, 500, { error: { code: 'SUBSCRIPTION_FAILED', message: (err as Error).message } })
}

export async function handleSubscriptionsApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: SubscriptionsApiDeps,
  pathname: string,
  method: string,
  json: Json,
  readJson: ReadJson,
): Promise<boolean> {
  if (!pathname.startsWith('/api/subscriptions')) return false

  const signIn = SIGN_IN.exec(pathname)
  if (signIn) {
    const [, attemptId, step] = signIn
    const refuse = (err: unknown) => json(res, 400, { error: { code: 'SIGN_IN_FAILED', message: (err as Error).message } })
    if (!attemptId && method === 'POST') {
      try { json(res, 200, await deps.setupToken.start()) } catch (err) { refuse(err) }
      return true
    }
    const gone = () => json(res, 404, SIGN_IN_GONE)
    if (attemptId && step === 'code' && method === 'POST') {
      const body = await readJson(req)
      if (!deps.setupToken.read(attemptId)) { gone(); return true }
      try { json(res, 200, await deps.setupToken.submitCode(attemptId, typeof body.code === 'string' ? body.code : '')) } catch (err) { refuse(err) }
      return true
    }
    if (attemptId && !step && (method === 'GET' || method === 'DELETE')) {
      const attempt = method === 'GET' ? deps.setupToken.read(attemptId) : await deps.setupToken.cancel(attemptId)
      if (attempt) json(res, 200, attempt)
      else gone()
      return true
    }
    json(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Not a sign-in route' } })
    return true
  }

  // Before the one subscription's routes: "usage" is no subscription's id.
  const usage = USAGE.exec(pathname)
  if (usage) {
    const refresh = usage[1] !== undefined
    if (!refresh && method === 'GET') json(res, 200, { usage: deps.planUsage.view() })
    else if (refresh && method === 'POST') {
      await deps.planUsage.refreshIdle()
      json(res, 200, { usage: deps.planUsage.view() })
    } else json(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Not a usage route' } })
    return true
  }

  if (pathname === '/api/subscriptions' && method === 'GET') {
    try { json(res, 200, { subscriptions: await deps.subscriptions.list() }) } catch (err) { failure(res, json, err) }
    return true
  }

  if (pathname === '/api/subscriptions' && method === 'POST') {
    const body = await readJson(req)
    try {
      if (body.kind === 'signin') {
        json(res, 201, { subscription: await deps.subscriptions.addBrowserSignIn(body.cli, body.name) })
      } else if (body.cli === 'claude' && body.attempt !== undefined) {
        json(res, 201, { subscription: await deps.subscriptions.addFromSignIn(deps.setupToken, body.attempt, body.name) })
      } else if (body.cli === 'claude' && body.service !== undefined) {
        json(res, 201, { subscription: await deps.subscriptions.addClaudeApi({ service: body.service, baseUrl: body.baseUrl, model: body.model, apiKey: body.apiKey, name: body.name }) })
      } else if (body.cli === 'claude') json(res, 201, { subscription: await deps.subscriptions.addClaudeToken(body.token, body.name) })
      else if (body.cli === 'qwen') json(res, 201, { subscription: await deps.subscriptions.addApi({ baseUrl: body.baseUrl, model: body.model, apiKey: body.apiKey, name: body.name }) })
      else if (body.cli === 'codex' && body.service !== undefined) {
        json(res, 201, { subscription: await deps.subscriptions.addCodexApi({ service: body.service, baseUrl: body.baseUrl, model: body.model, apiKey: body.apiKey, name: body.name }) })
      } else if (body.cli === 'codex') json(res, 400, { error: { code: 'INVALID_INPUT', message: 'Codex takes a browser sign-in (kind signin) or an API.' } })
      else json(res, 400, { error: { code: 'INVALID_INPUT', message: 'cli must be claude, codex or qwen.' } })
    } catch (err) {
      failure(res, json, err)
    }
    return true
  }

  const one = ONE.exec(pathname)
  if (one && method === 'PATCH') {
    const body = await readJson(req)
    try { json(res, 200, { subscription: await deps.subscriptions.rename(decodeURIComponent(one[1]), body.name) }) } catch (err) { failure(res, json, err) }
    return true
  }
  if (one && method === 'DELETE') {
    try {
      await deps.subscriptions.remove(decodeURIComponent(one[1]))
      res.writeHead(204)
      res.end()
    } catch (err) {
      failure(res, json, err)
    }
    return true
  }

  json(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Not a subscriptions route' } })
  return true
}
