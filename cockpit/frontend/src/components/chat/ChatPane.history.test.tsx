// @vitest-environment jsdom
// A long chat in the pane: its history lands in one commit with the view at the bottom, only the last groups are
// rendered, older ones come on demand, and whatever points at a hidden message brings it back first.
import { Profiler, useRef, useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/stores/usePaneStore', () => ({ paneHoldingSession: () => undefined, activatePane: vi.fn(), openInPane: vi.fn(), removePane: vi.fn(), getDeskOfPane: () => undefined }));
vi.mock('@/stores/useSpaceStore', () => ({ useSpaces: () => [] }));
vi.mock('@/lib/task-board', () => ({ useTaskBoard: () => ({ data: undefined }), closeTask: vi.fn() }));
vi.mock('@/hooks/useCompactLayout', () => ({ useCompactLayout: () => false, isTouchScreen: () => false }));
vi.mock('@/components/main-content/view/subcomponents/SessionStatusBar', () => ({ default: () => null, contextWindow: () => 200_000, formatAge: () => '', formatTokens: () => '', modelLabel: (model: string) => model }));
vi.mock('./useChatSocket', () => {
  const noop = () => {};
  return {
    useChatSocket: () => ({
      start: noop, send: () => true, interrupt: noop, answer: noop, setMode: () => true, setModel: () => true, setEffort: noop, stopAgent: noop,
      reconnect: noop, takeOver: noop, restart: noop, askToolServers: noop, changeToolServer: noop, finishToolServerSignIn: noop, presence: noop,
      rewind: noop, withdraw: noop, rewindPoints: noop, rewindPreview: noop,
    }),
  };
});

import { NEW_TASK_EVENT } from '@/lib/new-task';

import { ChatPane } from './ChatPane';
import { ChatSearch } from './ChatSearch';
import type { ChatEvent, ChatItem } from './chat-state';
import { receiveEvent, receiveHistory, resetChat } from './chat-store';
import { dispatchReply } from './reply-draft';
import { formatReply } from './reply-format';

/** The sentinel's observer, so a test can say it came into view. */
let intersect: (() => void) | null = null;
class Intersection {
  constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
  observe() { intersect = () => this.callback([{ isIntersecting: true }]); }
  disconnect() { intersect = null; }
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
// jsdom lays nothing out: here every rendered message is 10 px high.
const scrollTops = new WeakMap<Element, number>();
const scrolled = vi.fn();
beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', Intersection);
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return this.querySelectorAll('[data-chat-item]').length * 10; } });
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { return scrollTops.get(this) ?? 0; },
    set(this: HTMLElement, value: number) { scrollTops.set(this, value); },
  });
  Element.prototype.scrollIntoView = scrolled;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localStorage.clear();
  delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
  delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

const say = (id: string, text = `message ${id}`): ChatEvent => ({ kind: 'user_message', id, text, queued: false });
/** `n` messages of the user's, each a group of its own: m1 … mn. */
const messages = (n: number): ChatEvent[] => Array.from({ length: n }, (_, index) => say(`m${index + 1}`));

/** The host starts the log over and sends it as one batch. */
function land(sessionId: string, epoch: number, events: ChatEvent[]) {
  act(() => {
    resetChat(sessionId, epoch, true);
    receiveHistory(sessionId, epoch, events.map((event, index) => ({ seq: index + 1, event })), true, []);
  });
}
async function live(sessionId: string, seq: number, event: ChatEvent) {
  await act(async () => {
    receiveEvent(sessionId, seq, event);
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
}

const rendered = () => [...document.querySelectorAll('[role="log"] [data-chat-item]')].map((element) => element.getAttribute('data-chat-item'));
const item = (id: string) => document.querySelector(`[role="log"] [data-chat-item="${id}"]`);
const scroller = () => screen.getByRole('log').parentElement!.parentElement!.parentElement!;
const earlier = () => screen.queryByRole('button', { name: 'Show earlier messages' });

let sessions = 0;
function pane(events: ChatEvent[], onCommit: () => void = () => {}) {
  const sessionId = `s-history-${++sessions}`;
  render(
    <Profiler id="pane" onRender={onCommit}>
      <QueryClientProvider client={new QueryClient()}><ChatPane paneId="p1" projectId="proj" sessionId={sessionId} session={null} isActive /></QueryClientProvider>
    </Profiler>,
  );
  land(sessionId, 1, events);
  return sessionId;
}

describe('history in the pane', () => {
  it('goes from the old conversation to the rewound one in one commit, with nothing empty in between', () => {
    const seen: string[] = [];
    const sessionId = pane(messages(3), () => { const now = rendered().join(' '); if (seen.at(-1) !== now) seen.push(now); });
    seen.length = 0;
    seen.push(rendered().join(' '));
    act(() => { resetChat(sessionId, 2, true); });
    act(() => { receiveHistory(sessionId, 2, [{ seq: 1, event: say('m1') }], false, []); });
    act(() => { receiveHistory(sessionId, 2, [{ seq: 2, event: say('m2') }], true, []); });
    expect(seen).toEqual(['m1 m2 m3', 'm1 m2']);
  });

  it('renders the last 100 groups of a long chat, and what arrives live after them', async () => {
    const sessionId = pane(messages(300));
    expect(rendered()).toHaveLength(100);
    expect(rendered()[0]).toBe('m201');
    await live(sessionId, 301, say('m301'));
    expect(rendered()).toHaveLength(101);
    expect(rendered()[0]).toBe('m201');
  });

  it('shows 50 earlier messages on the button, and keeps what was read in place', () => {
    pane(messages(300));
    scroller().scrollTop = 40;
    fireEvent.click(earlier()!);
    expect(rendered()).toHaveLength(150);
    expect(scroller().scrollTop).toBe(40 + 500);
  });

  it('shows earlier messages by itself when the top comes into view, down to the first', () => {
    pane(messages(180));
    act(() => { intersect!(); });
    expect(rendered()).toHaveLength(150);
    act(() => { intersect!(); });
    expect(rendered()).toHaveLength(180);
    expect(earlier()).toBeNull();
  });

  it('offers nothing earlier for a chat that fits', () => {
    pane(messages(100));
    expect(rendered()).toHaveLength(100);
    expect(earlier()).toBeNull();
  });

  it('still shows the chat when a new conversation makes it shorter than what was hidden', async () => {
    const sessionId = pane(messages(300));
    await live(sessionId, 301, { kind: 'conversation_reset', conversationId: 'c2' });
    expect(screen.getByText('Started a new conversation.')).toBeTruthy();
  });

  it('goes to the bottom when history lands, and not for a live delta', async () => {
    const sessionId = pane(messages(120));
    expect(scroller().scrollTop).toBe(scroller().scrollHeight);
    // The re-pin has had its frame.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    scroller().scrollTop = 5;
    await live(sessionId, 121, { kind: 'text_delta', blockId: 'a1', delta: 'Hi' });
    expect(scroller().scrollTop).toBe(5);
    land(sessionId, 2, messages(110));
    expect(scroller().scrollTop).toBe(scroller().scrollHeight);
    expect(rendered()[0]).toBe('m11');
  });

  it('search renders a match among the hidden messages and goes to it', async () => {
    const events = messages(300);
    events[2] = say('m3', 'the invoice from March');
    pane(events);
    expect(item('m3')).toBeNull();
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
    fireEvent.change(screen.getByLabelText('Search the conversation'), { target: { value: 'invoice from march' } });
    await waitFor(() => expect(item('m3')?.hasAttribute('data-chat-current')).toBe(true));
  });

  it('shows a step of earlier messages above a search match it brings back', async () => {
    const events = messages(300);
    events[59] = say('m60', 'the invoice from March');
    pane(events);
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
    fireEvent.change(screen.getByLabelText('Search the conversation'), { target: { value: 'invoice from march' } });
    await waitFor(() => expect(item('m60')?.hasAttribute('data-chat-current')).toBe(true));
    expect(rendered()[0]).toBe('m10');
  });

  it('starts at the end of another session\'s chat, with its own window', () => {
    const view = (sessionId: string) => <QueryClientProvider client={client}><ChatPane paneId="p1" projectId="proj" sessionId={sessionId} session={null} isActive /></QueryClientProvider>;
    const client = new QueryClient();
    land('s-other', 1, messages(300));
    const { rerender } = render(view('s-first'));
    land('s-first', 1, messages(300));
    fireEvent.click(earlier()!);
    expect(rendered()).toHaveLength(150);
    scroller().scrollTop = 5;
    rerender(view('s-other'));
    expect(rendered()).toHaveLength(100);
    expect(rendered()[0]).toBe('m201');
    expect(scroller().scrollTop).toBe(scroller().scrollHeight);
  });

  it('search goes to a match that takes longer than a frame to render', async () => {
    const items: ChatItem[] = [{ type: 'user', id: 'm1', text: 'the invoice', queued: false, images: [] }];
    function Slow() {
      const root = useRef<HTMLDivElement>(null);
      const [firstShown, setFirstShown] = useState(1);
      return (
        <div ref={root}>
          <div role="log">{firstShown === 0 && <div data-chat-item="m1">the invoice</div>}</div>
          <ChatSearch items={items} opened={new Set()} firstShown={firstShown} root={root} onReveal={() => { setTimeout(() => setFirstShown(0), 100); }} onUnpin={() => {}} onClose={() => {}} />
        </div>
      );
    }
    render(<Slow />);
    fireEvent.change(screen.getByLabelText('Search the conversation'), { target: { value: 'invoice' } });
    await waitFor(() => expect(item('m1')?.hasAttribute('data-chat-current')).toBe(true));
    expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('a quote in a sent reply jumps to its passage among the hidden messages', () => {
    const reply = formatReply([{ question: null, quote: 'the quarterly numbers', kind: 'comment', text: 'check these' }], [], '');
    pane([{ kind: 'text', blockId: 'a1', text: 'Here are the quarterly numbers.' }, ...messages(200), say('r', reply)]);
    expect(item('a1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'the quarterly numbers' }));
    expect(item('a1')).toBeTruthy();
    expect(item('a1')!.querySelector('[data-reply-flash]')).toBeTruthy();
  });

  it('a row of the collected reply jumps to its passage among the hidden messages', () => {
    const sessionId = pane([{ kind: 'text', blockId: 'a1', text: 'Here are the quarterly numbers.' }, ...messages(200)]);
    act(() => { dispatchReply(sessionId, { type: 'explain', messageId: 'a1', block: 0, offset: 0, quote: 'quarterly numbers' }); });
    expect(item('a1')).toBeNull();
    fireEvent.click(screen.getByTitle('Show in the message'));
    expect(item('a1')!.querySelector('[data-reply-flash]')).toBeTruthy();
  });

  it('keeps the mark of a split with its message while that is hidden, not at the bottom', () => {
    const opened: Array<{ split: { onDone: (result: unknown) => void } }> = [];
    const listen = (event: Event) => { opened.push((event as CustomEvent<(typeof opened)[number]>).detail); };
    window.addEventListener(NEW_TASK_EVENT, listen);
    const sessionId = pane(messages(3));
    const marked = () => within(screen.getByRole('log')).queryByText(/Invoices/);
    fireEvent.click(screen.getAllByRole('button', { name: /split/i })[0]);
    act(() => { opened[0].split.onDone({ opId: 'op-1', title: 'Invoices', parked: true, undoUntil: new Date(Date.now() + 60_000).toISOString() }); });
    window.removeEventListener(NEW_TASK_EVENT, listen);
    expect(marked()).toBeTruthy();
    land(sessionId, 2, messages(300));
    expect(marked()).toBeNull();
    for (let step = 0; step < 4; step += 1) fireEvent.click(earlier()!);
    expect(marked()).toBeTruthy();
  });
});
