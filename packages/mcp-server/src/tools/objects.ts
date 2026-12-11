import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { EmlApi } from '../http-client'
import { callTool } from './_helpers'

/**
 * v0.19: the objects that organize engrams — mission · workspace · entity · tag ·
 * subject — through three generic tools (REST /object/<object>). Replace
 * eml_projects / _project_create / _project_update, eml_entities / _entity_*,
 * eml_tags / _tag_create, eml_subjects / _subject_*. v0.20: users and agents are
 * objects too (decision write-command-set). v0.28: the mission replaces the
 * project and the workspace is new (decision missions-replace-projects-with-workspaces);
 * object=project still works and lands on the mission (core aliases.ts).
 */

const OBJECTS = ['mission', 'workspace', 'entity', 'tag', 'subject', 'user', 'agent', 'project'] as const
const OBJECT_LIST = 'mission · workspace · entity · tag · subject · user · agent (project: the old name of mission).'

const FIELDS =
  'Fields per object (anything else errors with the list):\n' +
  '- mission (the container for work and knowledge — a product, a customer engagement, a campaign): name, id ' +
  '(optional, else the slug of name; used as mission.<id>), goal (required: what is true when it is reached, one ' +
  'line ≤ 100 characters; for a mission that grows, its next milestone), kpi (required: {label, unit, start, value, ' +
  'target} numbers, and/or due — a target date alone is a KPI; never invent a number the user has not named), mode ' +
  '(required: ends — done when its goal is reached · grows — ongoing, moves on milestone by milestone), intent (why ' +
  'it matters, 1-2 sentences), milestones ([{title, goal, state open · reached · dropped, due}]), owner (a member\'s ' +
  'handle), agent (the owner\'s agent that drives it), autonomy (before · after · none: the approval for tasks its ' +
  'agent creates), parent_mission (it pays into that mission\'s goal), follows (the mission it follows up), ' +
  'status active · paused (done for a mission that ends, archived: eml_update_object, both set its end date), ' +
  'started_at, status_tracks, metadata (flat text map). Ask the user for goal and KPI before creating one.\n' +
  '- workspace (a repo or folder missions work in, as every device knows it): name, id, kind (required) repo · ' +
  'folder, repo_url (https, ssh or git@host:path, without credentials), description, missions (the mission ids it ' +
  'serves — replaces the list), status active · archived. A local path never goes into the brain; the cockpit keeps ' +
  'it per device.\n' +
  '- entity (an external person, org or asset): name, id, kind (required) person · org · asset, status active · archived, ' +
  'description (what it is, why it matters), status_tracks, metadata\n' +
  '- tag: name (stored as its slug, "CI / CD" → "ci-cd"; an existing slug is a no-op), description (one line), ' +
  'status active · archived. Only for a genuinely new category — one tag per category, no deploy / deployment ' +
  'splits.\n' +
  '- subject: name (slugged like a tag), description (what the strand is and when it is done), status active · closed\n' +
  '- user (a person the brain works for): name, id (optional, else the slug of name; used as user.<id>), email, ' +
  'description, metadata\n' +
  '- agent (an AI agent working with the brain): name, id (used as agent.<id>), parent_id (the agent it works ' +
  'under), domains (list), description, metadata'

const kpi = z.object({
  label: z.string().optional(), unit: z.string().optional(),
  start: z.number().optional(), value: z.number().optional(), target: z.number().optional(),
  due: z.string().optional(),
}).strict()
const milestone = z.object({
  title: z.string(), goal: z.string().optional(),
  state: z.enum(['open', 'reached', 'dropped']), due: z.string().optional(),
}).strict()

const fieldShape = {
  name: z.string().optional(),
  id: z.string().optional(),
  kind: z.enum(['person', 'org', 'asset', 'repo', 'folder']).optional(),
  status: z.enum(['active', 'paused', 'done', 'archived', 'closed']).optional(),
  goal: z.string().nullable().optional(),
  kpi: kpi.nullable().optional(),
  mode: z.enum(['ends', 'grows']).optional(),
  intent: z.string().nullable().optional(),
  milestones: z.array(milestone).nullable().optional(),
  agent: z.string().nullable().optional(),
  autonomy: z.enum(['before', 'after', 'none']).nullable().optional(),
  follows: z.string().nullable().optional(),
  repo_url: z.string().nullable().optional(),
  missions: z.array(z.string()).nullable().optional(),
  description: z.string().nullable().optional(),
  owner: z.string().nullable().optional(),
  parent_mission: z.string().nullable().optional(),
  started_at: z.string().nullable().optional(),
  status_tracks: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  parent_id: z.string().nullable().optional(),
  domains: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.string()).nullable().optional(),
}

export function registerReadObjectTool(server: McpServer, http: EmlApi): void {
  server.registerTool('eml_read_object', {
    title: 'Read Objects',
    description:
      'Without id: the objects of that kind with usage counts — check a mission or entity exists before writing ' +
      'in its scope; reuse existing tags and subjects before creating. A tag is what engrams are ABOUT, a recurring ' +
      'category that never ends ("architecture", "deploy"); a subject is a strand they BELONG TO that can be done ' +
      '("v0.14-planning"). user and agent: who works in this space — in a shared space its members and the agents ' +
      'that have written in it, in a private one you and your agents. These handles are what assignee_ids takes. ' +
      'Done, archived and closed objects only with a status filter. With id: one object with all fields. A scope\'s ' +
      'dashboard stays eml_show.',
    inputSchema: z.object({
      object: z.enum(OBJECTS).describe(OBJECT_LIST),
      id: z.string().optional().describe('One object by id.'),
      status: z.enum(['active', 'paused', 'done', 'archived', 'closed']).optional().describe('List only this status (done / archived / closed are hidden otherwise).'),
      kind: z.enum(['person', 'org', 'asset']).optional().describe('Entities only: person · org · asset.'),
    }).strict(),
  }, async (args) => callTool(() => http.get(`/object/${args.object}`, { id: args.id, status: args.status, kind: args.kind })))
}

export function registerCreateObjectTool(server: McpServer, http: EmlApi): void {
  server.registerTool('eml_create_object', {
    title: 'Create Object',
    description:
      'Creates a mission, workspace, entity, tag, subject, user or agent. A mission, entity, user or agent is a scope ' +
      'engrams live in (mission.<id>, entity.<id>, user.<id>, agent.<id>); a workspace is a repo or folder missions ' +
      'work in; a tag is what engrams are ABOUT, a subject the ' +
      'strand they BELONG TO. Check eml_read_object first and reuse what exists.\n\n' + FIELDS,
    inputSchema: z.object({ object: z.enum(OBJECTS).describe(OBJECT_LIST), ...fieldShape }).strict(),
  }, async ({ object, ...fields }) => callTool(
    () => http.post(`/object/${object}`, Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined))),
  ))
}

export function registerUpdateObjectTool(server: McpServer, http: EmlApi): void {
  server.registerTool('eml_update_object', {
    title: 'Update Object',
    description:
      'Updates a mission, workspace, entity, tag, subject, user or agent; only the fields of that kind, null clears an ' +
      'optional one (a mission\'s goal and KPI change, they are not cleared). Archiving a mission or marking it done ' +
      'sets its end date; an archived tag stays on the engrams that carry it but is not ' +
      'assigned anew. The response shows the diff. It changes the registration, not knowledge about it — facts go ' +
      'into engrams in its scope. Close a subject (status=closed) when the strand is over; its engrams keep it. An ' +
      'id never changes; name is the display label.\n\n' +
      'note writes a line into a mission\'s or workspace\'s journal (shown on eml_read_object with its id): a session ' +
      'that works on no task leaves its handoff there (kind handoff). Like a task\'s note it names its kind and how you ' +
      'know what it says.\n\n' + FIELDS,
    inputSchema: z.object({
      object: z.enum(OBJECTS).describe(OBJECT_LIST),
      ...fieldShape,
      id: z.string().describe('The object\'s id.'),
      note: z.object({
        text: z.string().describe('What happened and what is next.'),
        kind: z.enum(['progress', 'decision', 'blocker', 'handoff', 'correction']).describe('progress · decision · blocker · handoff · correction.'),
        how: z.enum(['observed', 'inferred', 'told', 'decided']).describe('observed (you saw it) · inferred (you concluded it) · told (the user or someone else said it) · decided (a decision taken).'),
      }).strict().optional().describe('Mission and workspace: a line in its journal.'),
    }).strict(),
  }, async ({ object, id, note, ...fields }) => callTool(async () => {
    const patch = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined))
    if (note && object !== 'mission' && object !== 'workspace') throw new Error('note is for a mission or a workspace: a task\'s note goes through eml_track_task.')
    const updated = Object.keys(patch).length > 0 || !note ? await http.put(`/object/${object}/${encodeURIComponent(id)}`, patch) : null
    const entry = note ? await http.post(`/object/${object}/${encodeURIComponent(id)}/journal`, note) : null
    return entry ? { ...(updated as object ?? {}), journal_entry: entry } : updated
  }))
}
