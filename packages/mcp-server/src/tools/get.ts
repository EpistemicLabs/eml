import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { EmlApi } from '../http-client'
import { callTool } from './_helpers'

export function registerGetTool(server: McpServer, http: EmlApi): void {
  server.registerTool(
    'eml_get',
    {
      title: 'Get Engram',
      description:
        'Fetches one engram by ID with full content + properties — the drill-down after an ID ' +
        'surfaces in eml_recall / eml_list / eml_show. Not a search: if you don\'t have the ID, ' +
        'use eml_recall. `ingested_by` is who is accountable for the engram (the token\'s caller; in a shared ' +
        'brain the member), `agent` the agent that wrote it for them (null when they wrote it themself). `session_id` and `model` say which ' +
        'session and model wrote it. Its entries come with it, oldest ' +
        'first: a task\'s journal and the decisions ' +
        'and notes bound to it, a learning\'s evidence and ripeness, review confirmations. A relation whose other end ' +
        'lives in another brain names that brain (source_brain / target_brain); with with_relations, a space engram ' +
        'also lists under agent_links what your agent brain links to it — your learnings and rules about this work. ' +
        'Each journal entry names its writer: brain (a change it recorded itself) and cockpit (the cockpit\'s own lines) ' +
        'are records; agent is an agent\'s claim, and its how says how that agent knew (observed, inferred, told, decided).',
      inputSchema: z.object({
        id: z.string().describe('Engram UUID, from a recall / list / show result.'),
        with_relations: z.boolean().optional().describe(
          'Default false — pass true to include the engram\'s relations (graph edges).',
        ),
        notes_only: z.boolean().optional().describe(
          'true = leave out the server\'s change entries of a task journal (only what was written).',
        ),
      }).strict(),
    },
    async (args) => callTool(async () => {
      const params: Record<string, string | number | undefined> = {}
      if (args.with_relations !== undefined) params.with_relations = String(args.with_relations)
      const engram = await http.get(`/engram/${encodeURIComponent(args.id)}`, params) as { entries?: Array<Record<string, unknown>> }
      if (args.notes_only && Array.isArray(engram.entries)) engram.entries = engram.entries.filter(e => e.kind !== 'change')
      if (Array.isArray(engram.entries)) engram.entries = engram.entries.map(compactEntry)
      return engram
    }),
  )
}

/** v0.29: an entry as the agent reads it — its words carry a change, so the change's data stays out; empty fields stay out. */
export function compactEntry(e: Record<string, unknown>): Record<string, unknown> {
  const drop = e.kind === 'change' ? new Set(['field', 'from', 'to', 'cause']) : new Set<string>()
  return Object.fromEntries(Object.entries(e).filter(([k, v]) => v !== null && v !== undefined && !drop.has(k)))
}
