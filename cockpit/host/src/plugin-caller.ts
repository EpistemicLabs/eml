import type * as http from 'node:http'
import { linkTarget } from './application/answer-session.js'
import type { ChatCaller, ChatClaims } from './application/chat-tools.js'
import { header, mcpStatus, sessionCaller } from './brain-mcp.js'
import type { BrainSpace, BrainSpaces } from './brain-space.js'
import type { RelayCaller } from './infrastructure/plugins/mcp-relay.js'
import { MCP_SESSION_HEADER, MCP_TOKEN_HEADER } from './infrastructure/providers/shared.js'
import type { SessionLedger } from './session-ledger.js'

export interface PluginCallerDeps {
  spaces: Pick<BrainSpaces, 'byMcpToken' | 'get'> & { main: BrainSpace }
  ledger: Pick<SessionLedger, 'get'>
}

type LedgerDeps = { spaces: Pick<BrainSpaces, 'get'> & { main: BrainSpace }; ledger: Pick<SessionLedger, 'get'> }

/** The space the ledger puts a session in now, or null for a session gone or a space gone. */
function spaceOfSession(deps: LedgerDeps, sessionId: string): BrainSpace | null {
  const entry = deps.ledger.get(sessionId)
  return (entry ? (entry.spaceId ? deps.spaces.get(entry.spaceId) : deps.spaces.main) : null) ?? null
}

/**
 * Whether the ledger still puts a session in the space a verified assertion names: false for a session gone or moved,
 * or a space gone. A route a plugin calls back for its caller asks it before it acts (session-files-api.ts).
 */
export function sessionInSpace(deps: LedgerDeps): (sessionId: string, spaceId: string) => boolean {
  return (sessionId, spaceId) => spaceOfSession(deps, sessionId)?.id === spaceId
}

/**
 * Where a session's WhatsApp tools act (application/chat-tools.ts) for the caller a verified assertion names: the
 * claims' space and task, while the ledger still puts the session in that space; 'unknown' for a session gone or moved,
 * or a space gone; 'shared' in a shared space, where the cockpit takes no WhatsApp messages.
 */
export function chatCaller(deps: LedgerDeps): (claims: ChatClaims) => ChatCaller {
  return ({ sessionId, space: spaceId, taskId }) => {
    const space = spaceOfSession(deps, sessionId)
    if (!space || space.id !== spaceId) return 'unknown'
    if (space.shared !== false) return 'shared'
    return { space: space.id, taskId }
  }
}

/**
 * Who calls a plugin that needs its caller through the relay (infrastructure/plugins/mcp-relay.ts): what the brain
 * endpoint asks (brain-mcp.ts sessionCaller): this machine only, the space's MCP token, a session the ledger knows
 * in that space; and the session's task, where its space is local. A local caller's refusal answers 409 (mcpStatus).
 */
export function pluginCaller(deps: PluginCallerDeps): RelayCaller {
  return (req: http.IncomingMessage) => {
    const who = sessionCaller(deps, req, header(req, MCP_TOKEN_HEADER), header(req, MCP_SESSION_HEADER) ?? '', 'The plugin relay')
    if ('refused' in who) return { refused: who.refused, status: mcpStatus(req, who), code: who.code }
    const sessionId = who.sessionId ?? ''
    return { sessionId, space: who.space.id, taskId: linkTarget(deps.ledger.get(sessionId), deps.spaces)?.taskId ?? null }
  }
}
