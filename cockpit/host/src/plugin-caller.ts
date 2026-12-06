import type * as http from 'node:http'
import { linkTarget } from './application/answer-session.js'
import { header, mcpStatus, sessionCaller } from './brain-mcp.js'
import type { BrainSpace, BrainSpaces } from './brain-space.js'
import type { RelayCaller } from './infrastructure/plugins/mcp-relay.js'
import { MCP_SESSION_HEADER, MCP_TOKEN_HEADER } from './infrastructure/providers/shared.js'
import type { SessionLedger } from './session-ledger.js'

export interface PluginCallerDeps {
  spaces: Pick<BrainSpaces, 'byMcpToken' | 'get'> & { main: BrainSpace }
  ledger: Pick<SessionLedger, 'get'>
}

/**
 * Who calls a plugin that needs its caller through the relay (infrastructure/plugins/mcp-relay.ts): what the brain
 * endpoint asks (brain-mcp.ts sessionCaller): this machine only, the space's MCP token, a session the ledger knows
 * in that space; and the session's task, where its space is local. A local caller's refusal answers 409 (mcpStatus).
 */
export function pluginCaller(deps: PluginCallerDeps): RelayCaller {
  return (req: http.IncomingMessage) => {
    const who = sessionCaller(deps, req, header(req, MCP_TOKEN_HEADER), header(req, MCP_SESSION_HEADER) ?? '', 'The plugin relay')
    if ('refused' in who) return { refused: who.refused, status: mcpStatus(req, who) }
    const sessionId = who.sessionId ?? ''
    return { sessionId, space: who.space.id, taskId: linkTarget(deps.ledger.get(sessionId), deps.spaces)?.taskId ?? null }
  }
}
