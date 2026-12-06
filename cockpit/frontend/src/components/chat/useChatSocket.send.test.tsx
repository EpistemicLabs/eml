// @vitest-environment jsdom
// A message with files: the frame names them by upload id, the message shows with them at once, and again after the
// host starts the view over while the message still waits for the socket.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('@/stores/usePaneStore', () => ({ getDeskOfPane: () => undefined, chatProviderOfPane: () => null, getPane: () => undefined }));
vi.mock('@/components/settings/utils/settingsStorage', () => ({ readSettings: () => ({ greetOnStart: false }) }));

import { useChatSession } from './chat-store';
import { useChatSocket } from './useChatSocket';

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  onopen?: () => void;
  onmessage?: (m: { data: string }) => void;
  onclose?: (e: { reason: string }) => void;
  constructor() { Socket.all.push(this); }
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() {}
  host(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  sends() { return this.sent.filter((f) => f.type === 'send'); }
}
beforeEach(() => { Socket.all = []; vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket); vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ nonce: 'n' }) })); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(6000); });
const report = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'Q1.xlsx', size: 5120 };

const opened = async (sessionId: string) => {
  const hook = renderHook(() => ({ socket: useChatSocket('p', 'proj', sessionId), chat: useChatSession(sessionId).chat }));
  await settle();
  act(() => { Socket.all[0].onopen?.(); Socket.all[0].host({ type: 'joined' }); });
  return hook;
};

it('names the files by upload id in the frame, and shows them with the message before the host has it', async () => {
  const { result } = await opened('s-send-files');
  act(() => { result.current.socket.send('see', [], [report]); });
  expect(Socket.all[0].sends()).toEqual([{ type: 'send', id: expect.any(String), text: 'see', files: [report.id] }]);
  expect(result.current.chat.items.at(-1)).toMatchObject({ type: 'user', text: 'see', files: [{ name: 'Q1.xlsx', size: 5120, path: null }] });
});

it('sends no files key for a message without files', async () => {
  const { result } = await opened('s-send-plain');
  act(() => { result.current.socket.send('hi'); });
  const [frame] = Socket.all[0].sends();
  expect(frame).toEqual({ type: 'send', id: expect.any(String), text: 'hi' });
  expect(result.current.chat.items.at(-1)).not.toHaveProperty('files');
});

it('shows a waiting message with its files again when the host starts the view over', async () => {
  const { result } = renderHook(() => ({ socket: useChatSocket('p', 'proj', 's-send-reset'), chat: useChatSession('s-send-reset').chat }));
  await settle();
  act(() => { Socket.all[0].onopen?.(); });
  act(() => { result.current.socket.send('later', [], [report]); });
  act(() => { Socket.all[0].host({ type: 'reset', epoch: 2 }); });
  expect(result.current.chat.items).toEqual([expect.objectContaining({ type: 'user', text: 'later', files: [{ name: 'Q1.xlsx', size: 5120, path: null }] })]);
  act(() => { Socket.all[0].host({ type: 'joined' }); });
  expect(Socket.all[0].sends()).toEqual([{ type: 'send', id: expect.any(String), text: 'later', files: [report.id] }]);
});

it('keeps a waiting message in its own chat when the view changes to another session', async () => {
  const { result, rerender } = renderHook(({ sessionId }) => ({ socket: useChatSocket('p', 'proj', sessionId), chat: useChatSession(sessionId).chat }), { initialProps: { sessionId: 's-wait-a' } });
  await settle();
  act(() => { Socket.all[0].onopen?.(); });
  act(() => { result.current.socket.send('for A', [], [report]); });
  rerender({ sessionId: 's-wait-b' });
  await settle();
  const b = Socket.all.at(-1)!;
  act(() => { b.onopen?.(); b.host({ type: 'reset', epoch: 1 }); });
  expect(result.current.chat.items).toEqual([]);
  act(() => { b.host({ type: 'joined' }); });
  expect(b.sends()).toEqual([]);
});

it('takes a message the host refused back out of the chat, and keeps its text to put back into the box', async () => {
  const hook = renderHook(() => ({ socket: useChatSocket('p', 'proj', 's-refused'), snapshot: useChatSession('s-refused') }));
  await settle();
  act(() => { Socket.all[0].onopen?.(); Socket.all[0].host({ type: 'joined' }); });
  act(() => { hook.result.current.socket.send('keep me', [], [report]); });
  const [frame] = Socket.all[0].sends();
  act(() => { Socket.all[0].host({ type: 'error', message: 'That file is gone. Attach it again.', refused: frame.id }); });
  expect(hook.result.current.snapshot.chat.items).toEqual([]);
  expect(hook.result.current.snapshot.refused).toEqual({ id: frame.id, text: 'keep me' });
  expect(hook.result.current.snapshot.problem).toBe('That file is gone. Attach it again.');
});
