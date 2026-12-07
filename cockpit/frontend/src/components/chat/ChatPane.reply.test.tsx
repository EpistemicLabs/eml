// @vitest-environment jsdom
// Answering an agent's questions in place and sending one reply, through the whole chat pane: the questions of the
// turn's end_turn call are marked in the agent's message, answers and comments collect above the message box, and
// Send puts out one message in the agreed text, shown back as a structured bubble.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/stores/usePaneStore', () => ({
  paneHoldingSession: () => undefined,
  activatePane: vi.fn(),
  openInPane: vi.fn(),
  removePane: vi.fn(),
  getDeskOfPane: () => undefined,
  chatProviderOfPane: () => null,
  getPane: () => undefined,
}));
vi.mock('@/stores/useSpaceStore', () => ({ useSpaces: () => [] }));
vi.mock('@/lib/task-board', async (importActual) => ({ ...(await importActual<typeof import('@/lib/task-board')>()), useTaskBoard: () => ({ data: undefined }), closeTask: vi.fn() }));
vi.mock('@/components/settings/utils/settingsStorage', () => ({ readSettings: () => ({ greetOnStart: false }) }));
vi.mock('@/utils/clipboard', () => ({ copyTextToClipboard: vi.fn(async () => true) }));
vi.mock('@/hooks/useCompactLayout', async (importActual) => ({ ...(await importActual<typeof import('@/hooks/useCompactLayout')>()), useCompactLayout: () => false }));
vi.mock('@/components/main-content/view/subcomponents/SessionStatusBar', async (importActual) => ({
  ...(await importActual<typeof import('@/components/main-content/view/subcomponents/SessionStatusBar')>()),
  default: () => null,
}));

import { ChatPane, FLASH_MS, replyChange } from './ChatPane';
import type { ChatEvent } from './chat-state';
import { explainMessage } from './explain-selection';
import type { ReplyItem } from './reply-draft';
import { COMMENT_HIGHLIGHT } from './reply-locate';

/** The chat socket as the host sees it: what the pane sends, and frames the host sends back. */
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
  sends() { return this.sent.filter((frame) => frame.type === 'send'); }
}

type Globals = { CSS: { highlights?: unknown }; Highlight?: unknown };
const highlights = new Map<string, { ranges: Range[] }>();
const box = { left: 10, top: 100, right: 60, bottom: 120, width: 50, height: 20, x: 10, y: 100, toJSON: () => ({}) };
const clientRects = Range.prototype.getClientRects;

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  Socket.all = [];
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ nonce: 'n' }) }));
  highlights.clear();
  (globalThis as unknown as Globals).CSS.highlights = highlights;
  (window as unknown as Globals).Highlight = class { ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges; } };
  Range.prototype.getClientRects = () => [box] as unknown as DOMRectList;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.getSelection()?.removeAllRanges();
  delete (globalThis as unknown as Globals).CSS.highlights;
  delete (window as unknown as Globals).Highlight;
  Range.prototype.getClientRects = clientRects;
  localStorage.clear();
});

const MESSAGE = [
  'The release notes are drafted.',
  '',
  '1. Should I tag the release today?',
  '2. Keep the old changelog format?',
  '3. Publish the notes to the wiki?',
].join('\n');
const QUESTIONS = ['Should I tag the release today?', 'Keep the old changelog format?', 'Publish the notes to the wiki?'];

/** A finished turn: the user asked, the agent answered with three questions and named them in its end_turn call. */
function turn(activity: 'idle' | 'working', questions: unknown[] = QUESTIONS): ChatEvent[] {
  return [
    { kind: 'user_message', id: 'u1', text: 'Prepare the release.', queued: false },
    { kind: 'activity', state: 'working' },
    { kind: 'text', blockId: 'a1', text: MESSAGE },
    { kind: 'tool_call', toolId: 'end1', name: 'mcp__cockpit__end_turn', toolKind: 'other', title: '', input: { result: 'Drafted the release notes', questions } },
    { kind: 'tool_result', toolId: 'end1', status: 'completed', output: '' },
    { kind: 'turn_end', reason: 'success' },
    ...(activity === 'idle' ? [{ kind: 'activity', state: 'idle' } as const] : []),
  ];
}

let sessions = 0;

const pane = (sessionId: string, composer?: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient()}>
    <ChatPane paneId="p1" projectId="proj" sessionId={sessionId} session={null} isActive composer={composer} />
  </QueryClientProvider>
);

/** Joins the newest socket and plays the events in. */
async function play(events: ChatEvent[]): Promise<Socket> {
  await waitFor(() => expect(Socket.all.length).toBeGreaterThan(0));
  const socket = Socket.all.at(-1)!;
  act(() => {
    socket.onopen?.();
    socket.host({ type: 'joined' });
    events.forEach((event, index) => socket.host({ type: 'event', seq: index + 1, event }));
  });
  // Events reach the view on the next frame.
  await waitFor(() => expect(document.querySelector('[data-chat-item="a1"]')).toBeTruthy());
  return socket;
}

/** The pane on a new session, its socket joined and the events played in. */
async function openPane(events: ChatEvent[], composer?: React.ReactNode): Promise<Socket> {
  render(pane(`s-reply-${++sessions}`, composer));
  return play(events);
}

/** What the pane's status line last said to a screen reader. */
const said = () => document.querySelector('.sr-only[role="status"]')?.textContent;
const question = (n: number) => screen.getByLabelText(new RegExp(`^Question ${n},`));
const answer = (n: number, word: string) => fireEvent.click(within(question(n)).getByRole('button', { name: word }));

/** Selects part of a text node and lets the selection popover come up. */
async function select(element: HTMLElement, from: number, to: number) {
  const range = document.createRange();
  range.setStart(element.firstChild!, from);
  range.setEnd(element.firstChild!, to);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => { fireEvent.mouseUp(document); await new Promise((resolve) => setTimeout(resolve, 0)); });
}

describe('a reply to the agent\'s questions', () => {
  it('marks the questions, collects two answers and a comment, and sends them as one message', async () => {
    const socket = await openPane(turn('idle'));
    for (const n of [1, 2, 3]) {
      expect(question(n).getAttribute('aria-label')).toBe(`Question ${n}, needs your answer`);
      expect(within(question(n)).getByText(String(n))).toBeTruthy();
      expect(within(question(n)).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Comment on this paragraph', 'Explain this paragraph', 'Yes', 'No', 'Comment', 'You decide', 'Ignore']);
    }

    answer(1, 'Yes');
    expect(said()).toBe('Question 1: Yes. 2 questions open.');
    answer(2, 'No');
    expect(question(2).getAttribute('aria-label')).toBe('Question 2, answered: No');

    await select(screen.getByText('The release notes are drafted.'), 4, 17);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on the selected text' }));
    const box = screen.getByRole('textbox', { name: 'Your comment' });
    fireEvent.change(box, { target: { value: 'Add the migration steps.' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(highlights.get(COMMENT_HIGHLIGHT)!.ranges.map(String)).toEqual(['release notes']);
    // A click on the marked passage opens its comment again.
    fireEvent.click(screen.getByText('The release notes are drafted.'), { clientX: 20, clientY: 110 });
    expect((screen.getByRole('textbox', { name: 'Your comment' }) as HTMLTextAreaElement).value).toBe('Add the migration steps.');
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your comment' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Your comment' })).toBeNull();
    expect(screen.getByText('3 in your reply')).toBeTruthy();
    expect(screen.getByText('1 question open')).toBeTruthy();

    const input = screen.getByRole('textbox', { name: /message/i });
    fireEvent.change(input, { target: { value: 'Thanks.' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(socket.sends().map((frame) => frame.text)).toEqual([[
      'Replying to your message:',
      '',
      'Comment 1:',
      '   > release notes',
      '   Add the migration steps.',
      'Question 1:',
      '   > Should I tag the release today?',
      '   Yes',
      'Question 2:',
      '   > Keep the old changelog format?',
      '   No: don\'t do it.',
      '',
      'Not answered yet: question 3 ("Publish the notes to the wiki?").',
      '',
      'Thanks.',
    ].join('\n')]);
    expect(said()).toBe('Reply sent.');

    // The bubble shows each quote over its answer; the old message waits on nothing now and keeps no marks.
    const quotes = screen.getAllByRole('button', { description: 'Show in the message' });
    expect(quotes.map((quote) => quote.textContent)).toEqual(['release notes', 'Should I tag the release today?', 'Keep the old changelog format?']);
    expect(screen.getByText('Add the migration steps.')).toBeTruthy();
    expect(screen.getByText('Thanks.')).toBeTruthy();
    expect(screen.queryByLabelText(/^Question \d,/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull();
    expect(highlights.has(COMMENT_HIGHLIGHT)).toBe(false);
    expect(screen.queryByText(/in your reply/)).toBeNull();

    // A quote leads back to its passage in the message before the reply.
    fireEvent.click(quotes[1]);
    const agentMessage = document.querySelector<HTMLElement>('[data-chat-item="a1"]')!;
    expect(within(agentMessage).getByText('Should I tag the release today?').hasAttribute('data-reply-flash')).toBe(true);
  });

  it('a comment on part of a question is a comment of its own and keeps the question\'s answer', async () => {
    const socket = await openPane(turn('idle'));
    answer(2, 'No');
    await select(within(question(2)).getByText('Keep the old changelog format?'), 13, 29);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on the selected text' }));
    const box = screen.getByRole('textbox', { name: 'Your comment' });
    fireEvent.change(box, { target: { value: 'Which one is old?' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });

    expect(question(2).getAttribute('aria-label')).toBe('Question 2, answered: No');
    expect(highlights.get(COMMENT_HIGHLIGHT)!.ranges.map(String)).toEqual(['changelog format']);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(String(socket.sends()[0].text)).toContain([
      'Question 2:',
      '   > Keep the old changelog format?',
      '   No: don\'t do it.',
      'Comment 2:',
      '   > changelog format',
      '   Which one is old?',
    ].join('\n'));
  });

  it('a question the agent gave options for offers them; the one picked is sent as its option', async () => {
    const socket = await openPane(turn('idle', [QUESTIONS[0], { text: QUESTIONS[1], options: ['Keep it', 'Switch to the new one'] }, QUESTIONS[2]]));
    const answers = (n: number) => within(within(question(n)).getByRole('toolbar')).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(answers(2)).toEqual(['Keep it', 'Switch to the new one', 'Comment', 'You decide', 'Ignore']);
    expect(answers(1)).toEqual(['Yes', 'No', 'Comment', 'You decide', 'Ignore']);

    answer(2, 'Switch to the new one');
    expect(said()).toBe('Question 2: Switch to the new one. 2 questions open.');
    expect(question(2).getAttribute('aria-label')).toBe('Question 2, answered: Switch to the new one');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(String(socket.sends()[0].text)).toContain('Question 2:\n   > Keep the old changelog format?\n   Option: Switch to the new one');
    // The bubble shows the option picked under its question.
    expect(screen.getByText('Switch to the new one')).toBeTruthy();
  });

  it('sent while the agent works, the reply is queued like any message', async () => {
    const socket = await openPane(turn('working'));
    answer(3, 'You decide');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(socket.sends()).toHaveLength(1);
    expect(String(socket.sends()[0].text)).toContain('Question 3:\n   > Publish the notes to the wiki?\n   You decide: go with what you think is best.');
    expect(screen.getByText('queued')).toBeTruthy();
    expect(said()).toBe('Reply queued.');
  });

  it('a closed task\'s chat collects nothing, and Explain this still sends', async () => {
    const socket = await openPane(turn('idle'), <div>Reopen the task to write</div>);
    expect(screen.queryByLabelText(/^Question \d,/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Comment on this paragraph' })).toBeNull();

    await select(screen.getByText('The release notes are drafted.'), 4, 17);
    expect(screen.queryByRole('button', { name: 'Comment on the selected text' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Explain this' }));
    expect(socket.sends().map((frame) => frame.text)).toEqual([explainMessage('release notes')]);
  });

  it('while the terminal fallback holds the session, Explain this still sends at once', async () => {
    const socket = await openPane(turn('idle'));
    act(() => socket.host({ type: 'terminal_busy', state: 'working' }));
    await waitFor(() => expect(screen.queryByLabelText(/^Question \d,/)).toBeNull());
    await select(screen.getByText('The release notes are drafted.'), 4, 17);
    fireEvent.click(screen.getByRole('button', { name: 'Explain this' }));
    expect(socket.sends().map((frame) => frame.text)).toEqual([explainMessage('release notes')]);
  });

  it('Explain this on a selection goes into the reply, and out with it on Send', async () => {
    const socket = await openPane(turn('idle'));
    await select(screen.getByText('The release notes are drafted.'), 4, 17);
    fireEvent.click(screen.getByRole('button', { name: 'Explain this' }));
    expect(socket.sends()).toEqual([]);
    const row = screen.getByRole('button', { name: 'Remove from your reply' }).closest('li')!;
    expect(within(row).getByText('Explain')).toBeTruthy();
    expect(within(row).getByText('release notes')).toBeTruthy();
    // No status line for it: the row is what changed.
    expect(said()).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(socket.sends().map((frame) => frame.text)).toEqual([[
      'Replying to your message:',
      '',
      'Comment 1:',
      '   > release notes',
      '   Explain this.',
      '',
      'Not answered yet: question 1 ("Should I tag the release today?"), question 2 ("Keep the old changelog format?"), question 3 ("Publish the notes to the wiki?").',
    ].join('\n')]);
  });

  it('Explain this on part of a question answers nothing', async () => {
    await openPane(turn('idle'));
    answer(1, 'Yes');
    await select(within(question(2)).getByText('Keep the old changelog format?'), 13, 29);
    fireEvent.click(screen.getByRole('button', { name: 'Explain this' }));
    expect(question(2).getAttribute('aria-label')).toBe('Question 2, needs your answer');
    expect(screen.getByText('2 in your reply')).toBeTruthy();
    expect(screen.getByText('2 questions open')).toBeTruthy();
  });

  it('a click on the passage of an Explain opens no comment box', async () => {
    await openPane(turn('idle'));
    await select(screen.getByText('The release notes are drafted.'), 4, 17);
    fireEvent.click(screen.getByRole('button', { name: 'Explain this' }));
    fireEvent.click(screen.getByText('The release notes are drafted.'), { clientX: 20, clientY: 110 });
    expect(screen.queryByRole('textbox', { name: 'Your comment' })).toBeNull();
    expect(screen.getByText('1 in your reply')).toBeTruthy();
  });
});

describe('a reply, more closely', () => {
  it('comments on a passage of the user\'s own message, in a box under it', async () => {
    const socket = await openPane(turn('idle'));
    const own = document.querySelector<HTMLElement>('[data-chat-item="u1"]')!;
    await select(within(own).getByText('Prepare the release.'), 8, 19);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on the selected text' }));
    const box = within(own).getByRole('textbox', { name: 'Your comment' });
    expect(within(own).getByText('On “the release”')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'Only the frontend.' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(screen.queryByRole('textbox', { name: 'Your comment' })).toBeNull();
    // Listed under the message, to open again by keyboard too.
    expect(within(own).getByText('Only the frontend.')).toBeTruthy();
    fireEvent.click(within(own).getByRole('button', { name: 'Edit' }));
    expect((within(own).getByRole('textbox', { name: 'Your comment' }) as HTMLTextAreaElement).value).toBe('Only the frontend.');
    fireEvent.keyDown(within(own).getByRole('textbox', { name: 'Your comment' }), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(String(socket.sends()[0].text)).toContain('Comment 1:\n   > the release\n   Only the frontend.');
  });

  it('without an end_turn call, takes the blocks ending in "?" for the questions once the turn is over', async () => {
    const socket = await openPane(turn('idle').filter((event) => !('toolId' in event)));
    expect([1, 2, 3].map((n) => question(n).getAttribute('aria-label'))).toEqual([1, 2, 3].map((n) => `Question ${n}, needs your answer`));
    answer(1, 'Yes');
    expect(screen.getByText('2 questions open')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(String(socket.sends()[0].text)).toContain(
      'Not answered yet: question 2 ("Keep the old changelog format?"), question 3 ("Publish the notes to the wiki?").',
    );
  });

  it('offers nothing to answer or comment on while the message still streams in', async () => {
    await openPane([
      { kind: 'user_message', id: 'u1', text: 'Prepare the release.', queued: false },
      { kind: 'activity', state: 'working' },
      { kind: 'text_delta', blockId: 'a1', delta: MESSAGE },
    ]);
    expect(document.querySelector('[data-chat-item="a1"] [data-reply-block]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Comment on this paragraph' })).toBeNull();
    const socket = Socket.all[0];
    act(() => socket.host({ type: 'event', seq: 4, event: { kind: 'turn_end', reason: 'success' } }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Comment on this paragraph' }).length).toBeGreaterThan(0));
  });

  it('on a touch screen a tap shows a paragraph\'s margin icons; a tap elsewhere or a scroll hides them', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }));
    await openPane(turn('idle'));
    const paragraph = () => screen.getByText('The release notes are drafted.').closest<HTMLElement>('[data-reply-part]')!;
    const shown = (block: HTMLElement) => within(block).getByRole('button', { name: 'Explain this paragraph' }).parentElement!.className.split(' ').includes('opacity-100');

    fireEvent.click(screen.getByText('The release notes are drafted.'));
    expect(shown(paragraph())).toBe(true);
    // A control in a block does what it does and leaves the icons where they are.
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Yes' }));
    expect([shown(paragraph()), shown(question(1))]).toEqual([true, false]);

    fireEvent.pointerDown(document.querySelector('[data-chat-item="u1"]')!);
    expect(shown(paragraph())).toBe(false);
    fireEvent.click(screen.getByText('The release notes are drafted.'));
    fireEvent.scroll(screen.getByRole('log'));
    expect(shown(paragraph())).toBe(false);
  });

  it('a row of the reply shows its passage in the message', async () => {
    await openPane(turn('idle'));
    answer(1, 'Yes');
    fireEvent.click(screen.getByRole('button', { name: /^1 · Should I tag the release today\?/ }));
    expect(within(question(1)).getByText('Should I tag the release today?').hasAttribute('data-reply-flash')).toBe(true);
  });

  it('with reduced motion, marks the passage it shows without the flash, for as long as the flash would last', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)', addEventListener() {}, removeEventListener() {} }));
    await openPane(turn('idle'));
    answer(1, 'Yes');
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: /^1 · Should I tag the release today\?/ }));
      const passage = within(question(1)).getByText('Should I tag the release today?');
      expect(passage.hasAttribute('data-reply-flash')).toBe(true);
      act(() => { vi.advanceTimersByTime(FLASH_MS); });
      expect(passage.hasAttribute('data-reply-flash')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an Explain this collected beside the answers leaves the questions being answered where they are', async () => {
    const socket = await openPane(turn('idle'));
    answer(1, 'Yes');
    await select(within(question(1)).getByText('Should I tag the release today?'), 9, 24);
    fireEvent.click(screen.getByRole('button', { name: 'Explain this' }));

    expect(question(1).getAttribute('aria-label')).toBe('Question 1, answered: Yes');
    expect(question(2).getAttribute('aria-label')).toBe('Question 2, needs your answer');
    expect(screen.getByText('2 questions open')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const sent = String(socket.sends().at(-1)!.text);
    expect(sent).toContain('Question 1:\n   > Should I tag the release today?\n   Yes');
    expect(sent).toContain('Comment 2:\n   > tag the release\n   Explain this.');
    expect(sent).toContain('Not answered yet: question 2');
  });

  it('gives each agent message one tab stop of its own', async () => {
    const socket = await openPane(turn('idle'));
    act(() => [
      { kind: 'user_message', id: 'u2', text: 'And the changelog?', queued: false },
      { kind: 'activity', state: 'working' },
      { kind: 'text', blockId: 'a2', text: 'It is ready.\n\nIt has three sections.' },
      { kind: 'turn_end', reason: 'success' },
      { kind: 'activity', state: 'idle' },
    ].forEach((event, index) => socket.host({ type: 'event', seq: 100 + index, event })));
    await waitFor(() => expect(screen.getByText('It is ready.')).toBeTruthy());
    const stops = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-chat-item="${id}"] [data-reply-part]`)).filter((part) => part.tabIndex === 0);
    expect(stops('a1')).toHaveLength(1);
    expect(stops('a2')).toEqual([screen.getByText('It is ready.').closest('p')]);
  });

  it('says "No question open." once the last question is answered', async () => {
    await openPane(turn('idle'));
    answer(1, 'Yes');
    answer(2, 'No');
    answer(3, 'You decide');
    expect(said()).toBe('Question 3: You decide. No question open.');
  });

  it('says nothing when it opens on a session with a stored reply', async () => {
    const { rerender } = render(pane('s-reply-stored-a'));
    await play(turn('idle'));
    localStorage.setItem('cockpit-chat-reply:s-reply-stored-b', JSON.stringify({
      items: [{ id: 'a1/q1', messageId: 'a1', block: 1, offset: 0, quote: QUESTIONS[0], question: 1, kind: 'yes', text: '' }],
      editing: null, folded: false, drafts: {},
    }));
    rerender(pane('s-reply-stored-b'));
    await play(turn('idle'));
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, answered: Yes');
    expect(said()).toBe('');
  });
});

describe('replyChange', () => {
  const item = (id: string, question: number | null, kind: ReplyItem['kind'], text = ''): ReplyItem =>
    ({ id, messageId: 'a1', block: 0, offset: 0, quote: 'q', question, kind, text });

  it('says the answer added or changed, a comment, and a removal; nothing for no change', () => {
    const yes = item('q1', 1, 'yes');
    expect(replyChange([], [yes])).toBe('Question 1: Yes.');
    expect(replyChange([yes], [item('q1', 1, 'decide')])).toBe('Question 1: You decide.');
    expect(replyChange([yes], [item('q1', 1, 'option', 'Cards')])).toBe('Question 1: Cards.');
    expect(replyChange([yes], [yes, item('c', null, 'comment', 'Shorter.')])).toBe('Comment added.');
    expect(replyChange([yes, item('c', null, 'comment', 'Shorter.')], [yes])).toBe('Removed from your reply.');
    expect(replyChange([yes], [yes])).toBeNull();
  });

  it('says nothing for an Explain added, and still says its removal', () => {
    const explain = item('e', null, 'explain');
    expect(replyChange([], [explain])).toBeNull();
    expect(replyChange([explain], [])).toBe('Removed from your reply.');
  });
});

describe('from the message box to the questions', () => {
  const HINT = 'Ctrl+↑ or Esc to answer the questions';
  const PLACEHOLDER = 'Esc or Ctrl+↑ to answer the questions · Y N C D I';
  const box = () => screen.getByRole('textbox', { name: /message/i }) as HTMLTextAreaElement;
  /** Presses a key in the message box; true when the box let the key do its native thing. */
  const press = (init: Parameters<typeof fireEvent.keyDown>[1]) => fireEvent.keyDown(box(), init);
  // jsdom lays nothing out and has no scrollIntoView.
  const scrolled = vi.fn();
  beforeEach(() => { scrolled.mockClear(); Element.prototype.scrollIntoView = scrolled; });
  afterEach(() => { delete (Element.prototype as Partial<Element>).scrollIntoView; });

  it('Ctrl+↑ focuses the first open question whatever the box holds, and scrolls it into view without motion when asked', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)', addEventListener() {}, removeEventListener() {} }));
    await openPane(turn('idle'));
    answer(1, 'Yes');
    box().focus();
    fireEvent.change(box(), { target: { value: 'Half a thought' } });
    expect(press({ key: 'ArrowUp', ctrlKey: true })).toBe(false);
    expect(document.activeElement).toBe(question(2));
    expect(scrolled).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' });
    expect(box().value).toBe('Half a thought');
  });

  it('leaves ⌘↑ to the box on a keyboard whose modifier is Ctrl', async () => {
    await openPane(turn('idle'));
    box().focus();
    fireEvent.change(box(), { target: { value: 'Half a thought' } });
    expect(press({ key: 'ArrowUp', metaKey: true })).toBe(true);
    expect(document.activeElement).toBe(box());
  });

  it('with no question open, Ctrl+↑ and Esc do nothing of their own', async () => {
    await openPane(turn('idle'));
    for (const n of [1, 2, 3]) answer(n, 'Yes');
    box().focus();
    expect(press({ key: 'ArrowUp', ctrlKey: true })).toBe(true);
    expect(press({ key: 'Escape' })).toBe(true);
    expect(document.activeElement).toBe(box());
  });

  it('Esc in an empty box while the agent waits focuses the first open question; with text in the box it does not', async () => {
    await openPane(turn('idle'));
    box().focus();
    fireEvent.change(box(), { target: { value: 'Not yet' } });
    expect(press({ key: 'Escape' })).toBe(true);
    expect(document.activeElement).toBe(box());

    fireEvent.change(box(), { target: { value: '' } });
    expect(press({ key: 'Escape' })).toBe(false);
    expect(document.activeElement).toBe(question(1));
  });

  it('Esc while the agent runs still stops it and leaves the focus in the box', async () => {
    const socket = await openPane(turn('working'));
    box().focus();
    press({ key: 'Escape' });
    expect(socket.sent.filter((frame) => frame.type === 'interrupt')).toHaveLength(1);
    expect(document.activeElement).toBe(box());
  });

  it('Esc with the / menu open closes the menu only', async () => {
    await openPane(turn('idle'));
    box().focus();
    fireEvent.change(box(), { target: { value: '/' } });
    expect(screen.getByRole('listbox', { name: 'Commands' })).toBeTruthy();
    press({ key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Commands' })).toBeNull();
    expect(document.activeElement).toBe(box());
  });

  it('names the keys while a question is open: in the empty box, in the reply\'s head once it shows, gone when none is open', async () => {
    await openPane(turn('idle'));
    expect(box().placeholder).toBe(PLACEHOLDER);
    expect(screen.queryByText(HINT)).toBeNull();
    expect(box().hasAttribute('aria-describedby')).toBe(false);

    answer(1, 'Yes');
    const head = screen.getByText('2 questions open').parentElement!;
    expect(within(head).getByText(HINT)).toBeTruthy();
    expect(screen.getAllByText(HINT)).toHaveLength(1);
    expect(box().placeholder).toBe('Add a note to your reply…');

    answer(2, 'No');
    answer(3, 'You decide');
    expect(screen.queryByText(HINT)).toBeNull();
    expect(box().placeholder).not.toBe(PLACEHOLDER);
    expect(box().hasAttribute('aria-describedby')).toBe(false);
  });

  it('after an answer scrolls the next open question into view, without motion when asked', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)', addEventListener() {}, removeEventListener() {} }));
    await openPane(turn('idle'));
    answer(1, 'Yes');
    expect(document.activeElement).toBe(question(2));
    expect(scrolled.mock.contexts.at(-1)).toBe(question(2));
    expect(scrolled).toHaveBeenLastCalledWith({ block: 'nearest', behavior: 'auto' });
  });

  it('after the last answer on a touch screen, shows the message box without focusing it, so no keyboard covers the chat', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }));
    await openPane(turn('idle'));
    for (const n of [1, 2, 3]) answer(n, 'Yes');
    expect(document.activeElement).not.toBe(box());
    const shown = scrolled.mock.contexts.at(-1) as Element;
    expect(shown.contains(box())).toBe(true);
    expect(shown).not.toBe(box());
  });

  it('after the last answer with a mouse and keyboard, focuses the message box', async () => {
    await openPane(turn('idle'));
    for (const n of [1, 2, 3]) answer(n, 'Yes');
    expect(document.activeElement).toBe(box());
  });

  it('never moves the focus to a question on its own', async () => {
    await openPane(turn('idle'));
    expect(document.activeElement?.closest('[data-reply-open]') ?? null).toBeNull();
  });
});
