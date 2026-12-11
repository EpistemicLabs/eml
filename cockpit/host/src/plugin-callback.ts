import type * as http from 'node:http'
import { CALLER_HEADER, type VerifiedCaller } from '@engramprotocol/mcp-server'
import { hostRoutesOf, PLUGIN_KEY_HEADER, type HostRoutes } from './domain/plugin-grants.js'

/**
 * Who calls a host route back from a plugin's own process (chats-api.ts, session-files-api.ts): its plugin key
 * (X-EML-Plugin-Key, a plugin the host grants that route: domain/plugin-grants.ts) and the caller assertion of the tool
 * call it serves (X-EML-Caller, made for that plugin, not run out). Each assertion is taken once: the same one again is
 * refused (SeenAssertions). The route then acts for the session the assertion names, never one a request names.
 */

/**
 * The ids (jti) of the assertions already taken, each kept until its assertion runs out: a plugin hands on the
 * assertion of the one request it serves, so an assertion seen twice is a replay.
 */
export class SeenAssertions {
  private readonly taken = new Map<string, number>()

  get size(): number {
    return this.taken.size
  }

  /** True the first time an assertion comes, false after; ones run out are forgotten first. */
  take(jti: string, expiresAt: number, now: number = Date.now()): boolean {
    for (const [id, until] of this.taken) if (until <= now) this.taken.delete(id)
    if (this.taken.has(jti)) return false
    this.taken.set(jti, expiresAt)
    return true
  }
}

export interface PluginCallbackDeps {
  /** The plugin a key belongs to (infrastructure/plugins/plugin-keys.ts), or null. */
  pluginOf(key: string | undefined): string | null
  /** Who an assertion for this plugin names, when it is valid (@engramprotocol/mcp-server verifyCaller). */
  callerOf(assertion: string | undefined, pluginId: string): VerifiedCaller | null
  /** The assertions already taken: one for every route that takes them. */
  seen: Pick<SeenAssertions, 'take'>
}

export type PluginCallback =
  | { ok: true; caller: VerifiedCaller }
  | { ok: false; status: 403; code: 'FORBIDDEN' | 'REPLAYED'; message: string }

/** A header's value, the first one when it came more than once. */
export const single = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)

/** The caller of a call back to `route`, or why it is refused. */
export function checkPluginCallback(req: http.IncomingMessage, deps: PluginCallbackDeps, route: HostRoutes): PluginCallback {
  const pluginId = deps.pluginOf(single(req.headers[PLUGIN_KEY_HEADER]))
  const caller = pluginId && hostRoutesOf(pluginId) === route ? deps.callerOf(single(req.headers[CALLER_HEADER]), pluginId) : null
  if (!caller) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'The plugin key or the caller assertion is missing, wrong or run out' }
  if (!deps.seen.take(caller.jti, caller.expiresAt)) return { ok: false, status: 403, code: 'REPLAYED', message: 'This caller assertion was used already: each one serves one call' }
  return { ok: true, caller }
}
