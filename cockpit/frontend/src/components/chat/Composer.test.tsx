// @vitest-environment jsdom
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { COMMAND, BackgroundChip, commandMenuNote, Composer } from './Composer';
import { EMPTY_CHAT, reduceChat, type ChatEvent, type ChatState } from './chat-state';
import { dispatchReply, readReply, type ReplyItem } from './reply-draft';
import { formatReply } from './reply-format';

const fold = (events: ChatEvent[]): ChatState => events.reduce((state, event, index) => reduceChat(state, event, index + 1), EMPTY_CHAT);

afterEach(() => { cleanup(); localStorage.clear(); });

describe('the draft the host is told of', () => {
  const composer = (onDraft: (holds: boolean) => void, note: string | null = null) => (
    <Composer sessionId="s-draft" running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} onDraft={onDraft} note={note} />
  );
  it('is there while the box holds text, and gone once it was sent or cleared', () => {
    const told = vi.fn();
    render(composer(told));
    const box = screen.getByLabelText('Message');
    fireEvent.change(box, { target: { value: 'hello' } });
    expect(told).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(told).toHaveBeenLastCalledWith(false);
    fireEvent.change(box, { target: { value: '  ' } });
    expect(told).toHaveBeenLastCalledWith(false);
  });
  it('is told at once when an earlier one is still in the box, and the note shows under it', () => {
    localStorage.setItem('cockpit-chat-draft:s-draft', 'kept');
    const told = vi.fn();
    render(composer(told, 'The agent reads 4 steps before it answers'));
    expect(told).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('The agent reads 4 steps before it answers')).toBeTruthy();
    expect(screen.getByLabelText('Message').getAttribute('aria-describedby')).toBe(screen.getByText('The agent reads 4 steps before it answers').id);
  });
});

it('takes for a command what the host does', () => {
  const host = /export const COMMAND = \/(.+)\/\n/.exec(readFileSync('../host/src/domain/session-runtime.ts', 'utf8'))![1];
  expect(COMMAND.source).toBe(host);
});

it('what goes along shows only beside a message it goes with: not for an empty box, not for a command', () => {
  const note = 'The agent reads 4 steps before it answers';
  render(<Composer sessionId="s-along" running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} note={note} />);
  const box = screen.getByLabelText('Message');
  for (const [value, shows] of [['', false], ['send it', true], ['/compact', false], ['/home/x is ready', true]] as const) {
    fireEvent.change(box, { target: { value } });
    expect([value, screen.queryByText(note) !== null, box.hasAttribute('aria-describedby')]).toEqual([value, shows, shows]);
  }
});

describe('BackgroundChip', () => {
  it('shows nothing while nothing runs in the background', () => {
    const { container } = render(<BackgroundChip chat={EMPTY_CHAT} onStop={() => {}} />);
    expect(container.textContent).toBe('');
  });

  it('lists a workflow run with its phase and agents, and stops it by its task', () => {
    const stopped: string[] = [];
    const chat = fold([
      { kind: 'workflow_task', taskId: 'w1', toolId: 't1', name: 'review-changes', status: 'running' },
      { kind: 'workflow_task', taskId: 'w1', running: 3, done: 4, phase: 'Review' },
      { kind: 'agent_task', taskId: 'a1', toolId: 't2', description: 'Look', status: 'running', background: true },
    ]);
    render(<BackgroundChip chat={chat} onStop={(taskId) => stopped.push(taskId)} />);
    fireEvent.click(screen.getByRole('button', { name: /1 workflow · 4 agents/ }));
    expect(screen.getByText('review-changes')).toBeTruthy();
    expect(screen.getByText('Review · 3 running, 4 done')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop review-changes' }));
    expect(stopped).toEqual(['w1']);
  });
});

describe('the / menu of a runtime without commands', () => {
  it('says so under the pane\'s own commands, and when nothing matches', () => {
    expect(commandMenuNote(true, 0)).toBeNull();
    expect(commandMenuNote(false, 1)).toBe('This agent takes no / commands of its own in the chat.');
    expect(commandMenuNote(false, 0)).toMatch(/No such command/);
  });

  it('leaves out the Stop of a subagent where the runtime cannot stop one', () => {
    const chat = fold([
      { kind: 'capabilities', models: [], modes: [], features: [] },
      { kind: 'agent_task', taskId: 'a1', toolId: 't2', description: 'Look', status: 'running', background: true },
    ]);
    render(<BackgroundChip chat={chat} onStop={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /1 agent/ }));
    expect(screen.getByText('Look')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop Look' })).toBeNull();
  });
});

describe('what the empty box says', () => {
  const box = (running: boolean, placeholder?: string) => {
    render(<Composer sessionId="s-draft" running={running} placeholder={placeholder} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} onDraft={() => {}} />);
    return (screen.getByLabelText('Message') as HTMLTextAreaElement).placeholder;
  };
  it('is the words it was given, its own without any, and Queue a message while a turn runs', () => {
    expect(box(false, 'Answer Atlas…')).toBe('Answer Atlas…');
    cleanup();
    expect(box(false)).toMatch(/^Message/);
    cleanup();
    expect(box(true, 'Answer Atlas…')).toBe('Queue a message…');
  });
});

describe('a collected reply', () => {
  let next = 0;
  /** A session of its own per test: the reply stores live for the whole run. */
  const freshSession = () => `s-reply-${next++}`;
  const waiting = { messageId: 'm1', questions: [{ n: 1, text: 'Ship the report today?' }, { n: 2, text: 'Delete the old drafts?' }] };
  const answerFirst = (sessionId: string) => act(() => {
    dispatchReply(sessionId, { type: 'answer', messageId: 'm1', block: 1, quote: 'Ship the report today?', question: 1, kind: 'yes' });
  });
  const composer = (sessionId: string, props: { onSend?: (text: string, images: string[]) => boolean; onDraft?: (holds: boolean) => void; onJump?: (item: ReplyItem) => void; running?: boolean; note?: string } = {}) => (
    <Composer
      sessionId={sessionId} running={props.running ?? false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}}
      onSend={props.onSend ?? (() => true)} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
      onDraft={props.onDraft} waiting={waiting} messageOrder={['m1']} onJump={props.onJump} note={props.note}
    />
  );

  it('shows what goes along with the reply under an empty box, as the box\'s description', () => {
    const sessionId = freshSession();
    const note = 'The agent reads 2 steps before it answers';
    render(composer(sessionId, { note }));
    const box = screen.getByLabelText('Message');
    expect(screen.queryByText(note)).toBeNull();
    answerFirst(sessionId);
    expect(document.getElementById(box.getAttribute('aria-describedby') ?? '')?.textContent).toBe(note);
  });

  it('shows the tray only while it holds items, and asks for a note to it', () => {
    const sessionId = freshSession();
    render(composer(sessionId));
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    expect(screen.queryByText(/in your reply/)).toBeNull();
    expect(box.placeholder).toMatch(/^Message/);
    answerFirst(sessionId);
    expect(screen.getByText('1 in your reply')).toBeTruthy();
    expect(screen.getByText('· 1 question open')).toBeTruthy();
    expect(box.placeholder).toBe('Add a note to your reply…');
    fireEvent.click(screen.getByRole('button', { name: 'Remove from your reply' }));
    expect(screen.queryByText(/in your reply/)).toBeNull();
    expect(box.placeholder).toMatch(/^Message/);
    expect(document.activeElement).toBe(box);
  });

  it('asks for a note to the reply also while a turn runs, and offers Send', () => {
    const sessionId = freshSession();
    render(composer(sessionId, { running: true }));
    answerFirst(sessionId);
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).placeholder).toBe('Add a note to your reply…');
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('jumps to a passage from its row', () => {
    const sessionId = freshSession();
    const onJump = vi.fn();
    render(composer(sessionId, { onJump }));
    answerFirst(sessionId);
    fireEvent.click(screen.getByRole('button', { name: /Ship the report today\?/ }));
    expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1/q1' }));
  });

  it('sends with an empty box, as one formatted message, then empties the reply', () => {
    const sessionId = freshSession();
    const onSend = vi.fn((_text: string, _images: string[]) => true);
    render(composer(sessionId, { onSend }));
    answerFirst(sessionId);
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(
      formatReply([{ question: 1, quote: 'Ship the report today?', kind: 'yes', text: '' }], [{ n: 2, text: 'Delete the old drafts?' }], ''),
      [],
    );
    expect(screen.queryByText(/in your reply/)).toBeNull();
    expect(readReply(sessionId).items).toEqual([]);
  });

  it('sends the items in the conversation\'s order with the note under them on Enter', () => {
    const sessionId = freshSession();
    const onSend = vi.fn((_text: string, _images: string[]) => true);
    render(composer(sessionId, { onSend }));
    act(() => {
      dispatchReply(sessionId, { type: 'answer', messageId: 'm1', block: 2, quote: 'Delete the old drafts?', question: 2, kind: 'no' });
    });
    answerFirst(sessionId);
    const box = screen.getByLabelText('Message');
    fireEvent.change(box, { target: { value: '  Thanks.  ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toBe(formatReply(
      [{ question: 1, quote: 'Ship the report today?', kind: 'yes', text: '' }, { question: 2, quote: 'Delete the old drafts?', kind: 'no', text: '' }],
      [],
      'Thanks.',
    ));
    expect((box as HTMLTextAreaElement).value).toBe('');
  });

  it('keeps the items and the text when the send is refused', () => {
    const sessionId = freshSession();
    render(composer(sessionId, { onSend: () => false }));
    answerFirst(sessionId);
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Thanks.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(box.value).toBe('Thanks.');
    expect(screen.getByText('1 in your reply')).toBeTruthy();
    expect(readReply(sessionId).items).toHaveLength(1);
  });

  it('sends a command as it is and keeps the reply for later', () => {
    const sessionId = freshSession();
    const onSend = vi.fn((_text: string, _images: string[]) => true);
    render(composer(sessionId, { onSend }));
    answerFirst(sessionId);
    const box = screen.getByLabelText('Message');
    fireEvent.change(box, { target: { value: '/compact' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('/compact', []);
    expect(readReply(sessionId).items).toHaveLength(1);
  });

  it('tells the host a draft is held while the reply has items, with the box empty', () => {
    const sessionId = freshSession();
    const told = vi.fn();
    render(composer(sessionId, { onDraft: told }));
    expect(told).toHaveBeenLastCalledWith(false);
    answerFirst(sessionId);
    expect(told).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(told).toHaveBeenLastCalledWith(false);
  });
});
