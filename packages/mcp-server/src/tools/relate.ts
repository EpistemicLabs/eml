import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { EmlApi } from '../http-client'
import { callTool } from './_helpers'

// v0.19: supersedes and part_of are not drawn by hand — they come from
// supersedes on a write (also after the fact via eml_update) and parent_id.
// conflict-detection (phase 1): distinct_from records a dismissed conflict
// candidate; the server writes it as a marked related_to edge.
const RELATION_VERBS = [
  'supports', 'contradicts', 'derived_from', 'refines', 'related_to', 'blocks', 'distinct_from',
] as const

/**
 * v0.14 Cluster C: the agent-facing path to the semantic graph. Draws a directed
 * edge source → target with one of the eight verbs (v0.15: + part_of; v0.16: − evaluates). Idempotent (re-relating the
 * same triple is a no-op). Complements the two automatic edge paths — auto-
 * supersede + `[[wikilinks]]` (which materialize `related_to` on write) — with
 * explicit, typed threading the write path can't infer.
 */
export function registerRelateTool(server: McpServer, http: EmlApi): void {
  server.registerTool(
    'eml_relate',
    {
      title: 'Relate Engrams',
      description:
        'Draws a directed semantic edge between two engrams: source → target with a verb. ' +
        'Idempotent — re-relating the same (source, target, verb) is a no-op. Both engrams ' +
        'must already exist. Use for explicit threading the write path cannot infer; a plain ' +
        '"see also" is better written as a [[title-or-id]] wikilink in content (auto-' +
        'materializes a related_to edge). A replacement is supersedes on the new engram (on create, ' +
        'or eml_update(new_id, supersedes=[old_id]) when both exist — eml_track_task for a task); a sub-task is parent_id on ' +
        'eml_create_task / eml_track_task. Verbs: supports / contradicts / derived_from / refines / ' +
        'related_to / blocks / distinct_from. distinct_from records a conflict check: the two were compared and ' +
        'are not a duplicate or contradiction — give the reason as explanation; the pair is not flagged again. One end may be in your agent brain and the other in this space (a learning refining ' +
        'the task it came from): the relation is kept in your agent brain as a reference to the space. Both ends in ' +
        'two different spaces is not possible.',
      inputSchema: z.object({
        source_id: z.string().describe('The engram the edge points FROM (its id, or the first 8 characters or more).'),
        target_id: z.string().describe('The engram the edge points TO (its id, or the first 8 characters or more). Must differ from source_id.'),
        relation: z.enum(RELATION_VERBS).describe(
          'Directed verb source→target: supports · contradicts · derived_from · refines · ' +
          'related_to (generic) · blocks · distinct_from (a dismissed conflict candidate).',
        ),
        explanation: z.string().optional().describe('1-line why — recommended for anything but related_to, required for distinct_from.'),
        strength: z.number().min(0).max(1).optional().describe('Edge weight 0–1 (default 1.0).'),
      }).strict(),
    },
    async (args) => callTool(() => http.post('/relate', { ...args, detection_method: 'agent_declared' })),
  )
}
