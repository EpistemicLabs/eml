// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import {
  EMPTY_REPLY, answeredMessage, dispatchReply, explainId, openQuestions, orderedItems, readReply, reduceReply, trayHead, useReplyDraft,
  type ReplyAction, type ReplyDraft, type ReplyItem,
} from './reply-draft';

afterEach(() => { cleanup(); localStorage.clear(); });

const fold = (actions: ReplyAction[], from: ReplyDraft = EMPTY_REPLY): ReplyDraft => actions.reduce(reduceReply, from);

const answerYes: ReplyAction = { type: 'answer', messageId: 'm1', block: 2, quote: 'Ship it?', question: 1, kind: 'yes' };
const passage = { messageId: 'm1', block: 4, offset: 10, quote: 'runs every hour', question: null };

describe('reduceReply', () => {
  it('answers a question with one of the fixed answers', () => {
    const draft = fold([answerYes]);
    expect(draft.items).toEqual([
      { id: 'm1/q1', messageId: 'm1', block: 2, offset: 0, question: 1, quote: 'Ship it?', kind: 'yes', text: '' },
    ]);
  });

  it('answers a question with one of its options, keeping the option\'s label', () => {
    const draft = fold([answerYes, { ...answerYes, kind: 'option', text: 'Cards' }]);
    expect(draft.items).toEqual([
      { id: 'm1/q1', messageId: 'm1', block: 2, offset: 0, question: 1, quote: 'Ship it?', kind: 'option', text: 'Cards' },
    ]);
  });

  it('keeps one answer per question: a second one replaces the first', () => {
    const draft = fold([answerYes, { ...answerYes, kind: 'no' }]);
    expect(draft.items.map((item) => item.kind)).toEqual(['no']);
  });

  it('opens the editor on a passage, takes typing and saves a comment', () => {
    const draft = fold([{ type: 'startEdit', at: passage }, { type: 'typeEdit', text: '  Once a day is enough. ' }, { type: 'saveEdit' }]);
    expect(draft.editing).toBeNull();
    expect(draft.items).toEqual([{ id: 'm1/4/10', ...passage, kind: 'comment', text: 'Once a day is enough.' }]);
  });

  it('refuses to save an empty comment and keeps the editor open', () => {
    const editing = fold([{ type: 'startEdit', at: passage }, { type: 'typeEdit', text: ' \n ' }]);
    expect(reduceReply(editing, { type: 'saveEdit' })).toBe(editing);
  });

  it('answers a question with a comment in place of a fixed answer', () => {
    const draft = fold([answerYes, { type: 'startEdit', at: { messageId: 'm1', block: 2, offset: 0, quote: 'Ship it?', question: 1 } }, { type: 'typeEdit', text: 'After the review.' }, { type: 'saveEdit' }]);
    expect(draft.items).toEqual([{ id: 'm1/q1', messageId: 'm1', block: 2, offset: 0, question: 1, quote: 'Ship it?', kind: 'comment', text: 'After the review.' }]);
  });

  it('edits a saved comment, starting from its text', () => {
    const saved = fold([{ type: 'startEdit', at: passage }, { type: 'typeEdit', text: 'First' }, { type: 'saveEdit' }]);
    const editing = reduceReply(saved, { type: 'startEdit', at: passage, itemId: 'm1/4/10' });
    expect(editing.editing).toMatchObject({ itemId: 'm1/4/10', text: 'First' });
    const changed = fold([{ type: 'typeEdit', text: 'Second' }, { type: 'saveEdit' }], editing);
    expect(changed.items.map((item) => item.text)).toEqual(['Second']);
  });

  it('keeps what was typed when the editor closes and offers it again on that passage only', () => {
    const closed = fold([{ type: 'startEdit', at: passage }, { type: 'typeEdit', text: 'Half a thought' }, { type: 'cancelEdit' }]);
    expect(closed.editing).toBeNull();
    expect(closed.items).toEqual([]);
    expect(reduceReply(closed, { type: 'startEdit', at: passage }).editing?.text).toBe('Half a thought');
    expect(reduceReply(closed, { type: 'startEdit', at: { ...passage, offset: 11 } }).editing?.text).toBe('');
  });

  it('forgets the kept text once the comment is saved or the editor closes empty', () => {
    const kept = fold([{ type: 'startEdit', at: passage }, { type: 'typeEdit', text: 'Draft' }, { type: 'cancelEdit' }]);
    expect(fold([{ type: 'startEdit', at: passage }, { type: 'saveEdit' }], kept).drafts).toEqual({});
    expect(fold([{ type: 'startEdit', at: passage }, { type: 'typeEdit', text: '' }, { type: 'cancelEdit' }], kept).drafts).toEqual({});
  });

  it('removes an item, folds the tray and clears everything but the fold', () => {
    const draft = fold([answerYes, { type: 'fold' }]);
    expect(draft.folded).toBe(true);
    expect(reduceReply(draft, { type: 'remove', id: 'm1/q1' }).items).toEqual([]);
    expect(fold([{ type: 'startEdit', at: passage }, { type: 'clear' }], draft)).toEqual({ ...EMPTY_REPLY, folded: true });
  });

  it('ignores typing and saving with no editor open', () => {
    expect(reduceReply(EMPTY_REPLY, { type: 'typeEdit', text: 'x' })).toBe(EMPTY_REPLY);
    expect(reduceReply(EMPTY_REPLY, { type: 'saveEdit' })).toBe(EMPTY_REPLY);
    expect(reduceReply(EMPTY_REPLY, { type: 'cancelEdit' })).toBe(EMPTY_REPLY);
  });
});

describe('orderedItems', () => {
  const item = (id: string, messageId: string, block: number, offset = 0): ReplyItem =>
    ({ id, messageId, block, offset, question: null, quote: id, kind: 'comment', text: id });

  it('follows the order of the messages, then of the blocks and offsets', () => {
    const items = [item('c', 'm2', 0), item('b', 'm1', 3, 5), item('a', 'm1', 3, 1), item('z', 'm1', 1)];
    expect(orderedItems(items, ['m1', 'm2']).map((one) => one.id)).toEqual(['z', 'a', 'b', 'c']);
  });

  it('puts items on messages no longer shown last, in the order they came', () => {
    const items = [item('x', 'gone', 0), item('a', 'm1', 0), item('y', 'gone', 0)];
    expect(orderedItems(items, ['m1']).map((one) => one.id)).toEqual(['a', 'x', 'y']);
  });
});

describe('answeredMessage', () => {
  it('is the latest message the reply answers questions of; comments alone answer none', () => {
    const comment = fold([{ type: 'startEdit', at: { ...passage, messageId: 'm2' } }, { type: 'typeEdit', text: 'Why?' }, { type: 'saveEdit' }]).items;
    expect(answeredMessage(comment, ['m1', 'm2'])).toBeNull();
    const answers = fold([{ ...answerYes, messageId: 'm2' }, answerYes]).items;
    expect(answeredMessage([...comment, ...answers], ['m1', 'm2'])).toBe('m2');
    expect(answeredMessage([], ['m1'])).toBeNull();
  });
});

describe('openQuestions', () => {
  it('leaves out the questions this message has an answer for', () => {
    const waiting = [{ n: 1, text: 'A?' }, { n: 2, text: 'B?' }, { n: 3, text: 'C?' }];
    const items = fold([answerYes, { ...answerYes, messageId: 'm0', question: 2 }]).items;
    expect(openQuestions(waiting, items, 'm1')).toEqual([{ n: 2, text: 'B?' }, { n: 3, text: 'C?' }]);
  });
});

describe('trayHead', () => {
  it('names the count and the open questions, leaving out zero parts', () => {
    expect(trayHead(3, 2)).toEqual({ count: '3 in your reply', open: '2 questions open' });
    expect(trayHead(1, 1)).toEqual({ count: '1 in your reply', open: '1 question open' });
    expect(trayHead(2, 0)).toEqual({ count: '2 in your reply', open: null });
    expect(trayHead(0, 2)).toEqual({ count: '', open: '2 questions open' });
  });
});

describe('the stored reply', () => {
  it('is kept per session and read back', () => {
    dispatchReply('s-a', answerYes);
    expect(readReply('s-a').items).toHaveLength(1);
    expect(readReply('s-b')).toEqual(EMPTY_REPLY);
    expect(localStorage.getItem('cockpit-chat-reply:s-a')).not.toBeNull();
  });

  it('is removed from storage once nothing is left', () => {
    dispatchReply('s-c', answerYes);
    dispatchReply('s-c', { type: 'clear' });
    expect(localStorage.getItem('cockpit-chat-reply:s-c')).toBeNull();
  });

  it('reads as empty when what is stored is not a reply', () => {
    localStorage.setItem('cockpit-chat-reply:s-d', '{not json');
    expect(readReply('s-d')).toEqual(EMPTY_REPLY);
    localStorage.setItem('cockpit-chat-reply:s-e', JSON.stringify({ items: [{ id: 1 }], editing: 'x', folded: 'yes' }));
    expect(readReply('s-e')).toEqual(EMPTY_REPLY);
  });

  it('keeps the valid items of a partly broken reply', () => {
    const good = fold([answerYes]).items[0];
    localStorage.setItem('cockpit-chat-reply:s-f', JSON.stringify({ items: [good, { id: 'bad' }], editing: null, folded: true, drafts: { k: 7 } }));
    expect(readReply('s-f')).toEqual({ ...EMPTY_REPLY, items: [good], folded: true });
  });

  it('reads back an ignored question and a picked option', () => {
    const items = fold([
      { ...answerYes, kind: 'ignore' },
      { ...answerYes, question: 2, quote: 'Which layout?', kind: 'option', text: 'Cards' },
    ]).items;
    localStorage.setItem('cockpit-chat-reply:s-g', JSON.stringify({ items, editing: null, folded: false, drafts: {} }));
    expect(readReply('s-g').items).toEqual(items);
  });

  it('opens with the comment box closed, keeping what was typed in it for that passage', () => {
    const open = { ...passage, itemId: null };
    localStorage.setItem('cockpit-chat-reply:s-i', JSON.stringify({ ...EMPTY_REPLY, editing: { ...open, text: 'half a thought' } }));
    const read = readReply('s-i');
    expect(read.editing).toBeNull();
    expect(reduceReply(read, { type: 'startEdit', at: passage }).editing?.text).toBe('half a thought');
    localStorage.setItem('cockpit-chat-reply:s-j', JSON.stringify({ ...EMPTY_REPLY, editing: { ...open, text: '  ' } }));
    expect(readReply('s-j')).toEqual(EMPTY_REPLY);
  });

  it('updates the components that show it', () => {
    const { result } = renderHook(() => useReplyDraft('s-g'));
    expect(result.current.items).toEqual([]);
    act(() => dispatchReply('s-g', answerYes));
    expect(result.current.items.map((one) => one.id)).toEqual(['m1/q1']);
  });

  it('starts from what an earlier visit left in storage', () => {
    localStorage.setItem('cockpit-chat-reply:s-h', JSON.stringify({ ...EMPTY_REPLY, folded: true }));
    const { result } = renderHook(() => useReplyDraft('s-h'));
    expect(result.current.folded).toBe(true);
  });
});

describe('an Explain in the reply', () => {
  const explain: ReplyAction = { type: 'explain', messageId: 'm1', block: 4, offset: 10, quote: 'runs every hour' };
  const comment: ReplyAction[] = [{ type: 'startEdit', at: passage }, { type: 'typeEdit', text: 'Once a day.' }, { type: 'saveEdit' }];

  it('is an item on its passage, on no question', () => {
    expect(fold([explain]).items).toEqual([{ id: explainId(passage), messageId: 'm1', block: 4, offset: 10, quote: 'runs every hour', question: null, kind: 'explain', text: '' }]);
  });

  it('stands beside a comment on the same passage, whichever comes first', () => {
    expect(fold([...comment, explain]).items.map((item) => item.kind)).toEqual(['comment', 'explain']);
    expect(fold([explain, ...comment]).items.map((item) => item.kind)).toEqual(['explain', 'comment']);
  });

  it('is there once, however often it is added', () => {
    expect(fold([explain, explain]).items).toHaveLength(1);
  });

  it('is one item per passage: a selection at the block\'s start and the whole block are two', () => {
    const selection: ReplyAction = { type: 'explain', messageId: 'm1', block: 4, offset: 0, quote: 'The import' };
    const block: ReplyAction = { type: 'explain', messageId: 'm1', block: 4, offset: 0, quote: 'The import runs every hour.' };
    expect(fold([selection, block]).items.map((item) => item.quote)).toEqual(['The import', 'The import runs every hour.']);
    expect(fold([selection, block, selection, block]).items).toHaveLength(2);
  });

  it('inside a question\'s block answers no question', () => {
    const onQuestion: ReplyAction = { type: 'explain', messageId: 'm1', block: 2, offset: 0, quote: 'Ship it?' };
    const items = fold([onQuestion]).items;
    expect(answeredMessage(items, ['m1'])).toBeNull();
    expect(openQuestions([{ n: 1, text: 'Ship it?' }], items, 'm1')).toEqual([{ n: 1, text: 'Ship it?' }]);
  });

  it('is kept in storage and read back', () => {
    dispatchReply('s-explain', explain);
    expect(readReply('s-explain').items.map((item) => item.kind)).toEqual(['explain']);
  });

  it('is taken out by remove', () => {
    const draft = fold([explain]);
    expect(reduceReply(draft, { type: 'remove', id: explainId(passage) }).items).toEqual([]);
  });
});
