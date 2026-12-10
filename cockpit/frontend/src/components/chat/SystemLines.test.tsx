// @vitest-environment jsdom
import { readFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { setTimeZoneForTest } from '@/lib/time-zone';

import { EMPTY_CHAT, groupItems, keysToReveal, latestUserMessageId, reduceChat, searchItems, sentMessages, type ChatEvent } from './chat-state';
import { StepsReadLine, SystemLines, systemLabel, TreeReadLine } from './SystemLines';

afterEach(() => { cleanup(); setTimeZoneForTest(null); });
const at = Date.parse('2026-11-30T14:11:00Z');
const message = (id: string, kind?: string): ChatEvent => ({ kind: 'user_message', id, text: `[From the cockpit] 3 new answers ${id}`, queued: false, ...(kind ? { origin: { kind, at } } : {}) });
const chat = (...events: ChatEvent[]) => events.reduce((state, event, i) => reduceChat(state, event, i + 1), EMPTY_CHAT);

describe('what the cockpit wrote into a chat', () => {
  it('is a line of its own kind; the same words from the user stay theirs', () => {
    const { items } = chat(message('u'), message('c', 'slack'));
    expect(groupItems(items).map((g) => g.kind)).toEqual(['item', 'system']);
    expect(sentMessages(items)).toHaveLength(1);
    expect(latestUserMessageId(items)).toBe('u');
    expect(keysToReveal(items, 'c')).toEqual(['group:c', 'system:c']);
  });

  it('says what it is, and shows the text on a click', () => {
    const onToggle = vi.fn();
    const lines = [{ id: 'c', text: 'x 3 new answers y', queued: false, origin: { kind: 'slack', at } }];
    const { rerender } = render(<SystemLines lines={lines} opened={new Set()} onToggle={onToggle} />);
    const button = screen.getByRole('button', { name: /^Slack · 3 new answers in a thread · / });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledWith('system:c');
    rerender(<SystemLines lines={lines} opened={new Set(['system:c'])} onToggle={onToggle} />);
    expect(screen.getByText('x 3 new answers y')).toBeTruthy();
    expect(systemLabel({ origin: { kind: 'later-kind', at }, text: '' })).toBe('Message from the cockpit');
  });

  it('names WhatsApp and how many messages came, never who sent them', () => {
    expect(systemLabel({ origin: { kind: 'whatsapp', at }, text: '[From the cockpit] 2 new messages in a WhatsApp chat of this task.' })).toBe('WhatsApp · 2 new messages in a chat')
    expect(systemLabel({ origin: { kind: 'whatsapp', at }, text: 'Someone wrote in a WhatsApp chat of this task' })).toBe('WhatsApp · new messages in a chat')
  });

  it('folds three in a row, opens them again, and for a search hit', () => {
    const { items } = chat(message('a', 'notice'), message('b', 'schedule'), message('c', 'reminder'));
    const [group] = groupItems(items);
    if (group.kind !== 'system') throw new Error('one group expected');
    const onToggle = vi.fn();
    const { rerender } = render(<SystemLines lines={group.lines} opened={new Set()} onToggle={onToggle} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button'));
    expect(onToggle).toHaveBeenCalledWith('group:a');
    rerender(<SystemLines lines={group.lines} opened={new Set(['group:a'])} onToggle={onToggle} />);
    expect(screen.getAllByRole('button')).toHaveLength(4);
    // Closed by its header while a line inside is open.
    rerender(<SystemLines lines={group.lines} opened={new Set(['system:a'])} onToggle={onToggle} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    // A search hit then opens group and line in one go.
    rerender(<SystemLines lines={group.lines} opened={new Set(['system:a', ...keysToReveal(items, 'b')])} onToggle={onToggle} />);
    expect(screen.getByText(/new answers b/)).toBeTruthy();
  });

  it('a message the host gave another id is the one already shown', () => {
    const { items } = chat(message('mine'), { ...message('new-id'), replaces: 'mine' } as ChatEvent);
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('new-id');
  });
});

const said = (id: string): ChatEvent => ({ kind: 'user_message', id, text: `message ${id}`, queued: false });
const read = (id: string, patch: Partial<Extract<ChatEvent, { kind: 'steps_read' }>> = {}): ChatEvent =>
  ({ kind: 'steps_read', id, at: Date.parse('2026-12-01T06:10:00Z'), count: 4, same: false, lines: ['- Hearing test', '  - Build the hearing'], ...patch });

describe('the steps read for a message', () => {
  beforeEach(() => setTimeZoneForTest('Asia/Bangkok'));
  const show = (patch: Parameters<typeof read>[1], opened = false) => {
    const item = chat(said('u'), read('u', patch)).items[1];
    if (item.type !== 'steps_read') throw new Error('a read expected');
    const onToggle = vi.fn();
    render(<StepsReadLine item={item} opened={opened} onToggle={onToggle} />);
    return onToggle;
  };

  it.each([
    [{}, 'Read 4 sub-tasks · 13:10'], [{ count: 1 }, 'Read 1 sub-task · 13:10'], [{ same: true }, 'Read 4 sub-tasks, nothing new · 13:10'],
  ] as const)('%j reads as %s and opens', (patch, label) => {
    const onToggle = show(patch);
    const button = screen.getByRole('button', { name: label });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledWith('steps:u');
  });

  it('opens to where they stood, indented as they came', () => {
    show({}, true);
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('true');
    const body = document.querySelector('.whitespace-pre-wrap')!;
    expect(body.textContent).toBe('- Hearing test\n  - Build the hearing');
  });

  it('leaves out the ids only the agent needs', () => {
    show({ lines: ['- Hearing test (d1c278b9-e6f7-54db-8f00-0123456789ab): open, 13:00: Works (all of it)'] }, true);
    expect(document.querySelector('.whitespace-pre-wrap')!.textContent).toBe('- Hearing test: open, 13:00: Works (all of it)');
  });

  it('says when they could not be read, looks failed and does not open', () => {
    show({ count: 0, lines: [] });
    expect(document.querySelector('.text-stopped-ink svg')).toBeTruthy();
    expect(screen.getByText('The sub-tasks could not be read · 13:10')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('stands right after its message, live and from the history, once each', () => {
    const order = ['u1', 'steps:u1', 'u2', 'steps:u2'];
    const history: ChatEvent[] = [said('u1'), read('u1'), said('u2'), read('u2')];
    expect(chat(...history).items.map((i) => i.id)).toEqual(order);
    // A queued message is taken up after another one was written; then the history brings all of it again.
    const live = chat(said('u1'), said('u2'), read('u1'), read('u2', { count: 3 }));
    expect(live.items.map((i) => i.id)).toEqual(order);
    const again = history.reduce((state, event, i) => reduceChat(state, event, 10 + i), live);
    expect(again.items.map((i) => i.id)).toEqual(order);
    expect(again.items[3]).toMatchObject({ count: 4 });
    expect(searchItems(again.items, 'build the hearing')).toEqual(['steps:u1', 'steps:u2']);
    expect(keysToReveal(again.items, 'steps:u1')).toEqual(['steps:u1']);
  });

  it('names the last step\'s close, and an older hand-back as what it was', () => {
    const origin = { kind: 'hand_back', at };
    // The host's own words: a rewording there must reach the label.
    const goal = /const GOAL = '([^']+)'/.exec(readFileSync('../host/src/domain/hand-back.ts', 'utf8'))![1];
    expect(systemLabel({ origin, text: `x\n\n${goal}` })).toBe('All sub-tasks done');
    expect(systemLabel({ origin: { kind: 'session', at }, text: goal })).toBe('Message from another session');
    expect(systemLabel({ origin, text: 'an update' })).toBe('Hand-back from a sub-task');
  });
});

it('a read with nothing new opens to the newest list shown before it, and is found there once', () => {
  const list = (...lines: string[]) => ({ lines });
  const { items } = chat(said('a'), read('a', list('- old')), said('b'), read('b', list('- newest')), said('c'), read('c', { count: 0, lines: [] }), said('d'), read('d', { same: true, lines: [] }), said('e'), read('e', { same: true, lines: ['- its own'] }));
  const lines = (id: string) => items.flatMap((i) => (i.type === 'steps_read' && i.id === `steps:${id}` ? i.lines : []));
  expect([lines('c'), lines('d'), lines('e')]).toEqual([[], ['- newest'], ['- its own']]);
  expect(searchItems(items, 'newest')).toEqual(['steps:b']);
});

it('a read whose message is not there still shows', () => {
  expect(chat(read('gone')).items.map((i) => i.id)).toEqual(['steps:gone']);
});

describe('a read for what the cockpit wrote', () => {
  const from = (id: string): ChatEvent => ({ kind: 'user_message', id, text: `from ${id}`, queued: false, origin: { kind: 'session', at } });
  it('is part of its line, so several still fold', () => {
    const { items } = chat(from('a'), read('a'), from('b'), read('b', { same: true, lines: [] }), from('c'), read('c', { count: 0, lines: [] }));
    const groups = groupItems(items);
    expect(groups.map((g) => g.kind)).toEqual(['system']);
    expect(keysToReveal(items, 'steps:b')).toEqual(['group:a', 'system:b']);
    const lines = groups[0].kind === 'system' ? groups[0].lines : [];
    const { rerender } = render(<SystemLines lines={lines} opened={new Set()} onToggle={() => {}} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    rerender(<SystemLines lines={lines} opened={new Set(['group:a', 'system:a'])} onToggle={() => {}} />);
    for (const words of [/another session · read 4 sub-tasks · /, /another session · read 4 sub-tasks, nothing new · /, /another session · sub-tasks could not be read · /]) expect(screen.getByRole('button', { name: words })).toBeTruthy();
    expect(document.querySelector('[data-chat-item="steps:a"]')!.textContent).toContain('Build the hearing');
  });
  it('but only that of its own message, and not across what the agent did', () => {
    expect(groupItems(chat(from('a'), said('u'), read('u')).items).map((g) => g.kind)).toEqual(['system', 'item', 'item']);
    expect(groupItems(chat(from('a'), read('x')).items).map((g) => g.kind)).toEqual(['system', 'item']);
  });
});

it('a read with nothing new opens to the steps of the one before it', () => {
  const items = chat(said('a'), read('a'), said('b'), read('b', { same: true, lines: [] })).items;
  expect(items[3]).toMatchObject({ type: 'steps_read', same: true, lines: ['- Hearing test', '  - Build the hearing'] });
});

describe('the whole tree read before something live', () => {
  beforeEach(() => setTimeZoneForTest('Asia/Bangkok'));
  const call = (before: string): ChatEvent => ({ kind: 'tool_call', toolId: 't', name: 'mcp__cockpit__read_tree', toolKind: 'other', title: 'read_tree', input: { before } });
  const result = (status: 'completed' | 'failed', output: string): ChatEvent => ({ kind: 'tool_result', toolId: 't', status, output });
  const show = (opened: boolean, ...events: ChatEvent[]) => {
    const { items } = chat(...events);
    const groups = groupItems(items);
    const group = groups.at(-1)!;
    expect(groups.map((g) => g.kind)).toEqual(['tree']);
    if (group.kind !== 'tree') throw new Error('a tree read expected');
    render(<TreeReadLine item={group.tool} opened={opened} onToggle={() => {}} />);
    expect(keysToReveal(items, 't')).toEqual(['t']);
  };

  it.each(['loading the model', 'Before loading the model.', ' before loading the model '])('"%s" is one line that opens to the result', (before) => {
    show(true, call(before), result('completed', 'The whole tree of Voices (t), read at 22:43 (2026-12-01T15:43:00.000Z).\n  - Switch the model'));
    expect(screen.getByRole('button', { name: 'Checked the whole tree before loading the model · 22:43' }).getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('.whitespace-pre-wrap')!.textContent).toBe('The whole tree of Voices (t), read at 22:43 (2026-12-01T15:43:00.000Z).\n  - Switch the model');
  });

  it('is the cockpit\'s tool alone, under a bare name too, and what ran before it stays before it', () => {
    const named = (name: string): ChatEvent => ({ ...call('x'), name } as ChatEvent);
    expect(['read_tree', 'mcp__cockpit__read_tree', 'mcp__github__read_tree'].map((name) => groupItems(chat(named(name)).items)[0].kind)).toEqual(['tree', 'tree', 'tools']);
    const grep: ChatEvent = { kind: 'tool_call', toolId: 'g', name: 'Grep', toolKind: 'search', title: 'Grep', input: {} };
    expect(groupItems(chat(grep, call('x')).items).map((g) => g.kind)).toEqual(['tools', 'tree']);
  });

  it('a call without words, one that was stopped and one without output still read as sentences', () => {
    const line = (input: Record<string, unknown>, status: string) => {
      const item = { type: 'tool', id: 't', name: 'mcp__cockpit__read_tree', toolKind: 'other', title: '', input, status, output: '' } as never;
      render(<TreeReadLine item={item} opened onToggle={() => {}} />);
      const text = document.body.textContent;
      cleanup();
      return text;
    };
    expect(line({}, 'completed')).toBe('Checked the whole tree ⌄No output');
    expect(line({ before: 'x' }, 'interrupted')).toContain('The check of the whole tree before x was stopped');
  });

  it('does not say it was checked while it runs', () => {
    show(false, call('loading the model'));
    expect(screen.getByRole('button', { name: /^Checking the whole tree before loading the model…/ })).toBeTruthy();
  });

  it('a failed call looks failed and says so', () => {
    show(true, call('loading the model'), result('failed', 'No answer'));
    const button = screen.getByRole('button', { name: /The tree could not be read before loading the model/ });
    expect(button.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(button.querySelector('.text-stopped-ink')!.textContent).toMatch(/^The tree could not be read/);
    expect(screen.queryByText(/Checked/)).toBeNull();
    expect(screen.getByText('No answer')).toBeTruthy();
  });
});
