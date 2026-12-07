// @vitest-environment jsdom
// Rewinding over the chat socket: each ask goes out with an id of its own, and the host's answer to that id is what it
// resolves with; an ask the socket cannot send, or one the connection drops, resolves as one to try again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('@/stores/usePaneStore', () => ({ getDeskOfPane: () => undefined, chatProviderOfPane: () => null, getPane: () => undefined }));
vi.mock('@/components/settings/utils/settingsStorage', () => ({ readSettings: () => ({ greetOnStart: false }) }));

import { NOT_SENT } from './rewind';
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
}
beforeEach(() => { Socket.all = []; vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket); vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ nonce: 'n' }) })); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(6000); });

const opened = async (sessionId: string) => {
  const hook = renderHook(() => useChatSocket('p', 'proj', sessionId));
  await settle();
  act(() => { Socket.all[0].onopen?.(); Socket.all[0].host({ type: 'joined' }); });
  return hook;
};

it('asks for the points to rewind to and resolves with the host\'s answer to that ask', async () => {
  const { result } = await opened('s-points');
  const asked = result.current.rewindPoints('u9');
  const frame = Socket.all[0].sent.at(-1)!;
  expect(frame).toEqual({ type: 'rewind_points', opId: expect.any(String), before: 'u9' });
  act(() => { Socket.all[0].host({ type: 'rewind_points', opId: 'another', points: [], more: false }); });
  act(() => { Socket.all[0].host({ type: 'rewind_points', opId: frame.opId, points: [{ id: 'u1', text: 'hi', time: null, code: { state: 'none', files: [], insertions: 0, deletions: 0 } }], more: true }); });
  await expect(asked).resolves.toEqual({ points: [{ id: 'u1', text: 'hi', time: null, code: { state: 'none', files: [], insertions: 0, deletions: 0 } }], more: true });
});

it('rewinds and takes back, each answered by its own id', async () => {
  const { result } = await opened('s-rewind');
  const held = { text: '', files: [], images: 0 };
  const rewound = result.current.rewind('u1', { conversation: true, code: false, onlyUnanswered: true }, held);
  const withdrawn = result.current.withdraw('q1', held);
  const [rewind, withdraw] = Socket.all[0].sent.slice(-2);
  expect(rewind).toEqual({ type: 'rewind', opId: expect.any(String), messageId: 'u1', conversation: true, code: false, onlyUnanswered: true });
  expect(withdraw).toEqual({ type: 'withdraw', opId: expect.any(String), messageId: 'q1' });
  act(() => { Socket.all[0].host({ type: 'rewind_result', opId: withdraw.opId, ok: false, reason: 'already_taken', retryable: false, message: 'Taken.' }); });
  act(() => { Socket.all[0].host({ type: 'rewind_result', opId: rewind.opId, ok: true, restored: { text: 'hi', files: [], images: 0 } }); });
  await expect(rewound).resolves.toEqual({ ok: true, restored: { text: 'hi', files: [], images: 0 } });
  await expect(withdrawn).resolves.toEqual({ ok: false, reason: 'already_taken', retryable: false, message: 'Taken.' });
});

const HELD = { text: 'Check December too', files: [], images: 0 };

it('asks again under the same id once the connection is back, and resolves with the host\'s first answer', async () => {
  const { result } = await opened('s-dropped');
  const rewound = result.current.rewind('u1', { conversation: true, code: true }, HELD);
  const points = result.current.rewindPoints();
  const asked = Socket.all[0].sent.find((frame) => frame.type === 'rewind')!;
  act(() => { Socket.all[0].onclose?.({ reason: '' }); });
  await expect(points).resolves.toBeNull();
  await settle();
  const back = Socket.all.at(-1)!;
  act(() => { back.onopen?.(); back.host({ type: 'joined' }); });
  expect(back.sent.filter((frame) => frame.type === 'rewind')).toEqual([asked]);
  act(() => { back.host({ type: 'rewind_result', opId: asked.opId, ok: true, restored: { text: 'hi', files: [], images: 0 } }); });
  await expect(rewound).resolves.toEqual({ ok: true, restored: { text: 'hi', files: [], images: 0 } });
});

it('says nothing was sent when the socket is not there', async () => {
  const hook = renderHook(() => useChatSocket('p', 'proj', 's-not-sent'));
  await settle();
  await expect(hook.result.current.rewind('u1', { conversation: true, code: false }, HELD)).resolves.toEqual(NOT_SENT);
});

it('keeps an ask while the view shows another session, and asks it again when the session is back', async () => {
  const hook = renderHook(({ sessionId }) => useChatSocket('p', 'proj', sessionId), { initialProps: { sessionId: 's-away-a' } });
  await settle();
  act(() => { Socket.all[0].onopen?.(); Socket.all[0].host({ type: 'joined' }); });
  const rewound = hook.result.current.withdraw('q1', HELD);
  const asked = Socket.all[0].sent.find((frame) => frame.type === 'withdraw')!;
  hook.rerender({ sessionId: 's-away-b' });
  await settle();
  const other = Socket.all.at(-1)!;
  act(() => { other.onopen?.(); other.host({ type: 'joined' }); });
  expect(other.sent.filter((frame) => frame.type === 'withdraw')).toEqual([]);
  hook.rerender({ sessionId: 's-away-a' });
  await settle();
  const again = Socket.all.at(-1)!;
  act(() => { again.onopen?.(); again.host({ type: 'joined' }); });
  expect(again.sent.filter((frame) => frame.type === 'withdraw')).toEqual([asked]);
  act(() => { again.host({ type: 'rewind_result', opId: asked.opId, ok: true, restored: HELD }); });
  await expect(rewound).resolves.toEqual({ ok: true, restored: HELD });
});

it('gives the texts it took back into the box when the session went elsewhere before the answer', async () => {
  const { result } = await opened('s-superseded');
  const rewound = result.current.rewind('u1', { conversation: true, code: false }, HELD);
  act(() => { Socket.all[0].onclose?.({ reason: 'superseded' }); });
  const answer = await rewound;
  expect(answer).toMatchObject({ ok: false, reason: 'connection_lost', retryable: false, restored: HELD });
  expect(answer.ok ? '' : answer.message).toBe('The answer was lost with the connection. Your message is back in the box: check the chat before you send it again.');
});

it('gives the texts it took back into the box when the host, asked again, no longer knows the message (it restarted after the rewind)', async () => {
  const { result } = await opened('s-restarted');
  const rewound = result.current.rewind('u1', { conversation: true, code: false }, HELD);
  const asked = Socket.all[0].sent.find((frame) => frame.type === 'rewind')!;
  act(() => { Socket.all[0].onclose?.({ reason: '' }); });
  await settle();
  const back = Socket.all.at(-1)!;
  act(() => { back.onopen?.(); back.host({ type: 'joined' }); });
  act(() => { back.host({ type: 'rewind_result', opId: asked.opId, ok: false, reason: 'unknown_message', retryable: false, message: 'Gone.' }); });
  await expect(rewound).resolves.toMatchObject({ ok: false, reason: 'connection_lost', restored: HELD });
});
