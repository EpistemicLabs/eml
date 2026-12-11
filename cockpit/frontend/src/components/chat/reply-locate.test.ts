// @vitest-environment jsdom
// Finding a reply's passage in the rendered conversation, marking comments and hitting them.
import { afterEach, describe, expect, it } from 'vitest';

import { COMMENT_HIGHLIGHT, commentAt, findTextRange, locatePassage, paintComments, selectionAnchor } from './reply-locate';

function page(html: string): Element {
  document.body.innerHTML = `<div role="log">${html}</div>`;
  return document.querySelector('[role="log"]')!;
}

const message = (id: string, blocks: string[]) =>
  `<div data-chat-item="${id}">${blocks.map((block, n) => `<p data-reply-block="${n}">${block}</p>`).join('')}</div>`;

function select(startNode: Node, start: number, endNode: Node, end: number): Selection {
  const range = document.createRange();
  range.setStart(startNode, start);
  range.setEnd(endNode, end);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

const comment = (id: string, messageId: string, block: number, quote: string) => ({ id, messageId, block, quote, question: null });

type Globals = { CSS: { highlights?: unknown }; Highlight?: unknown };

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  delete (globalThis as unknown as Globals).CSS.highlights;
  delete (window as unknown as Globals).Highlight;
  document.body.innerHTML = '';
});

describe('findTextRange', () => {
  it('covers a quote that runs across <strong> and <code>', () => {
    const log = page(message('m1', ['The <strong>runner</strong> starts a <code>step</code> once its dependencies close.']));
    const range = findTextRange(log, 'runner starts a step once')!;
    expect(range.toString()).toBe('runner starts a step once');
    expect(range.startContainer.parentElement!.tagName).toBe('STRONG');
  });

  it('ignores whitespace differences between the quote and the page', () => {
    const log = page(message('m1', ['Each   task\nkeeps its own draft.']));
    expect(findTextRange(log, 'task keeps\n its   own')!.toString()).toBe('task\nkeeps its own');
  });

  it('finds a quote that spans two blocks', () => {
    const log = page(message('m1', ['First block ends here.', 'Second block starts here.']));
    expect(findTextRange(log, 'ends here.\nSecond block')!.toString()).toBe('ends here.Second block');
  });

  it('is null for text that is not there or a blank quote', () => {
    const log = page(message('m1', ['Each task keeps its own draft.']));
    expect(findTextRange(log, 'missing words')).toBeNull();
    expect(findTextRange(log, '   ')).toBeNull();
  });

  it('skips the text of controls inside a message', () => {
    const log = page(message('m1', ['Ship it? <button>Yes</button> Yes, ship it.']));
    expect(findTextRange(log, 'Yes, ship')!.startContainer.parentElement!.tagName).toBe('P');
  });
});

describe('selectionAnchor', () => {
  it('anchors a selection to its message, block, start offset and collapsed text', () => {
    const log = page(message('m1', ['Intro line.', 'The <strong>runner</strong> starts\na step.']));
    const strong = log.querySelector('strong')!.firstChild!;
    const tail = log.querySelector('strong')!.nextSibling!;
    const anchor = selectionAnchor(log, select(strong, 0, tail, 9));
    expect(anchor).toEqual({ messageId: 'm1', block: 1, offset: 4, quote: 'runner starts a' });
  });

  it('is null for a collapsed selection or one outside the log', () => {
    const log = page(message('m1', ['Intro line.']));
    const text = log.querySelector('p')!.firstChild!;
    expect(selectionAnchor(log, select(text, 2, text, 2))).toBeNull();
    const outside = document.createElement('p');
    outside.textContent = 'elsewhere';
    document.body.append(outside);
    expect(selectionAnchor(log, select(outside.firstChild!, 0, outside.firstChild!, 4))).toBeNull();
  });

  it('takes the first block a selection reaches when it starts outside any block', () => {
    const log = page('<div data-chat-item="m1"><h2>Heading</h2><p data-reply-block="0">Body text.</p></div>');
    const heading = log.querySelector('h2')!.firstChild!;
    const body = log.querySelector('p')!.firstChild!;
    expect(selectionAnchor(log, select(heading, 0, body, 4))).toMatchObject({ messageId: 'm1', block: 0, offset: 0, quote: 'HeadingBody' });
  });
});

describe('locatePassage', () => {
  it('finds the passage in its own block', () => {
    const log = page(message('m1', ['Alpha one.', 'Beta two.']));
    const found = locatePassage(log, { messageId: 'm1', block: 1, quote: 'Beta' })!;
    expect(found.element).toBe(log.querySelector('[data-reply-block="1"]'));
    expect(found.range!.toString()).toBe('Beta');
  });

  it('searches the latest message holding the quote when its block is gone', () => {
    const log = page(message('m1', ['Shared sentence.']) + message('m2', ['Other.', 'Shared sentence.']));
    const found = locatePassage(log, { messageId: 'old', block: 0, quote: 'Shared sentence.' })!;
    expect(found.element).toBe(log.querySelector('[data-chat-item="m2"] [data-reply-block="1"]'));
  });

  it('finds a cut quote by the text before its trailing …', () => {
    const log = page(message('m1', ['A long passage about the release plan and its steps.']));
    const found = locatePassage(log, { messageId: 'gone', block: 3, quote: 'A long passage about the…' })!;
    expect(found.range!.toString()).toBe('A long passage about the');
  });

  it('searches only messages before the given element', () => {
    const log = page(message('m1', ['Quoted text.']) + message('m2', ['Quoted text.']));
    const found = locatePassage(log, { messageId: 'gone', block: 0, quote: 'Quoted text.' }, log.querySelector('[data-chat-item="m2"] p')!)!;
    expect(found.element.closest('[data-chat-item]')!.getAttribute('data-chat-item')).toBe('m1');
  });

  it('falls back to the block without a range, and is null when nothing is there', () => {
    const log = page(message('m1', ['Changed wording.']));
    expect(locatePassage(log, { messageId: 'm1', block: 0, quote: 'Old wording' })).toEqual({ element: log.querySelector('p'), range: null });
    expect(locatePassage(log, { messageId: 'gone', block: 0, quote: 'Old wording' })).toBeNull();
  });
});

describe('paintComments', () => {
  it('does nothing without the CSS Highlight API', () => {
    const log = page(message('m1', ['Alpha one.']));
    expect(() => paintComments(log, [comment('c1', 'm1', 0, 'Alpha')])).not.toThrow();
  });

  it('marks commented passages and leaves question answers unmarked', () => {
    const registry = new Map<string, { ranges: Range[] }>();
    (globalThis as unknown as Globals).CSS.highlights = registry;
    (window as unknown as Globals).Highlight = class { ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges; } };
    const log = page(message('m1', ['Alpha one.', 'Beta two?']));
    paintComments(log, [comment('c1', 'm1', 0, 'Alpha'), { ...comment('q1', 'm1', 1, 'Beta two?'), question: 1 }]);
    expect(registry.get(COMMENT_HIGHLIGHT)!.ranges.map(String)).toEqual(['Alpha']);

    paintComments(log, []);
    expect(registry.has(COMMENT_HIGHLIGHT)).toBe(false);
  });

  it('keeps the marks of two conversations side by side, and drops those of one that left the page', () => {
    const registry = new Map<string, { ranges: Range[] }>();
    (globalThis as unknown as Globals).CSS.highlights = registry;
    (window as unknown as Globals).Highlight = class { ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges; } };
    document.body.innerHTML = `<div role="log" id="a">${message('m1', ['Alpha one.'])}</div><div role="log" id="b">${message('m2', ['Beta two.'])}</div>`;
    const [a, b] = [document.getElementById('a')!, document.getElementById('b')!];
    paintComments(a, [comment('c1', 'm1', 0, 'Alpha')]);
    paintComments(b, [comment('c2', 'm2', 0, 'Beta')]);
    expect(registry.get(COMMENT_HIGHLIGHT)!.ranges.map(String)).toEqual(['Alpha', 'Beta']);

    a.remove();
    paintComments(b, [comment('c2', 'm2', 0, 'Beta')]);
    expect(registry.get(COMMENT_HIGHLIGHT)!.ranges.map(String)).toEqual(['Beta']);
    paintComments(b, []);
    expect(registry.has(COMMENT_HIGHLIGHT)).toBe(false);
  });
});

describe('commentAt', () => {
  it('returns the comment whose passage is under the point', () => {
    const log = page(message('m1', ['Alpha one.', 'Beta two.']));
    const original = Range.prototype.getClientRects;
    Range.prototype.getClientRects = function (this: Range) {
      const top = this.toString() === 'Beta' ? 40 : 0;
      return [{ left: 0, right: 50, top, bottom: top + 20 }] as unknown as DOMRectList;
    };
    try {
      const items = [comment('c1', 'm1', 0, 'Alpha'), comment('c2', 'm1', 1, 'Beta')];
      expect(commentAt(log, items, 10, 50)?.id).toBe('c2');
      expect(commentAt(log, items, 10, 10)?.id).toBe('c1');
      expect(commentAt(log, items, 100, 10)).toBeNull();
    } finally {
      Range.prototype.getClientRects = original;
    }
  });
});
