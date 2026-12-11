// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { ReplyTray } from './ReplyTray';
import { dispatchReply, explainId, useReplyDraft, type ReplyItem } from './reply-draft';

afterEach(() => { cleanup(); localStorage.clear(); });

const yes: ReplyItem = { id: 'm1/q1', messageId: 'm1', block: 1, offset: 0, question: 1, quote: 'Ship the report today?', kind: 'yes', text: '' };
const no: ReplyItem = { id: 'm1/q2', messageId: 'm1', block: 2, offset: 0, question: 2, quote: 'Delete the old drafts?', kind: 'no', text: '' };
const decide: ReplyItem = { id: 'm1/q3', messageId: 'm1', block: 3, offset: 0, question: 3, quote: 'Which layout?', kind: 'decide', text: '' };
const option: ReplyItem = { id: 'm1/q5', messageId: 'm1', block: 5, offset: 0, question: 5, quote: 'Which colour?', kind: 'option', text: 'Blue' };
const explainAt = { messageId: 'm1', block: 6, offset: 0, quote: 'The cache is warm.' };
const explain: ReplyItem = { id: explainId(explainAt), ...explainAt, question: null, kind: 'explain', text: '' };
const note: ReplyItem = { id: 'm1/4/0', messageId: 'm1', block: 4, offset: 0, question: null, quote: 'The import runs every hour.', kind: 'comment', text: 'Once a day is enough.' };

let next = 0;
/** A session of its own per test: the reply stores live for the whole run. */
const freshSession = () => `s-tray-${next++}`;

/** The tray over a session's stored reply, with what it collected put there first. */
function Harness({ sessionId, items, open, onJump }: { sessionId: string; items: ReplyItem[]; open: number; onJump: (item: ReplyItem) => void }) {
  const draft = useReplyDraft(sessionId);
  const shown = items.filter((item) => draft.items.some((one) => one.id === item.id));
  return <ReplyTray sessionId={sessionId} items={shown} open={open} folded={draft.folded} onJump={onJump} />;
}

function seed(sessionId: string, items: ReplyItem[]) {
  for (const item of items) {
    if (item.kind === 'explain') {
      dispatchReply(sessionId, { type: 'explain', messageId: item.messageId, block: item.block, offset: item.offset, quote: item.quote });
    } else if (item.kind === 'comment') {
      dispatchReply(sessionId, { type: 'startEdit', at: item });
      dispatchReply(sessionId, { type: 'typeEdit', text: item.text });
      dispatchReply(sessionId, { type: 'saveEdit' });
    } else {
      dispatchReply(sessionId, { type: 'answer', messageId: item.messageId, block: item.block, quote: item.quote, question: item.question!, kind: item.kind, text: item.text });
    }
  }
}

function show(items: ReplyItem[], open = 0, onJump = vi.fn()) {
  const sessionId = freshSession();
  seed(sessionId, items);
  render(<Harness sessionId={sessionId} items={items} open={open} onJump={onJump} />);
  return { sessionId, onJump };
}

describe('ReplyTray', () => {
  it('shows nothing without items', () => {
    const { container } = render(<ReplyTray sessionId={freshSession()} items={[]} open={2} folded={false} onJump={() => {}} />);
    expect(container.textContent).toBe('');
  });

  it('heads with the count and the open questions, the open part in the asks-you ink and no zero part', () => {
    show([yes, note], 2);
    const open = screen.getByText('2 questions open');
    expect(open.className).toContain('text-you-ink');
    const count = screen.getByText('2 in your reply');
    // The dot between them is a part of the head's row, so the row's one gap stands on either side of it.
    const dot = count.nextElementSibling!;
    expect([dot.textContent, dot.getAttribute('aria-hidden'), dot.nextElementSibling]).toEqual(['·', 'true', open]);
    cleanup();
    show([yes]);
    expect(screen.getByText('1 in your reply')).toBeTruthy();
    expect(screen.queryByText(/open/)).toBeNull();
  });

  it('lists each item in the order given: the passage, then the answer in words', () => {
    show([yes, no, decide, option, note]);
    const rows = screen.getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      '1 · Ship the report today?Yes',
      '2 · Delete the old drafts?No',
      '3 · Which layout?You decide',
      '5 · Which colour?Blue',
      'The import runs every hour.Once a day is enough.',
    ]);
    // The cut passage stays readable in full.
    expect(within(rows[4]).getByTitle('The import runs every hour.')).toBeTruthy();
  });

  it('folds the rows away and back, saying so on its button', () => {
    show([yes]);
    const toggle = screen.getByRole('button', { name: 'Hide' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(screen.queryByRole('listitem')).toBeNull();
    const shown = screen.getByRole('button', { name: 'Show' });
    expect(shown.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('1 in your reply')).toBeTruthy();
    fireEvent.click(shown);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('removes an item with its ×, and moves the focus to the row that takes its place', () => {
    const { onJump } = show([yes, no]);
    const removes = screen.getAllByRole('button', { name: 'Remove from your reply' });
    expect(removes[0].className).toContain('size-(--target-min)');
    fireEvent.click(removes[0]);
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['2 · Delete the old drafts?No']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove from your reply' }));
    expect(onJump).not.toHaveBeenCalled();
  });

  it('jumps to the passage from a row: a button, so Enter and Space work as a click', () => {
    const { onJump } = show([yes, note]);
    const row = screen.getByRole('button', { name: /The import runs every hour/ });
    expect(row.tagName).toBe('BUTTON');
    expect(row.getAttribute('title')).toBe('Show in the message');
    fireEvent.click(row);
    expect(onJump).toHaveBeenCalledWith(note);
  });

  it('shows an Explain as its passage under the Explain icon and word, with its ×', () => {
    show([explain]);
    const row = screen.getByRole('listitem');
    expect(row.textContent).toBe('The cache is warm.Explain');
    expect(row.querySelector('svg.lucide-circle-help')).not.toBeNull();
    expect(within(row).getByRole('button', { name: 'Remove from your reply' })).toBeTruthy();
  });
});
