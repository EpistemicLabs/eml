// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Streamdown } from 'streamdown';

import { replyRehypePlugins } from './reply-markdown';
import { BLOCK_ATTR, OPTIONS_ATTR, QUESTION_ATTR, rehypeReplyBlocks } from './reply-blocks';
import type { AskedQuestion } from './turn-end-line';

/** A static message as the chat renders it: Streamdown's own plugins, then the reply step. */
const render = (markdown: string, questions?: Array<string | AskedQuestion> | null) =>
  renderToStaticMarkup(<Streamdown mode="static" rehypePlugins={[...replyRehypePlugins, rehypeReplyBlocks(questions && questions.map((one) => (typeof one === 'string' ? { text: one, options: [] } : one)))]}>{markdown}</Streamdown>);

const doc = (html: string) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
};
const blockTexts = (root: Element) => Array.from(root.querySelectorAll(`[${BLOCK_ATTR}]`)).map((el) => [el.getAttribute(BLOCK_ATTR), el.textContent?.trim()]);
const questionTexts = (root: Element) => Array.from(root.querySelectorAll(`[${QUESTION_ATTR}]`)).map((el) => [el.getAttribute(QUESTION_ATTR), el.textContent?.trim()]);

const MESSAGE = [
  'The tests pass.',
  '',
  'Two questions:',
  '',
  '1. Should I deploy to **prod**?',
  '2. Keep the old `flag`?',
  '',
  '- a point',
  '',
  '  with a second paragraph',
  '',
  'Closing words?',
].join('\n');

describe('rehypeReplyBlocks', () => {
  it('Streamdown static mode hands the step the whole message as one tree', () => {
    let trees = 0;
    const count = () => () => { trees += 1; };
    renderToStaticMarkup(<Streamdown mode="static" rehypePlugins={[count]}>{MESSAGE}</Streamdown>);
    expect(trees).toBe(1);
  });

  it('numbers the blocks across the whole message: every paragraph, and every list item without one', () => {
    expect(blockTexts(doc(render(MESSAGE)))).toEqual([
      ['0', 'The tests pass.'],
      ['1', 'Two questions:'],
      ['2', 'Should I deploy to prod?'],
      ['3', 'Keep the old flag?'],
      ['4', 'a point'],
      ['5', 'with a second paragraph'],
      ['6', 'Closing words?'],
    ]);
  });

  it('marks nothing as a question for a message that has no say in it', () => {
    const root = doc(render(MESSAGE));
    expect(questionTexts(root)).toEqual([]);
    expect(root.querySelector('[data-reply-unplaced]')).toBeNull();
  });

  it('marks the blocks the questions match, numbered as the agent asked them', () => {
    const root = doc(render(MESSAGE, ['Keep the old flag?', 'Should I deploy to prod?']));
    expect(questionTexts(root)).toEqual([['2', 'Should I deploy to prod?'], ['1', 'Keep the old flag?']]);
  });

  it('lists the questions no block matches under the message, answerable like the others', () => {
    const root = doc(render(MESSAGE, ['Should I deploy to prod?', 'Should the logo be blue?']));
    const unplaced = root.querySelector('ol[data-reply-unplaced]');
    expect(unplaced).not.toBeNull();
    expect(unplaced!.parentElement?.lastElementChild).toBe(unplaced);
    expect(unplaced!.previousElementSibling?.textContent).toBe('Closing words?');
    const items = Array.from(unplaced!.querySelectorAll('li'));
    expect(items.map((li) => [li.getAttribute(BLOCK_ATTR), li.getAttribute(QUESTION_ATTR), li.textContent])).toEqual([['7', '2', 'Should the logo be blue?']]);
  });

  it('gives a question its answer options, placed or listed under the message', () => {
    const root = doc(render(MESSAGE, [{ text: 'Should I deploy to prod?', options: ['Now', 'Tomorrow'] }, 'Keep the old flag?', { text: 'Which colour?', options: ['Blue', 'Green'] }]));
    const options = (n: number) => root.querySelector(`[${QUESTION_ATTR}="${n}"]`)?.getAttribute(OPTIONS_ATTR);
    expect(options(1)).toBe(JSON.stringify(['Now', 'Tomorrow']));
    expect(options(2)).toBeNull();
    expect(options(3)).toBe(JSON.stringify(['Blue', 'Green']));
  });

  it('without an end_turn call, takes the blocks that end in a question mark', () => {
    expect(questionTexts(doc(render(MESSAGE, null)))).toEqual([
      ['1', 'Should I deploy to prod?'],
      ['2', 'Keep the old flag?'],
      ['3', 'Closing words?'],
    ]);
  });

  it('each message gets its own questions, though Streamdown reuses processors across renders', () => {
    expect(questionTexts(doc(render('Deploy now?\n\nKeep it?', ['Deploy now?'])))).toEqual([['1', 'Deploy now?']]);
    expect(questionTexts(doc(render('Deploy now?\n\nKeep it?', ['Keep it?'])))).toEqual([['1', 'Keep it?']]);
    expect(questionTexts(doc(render('Deploy now?\n\nKeep it?')))).toEqual([]);
  });

  it('leaves code blocks and tables alone', () => {
    const markdown = ['Intro?', '', '```', 'is this code?', '```', '', '| a | b |', '| - | - |', '| cell? | x |', '', 'After?'].join('\n');
    const root = doc(render(markdown, null));
    expect(blockTexts(root)).toEqual([['0', 'Intro?'], ['1', 'After?']]);
    expect(root.querySelector(`pre [${BLOCK_ATTR}], table [${BLOCK_ATTR}], pre[${BLOCK_ATTR}], table[${BLOCK_ATTR}]`)).toBeNull();
  });
});
