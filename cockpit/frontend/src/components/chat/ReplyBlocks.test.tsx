// @vitest-environment jsdom
// The blocks of an agent's message as the reply sees them: every paragraph can be commented on or explained from its
// margin, a question takes Yes, No, Comment or You decide (by button or by key), and the answer stays under it.
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { Streamdown } from 'streamdown';

import { cn } from '@/lib/utils';
import { buttonVariants } from '@/shared/view/ui';

import { ReplyContext, ReplyMessage, replyComponents, WAITS_SIGN } from './ReplyBlocks';
import { dispatchReply, readReply, useReplyDraft } from './reply-draft';
import { rehypeReplyBlocks } from './reply-blocks';
import type { AskedQuestion } from './turn-end-line';
import { replyRehypePlugins } from './reply-markdown';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const MESSAGE = [
  'The build is green.',
  '',
  '1. Should I deploy to staging?',
  '2. Keep the old flag?',
].join('\n');
const QUESTIONS = ['Should I deploy to staging?', 'Keep the old flag?'];

/** The questions as the end_turn call gives them: a text, or a text with answer options. */
const asked = (questions: Array<string | AskedQuestion>): AskedQuestion[] => questions.map((one) => (typeof one === 'string' ? { text: one, options: [] } : one));

let sessions = 0;

/** The chat's reveal without the scrolling jsdom cannot do: the focus on the part. */
const focusOnly = (element: HTMLElement) => element.focus({ preventScroll: true });

function Chat({ sessionId, markdown = MESSAGE, questions = QUESTIONS, canCollect = true, reveal = focusOnly, onAnswered, safe = true }: {
  sessionId: string;
  /** Through the reply's own sanitizing steps; false renders what the markdown holds, an image's data: URL too. */
  safe?: boolean;
  markdown?: string;
  questions?: Array<string | AskedQuestion> | null;
  canCollect?: boolean;
  reveal?: (element: HTMLElement) => void;
  onAnswered?: () => void;
}) {
  const draft = useReplyDraft(sessionId);
  const [touched, setTouched] = useState<string | null>(null);
  return (
    <ReplyContext.Provider value={{ sessionId, draft, canCollect, touched, setTouched, reveal, onAnswered }}>
      <div className="chat-pane">
        <div data-chat-item="m1">
          <ReplyMessage id="m1">
            <Streamdown mode="static" components={replyComponents} rehypePlugins={[...(safe ? replyRehypePlugins : []), rehypeReplyBlocks(questions && asked(questions))]}>
              {markdown}
            </Streamdown>
          </ReplyMessage>
        </div>
      </div>
    </ReplyContext.Provider>
  );
}

function setup(props: Partial<Parameters<typeof Chat>[0]> = {}) {
  const sessionId = `s-blocks-${++sessions}`;
  render(<Chat sessionId={sessionId} {...props} />);
  return sessionId;
}

const question = (n: number) => screen.getByLabelText(new RegExp(`^Question ${n},`));
const sign = (n: number) => question(n).querySelector('[data-reply-sign]') as HTMLElement;

describe('a question in the waiting message', () => {
  it('shows the waits-for-you sign, takes focus and offers the five answers', () => {
    setup();
    const first = question(1);
    expect(first.getAttribute('aria-label')).toBe('Question 1, needs your answer');
    expect(first.tabIndex).toBe(0);
    expect(document.getElementById(first.getAttribute('aria-describedby')!)?.textContent).toBe('Should I deploy to staging?');
    expect(sign(1).textContent).toBe('1');
    for (const part of WAITS_SIGN.split(' ')) expect(sign(1).className).toContain(part);
    const buttons = within(first).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent);
    expect(buttons).toEqual(expect.arrayContaining(['Yes', 'No', 'Comment', 'You decide', 'Ignore']));
  });

  it('answers by button: the answer shows under it with Undo, the sign turns grey', () => {
    setup();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Yes' }));
    const first = question(1);
    expect(first.getAttribute('aria-label')).toBe('Question 1, answered: Yes');
    expect(within(first).queryByRole('button', { name: 'No' })).toBeNull();
    expect(within(first).getByText('Yes')).toBeTruthy();
    expect(sign(1).className).not.toContain('bg-(--color-v2-you-tint)');
    expect(sign(1).className).toContain('text-(--color-v2-faint)');

    fireEvent.click(within(first).getByRole('button', { name: 'Undo' }));
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, needs your answer');
    expect(within(question(1)).getByRole('button', { name: 'No' })).toBeTruthy();
  });

  it('answers by key on the focused question: Y, N, D, and C opens the comment box', () => {
    setup();
    fireEvent.keyDown(question(1), { key: 'n' });
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, answered: No');
    fireEvent.keyDown(question(2), { key: 'D' });
    expect(question(2).getAttribute('aria-label')).toBe('Question 2, answered: You decide');
    fireEvent.click(within(question(2)).getByRole('button', { name: 'Undo' }));
    fireEvent.keyDown(question(2), { key: 'c' });
    const box = screen.getByRole('textbox', { name: 'Your comment' });
    expect(document.activeElement).toBe(box);
    expect(screen.getByText('On “Keep the old flag?”')).toBeTruthy();
  });

  it('Ignore drops the question by button or key I, quiet like You decide, and Undo brings it back', () => {
    setup();
    const ignore = within(question(1)).getByRole('button', { name: 'Ignore' });
    expect(ignore.className).toBe(within(question(1)).getByRole('button', { name: 'You decide' }).className);
    expect(ignore.className).not.toBe(within(question(1)).getByRole('button', { name: 'No' }).className);
    expect(ignore.querySelector('kbd')?.textContent).toBe('I');
    fireEvent.click(ignore);
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, answered: Ignore');
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Undo' }));
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, needs your answer');
    fireEvent.keyDown(question(2), { key: 'i' });
    expect(question(2).getAttribute('aria-label')).toBe('Question 2, answered: Ignore');
  });

  it('ignores the keys with a modifier held or when a control inside has focus', () => {
    setup();
    fireEvent.keyDown(question(1), { key: 'y', ctrlKey: true });
    fireEvent.keyDown(question(1), { key: 'y', metaKey: true });
    fireEvent.keyDown(question(1), { key: 'y', altKey: true });
    fireEvent.keyDown(within(question(1)).getByRole('button', { name: 'No' }), { key: 'y' });
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, needs your answer');
  });

  it('moves focus to the next open question, and hands on once none is left', () => {
    const onAnswered = vi.fn();
    setup({ onAnswered });
    act(() => question(2).focus());
    fireEvent.keyDown(question(2), { key: 'y' });
    expect(document.activeElement).toBe(question(1));
    expect(onAnswered).not.toHaveBeenCalled();
    fireEvent.keyDown(question(1), { key: 'y' });
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('a comment as the answer: Edit opens it again, Remove takes it away', () => {
    setup();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Comment' }));
    const box = screen.getByRole('textbox', { name: 'Your comment' });
    fireEvent.change(box, { target: { value: 'Only after the review.' } });
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    expect(screen.queryByRole('textbox', { name: 'Your comment' })).toBeNull();
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, answered: Only after the review.');
    expect(within(question(1)).getByText('Only after the review.')).toBeTruthy();

    fireEvent.click(within(question(1)).getByRole('button', { name: 'Edit' }));
    expect((screen.getByRole('textbox', { name: 'Your comment' }) as HTMLTextAreaElement).value).toBe('Only after the review.');
    fireEvent.click(screen.getByRole('button', { name: /Cancel/ }));
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Remove' }));
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, needs your answer');
  });

  it('in a list with blank lines between its items, the sign stands in for the list number', () => {
    setup({ markdown: '1. Should I deploy to staging?\n\n2. Keep the old flag?' });
    const item = question(1).closest('li')!;
    // The paragraph inside is the question; its item shows no number of its own beside the sign.
    expect(question(1).tagName).toBe('P');
    expect(item.className).toContain('list-none');
    // and lays it out as a block (sign beside the text, answers under it), not as inline text.
    expect(item.className).not.toContain('[&>p]:inline');
  });

  it('offers the agent\'s answer options in place of Yes and No; Comment, You decide and Ignore stay', () => {
    setup({ questions: [{ text: 'Should I deploy to staging?', options: ['Now', 'After the review'] }, 'Keep the old flag?'] });
    const answers = (n: number) => within(within(question(n)).getByRole('toolbar')).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(answers(1)).toEqual(['Now', 'After the review', 'Comment', 'You decide', 'Ignore']);
    expect(answers(2)).toEqual(['Yes', 'No', 'Comment', 'You decide', 'Ignore']);
    // An option is a card button like Yes and No, its key its number.
    const now = within(question(1)).getByRole('button', { name: 'Now' });
    expect(now.className).toBe(within(question(2)).getByRole('button', { name: 'Yes' }).className);
    expect(now.querySelector('kbd')?.textContent).toBe('1');

    fireEvent.click(within(question(1)).getByRole('button', { name: 'After the review' }));
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, answered: After the review');
    expect(within(question(1)).getByText('After the review')).toBeTruthy();
    expect(within(question(1)).getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('picks an option by its number on the focused question; Y and N give nothing there, C and D as on any question', () => {
    setup({ questions: [{ text: 'Should I deploy to staging?', options: ['Now', 'Later', 'Never'] }, 'Keep the old flag?'] });
    fireEvent.keyDown(question(1), { key: 'y' });
    fireEvent.keyDown(question(1), { key: '4' });
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, needs your answer');
    fireEvent.keyDown(question(1), { key: '3' });
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, answered: Never');
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Undo' }));
    fireEvent.keyDown(question(1), { key: 'd' });
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, answered: You decide');
    // A question without options keeps Y and N.
    fireEvent.keyDown(question(2), { key: '1' });
    expect(question(2).getAttribute('aria-label')).toBe('Question 2, needs your answer');
    fireEvent.keyDown(question(2), { key: 'y' });
    expect(question(2).getAttribute('aria-label')).toBe('Question 2, answered: Yes');
  });

  it('shows no controls while nothing can be collected', () => {
    setup({ canCollect: false });
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText(/^Question/)).toBeNull();
  });
});

describe('the keyboard on a question', () => {
  const toolbar = (n: number) => within(question(n)).getByRole('toolbar', { name: `Answer question ${n}` });
  const tabbable = (scope: HTMLElement) => within(scope).getAllByRole('button').filter((button) => button.tabIndex >= 0).map((button) => button.textContent);

  it('is one tab stop for the question and one for its answers; its margin icons take none', () => {
    setup();
    expect(question(1).tabIndex).toBe(0);
    for (const name of ['Comment on this paragraph', 'Explain this paragraph']) {
      expect(within(question(1)).getByRole('button', { name }).tabIndex).toBe(-1);
    }
    expect(tabbable(question(1))).toEqual(['YesY']);
    // A paragraph's margin icons take none either: C and E on the paragraph do what they do.
    const paragraph = screen.getByText('The build is green.').closest('p')!;
    expect(within(paragraph).getAllByRole('button').map((button) => button.tabIndex)).toEqual([-1, -1]);
  });

  it('moves between the answers with the arrow keys, Home and End, wrapping around', () => {
    setup();
    const bar = toolbar(1);
    const focused = () => document.activeElement?.getAttribute('aria-label');
    act(() => within(bar).getByRole('button', { name: 'Yes' }).focus());
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(focused()).toBe('No');
    expect(tabbable(question(1))).toEqual(['NoN']);
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(focused()).toBe('Ignore');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(focused()).toBe('Yes');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(focused()).toBe('Ignore');
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(focused()).toBe('Yes');
    // The keys of the question itself stay with the question.
    fireEvent.keyDown(document.activeElement!, { key: 'n' });
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, needs your answer');
  });
});

describe('where the focus goes', () => {
  it('back on the question after Undo, and after its comment is removed', () => {
    setup();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Yes' }));
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Undo' }));
    expect(document.activeElement).toBe(question(1));

    fireEvent.click(within(question(1)).getByRole('button', { name: 'Comment' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your comment' }), { target: { value: 'Only after the review.' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your comment' }), { key: 'Enter', ctrlKey: true });
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Remove' }));
    expect(document.activeElement).toBe(question(1));
  });

  it('on the paragraph itself after Esc in its comment box and after its comment is removed', () => {
    setup();
    const commentIcon = () => screen.getAllByRole('button', { name: 'Comment on this paragraph' })[0];
    const paragraph = () => screen.getByText('The build is green.').closest('p')!;
    // A click that does not focus the button it pressed, as in Safari.
    fireEvent.click(commentIcon());
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your comment' }), { key: 'Escape' });
    expect(document.activeElement).toBe(paragraph());

    // From the icon focused, as a keyboard reaches it: back on the paragraph, not on the icon out of the tab order.
    act(() => commentIcon().focus());
    fireEvent.click(commentIcon());
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your comment' }), { key: 'Escape' });
    expect(document.activeElement).toBe(paragraph());

    fireEvent.click(commentIcon());
    fireEvent.change(screen.getByRole('textbox', { name: 'Your comment' }), { target: { value: 'Which build?' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your comment' }), { key: 'Enter', ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(document.activeElement).toBe(paragraph());
  });
});

describe('the comment box', () => {
  it('takes Esc for itself, closes and keeps what was typed', () => {
    setup();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Comment' }));
    const box = screen.getByRole('textbox', { name: 'Your comment' });
    fireEvent.change(box, { target: { value: 'half a thought' } });
    // fireEvent returns false when the handler prevented the default, so useChatShortcuts leaves the turn alone.
    expect(fireEvent.keyDown(box, { key: 'Escape' })).toBe(false);
    expect(screen.queryByRole('textbox', { name: 'Your comment' })).toBeNull();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Comment' }));
    expect((screen.getByRole('textbox', { name: 'Your comment' }) as HTMLTextAreaElement).value).toBe('half a thought');
  });

  it('opens on what was typed with the caret at its end, so typing goes on from there', () => {
    setup();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Comment' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your comment' }), { target: { value: 'half a thought' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your comment' }), { key: 'Escape' });
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Comment' }));
    const box = screen.getByRole('textbox', { name: 'Your comment' }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual(['half a thought'.length, 'half a thought'.length]);
  });

  it('takes the focus when it is opened, not when it shows again', () => {
    const sessionId = setup();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Comment' }));
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Your comment' }));
    // The chat shows again, as when its pane is opened again: the box is there and the focus stays where it is.
    cleanup();
    render(<Chat sessionId={sessionId} />);
    expect(screen.getByRole('textbox', { name: 'Your comment' })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it('names its passage on one line, cut short with the whole passage in its title', () => {
    const sessionId = setup();
    const quote = 'The build is green.';
    act(() => dispatchReply(sessionId, { type: 'startEdit', at: { messageId: 'm1', block: 0, offset: 0, quote, question: null } }));
    const line = screen.getByText(`On “${quote}”`);
    expect(line.getAttribute('title')).toBe(quote);
    expect(line.className.split(' ')).toEqual(expect.arrayContaining(['block', 'min-w-0', 'truncate']));
  });

  it('refuses an empty comment', () => {
    setup();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Comment' }));
    const box = screen.getByRole('textbox', { name: 'Your comment' });
    fireEvent.change(box, { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: /Add comment/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(screen.getByRole('textbox', { name: 'Your comment' })).toBeTruthy();
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, needs your answer');
  });
});

describe('the margin of a paragraph', () => {
  it('offers Comment and Explain on every block; Explain adds the block to the reply, with Undo, and the focus on the block', () => {
    const sessionId = setup();
    expect(screen.getAllByRole('button', { name: 'Comment on this paragraph' })).toHaveLength(3);
    fireEvent.click(screen.getAllByRole('button', { name: 'Explain this paragraph' })[0]);
    expect(readReply(sessionId).items).toEqual([expect.objectContaining({ kind: 'explain', block: 0, offset: 0, quote: 'The build is green.', question: null })]);
    const paragraph = screen.getByText('The build is green.').closest('p')!;
    expect(within(paragraph).getByText('Explain')).toBeTruthy();
    fireEvent.click(within(paragraph).getByRole('button', { name: 'Undo' }));
    expect(readReply(sessionId).items).toEqual([]);
    expect(document.activeElement).toBe(paragraph);
  });

  it('are the cockpit\'s small ghost icon buttons', () => {
    setup();
    for (const name of ['Comment on this paragraph', 'Explain this paragraph']) {
      const classes = screen.getAllByRole('button', { name })[0].className.split(' ');
      expect(classes).toEqual(expect.arrayContaining(cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' })).split(' ')));
    }
  });

  it('shows on a touch screen when the paragraph is tapped', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }));
    try {
      setup();
      fireEvent.click(screen.getByText('The build is green.'));
      const icons = screen.getAllByRole('button', { name: 'Explain this paragraph' })[0].parentElement!;
      expect(icons.className.split(' ')).toEqual(expect.arrayContaining(['pointer-events-auto', 'opacity-100']));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('on a touch screen, stand in a row under the tapped paragraph\'s text, and take no room under any other', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }));
    try {
      setup();
      fireEvent.click(screen.getByText('The build is green.'));
      const [tapped, other] = screen.getAllByRole('button', { name: 'Explain this paragraph' }).map((button) => button.parentElement!);
      const classes = (icons: HTMLElement) => icons.className.split(' ');
      // In the flow after the text, so they cover none of it.
      expect(screen.getByText('The build is green.').compareDocumentPosition(tapped) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(classes(tapped)).toEqual(expect.arrayContaining(['pointer-coarse:static', 'pointer-coarse:flex']));
      expect(classes(tapped)).not.toContain('pointer-coarse:hidden');
      expect(classes(other)).toContain('pointer-coarse:hidden');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('takes the pointer only while shown, so the hidden icons of the next block never cover a block\'s own', () => {
    setup();
    // The icons stand in a column taller than a one-line paragraph, beside the block under it.
    const icons = screen.getAllByRole('button', { name: 'Explain this paragraph' })[0].parentElement!;
    expect(icons.className.split(' ')).toContain('pointer-events-none');
    const shown = cssRules().filter((rule) => rule.selector.endsWith('> [data-reply-margin]'));
    expect(shown.length).toBeGreaterThan(0);
    for (const rule of shown) expect(rule.body).toMatch(/pointer-events:\s*auto/);
  });

  it('comments on the whole paragraph: the comment shows under it with Edit and Remove', () => {
    const sessionId = setup();
    fireEvent.click(screen.getAllByRole('button', { name: 'Comment on this paragraph' })[0]);
    expect(screen.getByText('On “The build is green.”')).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Your comment' });
    fireEvent.change(box, { target: { value: 'Which build?' } });
    fireEvent.click(screen.getByRole('button', { name: /Add comment/ }));
    expect(screen.getByText('Which build?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  });

  it('lists a comment on a passage under its paragraph with the passage, to edit or remove by keyboard too', () => {
    const sessionId = setup();
    act(() => dispatchReply(sessionId, { type: 'startEdit', at: { messageId: 'm1', block: 0, offset: 4, quote: 'build', question: null } }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your comment' }), { target: { value: 'the nightly one' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your comment' }), { key: 'Enter', ctrlKey: true });
    const paragraph = screen.getByText('The build is green.').closest('p')!;
    expect(within(paragraph).getByText('the nightly one')).toBeTruthy();
    expect(within(paragraph).getByText('“build”')).toBeTruthy();

    fireEvent.click(within(paragraph).getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Your comment' }) as HTMLTextAreaElement;
    expect(box.value).toBe('the nightly one');
    expect(screen.getByText('On “build”')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'the weekly one' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(within(paragraph).getByText('the weekly one')).toBeTruthy();

    fireEvent.click(within(paragraph).getByRole('button', { name: 'Remove' }));
    expect(within(paragraph).queryByText('the weekly one')).toBeNull();
  });

  it('leaves out a paragraph that is only an image: it has no words to comment on', () => {
    setup({ markdown: '![A chart](data:image/png;base64,AAAA)\n\nThe build is green.', questions: [], safe: false });
    expect(screen.getByRole('img', { name: 'A chart' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Comment on this paragraph' })).toHaveLength(1);
  });

  it('renders the plain paragraph without the reply around it', () => {
    render(<Streamdown mode="static" components={replyComponents} rehypePlugins={[...replyRehypePlugins, rehypeReplyBlocks(asked(QUESTIONS))]}>{MESSAGE}</Streamdown>);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('The build is green.').tagName).toBe('P');
  });
});

/** The rules of index.css, one selector each, with their bodies; the ones inside an at-rule too. */
function cssRules(): Array<{ selector: string; body: string }> {
  const css = readFileSync(join(import.meta.dirname, '..', '..', 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ selector: match[1].trim(), body: match[2] }));
}

/** The pointer on an element: it and every element around it are hovered, as :hover holds them. */
function hover(element: Element | null) {
  document.querySelectorAll('[data-test-hover]').forEach((hovered) => hovered.removeAttribute('data-test-hover'));
  for (let at = element; at; at = at.parentElement) at.setAttribute('data-test-hover', '');
}

/** The elements index.css shows a state on (a rule whose body sets the property), with :hover read as hover() set it. */
function styled(property: RegExp, selectorPart: string): Element[] {
  // jsdom keeps no keyboard modality: every focus counts as visible.
  const selectors = cssRules().filter((rule) => rule.selector.includes(selectorPart) && property.test(rule.body)).map((rule) => rule.selector.replaceAll(':hover', '[data-test-hover]').replaceAll(':focus-visible', ':focus'));
  expect(selectors.length).toBeGreaterThan(0);
  return [...new Set(selectors.flatMap((selector) => [...document.querySelectorAll(selector)]))];
}

describe('the margin of a block nested in a list item', () => {
  const NESTED = ['1. Prepare the release', '   - Write the notes', '   - Tag the commit', '2. Ship it'].join('\n');
  const block = (text: string) => screen.getByText(text).closest('[data-reply-part]')!;
  const margin = (text: string) => block(text).querySelector(':scope > [data-reply-margin]')!;
  const shownMargins = () => styled(/opacity:\s*1/, '[data-reply-margin]');

  it('shows only the icons of the innermost block under the pointer', () => {
    setup({ markdown: NESTED, questions: [] });
    hover(screen.getByText('Write the notes'));
    expect(shownMargins()).toEqual([margin('Write the notes')]);
    hover(screen.getByText('Prepare the release'));
    expect(shownMargins()).toEqual([margin('Prepare the release')]);
  });

  it('shows only the icons of the innermost block holding the focus', () => {
    setup({ markdown: NESTED, questions: [] });
    within(margin('Tag the commit') as HTMLElement).getByRole('button', { name: 'Comment on this paragraph' }).focus();
    expect(shownMargins()).toEqual([margin('Tag the commit')]);
  });

  it('bands only the innermost block under the pointer', () => {
    setup({ markdown: NESTED, questions: [] });
    hover(screen.getByText('Write the notes'));
    expect(styled(/background-color:\s*var\(--color-v2-band\)/, '[data-reply-part')).toEqual([block('Write the notes')]);
  });

  it('places a nested block\'s icons in the message\'s margin: it knows its distance from the message\'s start', () => {
    const left = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { left: this.hasAttribute('data-chat-item') ? 100 : this.closest('ul') ? 148 : 124 } as DOMRect;
    });
    try {
      setup({ markdown: NESTED, questions: [] });
      expect((block('Write the notes') as HTMLElement).style.getPropertyValue('--reply-inset')).toBe('48px');
      expect((block('Prepare the release') as HTMLElement).style.getPropertyValue('--reply-inset')).toBe('24px');
    } finally {
      left.mockRestore();
    }
    const placed = cssRules().find((rule) => rule.selector.endsWith('[data-reply-margin]') && /right:/.test(rule.body));
    expect(placed?.body).toMatch(/right:\s*calc\(100% \+ var\(--reply-inset\)\)/);
    // The block's hover area reaches across to the margin, so the pointer on its way to the icons never leaves it.
    const reach = cssRules().find((rule) => rule.selector.endsWith('[data-reply-part]::before'));
    expect(reach?.body).toMatch(/width:\s*calc\(var\(--reply-inset\) \+ var\(--pad-chat-margin\)\)/);
  });
});

describe('a list item of two paragraphs', () => {
  const LOOSE = ['1. Prepare the release', '', '   Everything that has to happen before the tag.', '', '2. Ship it'].join('\n');
  const TIGHT = ['1. Prepare the release', '2. Ship it'].join('\n');
  const block = (text: string) => screen.getByText(text).closest('[data-reply-part]')!;
  const margin = (text: string) => block(text).querySelector(':scope > [data-reply-margin]')!;
  /** The elements index.css makes blocks of inside a list item, past Streamdown's inline paragraphs. */
  const ownLines = () => styled(/display:\s*block/, '[data-streamdown="list-item"]');

  it('starts the second paragraph on its own line, the first stays beside the list number', () => {
    setup({ markdown: LOOSE, questions: [] });
    expect(block('Everything that has to happen before the tag.').tagName).toBe('P');
    expect(ownLines()).toEqual([block('Everything that has to happen before the tag.')]);
  });

  it('leaves a tight list as it is', () => {
    setup({ markdown: TIGHT, questions: [] });
    expect(ownLines()).toEqual([]);
  });

  it('lines the second paragraph up with the item\'s text, past the list number', () => {
    const rect = (left: number) => ({ left, top: 0, right: left, bottom: 0, width: 0, height: 0, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;
    const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return rect(this.tagName === 'LI' ? 100 : 0);
    });
    // The first paragraph's first line starts after the number; a line it wraps onto would start at the item's edge.
    const lines = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      const list = this.textContent?.startsWith('Prepare') ? [rect(115), rect(100)] : [];
      return Object.assign(list, { item: (i: number) => list[i] ?? null }) as unknown as DOMRectList;
    });
    try {
      setup({ markdown: LOOSE, questions: [] });
      expect((block('Everything that has to happen before the tag.') as HTMLElement).style.getPropertyValue('--reply-item-indent')).toBe('15px');
    } finally {
      box.mockRestore();
      lines.mockRestore();
    }
    const indent = cssRules().find((rule) => rule.selector.includes('[data-streamdown="list-item"]') && /display:\s*block/.test(rule.body));
    expect(indent?.body).toMatch(/margin-inline-start:\s*var\(--reply-item-indent\)/);
  });

  it('gives each paragraph its own margin icons, shown only for the one under the pointer', () => {
    setup({ markdown: LOOSE, questions: [] });
    const shownMargins = () => styled(/opacity:\s*1/, '[data-reply-margin]');
    hover(screen.getByText('Everything that has to happen before the tag.'));
    expect(shownMargins()).toEqual([margin('Everything that has to happen before the tag.')]);
    hover(screen.getByText('Prepare the release'));
    expect(shownMargins()).toEqual([margin('Prepare the release')]);
  });
});

describe('the blocks of a message as one tab stop', () => {
  const parts = () => Array.from(document.querySelectorAll<HTMLElement>('[data-chat-item="m1"] [data-reply-part]'));
  const stops = () => parts().filter((part) => part.tabIndex === 0);
  const paragraph = () => screen.getByText('The build is green.').closest('p')!;
  const key = (element: Element, init: Parameters<typeof fireEvent.keyDown>[1]) => fireEvent.keyDown(element, init);

  it('is the first open question, every other block out of the tab order', () => {
    setup();
    expect(stops()).toEqual([question(1)]);
    expect(paragraph().tabIndex).toBe(-1);
  });

  it('is the first block of a message without open questions', () => {
    setup({ markdown: 'One.\n\nTwo.', questions: [] });
    expect(stops()).toEqual([screen.getByText('One.').closest('p')]);
  });

  it('moves with ↓, ↑, Home and End, and the tab stop moves along', () => {
    setup();
    act(() => paragraph().focus());
    expect(key(paragraph(), { key: 'ArrowDown' })).toBe(false);
    expect(document.activeElement).toBe(question(1));
    expect(stops()).toEqual([question(1)]);
    key(question(1), { key: 'End' });
    expect(document.activeElement).toBe(question(2));
    expect(stops()).toEqual([question(2)]);
    key(question(2), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(question(1));
    key(question(1), { key: 'Home' });
    expect(document.activeElement).toBe(paragraph());
    expect(stops()).toEqual([paragraph()]);
    // ↑ on the first block stays there and is left to the view, which scrolls.
    expect(key(paragraph(), { key: 'ArrowUp' })).toBe(true);
    expect(document.activeElement).toBe(paragraph());
    act(() => question(2).focus());
    expect(key(question(2), { key: 'End' })).toBe(true);
    expect(key(question(2), { key: 'ArrowDown' })).toBe(true);
  });

  it('leaves E, C and the arrows alone on a paragraph a click focused; a question still answers by key', () => {
    const sessionId = setup();
    // A click focuses the paragraph without the keyboard's focus mark.
    const matches = Element.prototype.matches;
    const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':focus-visible' ? false : matches.call(this, selector);
    });
    try {
      act(() => paragraph().focus());
      for (const name of ['e', 'c', 'ArrowDown', 'End']) expect(key(paragraph(), { key: name })).toBe(true);
      expect(document.activeElement).toBe(paragraph());
      expect(readReply(sessionId).items).toEqual([]);
      expect(screen.queryByRole('textbox', { name: 'Your comment' })).toBeNull();
      act(() => question(1).focus());
      key(question(1), { key: 'y' });
      expect(question(1).getAttribute('aria-label')).toBe('Question 1, answered: Yes');
    } finally {
      spy.mockRestore();
    }
  });

  it('reveals the block it moves to', () => {
    const reveal = vi.fn(focusOnly);
    setup({ reveal });
    act(() => paragraph().focus());
    key(paragraph(), { key: 'ArrowDown' });
    expect(reveal).toHaveBeenLastCalledWith(question(1));
  });

  it('reveals the next open question after an answer', () => {
    const reveal = vi.fn(focusOnly);
    setup({ reveal });
    act(() => question(1).focus());
    key(question(1), { key: 'y' });
    expect(reveal).toHaveBeenLastCalledWith(question(2));
    expect(document.activeElement).toBe(question(2));
  });

  it('E adds the paragraph to the reply as an Explain', () => {
    const sessionId = setup();
    act(() => paragraph().focus());
    expect(key(paragraph(), { key: 'e' })).toBe(false);
    expect(readReply(sessionId).items).toEqual([expect.objectContaining({ kind: 'explain', block: 0, quote: 'The build is green.' })]);
    expect(within(paragraph()).getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(document.activeElement).toBe(paragraph());
    // Once only, however often E is pressed.
    key(paragraph(), { key: 'E' });
    expect(readReply(sessionId).items).toHaveLength(1);
  });

  it('E on a question adds an Explain and leaves the question open with its answers', () => {
    const sessionId = setup();
    act(() => question(1).focus());
    key(question(1), { key: 'e' });
    expect(readReply(sessionId).items).toEqual([expect.objectContaining({ kind: 'explain', question: null, quote: 'Should I deploy to staging?' })]);
    expect(question(1).getAttribute('aria-label')).toBe('Question 1, needs your answer');
    expect(within(question(1)).getByRole('toolbar')).toBeTruthy();
    expect(within(question(1)).getByText('Explain')).toBeTruthy();
  });

  it('E with a modifier held does nothing', () => {
    const sessionId = setup();
    for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) key(paragraph(), { key: 'e', [modifier]: true });
    expect(readReply(sessionId).items).toEqual([]);
  });

  it('leaves E and the arrows to the comment box typed in', () => {
    const sessionId = setup();
    act(() => paragraph().focus());
    key(paragraph(), { key: 'c' });
    const box = screen.getByRole('textbox', { name: 'Your comment' });
    for (const name of ['e', 'ArrowUp', 'ArrowDown']) expect(key(box, { key: name })).toBe(true);
    expect(document.activeElement).toBe(box);
    expect(readReply(sessionId).items).toEqual([]);
  });

  it('C on a paragraph opens its comment box', () => {
    setup();
    act(() => paragraph().focus());
    key(paragraph(), { key: 'c' });
    expect(screen.getByText('On “The build is green.”')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Your comment' }));
  });

  it('leaves ↓ on an answer button to the button: the blocks stay, the toolbar\'s ← → still move', () => {
    setup();
    const yes = within(question(1)).getByRole('button', { name: 'Yes' });
    act(() => yes.focus());
    key(yes, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(yes);
    key(yes, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(within(question(1)).getByRole('button', { name: 'No' }));
  });

  it('takes the controls of every other block out of the tab order: answers and Undo too', () => {
    setup();
    const tabbable = (scope: HTMLElement) => within(scope).queryAllByRole('button').filter((button) => button.tabIndex >= 0);
    expect(tabbable(question(2))).toEqual([]);
    expect(tabbable(question(1)).map((button) => button.getAttribute('aria-label'))).toEqual(['Yes']);
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Yes' }));
    // The focus went on to question 2, the stop now: question 1's Undo leaves the tab order.
    expect(stops()).toEqual([question(2)]);
    expect(within(question(1)).getByRole('button', { name: 'Undo' }).tabIndex).toBe(-1);
    for (const icon of screen.getAllByRole('button', { name: /this paragraph$/ })) expect(icon.tabIndex).toBe(-1);
  });

  it('bands only the block holding the focus', () => {
    setup({ markdown: 'One.\n\nTwo.', questions: [] });
    const two = screen.getByText('Two.').closest('p')!;
    act(() => two.focus());
    expect(styled(/background-color:\s*var\(--color-v2-band\)/, '[data-reply-part')).toEqual([two]);
  });
});
