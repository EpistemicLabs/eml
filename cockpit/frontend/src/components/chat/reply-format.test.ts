import { describe, expect, it } from 'vitest';

import { ANSWER_TEXT, EXPLAIN_TEXT, OPEN_PREVIEW, QUOTE_MAX, formatReply, parseReply, type ReplyLine } from './reply-format';

const yes = (question: number, quote: string): ReplyLine => ({ question, quote, kind: 'yes', text: '' });
const comment = (quote: string, text: string, question: number | null = null): ReplyLine => ({ question, quote, kind: 'comment', text });
const explain = (quote: string): ReplyLine => ({ question: null, quote, kind: 'explain', text: '' });

describe('formatReply', () => {
  it('sends the free text unchanged when nothing is collected', () => {
    expect(formatReply([], [{ n: 2, text: 'Ship it?' }], '  just this  ')).toBe('  just this  ');
  });

  it('writes answers, comments, the open questions and the free text in the agreed shape', () => {
    const text = formatReply(
      [
        yes(1, 'Should the report go out today?'),
        { question: 2, quote: 'Delete the old drafts?', kind: 'no', text: '' },
        comment('The import runs every hour.', 'Every day is enough.'),
      ],
      [{ n: 4, text: 'Which of the two layouts do you prefer for the overview page?' }],
      'Thanks.',
    );
    expect(text).toBe([
      'Replying to your message:',
      '',
      'Question 1:',
      '   > Should the report go out today?',
      '   Yes',
      'Question 2:',
      '   > Delete the old drafts?',
      "   No: don't do it.",
      'Comment 3:',
      '   > The import runs every hour.',
      '   Every day is enough.',
      '',
      `Not answered yet: question 4 ("${'Which of the two layouts do you prefer for the overview page?'.slice(0, OPEN_PREVIEW)}…").`,
      '',
      'Thanks.',
    ].join('\n'));
  });

  it('writes a picked answer option as its label', () => {
    const text = formatReply([{ question: 2, quote: 'Which layout?', kind: 'option', text: 'Cards' }], [], '');
    expect(text).toBe('Replying to your message:\n\nQuestion 2:\n   > Which layout?\n   Option: Cards');
  });

  it('writes the fixed sentence for "You decide"', () => {
    const text = formatReply([{ question: 3, quote: 'Pick a name?', kind: 'decide', text: '' }], [], '');
    expect(text).toBe(`Replying to your message:\n\nQuestion 3:\n   > Pick a name?\n   ${ANSWER_TEXT.decide}`);
  });

  it('writes the fixed sentence for "Ignore": drop it and never ask again, unlike No', () => {
    const text = formatReply([{ question: 2, quote: 'Rename the repo?', kind: 'ignore', text: '' }], [], '');
    expect(text).toBe(`Replying to your message:\n\nQuestion 2:\n   > Rename the repo?\n   ${ANSWER_TEXT.ignore}`);
    expect(ANSWER_TEXT.ignore).toMatch(/don't ask it again/);
    expect(ANSWER_TEXT.ignore).not.toBe(ANSWER_TEXT.no);
  });

  it('answers a question with a comment under its own number', () => {
    const text = formatReply([comment('Ship it?', 'Only after the review.', 5)], [], '');
    expect(text).toBe('Replying to your message:\n\nQuestion 5:\n   > Ship it?\n   Only after the review.');
  });

  it('collapses the quote to one line and cuts a long one', () => {
    const long = `${'word '.repeat(QUOTE_MAX)}`;
    const text = formatReply([comment('  two\n\n  lines\t here ', 'ok'), comment(long, 'ok')], [], '');
    const quotes = text.split('\n').filter((line) => line.startsWith('   > '));
    expect(quotes[0]).toBe('   > two lines here');
    expect(quotes[1]).toBe(`   > ${long.trim().slice(0, QUOTE_MAX).trimEnd()}…`);
  });

  it('indents every line of a comment and drops its blank lines', () => {
    const text = formatReply([comment('Plan', 'First point.\n\n  Second point.  \n')], [], '');
    expect(text.split('\n').slice(3)).toEqual(['   > Plan', '   First point.', '     Second point.']);
  });

  it('leaves out a line without an answer', () => {
    expect(formatReply([comment('Plan', '  \n ')], [], 'Note')).toBe('Note');
  });

  it('lists several open questions and keeps a short one whole', () => {
    const text = formatReply([yes(1, 'A?')], [{ n: 2, text: 'B?' }, { n: 3, text: 'C?' }], '');
    expect(text.endsWith('\n\nNot answered yet: question 2 ("B?"), question 3 ("C?").')).toBe(true);
  });
});

describe('parseReply', () => {
  it('reads back what formatReply wrote', () => {
    const lines: ReplyLine[] = [
      yes(1, 'Should the report go out today?'),
      { question: 2, quote: 'Delete the old drafts?', kind: 'no', text: '' },
      { question: 4, quote: 'Pick a name?', kind: 'decide', text: '' },
      { question: 5, quote: 'Rename the repo?', kind: 'ignore', text: '' },
      comment('The import runs every hour.', 'Every day is enough.\nOr every week.'),
      comment('Ship it?', 'After the review.', 6),
    ];
    const parsed = parseReply(formatReply(lines, [{ n: 3, text: 'Which layout?' }], 'Thanks.\n\nSee you.'));
    expect(parsed).toEqual({ lines, open: [3], free: 'Thanks.\n\nSee you.' });
  });

  it('reads a reply without open questions or free text', () => {
    expect(parseReply(formatReply([yes(1, 'A?')], [], ''))).toEqual({ lines: [yes(1, 'A?')], open: [], free: '' });
  });

  it('reads free text right after the items', () => {
    expect(parseReply(formatReply([yes(1, 'A?')], [], 'More.'))?.free).toBe('More.');
  });

  it('reads back a picked option as its label', () => {
    const lines: ReplyLine[] = [{ question: 1, quote: 'Which layout?', kind: 'option', text: 'Cards' }, yes(2, 'Ship it?')];
    expect(parseReply(formatReply(lines, [], 'Thanks.'))).toEqual({ lines, open: [], free: 'Thanks.' });
  });

  it('keeps a comment that reads like an option a comment', () => {
    expect(parseReply(formatReply([comment('Plan', 'Option: Cards')], [], ''))?.lines[0]).toEqual(comment('Plan', 'Option: Cards'));
  });

  it('keeps a comment that reads "Yes" a comment', () => {
    expect(parseReply(formatReply([comment('Plan', 'Yes')], [], ''))?.lines[0].kind).toBe('comment');
  });

  it('is null for text that does not follow the grammar', () => {
    expect(parseReply('Just a message.')).toBeNull();
    expect(parseReply('Replying to your message:\n\nSomething else')).toBeNull();
    expect(parseReply('Replying to your message:')).toBeNull();
    expect(parseReply('Replying to your message:\n\nQuestion 1:\n   Yes')).toBeNull();
    expect(parseReply('Replying to your message:\n\nQuestion 1:\n   > A?')).toBeNull();
    expect(parseReply('Replying to your message:\n\nQuestion 1:\n   > A?\n   Yes\nloose line')).toBeNull();
  });

  it('reads everything after the blank line that ends the items as free text', () => {
    expect(parseReply('Replying to your message:\n\nQuestion 1:\n   > A?\n   Yes\n\nNot answered yet: none.')).toEqual({
      lines: [yes(1, 'A?')], open: [], free: 'Not answered yet: none.',
    });
    expect(parseReply('Replying to your message:\n\nQuestion 1:\n   > A?\n   Yes\n\nQuestion 2:\n   > B?\n   No')).toEqual({
      lines: [yes(1, 'A?')], open: [], free: 'Question 2:\n   > B?\n   No',
    });
  });
});

describe('an Explain in the reply', () => {
  it('is a comment on its passage whose words are the fixed sentence', () => {
    expect(EXPLAIN_TEXT).toBe('Explain this.');
    expect(formatReply([yes(1, 'Ship it?'), explain('the nightly build')], [], '')).toBe([
      'Replying to your message:',
      '',
      'Question 1:',
      '   > Ship it?',
      '   Yes',
      'Comment 2:',
      '   > the nightly build',
      '   Explain this.',
    ].join('\n'));
  });

  it('cuts a long passage like any quote', () => {
    const long = 'x'.repeat(4000);
    const quote = formatReply([explain(long)], [], '').split('\n')[3];
    expect(quote).toBe(`   > ${'x'.repeat(QUOTE_MAX)}…`);
  });

  it('reads back as an Explain, on no question', () => {
    const lines = [explain('the nightly build'), yes(2, 'Ship it?')];
    expect(parseReply(formatReply(lines, [], 'Thanks.'))).toEqual({ lines, open: [], free: 'Thanks.' });
  });

  it('alone, is the header and the item with no free text', () => {
    const text = formatReply([explain('the nightly build')], [], '');
    expect(text.startsWith('Replying to your message:\n\nComment 1:')).toBe(true);
    expect(parseReply(text)).toEqual({ lines: [explain('the nightly build')], open: [], free: '' });
  });

  it('is never the answer to a question: a question answered "Explain this." keeps it as its comment', () => {
    const text = 'Replying to your message:\n\nQuestion 1:\n   > Ship it?\n   Explain this.';
    expect(parseReply(text)?.lines).toEqual([comment('Ship it?', 'Explain this.', 1)]);
  });

  it('leaves every reply sent before it reading as it did', () => {
    const old = [
      'Replying to your message:',
      '',
      'Question 1:',
      '   > Ship it?',
      '   Yes',
      'Question 2:',
      '   > Delete the drafts?',
      "   No: don't do it.",
      'Question 3:',
      '   > Pick a name?',
      `   ${ANSWER_TEXT.decide}`,
      'Question 4:',
      '   > Rename the repo?',
      `   ${ANSWER_TEXT.ignore}`,
      'Question 5:',
      '   > Which layout?',
      '   Option: Cards',
      'Comment 6:',
      '   > The import runs every hour.',
      '   Every day is enough.',
      '   Or every week.',
      '',
      'Not answered yet: question 7 ("Which colour?").',
      '',
      'Thanks.',
    ].join('\n');
    expect(parseReply(old)).toEqual({
      lines: [
        yes(1, 'Ship it?'),
        { question: 2, quote: 'Delete the drafts?', kind: 'no', text: '' },
        { question: 3, quote: 'Pick a name?', kind: 'decide', text: '' },
        { question: 4, quote: 'Rename the repo?', kind: 'ignore', text: '' },
        { question: 5, quote: 'Which layout?', kind: 'option', text: 'Cards' },
        comment('The import runs every hour.', 'Every day is enough.\nOr every week.'),
      ],
      open: [7],
      free: 'Thanks.',
    });
  });
});
