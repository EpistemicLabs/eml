import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { EmlApi } from '../http-client'
import { callTool, goalBanner, writeBanner } from './_helpers'
import { CHECKPOINTS, MODES, PRIORITIES, PROVIDERS, STAGES, subjects, tags } from './_shared'

/**
 * v0.19: everything that happens to an existing task (POST /task/:id/track).
 * Replaces eml_task_entry and closing through eml_update. Core enforces the
 * rules (text where required, outcome on close, keep for bound items).
 */
export function registerTrackTaskTool(server: McpServer, http: EmlApi): void {
  server.registerTool('eml_track_task', {
    title: 'Track Task',
    description:
      'Everything that happens to an existing task: progress, stage, start, close, reopen, edits. Each call writes ' +
      'to the task\'s journal (shown on eml_get): your text becomes a note entry, and the server adds a short ' +
      'change entry for every field you change. Entries are append-only, so parallel sessions can write safely.\n\n' +
      'A note names its kind and how you know what it says (how): observed = you saw it yourself (ran it, read it), ' +
      'inferred = you concluded it, told = the user or someone else said it, decided = a decision taken. A note ' +
      'without them is refused.\n\n' +
      'text is required for progress, a stage change, closing, reopening and a rewrite of content — write what ' +
      'happened and why; no date (entries are timestamped). For attribute edits only (priority, assignee, tags …) ' +
      'text is optional.\n\n' +
      'Closing: status=resolved (done) or invalidated (dropped) + outcome (one line, shown in task lists) + text ' +
      '(the story: what happened, what stays open). A parent can\'t be closed while sub-tasks are open: ' +
      'close each or move it to another parent first. Decisions and notes bound to the task close with it; before closing, ' +
      'check them: any that a later task outside this one has to follow → keep (they become standing), and say why in text; ' +
      'keep=[] closes them all.\n\n' +
      'Reopening a closed task (status planned or active) needs text; the stage can change again. A closed task is ' +
      'not closed again — to change how it ended, reopen it and close it again.\n\n' +
      'Replaced by a new task? Create the new one with eml_create_task(supersedes=[id]); an existing open task ' +
      'takes over with supersedes here (task → task; bound decisions and notes move along).\n\n' +
      'Waiting on someone (a question, a review, someone outside) is not a field you set: say it when you end the ' +
      'turn (end_turn ask), and the cockpit records the wait.',
    inputSchema: z.object({
      task_id: z.string().describe('The task\'s id: the full id, or its first 8 characters or more.'),
      text: z.string().optional().describe('Journal note, 1-3 sentences: what happened and what\'s next; required for progress, stage change, closing, reopening, content rewrite.'),
      kind: z.enum(['progress', 'decision', 'blocker', 'handoff', 'correction']).optional().describe('Required with text: what the note is — progress · decision · blocker · handoff · correction.'),
      how: z.enum(['observed', 'inferred', 'told', 'decided']).optional().describe('Required with text: how you know what it says — observed (you saw it) · inferred (you concluded it) · told (the user or someone else said it) · decided (a decision taken).'),
      status: z.enum(['planned', 'active', 'resolved', 'invalidated']).optional().describe('planned · active · resolved · invalidated.'),
      outcome: z.string().optional().describe('One line, required when closing.'),
      keep: z.array(z.string()).optional().describe('Required when closing a task with bound decisions or notes: the ids that outlive the task (they become standing and stay active), or [] to close them all.'),
      stage: z.enum(STAGES).nullable().optional().describe('ideation · planning · ready · implementation; frozen while the task is closed, free again after a reopen.'),
      content: z.string().optional().describe('Rewritten definition (wholesale); needs text.'),
      title: z.string().optional().describe('Rename the kebab anchor — rarely, it breaks links; the name people read is display_title.'),
      display_title: z.string().max(80).nullable().optional().describe('Set the name a person reads in a list (verb + object + scope, about 60 characters, customer or product named). Change it when the task\'s scope changes and say why in text; the journal keeps the old name. null clears.'),
      context: z.string().nullable().optional().describe('Set the context; null clears.'),
      priority: z.enum(PRIORITIES).nullable().optional().describe('urgent · high · normal · low; null clears.'),
      assignee_ids: z.array(z.string()).nullable().optional().describe('Replaces the owners: at least one person. An agent cannot clear them or name only agents.'),
      due_date: z.string().nullable().optional().describe('ISO date; null clears.'),
      parent_id: z.string().nullable().optional().describe('Move under another parent task; null makes it top-level.'),
      checkpoint: z.enum(CHECKPOINTS).nullable().optional().describe('Task system: the task\'s Approval, where an autonomous agent stops for its owner — before (plan first, ask before acting) · after (act, then ask for review) · none (run on its own); null clears (not while autonomous). Loosening (after → none, before → after/none) is the task owner\'s call: only on their explicit word.'),
      depends_on: z.array(z.string()).nullable().optional().describe('Task system: replaces the ids of the tasks that must be done first; [] or null clears.'),
      agent: z.string().optional().describe('Task system: the agent that works on the task, one of its owner\'s agents (agent handle); the owner in assignee_ids stays. A task always has one: name another instead of clearing it.'),
      mode: z.enum(MODES).optional().describe('Task system: autonomous = the task\'s agent works on it on its own: setting it starts the task now (unless it runs on its schedule), needs a goal, and keeps the checkpoint (after when it has none). with_you = the agent works with its owner in the chat; agent and checkpoint stay. Only the owner, or their agent, sets autonomous.'),
      provider: z.enum(PROVIDERS).nullable().optional().describe('Task system: the agent CLI the runner starts this task\'s sessions with (claude · codex · qwen). null clears it to the cockpit\'s default; set it only when the user asks for one.'),
      start: z.boolean().optional().describe('Task system: true = the runner starts the task\'s agent again now, on an autonomous task without a schedule, also when it ran on it before. A with_you task starts with mode autonomous instead. This is how you hand out work on an existing task; you never start a session yourself. Put what is new and what needs doing into text: the agent starts from the task and its journal.'),
      goal: z.string().nullable().optional().describe('Task system: what has to be true for the task to be done, one checkable sentence; set it when you first work on a task that has none. null clears.'),
      scope: z.string().optional().describe('Move the task to another mission (mission.<id>), or to the space (global) when it serves no mission; sub-tasks and bound items keep theirs.'),
      supersedes: z.array(z.string()).optional().describe('Ids of tasks this one replaces. An open one is closed as superseded, and the decisions and notes bound to it (binding task) move to this task. A closed one keeps its status and is only linked.'),
      tags: tags(),
      subjects: subjects(),
    }).strict(),
  }, async ({ task_id, ...rest }) => callTool(
    async () => {
      const args: Record<string, unknown> = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined))
      return http.post(`/task/${encodeURIComponent(task_id)}/track`, args)
    },
    {
      // A goal or checkpoint set now is checked against the task as it stands after the call.
      prefix: (result) => {
        const props = (result as { properties?: { goal?: string; checkpoint?: string } } | null)?.properties
        const lint = rest.goal !== undefined || rest.checkpoint !== undefined ? goalBanner({ goal: props?.goal, checkpoint: props?.checkpoint }) : null
        return [lint, writeBanner(result)].filter(Boolean).join('\n\n') || null
      },
    },
  ))
}
