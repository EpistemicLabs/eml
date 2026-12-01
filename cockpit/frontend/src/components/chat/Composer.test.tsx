// @vitest-environment jsdom
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { COMMAND, BackgroundChip, commandMenuNote, Composer } from './Composer';
import { EMPTY_CHAT, reduceChat, type ChatEvent, type ChatState } from './chat-state';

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
