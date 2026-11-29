// @vitest-environment jsdom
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
  told() { return this.sent.filter((f) => f.type === 'presence' || f.type === 'hand_backs'); }
}
beforeEach(() => { Socket.all = []; vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket); vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ nonce: 'n' }) })); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(6000); });

it('holds presence back until the host has the socket, asks for the cards, and says a draft again after a reconnect', async () => {
  const { result } = renderHook(() => ({ socket: useChatSocket('p', 'proj', 's-presence'), session: useChatSession('s-presence') }));
  await settle();
  act(() => { Socket.all[0].onopen?.(); result.current.socket.presence(true, false); });
  expect(Socket.all[0].told()).toEqual([]);
  act(() => Socket.all[0].host({ type: 'joined' }));
  expect(Socket.all[0].told()).toEqual([{ type: 'presence', draft: true, input: false }, { type: 'hand_backs' }]);
  act(() => result.current.socket.presence(true, true));
  expect(Socket.all[0].told().at(-1)).toEqual({ type: 'presence', draft: true, input: true });
  act(() => Socket.all[0].host({ type: 'hand_backs', cards: [{ id: 'h1' }] }));
  expect(result.current.session.handBacks).toEqual([{ id: 'h1' }]);
  act(() => Socket.all[0].onclose?.({ reason: '' }));
  await settle();
  act(() => { Socket.all[1].onopen?.(); Socket.all[1].host({ type: 'joined' }); });
  expect(Socket.all[1].told()).toEqual([{ type: 'presence', draft: true, input: false }, { type: 'hand_backs' }]);
  act(() => { result.current.socket.handBack('later', ['h1']); });
  expect(Socket.all[1].sent.at(-1)).toEqual({ type: 'hand_back', action: 'later', ids: ['h1'] });
});
