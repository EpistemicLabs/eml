// @vitest-environment jsdom
// History lands at once: what the store publishes while a batch of history comes in, and after it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatSnapshot } from './chat-store';
import type { ChatEvent, LoggedEvent } from './chat-state';

interface Handle { subscribe: (listener: () => void) => void; read: () => ChatSnapshot }
// The store's own subscription, without a component in between that would batch two publishes into one.
vi.mock('react', () => ({ useSyncExternalStore: (subscribe: Handle['subscribe'], read: Handle['read']) => ({ subscribe, read }) }));

import { receiveEvent, receiveHistory, resetChat, resumePoint, useChatSession } from './chat-store';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

let sessions = 0;
/** A new session's store, and every snapshot it publishes from now on. */
function watch() {
  const id = `s-store-${++sessions}`;
  // Not a hook here: the mock above hands back what the store gave React.
  const { subscribe, read } = useChatSession(id) as unknown as Handle;
  const published: ChatSnapshot[] = [];
  subscribe(() => published.push(read()));
  return { id, published, now: read };
}

const say = (id: string): ChatEvent => ({ kind: 'user_message', id, text: id, queued: false });
const logged = (from: number, ...ids: string[]): LoggedEvent[] => ids.map((id, index) => ({ seq: from + index, event: say(id) }));
const ids = (snapshot: ChatSnapshot) => snapshot.chat.items.map((item) => item.id);

/** A session whose view already shows two messages of an earlier log (epoch 1). */
function shown() {
  const store = watch();
  receiveHistory(store.id, 1, [], true, []);
  resetChat(store.id, 1, false);
  receiveEvent(store.id, 1, say('old1'));
  receiveEvent(store.id, 2, say('old2'));
  vi.advanceTimersByTime(300);
  store.published.length = 0;
  return store;
}

describe('history in a batch', () => {
  it('keeps the chat on screen at a reset that history follows', () => {
    const store = shown();
    resetChat(store.id, 2, true);
    expect(store.published.map(ids)).toEqual([['old1', 'old2']]);
  });

  it('empties the chat at a reset that nothing follows, as before', () => {
    const store = shown();
    resetChat(store.id, 2, false);
    expect(ids(store.now())).toEqual([]);
  });

  it('publishes once, with the last frame, however many there are', () => {
    const store = shown();
    resetChat(store.id, 2, true);
    store.published.length = 0;
    receiveHistory(store.id, 2, logged(1, 'a'), false, []);
    receiveHistory(store.id, 2, logged(2, 'b'), false, []);
    expect(store.published).toEqual([]);
    receiveHistory(store.id, 2, logged(3, 'c'), true, []);
    expect(store.published.map(ids)).toEqual([['a', 'b', 'c']]);
    expect(store.now().landed).toBe(1);
  });

  it('folds a live event that came before the history, in the order of the numbers', () => {
    const store = shown();
    resetChat(store.id, 2, true);
    receiveEvent(store.id, 1, say('live'));
    receiveHistory(store.id, 2, logged(2, 'a', 'b'), true, []);
    expect(ids(store.now())).toEqual(['live', 'a', 'b']);
  });

  it('shows no partial history when the frame timer of a hidden tab runs', () => {
    const store = shown();
    resetChat(store.id, 2, true);
    store.published.length = 0;
    receiveEvent(store.id, 1, say('live'));
    receiveHistory(store.id, 2, logged(2, 'a'), false, []);
    vi.advanceTimersByTime(1_000);
    expect(store.published).toEqual([]);
  });

  it('drops a frame of another epoch', () => {
    const store = shown();
    resetChat(store.id, 2, true);
    receiveHistory(store.id, 7, logged(1, 'stranger'), false, []);
    receiveHistory(store.id, 2, logged(1, 'a'), true, []);
    expect(ids(store.now())).toEqual(['a']);
  });

  it('drops the frames gathered so far at a new reset', () => {
    const store = shown();
    resetChat(store.id, 2, true);
    receiveHistory(store.id, 2, logged(1, 'a'), false, []);
    resetChat(store.id, 3, true);
    receiveHistory(store.id, 3, logged(1, 'b'), true, []);
    expect(ids(store.now())).toEqual(['b']);
  });

  it('takes an event only once when frames overlap what is already here', () => {
    const store = shown();
    receiveHistory(store.id, 1, logged(2, 'old2', 'c'), false, []);
    receiveHistory(store.id, 1, logged(3, 'c', 'd'), true, []);
    expect(ids(store.now())).toEqual(['old1', 'old2', 'c', 'd']);
  });

  it('folds a catch-up onto the chat that is there, without counting it as a landing', () => {
    const store = shown();
    const { landed } = store.now();
    receiveHistory(store.id, 1, logged(3, 'c'), true, [{ id: 'old2', text: 'old2' }]);
    expect(ids(store.now())).toEqual(['old1', 'old2', 'c']);
    expect(store.now().landed).toBe(landed);
  });

  it('resumes after the last event of a batch, and from the start while a batch is still due', () => {
    const store = shown();
    expect(resumePoint(store.id)).toEqual({ epoch: 1, after: 2 });
    resetChat(store.id, 2, true);
    receiveEvent(store.id, 1, say('live'));
    receiveHistory(store.id, 2, logged(2, 'a'), false, []);
    // A connection lost here must bring the whole log again: part of it may be missing.
    expect(resumePoint(store.id)).toEqual({ epoch: null, after: 0 });
    receiveHistory(store.id, 2, logged(3, 'b'), true, []);
    expect(resumePoint(store.id)).toEqual({ epoch: 2, after: 3 });
  });

  it('shows a message waiting to be sent after the history, in the same publish', () => {
    const store = shown();
    resetChat(store.id, 2, true);
    store.published.length = 0;
    receiveHistory(store.id, 2, logged(1, 'a'), true, [{ id: 'w', text: 'later' }]);
    expect(store.published.map(ids)).toEqual([['a', 'w']]);
  });
});
