// @vitest-environment jsdom
// Rewinding in the chat pane: the ways in (↺ on a message, /rewind, Esc Esc), Stop taking back the message of a turn
// that produced nothing yet, a queued message taken back, and nothing of it for a runtime that does not rewind.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { RewindPoint, RewindResult } from './rewind';

const socket = vi.hoisted(() => ({
  interrupt: vi.fn(),
  send: vi.fn(() => true),
  rewind: vi.fn(async (): Promise<RewindResult> => ({ ok: true, restored: { text: '', files: [], images: 0 } })),
  withdraw: vi.fn(async (): Promise<RewindResult> => ({ ok: true, restored: { text: 'and the customer number', files: [], images: 0 } })),
  rewindPoints: vi.fn(async (): Promise<{ points: RewindPoint[]; more: boolean } | null> => ({ points: [], more: false })),
}));

vi.mock('@/stores/usePaneStore', () => ({ paneHoldingSession: vi.fn(), activatePane: vi.fn(), openInPane: vi.fn(), removePane: vi.fn(), getDeskOfPane: vi.fn(() => undefined) }));
vi.mock('@/stores/useSpaceStore', () => ({ useSpaces: () => [] }));
vi.mock('@/lib/task-board', () => ({ useTaskBoard: () => ({ data: undefined }), closeTask: vi.fn() }));
vi.mock('@/hooks/useCompactLayout', () => ({ useCompactLayout: () => false }));
vi.mock('@/components/main-content/view/subcomponents/SessionStatusBar', () => ({ default: () => null, contextWindow: () => 200_000, formatAge: () => '', formatTokens: () => '', modelLabel: (model: string) => model }));
vi.mock('./useChatSocket', () => {
  const noop = () => {};
  return {
    useChatSocket: () => ({
      start: noop, send: socket.send, interrupt: socket.interrupt, answer: noop, setMode: () => true, setModel: () => true, setEffort: noop, stopAgent: noop,
      reconnect: noop, takeOver: noop, restart: noop, askToolServers: noop, changeToolServer: noop, finishToolServerSignIn: noop, presence: noop,
      rewind: socket.rewind, withdraw: socket.withdraw, rewindPoints: socket.rewindPoints,
    }),
  };
});

import { ChatPane } from './ChatPane';
import { receiveEvent } from './chat-store';
import type { ChatEvent } from './chat-state';

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

const U1 = '11111111-1111-4111-8111-111111111111';
const capabilities = (rewind: boolean): ChatEvent => ({ kind: 'capabilities', models: [], modes: [], features: rewind ? ['commands', 'rewind'] : ['commands'] });
let session = 0;

/** A chat pane on a new session that got these events. */
async function pane(events: ChatEvent[]) {
  session += 1;
  const sessionId = `s-rewind-${session}`;
  render(<QueryClientProvider client={new QueryClient()}><ChatPane paneId="p1" projectId="proj" sessionId={sessionId} session={null} isActive /></QueryClientProvider>);
  await act(async () => {
    events.forEach((event, index) => receiveEvent(sessionId, index + 1, event));
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  return sessionId;
}
const box = () => screen.getByLabelText('Message') as HTMLTextAreaElement;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe('rewinding in the chat pane', () => {
  it('shows no way to rewind for a runtime that does not, and Stop only stops', async () => {
    await pane([capabilities(false), { kind: 'user_message', id: U1, text: 'Check December too', queued: false }, { kind: 'activity', state: 'working' }]);
    expect(screen.queryByRole('button', { name: 'Rewind to before this message' })).toBeNull();
    fireEvent.change(box(), { target: { value: '/re' } });
    expect(screen.queryByRole('option', { name: /\/rewind/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(socket.interrupt).toHaveBeenCalledTimes(1);
    expect(socket.rewind).not.toHaveBeenCalled();
  });

  it('Stop on a turn that produced nothing yet takes its message back into the box', async () => {
    socket.rewind.mockResolvedValueOnce({ ok: true, restored: { text: 'Check December too', files: [], images: 0 } });
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'Check December too', queued: false }, { kind: 'activity', state: 'working' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(screen.getByText('Taking the message back…')).toBeTruthy();
    await settle();
    expect(socket.rewind).toHaveBeenCalledWith(U1, { conversation: true, code: false, onlyUnanswered: true }, { text: 'Check December too', files: [], images: 0 });
    expect(socket.interrupt).not.toHaveBeenCalled();
    expect(box().value).toBe('Check December too');
  });

  it('Stop that turns out a plain stop says nothing, and gives back the messages that waited', async () => {
    socket.rewind.mockResolvedValueOnce({ ok: false, reason: 'answered', retryable: false, message: 'The agent had already answered, so it was only stopped.', restored: { text: 'and the date', files: [], images: 0 } });
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'Check December too', queued: false }, { kind: 'activity', state: 'working' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await settle();
    expect(screen.queryByText('The agent had already answered, so it was only stopped.')).toBeNull();
    expect(box().value).toBe('and the date');
  });

  it('Stop whose take-back fails says why', async () => {
    socket.rewind.mockResolvedValueOnce({ ok: false, reason: 'stopped', retryable: false, message: 'The agent was stopped, but this message can\'t be taken back: it stays in the chat.' });
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'Check December too', queued: false }, { kind: 'activity', state: 'working' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('can\'t be taken back');
  });

  it('a queued message whose take-back fails says why', async () => {
    socket.withdraw.mockResolvedValueOnce({ ok: false, reason: 'already_taken', retryable: false, message: 'The agent has taken that message already, so it can\'t be taken back.' });
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'running', queued: false }, { kind: 'activity', state: 'working' }, { kind: 'user_message', id: 'q1', text: 'and the customer number', queued: true }]);
    fireEvent.click(screen.getByRole('button', { name: 'Take back' }));
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('has taken that message already');
    expect(box().value).toBe('');
  });

  it('Stop takes back with the queued messages behind it in hand, and puts them in the box when the answer is lost', async () => {
    socket.rewind.mockResolvedValueOnce({ ok: false, reason: 'connection_lost', retryable: false, message: 'The answer was lost with the connection. Your message is back in the box: check the chat before you send it again.', restored: { text: 'Check December too\n\nand the date', files: [], images: 0 } });
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'Check December too', queued: false }, { kind: 'activity', state: 'working' }, { kind: 'user_message', id: 'q1', text: 'and the date', queued: true }]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await settle();
    expect(socket.rewind).toHaveBeenCalledWith(U1, { conversation: true, code: false, onlyUnanswered: true }, { text: 'Check December too\n\nand the date', files: [], images: 0 });
    expect(box().value).toBe('Check December too\n\nand the date');
    expect(screen.getByRole('alert').textContent).toContain('check the chat');
  });

  it('a restore of the code alone takes nothing back into the box', async () => {
    socket.rewindPoints.mockResolvedValueOnce({ points: [{ id: U1, text: 'Write the script', time: null, code: { state: 'changes', files: ['/w/a.ts'], insertions: 3, deletions: 0 } }], more: false });
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'Write the script', queued: false }, { kind: 'text', blockId: 'a1', text: 'Done.' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Rewind to before this message' }));
    await settle();
    fireEvent.click(screen.getAllByRole('radio')[2]);
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await settle();
    expect(socket.rewind).toHaveBeenCalledWith(U1, { conversation: false, code: true }, { text: '', files: [], images: 0 });
  });

  it('Stop once the turn produced something only stops it', async () => {
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'Check December too', queued: false }, { kind: 'activity', state: 'working' }, { kind: 'text_delta', blockId: 'b1', delta: 'Looking' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(socket.interrupt).toHaveBeenCalledTimes(1);
    expect(socket.rewind).not.toHaveBeenCalled();
  });

  it('↺ on a message opens the menu on it, and Restore rewinds and gives the message back', async () => {
    socket.rewindPoints.mockResolvedValueOnce({ points: [{ id: U1, text: 'Write the script', time: null, code: { state: 'changes', files: ['/w/a.ts'], insertions: 3, deletions: 0 } }], more: false });
    socket.rewind.mockResolvedValueOnce({ ok: true, restored: { text: 'Write the script', files: [], images: 0 } });
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'Write the script', queued: false }, { kind: 'text', blockId: 'a1', text: 'Done.' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Rewind to before this message' }));
    await settle();
    expect(screen.getByRole('heading', { name: 'Rewind to before this message' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await settle();
    expect(socket.rewind).toHaveBeenCalledWith(U1, { conversation: true, code: true }, { text: 'Write the script', files: [], images: 0 });
    expect(screen.queryByRole('dialog', { name: 'Rewind' })).toBeNull();
    expect(box().value).toBe('Write the script');
  });

  it('keeps the menu open with what went wrong when a rewind fails', async () => {
    socket.rewindPoints.mockResolvedValueOnce({ points: [{ id: U1, text: 'Write the script', time: null, code: { state: 'none', files: [], insertions: 0, deletions: 0 } }], more: false });
    socket.rewind.mockResolvedValueOnce({ ok: false, reason: 'refused', retryable: false, message: 'Couldn\'t rewind: the agent took in another message during that turn. Nothing changed. Pick an earlier message.' });
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'Write the script', queued: false }, { kind: 'text', blockId: 'a1', text: 'Done.' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Rewind to before this message' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('Couldn\'t rewind');
    expect(box().value).toBe('');
  });

  it('/rewind opens the menu instead of going to the agent', async () => {
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'hi', queued: false }]);
    fireEvent.change(box(), { target: { value: '/rewind' } });
    expect(screen.getByRole('option', { name: /\/rewind/ })).toBeTruthy();
    fireEvent.keyDown(box(), { key: 'Enter' });
    await settle();
    expect(screen.getByRole('dialog', { name: 'Rewind' })).toBeTruthy();
    expect(socket.send).not.toHaveBeenCalled();
  });

  it('Esc Esc in the empty box opens the menu', async () => {
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'hi', queued: false }, { kind: 'text', blockId: 'a1', text: 'Done.' }]);
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('log'));
    fireEvent.keyDown(screen.getByRole('log'), { key: 'Escape' });
    await settle();
    expect(screen.getByRole('dialog', { name: 'Rewind' })).toBeTruthy();
  });

  it('takes back a queued message from its own row', async () => {
    await pane([capabilities(true), { kind: 'user_message', id: U1, text: 'running', queued: false }, { kind: 'activity', state: 'working' }, { kind: 'user_message', id: 'q1', text: 'and the customer number', queued: true }]);
    fireEvent.click(screen.getByRole('button', { name: 'Take back' }));
    await settle();
    expect(socket.withdraw).toHaveBeenCalledWith('q1', { text: 'and the customer number', files: [], images: 0 });
    expect(box().value).toBe('and the customer number');
  });
});
