import { describe, expect, it } from 'vitest'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { deriveTurn, endTurnAnswer, type EndTurn } from '../src/domain/turn-end.js'
import { ClaudeEventMapper, endTurnReply, historyEvents, scheduleToolDescription, startingMode, toolTitle, workflowLaunch } from '../src/infrastructure/providers/claude/sdk-runtime.js'

const sdk = (message: unknown) => message as SDKMessage
const stream = (event: unknown) => sdk({ type: 'stream_event', parent_tool_use_id: null, event })
const assistant = (id: string, content: unknown[], extra: object = {}) => sdk({ type: 'assistant', uuid: 'u', parent_tool_use_id: null, message: { id, content }, ...extra })
const success = sdk({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 1, output_tokens: 2 } })

describe('ClaudeEventMapper', () => {
  it('a complete block takes over the id its deltas ran under, per block of one message', () => {
    const mapper = new ClaudeEventMapper()
    mapper.map(stream({ type: 'message_start', message: { id: 'm1' } }))
    mapper.map(stream({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }))
    mapper.map(stream({ type: 'content_block_start', index: 1, content_block: { type: 'text' } }))
    expect(mapper.map(stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'b' } })))
      .toEqual([{ kind: 'text_delta', blockId: 'm1:1', delta: 'b' }])
    const first = mapper.map(assistant('m1', [{ type: 'text', text: 'A' }])).filter((e) => e.kind === 'text')
    const second = mapper.map(assistant('m1', [{ type: 'text', text: 'B' }])).filter((e) => e.kind === 'text')
    expect(first).toEqual([{ kind: 'text', blockId: 'm1:0', text: 'A' }])
    expect(second).toEqual([{ kind: 'text', blockId: 'm1:1', text: 'B' }])
  })

  it('keeps a text written before a tool call when the turn goes on with more text', () => {
    const mapper = new ClaudeEventMapper()
    const call = { type: 'tool_use', id: 's1', name: 'mcp__cockpit__end_turn', input: { result: 'Asked', questions: ['Go?'] } }
    mapper.map(stream({ type: 'message_start', message: { id: 'm1' } }))
    mapper.map(stream({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }))
    mapper.map(stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Long' } }))
    const before = mapper.map(assistant('m1', [{ type: 'text', text: 'Long answer' }]))
    mapper.map(assistant('m1', [call]))
    mapper.map(sdk({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 's1', content: 'ok' }] } }))
    mapper.map(stream({ type: 'message_start', message: { id: 'm2' } }))
    mapper.map(stream({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }))
    const after = mapper.map(assistant('m2', [{ type: 'text', text: 'Go?' }]))
    const texts = [...before, ...after].filter((e) => e.kind === 'text')
    expect(texts).toEqual([{ kind: 'text', blockId: 'm1:0', text: 'Long answer' }, { kind: 'text', blockId: 'm2:0', text: 'Go?' }])
  })

  it('pairs tool calls and results by id, and an async launch is not a finish', () => {
    const mapper = new ClaudeEventMapper()
    expect(mapper.map(assistant('m', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls\n-l' } }])))
      .toContainEqual({ kind: 'tool_call', toolId: 't1', name: 'Bash', toolKind: 'execute', title: 'Run ls', input: { command: 'ls\n-l' } })
    const result = (extra: object, block: object = {}) => mapper.map(sdk({
      type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'done', ...block }] }, ...extra,
    }))
    expect(result({})).toEqual([{ kind: 'tool_result', toolId: 't1', status: 'completed', output: 'done' }])
    expect(result({ tool_use_result: { status: 'async_launched' } })[0]).toMatchObject({ status: 'launched' })
    expect(result({}, { is_error: true })[0]).toMatchObject({ status: 'failed' })
  })

  it('leaves a subagent\'s own stream out', () => {
    const mapper = new ClaudeEventMapper()
    expect(mapper.map(assistant('m', [{ type: 'text', text: 'inner' }], { parent_tool_use_id: 't' }))).toEqual([])
  })

  it('shows a local command\'s answer but not the CLI\'s placeholder', () => {
    const mapper = new ClaudeEventMapper()
    const synthetic = (text: string) => assistant('m', [{ type: 'text', text }], { message: { id: 'm', model: '<synthetic>', content: [{ type: 'text', text }] } })
    expect(mapper.map(synthetic('## Context Usage'))).toContainEqual(expect.objectContaining({ kind: 'text', text: '## Context Usage' }))
    expect(mapper.map(synthetic('No response requested.'))).toEqual([])
  })

  it('reports the mode and model from init and from a status change', () => {
    const mapper = new ClaudeEventMapper()
    expect(mapper.map(sdk({ type: 'system', subtype: 'init', model: 'm1', permissionMode: 'auto' }))).toEqual([{ kind: 'settings', model: 'm1', mode: 'auto' }])
    expect(mapper.map(sdk({ type: 'system', subtype: 'status', status: null, permissionMode: 'plan' }))).toEqual([{ kind: 'settings', mode: 'plan' }])
    expect(mapper.map(sdk({ type: 'system', subtype: 'status', status: 'compacting' }))).toEqual([])
  })

  it('follows a subagent from start to end, with its tool calls under the call that started it', () => {
    const mapper = new ClaudeEventMapper()
    const system = (subtype: string, extra: object) => mapper.map(sdk({ type: 'system', subtype, task_id: 'a1', ...extra }))
    const usage = { total_tokens: 100, tool_uses: 2, duration_ms: 3000 }
    expect(system('task_started', { tool_use_id: 't1', description: 'Look', subagent_type: 'Explore', task_type: 'local_agent', is_backgrounded: false })).toEqual([
      { kind: 'agent_task', taskId: 'a1', toolId: 't1', description: 'Look', agentType: 'Explore', status: 'running', background: false },
    ])
    expect(system('task_progress', { description: 'Reading', usage })).toEqual([
      { kind: 'agent_task', taskId: 'a1', activity: 'Reading', tokens: 100, toolUses: 2, durationMs: 3000 },
    ])
    expect(mapper.map(assistant('m', [
      { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/x' } },
      { type: 'tool_use', id: 'h1', name: 'SubagentHandback', input: {} },
    ], { parent_tool_use_id: 't1' }))).toEqual([
      { kind: 'agent_tool', parentToolId: 't1', toolId: 'r1', toolKind: 'read', title: 'Read /x', status: 'running' },
    ])
    expect(mapper.map(sdk({ type: 'user', parent_tool_use_id: 't1', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: 'x' }] } }))).toEqual([
      { kind: 'agent_tool', parentToolId: 't1', toolId: 'r1', status: 'completed' },
    ])
    expect(system('task_updated', { patch: { status: 'killed' } })).toEqual([{ kind: 'agent_task', taskId: 'a1', status: 'stopped' }])
    expect(system('task_notification', { status: 'completed', usage })).toEqual([
      { kind: 'agent_task', taskId: 'a1', status: 'completed', tokens: 100, toolUses: 2, durationMs: 3000 },
    ])
  })

  it('leaves other tasks out, and takes a subagent\'s report as its result', () => {
    const mapper = new ClaudeEventMapper()
    expect(mapper.map(sdk({ type: 'system', subtype: 'task_started', task_id: 'b', task_type: 'local_bash', description: 'x' }))).toEqual([])
    expect(mapper.map(sdk({ type: 'system', subtype: 'task_updated', task_id: 'b', patch: { status: 'completed' } }))).toEqual([])
    expect(mapper.map(sdk({
      type: 'user', parent_tool_use_id: null, tool_use_result: { handbackReport: { text: 'the report' } },
      message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'delivered' }] },
    }))).toEqual([{ kind: 'tool_result', toolId: 't', status: 'completed', output: 'the report' }])
  })

  it('reports a cleared conversation', () => {
    const mapper = new ClaudeEventMapper()
    const init = (session_id: string) => mapper.map(sdk({ type: 'system', subtype: 'init', session_id, model: 'm', permissionMode: 'default' })).map((e) => e.kind)
    expect(init('c1')).toEqual(['settings'])
    expect(init('c1')).toEqual(['settings'])
    expect(mapper.map(sdk({ type: 'conversation_reset', new_conversation_id: 'not-the-transcript' }))).toEqual([])
    expect(init('c2')).toEqual(['conversation_reset', 'settings'])
  })

  it('ends an interrupted turn as interrupted, whatever the result says', () => {
    const mapper = new ClaudeEventMapper()
    mapper.noteInterrupt()
    const events = mapper.map(sdk({ type: 'result', subtype: 'error_during_execution', is_error: true, usage: { input_tokens: 0, output_tokens: 0 } }))
    expect(events).toContainEqual({ kind: 'turn_end', reason: 'interrupted' })
    expect(events.some((e) => e.kind === 'error')).toBe(false)
  })

  it('reports a failed turn with its reason', () => {
    const mapper = new ClaudeEventMapper()
    const events = mapper.map(sdk({ type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['too many'], usage: { input_tokens: 0, output_tokens: 0 } }))
    expect(events).toContainEqual({ kind: 'error', message: 'too many' })
    expect(events).toContainEqual({ kind: 'turn_end', reason: 'error' })
  })

  it('goes idle at a result without session-state messages, and defers to them once they come', () => {
    const plain = new ClaudeEventMapper()
    expect(plain.map(success)).toContainEqual({ kind: 'activity', state: 'idle' })
    const stateful = new ClaudeEventMapper()
    expect(stateful.map(sdk({ type: 'system', subtype: 'session_state_changed', state: 'requires_action' })))
      .toEqual([{ kind: 'activity', state: 'waiting' }])
    expect(stateful.map(success).some((e) => e.kind === 'activity')).toBe(false)
  })

  it('reports the plan limits a rate_limit_event names, and nothing when it names none', () => {
    const mapper = new ClaudeEventMapper()
    const event = (info: unknown) => sdk({ type: 'rate_limit_event', uuid: 'u', session_id: 's', rate_limit_info: info })
    expect(mapper.map(event({
      status: 'allowed', resetsAt: 1797058800, rateLimitType: 'five_hour',
      unifiedWindows: { five_hour: { utilization: 0.02, resetsAt: 1797058800, status: 'allowed' }, seven_day: { utilization: 0.5, resetsAt: 1797541200, status: 'allowed' } },
    }))).toEqual([{
      kind: 'plan_usage',
      windows: [
        { key: 'five_hour', minutes: 300, model: null, usedPercent: 2, resetsAt: 1797058800_000 },
        { key: 'seven_day', minutes: 10080, model: null, usedPercent: 50, resetsAt: 1797541200_000 },
      ],
    }])
    expect(mapper.map(event({ status: 'allowed' }))).toEqual([])
  })
})

describe('ClaudeEventMapper, shells', () => {
  const system = (mapper: ClaudeEventMapper, subtype: string, extra: object) => mapper.map(sdk({ type: 'system', subtype, task_id: 's1', ...extra }))
  const started = { task_type: 'local_bash', tool_use_id: 't1', description: 'npm run dev' }

  it('shows a background shell until it ends', () => {
    const mapper = new ClaudeEventMapper()
    expect(system(mapper, 'task_started', { ...started, is_backgrounded: true })).toEqual([
      { kind: 'shell_task', taskId: 's1', toolId: 't1', description: 'npm run dev', status: 'running' },
    ])
    expect(system(mapper, 'task_updated', { patch: { status: 'killed' } })).toEqual([{ kind: 'shell_task', taskId: 's1', status: 'stopped' }])
    expect(system(mapper, 'task_notification', { status: 'stopped' })).toEqual([])
  })

  it('leaves a foreground shell out, and shows it once it moves to the background', () => {
    const mapper = new ClaudeEventMapper()
    expect(system(mapper, 'task_started', { ...started, is_backgrounded: false })).toEqual([])
    expect(system(mapper, 'task_updated', { patch: { is_backgrounded: true } })).toEqual([
      { kind: 'shell_task', taskId: 's1', toolId: 't1', description: 'npm run dev', status: 'running' },
    ])
  })

  it('a foreground shell that ends stays out', () => {
    const mapper = new ClaudeEventMapper()
    system(mapper, 'task_started', { ...started, is_backgrounded: false })
    expect(system(mapper, 'task_notification', { status: 'completed' })).toEqual([])
  })
})

describe('ClaudeEventMapper, workflows', () => {
  const system = (mapper: ClaudeEventMapper, subtype: string, extra: object) => mapper.map(sdk({ type: 'system', subtype, task_id: 'w1', ...extra }))
  const started = { task_type: 'local_workflow', tool_use_id: 't1', description: 'Review the branch', workflow_name: 'review-changes' }

  it('shows a workflow run from its start to its end, said once', () => {
    const mapper = new ClaudeEventMapper()
    expect(system(mapper, 'task_started', started)).toEqual([
      { kind: 'workflow_task', taskId: 'w1', toolId: 't1', name: 'review-changes', status: 'running' },
    ])
    expect(system(mapper, 'task_updated', { patch: { status: 'running' } })).toEqual([])
    expect(system(mapper, 'task_updated', { patch: { status: 'completed' } })).toEqual([{ kind: 'workflow_task', taskId: 'w1', status: 'completed' }])
    expect(system(mapper, 'task_notification', { status: 'completed' })).toEqual([])
  })

  it('ends a run that was stopped or failed, by notification alone', () => {
    const stopped = new ClaudeEventMapper()
    system(stopped, 'task_started', started)
    expect(system(stopped, 'task_notification', { status: 'stopped' })).toEqual([{ kind: 'workflow_task', taskId: 'w1', status: 'stopped' }])
    const killed = new ClaudeEventMapper()
    system(killed, 'task_started', started)
    expect(system(killed, 'task_updated', { patch: { status: 'killed' } })).toEqual([{ kind: 'workflow_task', taskId: 'w1', status: 'stopped' }])
    const failed = new ClaudeEventMapper()
    system(failed, 'task_started', started)
    expect(system(failed, 'task_notification', { status: 'failed' })).toEqual([{ kind: 'workflow_task', taskId: 'w1', status: 'failed' }])
  })

  it('names a run without a workflow name by its description, and leaves housekeeping out', () => {
    const mapper = new ClaudeEventMapper()
    expect(system(mapper, 'task_started', { ...started, workflow_name: undefined })).toMatchObject([{ name: 'Review the branch' }])
    expect(mapper.map(sdk({ type: 'system', subtype: 'task_started', task_id: 'w2', ...started, ambient: true }))).toEqual([])
    expect(mapper.map(sdk({ type: 'system', subtype: 'task_started', task_id: 'w3', ...started, skip_transcript: true }))).toEqual([])
    expect(mapper.map(sdk({ type: 'system', subtype: 'task_notification', task_id: 'w2', status: 'completed' }))).toEqual([])
  })
})

describe('workflowLaunch', () => {
  const result = (toolUseResult: unknown, extra: object = {}) => sdk({
    type: 'user', parent_tool_use_id: null, session_id: 'c1', tool_use_result: toolUseResult,
    message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'launched' }] }, ...extra,
  })
  const launched = { status: 'async_launched', taskId: 'w1', taskType: 'local_workflow', workflowName: 'review-changes', runId: 'wf_1', transcriptDir: '/cfg/projects/p/c1/subagents/workflows/wf_1' }

  it('reads the run and its folder from a Workflow call\'s result', () => {
    expect(workflowLaunch(result(launched))).toEqual({ taskId: 'w1', runId: 'wf_1', dir: '/cfg/projects/p/c1/subagents/workflows/wf_1', sessionId: 'c1' })
    expect(workflowLaunch(result({ ...launched, transcriptDir: undefined }))).toEqual({ taskId: 'w1', runId: 'wf_1', dir: null, sessionId: 'c1' })
    // An older CLI names no task type.
    expect(workflowLaunch(result({ ...launched, taskType: undefined }))).toMatchObject({ taskId: 'w1', runId: 'wf_1' })
  })

  it('is nothing for any other result', () => {
    expect(workflowLaunch(result({ status: 'async_launched', taskId: 'a1' }))).toBeNull()
    expect(workflowLaunch(result({ ...launched, taskType: 'remote_agent' }))).toBeNull()
    expect(workflowLaunch(result(launched, { parent_tool_use_id: 'x' }))).toBeNull()
    expect(workflowLaunch(result(null))).toBeNull()
    expect(workflowLaunch(success)).toBeNull()
  })
})

describe('historyEvents', () => {
  it('turns a transcript into events and leaves out what the CLI wrote as the user', () => {
    const events = historyEvents([
      { type: 'user', uuid: 'u0', parent_tool_use_id: null, message: { content: '<system-reminder>x</system-reminder>' } },
      { type: 'user', uuid: 'u1', parent_tool_use_id: null, message: { content: 'hello' } },
      { type: 'assistant', uuid: 'a1', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/x' } }] } },
      { type: 'user', uuid: 'u2', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'data' }] } },
      { type: 'user', uuid: 'u3', parent_tool_use_id: null, message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } },
      { type: 'assistant', uuid: 'a3', parent_tool_use_id: null, message: { model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } },
      { type: 'assistant', uuid: 'a2', parent_tool_use_id: 'sub', message: { content: [{ type: 'text', text: 'inner' }] } },
    ])
    expect(events.map((e) => e.kind)).toEqual(['user_message', 'text', 'tool_call', 'tool_result', 'history_end'])
  })

  it('keeps every text of a turn around a tool call, each under its own id', () => {
    const events = historyEvents([
      { type: 'assistant', uuid: 'a1', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Long answer' }] } },
      { type: 'assistant', uuid: 'a2', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 's1', name: 'mcp__cockpit__end_turn', input: { result: 'Asked' } }] } },
      { type: 'user', uuid: 'u1', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 's1', content: 'ok' }] } },
      { type: 'assistant', uuid: 'a3', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Go?' }] } },
    ])
    const texts = events.flatMap((e) => (e.kind === 'text' ? [e] : []))
    expect(texts.map((e) => e.text)).toEqual(['Long answer', 'Go?'])
    expect(new Set(texts.map((e) => e.blockId)).size).toBe(2)
  })
})

describe('historyEvents with images', () => {
  it('counts a stored message\'s images, and keeps one that has no words', () => {
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } }
    const events = historyEvents([
      { type: 'user', uuid: 'u1', parent_tool_use_id: null, message: { content: [image, { type: 'text', text: 'see' }] } },
      { type: 'user', uuid: 'u2', parent_tool_use_id: null, message: { content: [image] } },
    ])
    expect(events.slice(0, 2)).toEqual([
      { kind: 'user_message', id: 'u1', text: 'see', queued: false, images: [{ url: null }] },
      { kind: 'user_message', id: 'u2', text: '', queued: false, images: [{ url: null }] },
    ])
  })
})

describe('startingMode', () => {
  it('a new session starts as the settings say, a session with a choice keeps it', () => {
    expect(startingMode(null, 'auto')).toBe('auto')
    expect(startingMode('default', 'auto')).toBe('default')
  })
})

describe('toolTitle', () => {
  it('is one line of verb and target', () => {
    expect(toolTitle('Read', { file_path: '/a/b' })).toBe('Read /a/b')
    expect(toolTitle('mcp__x__y', {})).toBe('mcp__x__y')
  })
})

describe('the end_turn tool\'s answer', () => {
  const ctx = { owner: 'lara', agent: 'atlas', members: ['lara', 'atlas'] }
  const worker = (extra: { missing?: Array<'next' | 'when'>; checkProblem?: string } = {}) => {
    const calls: EndTurn[] = []
    return { calls, endTurn: async (call: EndTurn) => { calls.push(call); return { derived: deriveTurn(call, ctx), missing: extra.missing ?? [], ...(extra.checkProblem ? { checkProblem: extra.checkProblem } : {}) } } }
  }

  it('hands a readable call on, trimmed, and says what was recorded', async () => {
    const w = worker()
    expect(await endTurnReply(w, { result: ' Draft ready ', questions: ['Send it today?'] })).toEqual({ text: 'Recorded: question for lara. Now write your reply as visible text.', refused: false })
    expect(w.calls).toEqual([{ result: 'Draft ready', questions: ['Send it today?'] }])
  })

  it('refuses a call it cannot read without handing it on', async () => {
    const w = worker()
    // Refused: the tool answers as an error, so the chat does not show the call as the turn's end.
    const answer = await endTurnReply(w, { result: 'x', check: { when: 'tomorrow', why: 'look' } })
    expect(answer.refused).toBe(true)
    expect(answer.text).toMatch(/^Not recorded: check\.when "tomorrow" is not a time\./)
    expect(w.calls).toEqual([])
  })

  it('says what the call lacks and that the check could not be set, and always ends with the reply to come', async () => {
    const call = { result: 'Half way' }
    expect(await endTurnReply(worker({ missing: ['next'] }), call)).toEqual({ text: endTurnAnswer(call, deriveTurn(call, ctx), { missing: ['next'] }), refused: false })
    const timed = { result: 'Half way', check: { when: '2028-01-01T10:00', why: 'look' } }
    const answer = await endTurnReply(worker({ checkProblem: 'at: at most a year ahead' }), timed)
    expect(answer).toEqual({ text: endTurnAnswer(timed, deriveTurn(timed, ctx), { checkProblem: 'at: at most a year ahead' }), refused: false })
    expect(answer.text).toMatch(/^Recorded: where the task stands, but nobody has a move\. The check at 2028-01-01T10:00 was NOT set: at most a year ahead\./)
    expect(answer.text.endsWith('Now write your reply as visible text.')).toBe(true)
  })

  it('names the zone check.when was read in and the instant the check was saved for', async () => {
    const timed = { result: 'Sent', check: { when: '2026-11-26T20:15', why: 'look' } }
    const saved = { endTurn: async (call: EndTurn) => ({ derived: deriveTurn(call, ctx), missing: [], checkTime: { at: Date.parse('2026-11-26T13:15:00Z'), zone: 'Asia/Bangkok' } }) }
    expect((await endTurnReply(saved, timed)).text).toBe('Recorded: you look again at 2026-11-26T20:15 (Asia/Bangkok, 2026-11-26T13:15Z). Now write your reply as visible text.')
  })

  it('refuses a call the host does not record, as one whose time has passed', async () => {
    const passed = { endTurn: async () => { throw new Error('check.when "2020-01-01T10:00" has passed (read in UTC); name a time that is still to come') } }
    expect(await endTurnReply(passed, { result: 'x', check: { when: '2020-01-01T10:00', why: 'look' } }))
      .toEqual({ text: 'Not recorded: check.when "2020-01-01T10:00" has passed (read in UTC); name a time that is still to come. Call end_turn again.', refused: true })
  })

  it('says so when the call could not be recorded', async () => {
    expect(await endTurnReply({ endTurn: async () => { throw new Error('the brain does not answer') } }, { result: 'x' })).toEqual({ text: 'Not recorded: the brain does not answer. Call end_turn again.', refused: true })
  })
})

describe('the schedule tool\'s description', () => {
  it('names the user\'s own time zone and its offset, the default its times read in', () => {
    expect(scheduleToolDescription('Asia/Bangkok (UTC+7)')).toContain('Times read in timezone (an IANA name), by default the user\'s own (Asia/Bangkok (UTC+7)); pass it when the user names another.')
    expect(scheduleToolDescription()).toContain('by default the user\'s own; pass it when the user names another.')
  })

  it('says what the tool does now: a schedule on a task, a repeating time or the one wake-up, and no other session to wake', () => {
    const text = scheduleToolDescription()
    expect(text.startsWith('Schedule work for later. A schedule belongs to a task: repeating times and at most one wake-up.')).toBe(true)
    expect(text).toContain('or at (the wake-up, e.g. "2026-11-13T10:00"; it replaces the one the task had)')
    expect(text).toContain('The task: task_id (one that exists), or target self (the task this session works on); without either a new task is made from name and prompt')
    expect(text).toContain('delete and finish end it and leave the task open')
    expect(text).toContain('The answer shows the next run times in words: check them against what the user asked.')
    expect(text).not.toMatch(/another session|by address|Jobs view|job-session/)
  })
})
