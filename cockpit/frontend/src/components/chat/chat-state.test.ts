import { describe, expect, it } from 'vitest';

import { backgroundLabel, effortChoice, hasFeature, nextCycleMode, latestUserMessageId, wasAtBottom, workflowDetail, EMPTY_CHAT, currentModelOption, editDiff, foldEvents, foldSummary, groupItems, outputPreview, keysToReveal, latestToolId, matchCommands, reduceChat, searchItems, sentMessages, statusLine, stepHistory, takeBackTarget, withPaneCommands, type ChatEvent, type ChatState, type LoggedEvent } from './chat-state';

const fold = (events: ChatEvent[], from: ChatState = EMPTY_CHAT): ChatState =>
  events.reduce((state, event, index) => reduceChat(state, event, index + 1), from);

const tool = (toolId: string): ChatEvent => ({ kind: 'tool_call', toolId, name: 'Read', toolKind: 'read', title: `Run ${toolId}`, input: {} });
const named = (toolId: string, name: string, toolKind: 'read' | 'edit' | 'execute' | 'search' | 'other', input: Record<string, unknown>): ChatEvent => ({ kind: 'tool_call', toolId, name, toolKind, title: name, input });

describe('latestUserMessageId', () => {
  it('finds the newest message of the user, behind later items and with images only', () => {
    const items = [
      { type: 'user', id: 'a', text: 'first', queued: false, images: [] },
      { type: 'user', id: 'b', text: '', queued: false, images: [{ url: null }] },
      { type: 'notice', id: 'c', text: 'later' },
    ] as ChatState['items'];
    expect(latestUserMessageId(items)).toBe('b');
    expect(latestUserMessageId([])).toBeNull();
  });
});

describe('wasAtBottom', () => {
  it('a shorter view stays at the bottom if it was there, also a little above it', () => {
    expect(wasAtBottom({ scrollHeight: 1000, scrollTop: 400, clientHeight: 300 }, 600)).toBe(true);
    expect(wasAtBottom({ scrollHeight: 1000, scrollTop: 350, clientHeight: 300 }, 600)).toBe(true);
  });

  it('leaves a reader further up where they are, and a view that grew alone', () => {
    expect(wasAtBottom({ scrollHeight: 1000, scrollTop: 100, clientHeight: 300 }, 600)).toBe(false);
    expect(wasAtBottom({ scrollHeight: 1000, scrollTop: 400, clientHeight: 600 }, 300)).toBe(false);
  });
});

describe('what a row says', () => {
  const summary = (events: ChatEvent[]) => {
    const [group] = groupItems(fold(events).items);
    return group.kind === 'tools' ? foldSummary(group.tools) : '';
  };

  it('names what was looked at, merging neighbours of one kind', () => {
    expect(summary([
      named('a', 'Read', 'read', { file_path: '/x/auth.ts' }),
      named('b', 'Read', 'read', { file_path: '/x/session.ts' }),
      named('c', 'Grep', 'search', { pattern: 'token' }),
    ])).toBe('Read auth.ts, session.ts · Searched "token"');
  });

  it('says how many more there are, and counts a file read twice once', () => {
    const read = (id: string, file: string) => named(id, 'Read', 'read', { file_path: file });
    expect(summary([read('a', 'a.ts'), read('b', 'a.ts'), read('c', 'b.ts'), read('d', 'c.ts'), read('e', 'd.ts')])).toBe('Read a.ts, b.ts, c.ts +1 more');
  });

  it('commands, edits and failures stay rows of their own', () => {
    const items = fold([
      tool('a'), tool('b'),
      named('c', 'Bash', 'execute', { command: 'ls' }),
      tool('d'),
      named('e', 'Edit', 'edit', { file_path: 'x' }),
      tool('f'), { kind: 'tool_result', toolId: 'f', status: 'failed', output: 'no' },
    ]).items;
    expect(groupItems(items).map((group) => (group.kind === 'tools' ? group.tools.map((t) => t.id).join('') : ''))).toEqual(['ab', 'c', 'd', 'e', 'f']);
  });

  it('counts an edit by its changed lines, not the lines around them', () => {
    const diff = editDiff({ old_string: 'keep\nold\nend', new_string: 'keep\nnew\nnewer\nend' });
    expect(diff).toMatchObject({ added: 2, removed: 1 });
    expect(diff?.lines.map((line) => line.sign).join('')).toBe(' -++ ');
    expect(editDiff({ content: 'a\nb' })).toMatchObject({ added: 2, removed: 0 });
    expect(editDiff({ edits: [{ old_string: 'a', new_string: 'b' }, { old_string: '', new_string: 'c' }] })).toMatchObject({ added: 2, removed: 1 });
    expect(editDiff({ file_path: 'x' })).toBeNull();
  });

  it('previews short output whole, long output by its start and end', () => {
    expect(outputPreview('a\nb\n')).toEqual({ head: ['a', 'b'], hidden: 0, tail: [] });
    expect(outputPreview('1\n2\n3\n4\n5\n6\n7\n8')).toEqual({ head: ['1'], hidden: 5, tail: ['7', '8'] });
  });
});

describe('background shells', () => {
  const started: ChatEvent = { kind: 'shell_task', taskId: 's', toolId: 't', description: 'npm run dev', status: 'running' };

  it('a shell outlives its turn and ends when it says so', () => {
    const state = fold([started, { kind: 'turn_end', reason: 'success' }]);
    expect(state.shells[0]).toMatchObject({ description: 'npm run dev', status: 'running' });
    expect(fold([{ kind: 'shell_task', taskId: 's', status: 'stopped' }], state).shells[0]).toMatchObject({ description: 'npm run dev', status: 'stopped' });
  });

  it('goes with the process', () => {
    expect(fold([started, { kind: 'runtime_exit', expected: true }]).shells[0].status).toBe('stopped');
  });
});

describe('workflow runs', () => {
  const started: ChatEvent = { kind: 'workflow_task', taskId: 'w', toolId: 't', name: 'review-changes', status: 'running' };

  it('a run outlives its turn, an interruption too, and shows how far its agents are until it ends', () => {
    const state = fold([started, { kind: 'turn_end', reason: 'interrupted' }, { kind: 'workflow_task', taskId: 'w', running: 3, done: 4, phase: 'Review' }]);
    expect(state.workflows).toEqual([{ taskId: 'w', toolId: 't', name: 'review-changes', status: 'running', running: 3, done: 4, phase: 'Review' }]);
    expect(fold([{ kind: 'workflow_task', taskId: 'w', status: 'completed' }], state).workflows[0]).toMatchObject({ name: 'review-changes', status: 'completed', done: 4 });
  });

  it('goes with the process, and with the conversation', () => {
    expect(fold([started, { kind: 'runtime_exit', expected: true }]).workflows[0].status).toBe('stopped');
    expect(fold([started, { kind: 'conversation_reset', conversationId: 'c2' }]).workflows).toEqual([]);
  });

  it('says what runs in the background, workflow runs first, their agents counted with the subagents', () => {
    const subagent: ChatEvent = { kind: 'agent_task', taskId: 'a', toolId: 't2', description: 'Look', status: 'running', background: true };
    const shell: ChatEvent = { kind: 'shell_task', taskId: 's', toolId: 't3', description: 'npm run dev', status: 'running' };
    const progress: ChatEvent = { kind: 'workflow_task', taskId: 'w', running: 3, done: 4 };
    expect(backgroundLabel(EMPTY_CHAT)).toBeNull();
    expect(backgroundLabel(fold([started]))).toBe('1 workflow');
    expect(backgroundLabel(fold([started, progress]))).toBe('1 workflow · 3 agents');
    expect(backgroundLabel(fold([started, progress, subagent, shell]))).toBe('1 workflow · 4 agents · 1 shell');
    expect(backgroundLabel(fold([subagent]))).toBe('1 agent');
    expect(backgroundLabel(fold([started, progress, { kind: 'workflow_task', taskId: 'w', status: 'completed' }]))).toBeNull();
  });

  it('a run\'s line says its phase and how far its agents are, leaving out a count of 0', () => {
    expect(workflowDetail({ phase: 'Review', running: 3, done: 4 })).toBe('Review · 3 running, 4 done');
    expect(workflowDetail({ phase: 'Verify', running: 0, done: 2 })).toBe('Verify · 2 done');
    expect(workflowDetail({ phase: null, running: 1, done: 0 })).toBe('1 running');
    expect(workflowDetail({ phase: null, running: 0, done: 0 })).toBeNull();
  });
});

describe('subagents', () => {
  const started: ChatEvent = { kind: 'agent_task', taskId: 'a', toolId: 't', description: 'Look', status: 'running', background: false };

  it('merges a task\'s updates and tracks its tool calls under the call that started it', () => {
    const state = fold([
      started,
      { kind: 'agent_task', taskId: 'a', activity: 'Reading', tokens: 10 },
      { kind: 'agent_tool', parentToolId: 't', toolId: 'r', toolKind: 'read', title: 'Read /x', status: 'running' },
      { kind: 'agent_tool', parentToolId: 't', toolId: 'r', status: 'completed' },
      { kind: 'agent_tool', parentToolId: 't', toolId: 'unknown', status: 'completed' },
    ]);
    expect(state.agents[0]).toMatchObject({ description: 'Look', activity: 'Reading', tokens: 10, status: 'running' });
    expect(state.agentTools.t).toEqual([{ id: 'r', toolKind: 'read', title: 'Read /x', status: 'completed' }]);
  });

  it('an interrupt stops the foreground ones, a process exit all of them', () => {
    const background: ChatEvent = { kind: 'agent_task', taskId: 'b', status: 'running', background: true };
    const interrupted = fold([started, background, { kind: 'turn_end', reason: 'interrupted' }]);
    expect(interrupted.agents.map((agent) => agent.status)).toEqual(['stopped', 'running']);
    expect(fold([{ kind: 'runtime_exit', expected: false }], interrupted).agents.map((agent) => agent.status)).toEqual(['stopped', 'stopped']);
  });

  it('a subagent never disappears into a tool group', () => {
    const agent: ChatEvent = { kind: 'tool_call', toolId: 'g', name: 'Agent', toolKind: 'agent', title: 'Agent', input: {} };
    const groups = groupItems(fold([tool('1'), agent, tool('2')]).items);
    expect(groups.map((group) => group.kind)).toEqual(['tools', 'agent', 'tools']);
  });
});

describe('session settings', () => {
  it('a settings event changes only what it names', () => {
    const state = fold([{ kind: 'settings', model: 'm', mode: 'auto' }, { kind: 'settings', mode: 'plan' }]);
    expect(state).toMatchObject({ model: 'm', mode: 'plan' });
  });

  it('a new conversation clears the view but not what the session runs with', () => {
    const state = fold([{ kind: 'settings', model: 'm', mode: 'auto' }, tool('1'), { kind: 'conversation_reset', conversationId: 'c' }]);
    expect(state.items.map((item) => item.type)).toEqual(['notice']);
    expect(state).toMatchObject({ model: 'm', mode: 'auto' });
  });

  it('finds the model option by id or by what it stands for', () => {
    const models = [{ id: 'default', label: 'Default', description: '', resolved: 'claude-x' }, { id: 'x', label: 'X', description: '', resolved: 'claude-x' }];
    expect(currentModelOption({ model: 'claude-x', models })?.id).toBe('default');
    expect(currentModelOption({ model: 'other', models })).toBeNull();
  });
});

describe('keyboard helpers', () => {
  const user: ChatEvent = { kind: 'user_message', id: 'u', text: 'Find the Bug', queued: false };
  const result: ChatEvent = { kind: 'tool_result', toolId: '2', status: 'completed', output: 'a bug here' };
  const { items } = fold([user, tool('1'), tool('2'), result, { kind: 'text', blockId: 'a', text: 'done' }, tool('3')]);

  it('reveals a row with the group it is folded into', () => {
    expect(keysToReveal(items, '2')).toEqual(['group:1', '2']);
    expect(keysToReveal(items, '3')).toEqual(['3']);
    expect(keysToReveal(items, 'a')).toEqual([]);
  });

  it('finds the newest tool call', () => {
    expect(latestToolId(items)).toBe('3');
    expect(latestToolId([])).toBeNull();
  });

  it('searches titles, output and messages, also in folded rows, ignoring case', () => {
    expect(searchItems(items, 'BUG')).toEqual(['u', '2']);
    expect(searchItems(items, 'Run 3')).toEqual(['3']);
    expect(searchItems(items, '  ')).toEqual([]);
  });

  it('goes back through sent messages and out again', () => {
    expect(sentMessages(items)).toEqual(['Find the Bug']);
    expect(stepHistory(2, null, -1)).toBe(1);
    expect(stepHistory(2, 1, -1)).toBe(0);
    expect(stepHistory(2, 0, -1)).toBe(0);
    expect(stepHistory(2, 0, 1)).toBe(1);
    expect(stepHistory(2, 1, 1)).toBeNull();
    expect(stepHistory(2, null, 1)).toBeNull();
    expect(stepHistory(0, null, -1)).toBeNull();
  });
});

describe('images in messages', () => {
  it('keeps what came with a message, and leaves a message without words out of the recall list', () => {
    const { items } = fold([
      { kind: 'user_message', id: 'a', text: '', queued: false, images: [{ url: '/x.png' }] },
      { kind: 'user_message', id: 'b', text: 'hi', queued: false },
    ]);
    expect(items[0]).toMatchObject({ images: [{ url: '/x.png' }] });
    expect(items[1]).toMatchObject({ images: [] });
    expect(sentMessages(items)).toEqual(['hi']);
  });
});

describe('files in messages', () => {
  const report = { name: 'Q1.xlsx', size: 5120, path: '/home/u/.eml-cockpit/chat-files/s1/f1/Q1.xlsx' };

  it('keeps the files that came with a message on it, and a message without them has none', () => {
    const { items } = fold([
      { kind: 'user_message', id: 'a', text: 'see', queued: false, files: [report, { name: 'gone.pdf', size: null, path: '/x/gone.pdf' }] },
      { kind: 'user_message', id: 'b', text: 'hi', queued: false },
    ]);
    expect(items[0]).toMatchObject({ text: 'see', files: [report, { name: 'gone.pdf', size: null, path: '/x/gone.pdf' }] });
    expect(items[1]).not.toHaveProperty('files');
  });

  it('keeps the files a message was shown with until the host\'s copy brings its own', () => {
    const shown: ChatEvent = { kind: 'user_message', id: 'sent-1', text: '', queued: false, files: [{ name: 'Q1.xlsx', size: 5120, path: null }] };
    expect(fold([shown, { kind: 'user_message', id: 'sent-1', text: '', queued: false }]).items[0]).toMatchObject({ files: [{ name: 'Q1.xlsx', size: 5120, path: null }] });
    expect(fold([shown, { kind: 'user_message', id: 'h1', replaces: 'sent-1', text: '', queued: false, files: [report] }]).items).toEqual([
      expect.objectContaining({ id: 'h1', files: [report] }),
    ]);
  });
});

describe('matchCommands', () => {
  const command = (name: string, aliases: string[] = []) => ({ name, description: '', argumentHint: '', aliases });
  const list = [command('review'), command('compact'), command('usage', ['cost']), command('recap')];
  const names = (draft: string) => matchCommands(list, draft).map((c) => c.name);

  it('lists everything for a lone slash and ranks name starts first', () => {
    expect(names('/')).toEqual(['review', 'compact', 'usage', 'recap']);
    expect(names('/re')).toEqual(['review', 'recap']);
    expect(names('/ac')).toEqual(['compact']);
    expect(names('/cost')).toEqual(['usage']);
  });

  it('is quiet once there is more than a bare word', () => {
    expect(names('hello')).toEqual([]);
    expect(names('/compact now')).toEqual([]);
    expect(names('/compact ')).toEqual([]);
  });
});

describe('reduceChat', () => {
  it('replaces streamed text with the complete block', () => {
    const state = fold([
      { kind: 'text_delta', blockId: 'a', delta: 'Hel' },
      { kind: 'text_delta', blockId: 'a', delta: 'lo' },
    ]);
    expect(state.items).toEqual([{ type: 'assistant', id: 'a', text: 'Hello', streaming: true }]);
    expect(fold([{ kind: 'text', blockId: 'a', text: 'Hello!' }], state).items)
      .toEqual([{ type: 'assistant', id: 'a', text: 'Hello!', streaming: false }]);
  });

  it('pairs a tool result with its call', () => {
    const state = fold([tool('t1'), { kind: 'tool_result', toolId: 't1', status: 'completed', output: 'ok' }]);
    expect(state.items[0]).toMatchObject({ type: 'tool', status: 'completed', output: 'ok' });
  });

  it('keeps a launched agent call apart from a finished one', () => {
    const state = fold([tool('t1'), { kind: 'tool_result', toolId: 't1', status: 'launched', output: '' }]);
    expect(state.items[0]).toMatchObject({ status: 'launched' });
  });

  it('a settled card stays as a row with its outcome', () => {
    const state = fold([
      { kind: 'permission_request', requestId: 'r', toolId: 't', toolName: 'Bash', title: 'Run x', input: {}, reason: null, alwaysScope: null },
      { kind: 'request_settled', requestId: 'r', outcome: 'denied' },
    ]);
    expect(state.items[0]).toMatchObject({ type: 'permission', outcome: 'denied' });
  });

  it('a stream that ends in an error is not left streaming', () => {
    const state = fold([
      { kind: 'text_delta', blockId: 'a', delta: 'par' },
      tool('t1'),
      { kind: 'error', message: 'boom' },
      { kind: 'turn_end', reason: 'error' },
    ]);
    expect(state.items[0]).toMatchObject({ streaming: false });
    expect(state.items[1]).toMatchObject({ status: 'interrupted' });
    expect(state.failed).toBe(true);
  });

  it('a process that dies does not leave the status stuck', () => {
    const state = fold([{ kind: 'activity', state: 'working' }, tool('t1'), { kind: 'runtime_exit', expected: false }]);
    expect(state.activity).toBe('idle');
    expect(statusLine(state)).toBe('Session stopped. It starts when you send a message.');
  });

  it('a queued message loses its mark when the turn before it ends', () => {
    const state = fold([
      { kind: 'user_message', id: 'u1', text: 'one', queued: false },
      { kind: 'user_message', id: 'u2', text: 'two', queued: true },
      { kind: 'turn_end', reason: 'success' },
    ]);
    expect(state.items[1]).toMatchObject({ queued: false });
  });

  it('says it is waiting while a card is open, even if the turn state lags', () => {
    const state = fold([{ kind: 'question', requestId: 'q', questions: [] }]);
    expect(statusLine(state)).toBe('Waiting for your answer');
  });
});

describe('groupItems', () => {
  const card = (requestId: string): ChatEvent => ({ kind: 'permission_request', requestId, toolId: null, toolName: 'Bash', title: 'Run', input: {}, reason: null, alwaysScope: null });

  it('folds calls and thinking into one group', () => {
    const state = fold([tool('a'), { kind: 'thinking', blockId: 'x', text: 'hm' }, tool('b')]);
    const groups = groupItems(state.items);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ kind: 'tools', tools: [{ id: 'a' }, { id: 'x' }, { id: 'b' }] });
  });

  it('a settled card folds away whatever its outcome, a waiting one stays', () => {
    for (const outcome of ['allowed', 'always', 'denied', 'cancelled'] as const) {
      const state = fold([tool('a'), card('r'), { kind: 'request_settled', requestId: 'r', outcome }, tool('b')]);
      expect(groupItems(state.items)).toHaveLength(1);
    }
    expect(groupItems(fold([tool('a'), card('r'), tool('b')]).items)).toHaveLength(3);
  });

  it('answers, errors and notices stay open and split a run', () => {
    const state = fold([tool('a'), { kind: 'text', blockId: 't', text: 'answer' }, tool('b'), { kind: 'error', message: 'boom' }, tool('c')]);
    expect(groupItems(state.items).map((g) => g.kind)).toEqual(['tools', 'item', 'tools', 'item', 'tools']);
  });

  it('a text before an end_turn call stays open next to the text after it, the call\'s line under both', () => {
    const status: ChatEvent = { kind: 'tool_call', toolId: 's', name: 'mcp__cockpit__end_turn', toolKind: 'other', title: 'end_turn', input: { result: 'Asked', questions: ['Go?'] } };
    const state = fold([{ kind: 'text', blockId: 'm1:0', text: 'Long answer' }, status, { kind: 'tool_result', toolId: 's', status: 'completed', output: 'ok' }, { kind: 'text', blockId: 'm2:0', text: 'Go?' }]);
    const groups = groupItems(state.items);
    expect(groups.map((g) => g.kind)).toEqual(['item', 'item', 'status']);
    expect(groups.flatMap((g) => (g.kind === 'item' && g.item.type === 'assistant' ? [g.item.text] : []))).toEqual(['Long answer', 'Go?']);
  });

  it('the tool row keeps the approval', () => {
    const state = fold([
      tool('a'),
      { kind: 'permission_request', requestId: 'r', toolId: 'a', toolName: 'Bash', title: 'Run', input: {}, reason: null, alwaysScope: null },
      { kind: 'request_settled', requestId: 'r', outcome: 'always' },
    ]);
    expect(state.items[0]).toMatchObject({ type: 'tool', approval: 'always' });
  });

  it('an empty thinking block does not split a run', () => {
    const state = fold([tool('a'), { kind: 'thinking', blockId: 'x', text: '' }, tool('b')]);
    expect(groupItems(state.items)).toHaveLength(1);
  });
});

describe('whether a process runs', () => {
  it('starts unknown, so the view can say it still loads', () => {
    expect(EMPTY_CHAT.process).toBe('unknown');
  });

  it('says it is starting until the session shows it runs', () => {
    const starting = fold([{ kind: 'process', state: 'starting' }]);
    expect(statusLine(starting)).toBe('Starting session…');
    expect(statusLine(fold([{ kind: 'activity', state: 'working' }], starting))).toBe('Starting session…');
    const ready = fold([{ kind: 'capabilities', models: [], modes: [] }], starting);
    expect(ready.process).toBe('ready');
    expect(statusLine(fold([{ kind: 'activity', state: 'working' }], ready))).toBe('Working…');
  });

  it('text also shows it runs, should the capabilities never come', () => {
    expect(fold([{ kind: 'process', state: 'starting' }, { kind: 'text', blockId: 'b', text: 'hi' }]).process).toBe('ready');
  });

  it('says a stopped session starts on the next message; a new empty one has nothing to say', () => {
    const message = { kind: 'user_message', id: 'u', text: 'hi', queued: false } as const;
    expect(statusLine(fold([message, { kind: 'process', state: 'stopped' }]))).toBe('Session stopped. It starts when you send a message.');
    expect(statusLine(fold([{ kind: 'process', state: 'stopped' }]))).toBeNull();
  });

  it('a process that exits counts as stopped', () => {
    expect(fold([{ kind: 'process', state: 'starting' }, { kind: 'runtime_exit', expected: false }]).process).toBe('stopped');
  });
});

describe('a message shown when sent', () => {
  it('stays one message when the host sends it back under the same id', () => {
    const sent = { kind: 'user_message', id: 'sent-1', text: 'hi', queued: false } as const;
    const state = fold([sent, { ...sent, queued: true }]);
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ queued: true, text: 'hi' });
  });
});

describe('the call that ends a turn', () => {
  const tool = (id: string, name: string, input: Record<string, unknown>, status = 'completed') =>
    ({ type: 'tool', id, name, toolKind: 'other', title: name, input, status, output: '' }) as const;
  const reply = (id: string) => ({ type: 'assistant', id, text: id, streaming: false }) as const;
  const user = (id: string) => ({ type: 'user', id, text: id, queued: false, images: [] }) as const;
  const kinds = (items: unknown[]) => groupItems(items as never).map((g) => (g.kind === 'item' ? g.item.id : g.kind));

  it('shows as a line of its own, not folded with the tools', () => {
    const groups = groupItems([
      tool('t1', 'Read', { path: 'a' }),
      tool('t2', 'mcp__cockpit__end_turn', { result: 'Asked', questions: ['confirm start date'] }),
    ] as never);
    expect(groups.map((group) => group.kind)).toEqual(['tools', 'status']);
    expect(groups[1]).toMatchObject({ kind: 'status', id: 't2', call: { kind: 'end_turn', questions: [{ text: 'confirm start date', options: [] }] } });
  });

  it('an end_turn call sits under the reply written after it, at the end of its turn', () => {
    const end = tool('e', 'mcp__cockpit__end_turn', { result: 'Draft is ready', ask: { who: 'lara', what: 'Read it' } });
    expect(kinds([user('u1'), tool('t1', 'Read', {}), end, reply('a1'), user('u2'), reply('a2')])).toEqual(['u1', 'tools', 'a1', 'status', 'u2', 'a2']);
    expect(groupItems([end, reply('a1')] as never)[1]).toMatchObject({ kind: 'status', call: { kind: 'end_turn', result: 'Draft is ready', ask: { who: 'lara' } } });
  });

  it('a second call in the same turn replaces the first; each turn keeps its own', () => {
    const end = (id: string, result: string) => tool(id, 'mcp__cockpit__end_turn', { result });
    const groups = groupItems([end('e1', 'First'), end('e2', 'Second'), reply('a1'), user('u2'), end('e3', 'Third')] as never);
    expect(groups.flatMap((g) => (g.kind === 'status' && g.call.kind === 'end_turn' ? [g.call.result] : []))).toEqual(['Second', 'Third']);
  });

  it('a call the host refused stays a failed tool row', () => {
    expect(kinds([tool('e', 'mcp__cockpit__end_turn', { result: 'x', check: { when: 'soon', why: 'check' } }, 'failed'), reply('a1')])).toEqual(['tools', 'a1']);
  });
});

describe('what a runtime offers', () => {
  it('reads a capabilities event without features as what the chat offered before they were named', () => {
    const old = fold([{ kind: 'capabilities', models: [], modes: [] }]);
    expect(hasFeature(old, 'stopAgent')).toBe(true);
    expect(hasFeature(old, 'commands')).toBe(true);
    expect(hasFeature(old, 'toolServerSignIn')).toBe(false);
    const named = fold([{ kind: 'capabilities', models: [], modes: [], features: ['reasoningEffort'] }]);
    expect(hasFeature(named, 'stopAgent')).toBe(false);
    expect(hasFeature(named, 'reasoningEffort')).toBe(true);
  });

  it('cycles past a mode that is not in the cycle, and stays put when nothing else is', () => {
    const modes = [{ id: 'auto', label: 'Auto', description: '' }, { id: 'ask', label: 'Ask', description: '' }, { id: 'off', label: 'Off', description: '', cycle: false }];
    expect(nextCycleMode(modes, 'auto')).toBe('ask');
    expect(nextCycleMode(modes, 'ask')).toBe('auto');
    // Picked from the list, it cycles back into the others.
    expect(nextCycleMode(modes, 'off')).toBe('auto');
    expect(nextCycleMode(modes, null)).toBe('auto');
    expect(nextCycleMode([modes[0], modes[2]], 'auto')).toBeNull();
    expect(nextCycleMode([], null)).toBeNull();
  });

  it('offers the efforts of the model in use, with its default until one is chosen', () => {
    const efforts = [{ id: 'low', label: 'Low', description: '' }, { id: 'high', label: 'High', description: '' }];
    const models = [{ id: 'm1', label: 'M1', description: '', resolved: 'm1', efforts, defaultEffort: 'low' }, { id: 'm2', label: 'M2', description: '', resolved: 'm2' }];
    const chat = fold([{ kind: 'capabilities', models, modes: [], features: ['reasoningEffort'] }, { kind: 'settings', model: 'm1', effort: null }]);
    expect(effortChoice(chat)).toEqual({ options: efforts, current: 'low', isDefault: true });
    expect(effortChoice(fold([{ kind: 'settings', effort: 'high' }], chat))).toEqual({ options: efforts, current: 'high', isDefault: false });
    expect(effortChoice(fold([{ kind: 'settings', model: 'm2' }], chat))).toBeNull();
    // A runtime that takes none offers none, whatever its models say.
    expect(effortChoice(fold([{ kind: 'capabilities', models, modes: [] }, { kind: 'settings', model: 'm1' }]))).toBeNull();
  });
});

describe('streamed tool output', () => {
  it('grows a running call\'s output, and its result replaces it', () => {
    const running = fold([
      { kind: 'tool_call', toolId: 'c1', name: 'Shell', toolKind: 'execute', title: 'Run make', input: {} },
      { kind: 'tool_output_delta', toolId: 'c1', delta: 'one\n' },
      { kind: 'tool_output_delta', toolId: 'c1', delta: 'two\n' },
      { kind: 'tool_output_delta', toolId: 'nobody', delta: 'lost' },
    ]);
    expect(running.items).toMatchObject([{ type: 'tool', status: 'running', output: 'one\ntwo\n' }]);
    const done = fold([{ kind: 'tool_result', toolId: 'c1', status: 'completed', output: 'one\ntwo\nthree\n' }, { kind: 'tool_output_delta', toolId: 'c1', delta: 'late' }], running);
    expect(done.items).toMatchObject([{ type: 'tool', status: 'completed', output: 'one\ntwo\nthree\n' }]);
  });

  it('keeps on a permission card that refusing ends the turn', () => {
    const chat = fold([{ kind: 'permission_request', requestId: 'r1', toolId: null, toolName: 'Shell', title: 'Run x', input: {}, reason: null, alwaysScope: null, denyStopsTurn: true }]);
    expect(chat.items[0]).toMatchObject({ type: 'permission', denyStopsTurn: true });
  });
});

describe('rewinding', () => {
  const mine = (id: string, queued = false): ChatEvent => ({ kind: 'user_message', id, text: id, queued });

  it('a withdrawn message leaves the chat', () => {
    const state = fold([mine('u1'), { kind: 'text', blockId: 'a1', text: 'Done.' }, mine('q1', true), { kind: 'message_withdrawn', id: 'q1' }]);
    expect(state.items.map((item) => item.id)).toEqual(['u1', 'a1']);
    expect(fold([mine('u1'), { kind: 'message_withdrawn', id: 'gone' }]).items.map((item) => item.id)).toEqual(['u1']);
  });

  it('takes back the message of a turn that has produced nothing yet, past what waits after it', () => {
    expect(takeBackTarget(fold([mine('u1'), { kind: 'text', blockId: 'a1', text: 'Done.' }, mine('u2')]).items)).toBe('u2');
    expect(takeBackTarget(fold([mine('u2'), { kind: 'steps_read', id: 'u2', at: 1, count: 1, same: false, lines: ['x'] }, mine('q1', true)]).items)).toBe('u2');
  });

  it('takes back nothing once the turn produced something, or while only queued messages are there', () => {
    expect(takeBackTarget(fold([mine('u1'), { kind: 'thinking_delta', blockId: 't1', delta: 'hm' }]).items)).toBeNull();
    expect(takeBackTarget(fold([mine('u1'), tool('t1')]).items)).toBeNull();
    expect(takeBackTarget(fold([mine('q1', true)]).items)).toBeNull();
    expect(takeBackTarget(fold([{ kind: 'user_message', id: 'c1', text: 'brief', queued: false, origin: { kind: 'brief', at: 1 } }]).items)).toBeNull();
    expect(takeBackTarget([])).toBeNull();
  });

  it('lists /rewind among the pane\'s commands only for a runtime that rewinds', () => {
    expect(withPaneCommands([], false).map((command) => command.name)).toEqual(['split']);
    expect(withPaneCommands([], true).map((command) => command.name)).toEqual(['split', 'rewind']);
  });
});

describe('foldEvents', () => {
  const turns = (events: number): LoggedEvent[] => {
    const turn = (n: number): ChatEvent[] => [
      { kind: 'user_message', id: `u${n}`, text: `message ${n}`, queued: false },
      { kind: 'tool_call', toolId: `t${n}`, name: 'Read', toolKind: 'read', title: `Read ${n}`, input: {} },
      { kind: 'tool_result', toolId: `t${n}`, status: 'completed', output: 'x' },
      { kind: 'text', blockId: `a${n}`, text: `answer ${n}` },
    ];
    return Array.from({ length: events / 4 }, (_, n) => turn(n)).flat().map((event, index) => ({ seq: index + 1, event }));
  };

  const oneByOne = (from: ChatState, log: LoggedEvent[]): ChatState =>
    log.reduce((state, { seq, event }) => reduceChat(state, event, seq), from);
  const logged = (events: ChatEvent[], first = 1): LoggedEvent[] => events.map((event, index) => ({ seq: first + index, event }));

  // Every way an event changes the list: appended, replaced, inserted in the middle, settled and removed.
  const everyChange: ChatEvent[] = [
    { kind: 'user_message', id: 'shown', text: 'first', queued: false },
    { kind: 'user_message', id: 'host', replaces: 'shown', text: 'first', queued: false },
    { kind: 'user_message', id: 'waiting', text: 'second', queued: true },
    { kind: 'thinking_delta', blockId: 'h', delta: 'hm' },
    { kind: 'text_delta', blockId: 'a', delta: 'one ' },
    { kind: 'text_delta', blockId: 'a', delta: 'two' },
    { kind: 'text', blockId: 'b', text: 'final' },
    { kind: 'tool_call', toolId: 't1', name: 'Bash', toolKind: 'execute', title: 'Run', input: {} },
    { kind: 'tool_output_delta', toolId: 't1', delta: 'out' },
    { kind: 'permission_request', requestId: 'p', toolId: 't1', toolName: 'Bash', title: 'Run', input: {}, reason: null, alwaysScope: null },
    { kind: 'request_settled', requestId: 'p', outcome: 'allowed' },
    { kind: 'question', requestId: 'q', questions: [] },
    { kind: 'steps_read', id: 'host', at: 0, count: 1, same: false, lines: [] },
    { kind: 'tool_call', toolId: 't2', name: 'Read', toolKind: 'read', title: 'Read', input: {} },
    { kind: 'turn_end', reason: 'interrupted' },
    { kind: 'compaction' },
    { kind: 'notice', text: 'note' },
    { kind: 'error', message: 'broke' },
    { kind: 'message_withdrawn', id: 'host' },
    { kind: 'text', blockId: 'c', text: 'after' },
  ];

  it('is the same state as one event at a time', () => {
    const log = turns(40);
    expect(foldEvents(EMPTY_CHAT, log)).toEqual(oneByOne(EMPTY_CHAT, log));
    expect(foldEvents(EMPTY_CHAT, logged(everyChange))).toEqual(oneByOne(EMPTY_CHAT, logged(everyChange)));
  });

  it('leaves the state it starts from as it was, for every change to the list', () => {
    everyChange.forEach((_, split) => {
      const from = oneByOne(EMPTY_CHAT, logged(everyChange.slice(0, split)));
      const before = structuredClone(from);
      const rest = logged(everyChange.slice(split), split + 1);
      const folded = foldEvents(from, rest);
      expect(from).toEqual(before);
      expect(folded).toEqual(oneByOne(from, rest));
    });
    expect(EMPTY_CHAT.items).toEqual([]);
  });

  it('keeps the list itself when no event changes it', () => {
    const from = oneByOne(EMPTY_CHAT, turns(4));
    expect(foldEvents(from, logged([{ kind: 'activity', state: 'working' }], 100)).items).toBe(from.items);
  });
});
