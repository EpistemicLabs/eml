// The blocks of an agent's message, numbered so a reply can point at them, and the questions among them marked.
// A rehype step after the sanitizer (like rehypeFileRefs), so the attributes it adds are its own. Every paragraph
// and every list item without a paragraph of its own is a block, numbered in document order across the whole
// message; code blocks and tables are not. Streamdown's static mode hands a rehype step the whole message as one
// tree (reply-blocks.test.tsx holds it), so the numbers run across the message without a custom
// parseMarkdownIntoBlocksFn. Streaming mode renders block by block: the step is for static messages only.
import { namedStep, type HastNode } from '@/lib/rehype';

import { fallbackQuestions, matchQuestions } from './reply-questions';
import type { AskedQuestion } from './turn-end-line';

/** The attribute every block carries: its index in the message. */
export const BLOCK_ATTR = 'data-reply-block';
/** The attribute a question's block carries: the question's number, 1-based, as the agent asked it. */
export const QUESTION_ATTR = 'data-reply-question';
/** The attribute of a question the agent gave answer options for: the options' labels, as a JSON array. */
export const OPTIONS_ATTR = 'data-reply-options';
/**
 * The attribute of a question the chat only guessed from its "?" (the turn named no questions): it is not known to be a
 * yes/no question, so it offers Comment only (Dominik, onboarding test 2026-12-09).
 */
export const GUESSED_ATTR = 'data-reply-guessed';
/** The attribute of the list under the message that holds the questions no block matches. */
export const UNPLACED_ATTR = 'data-reply-unplaced';

/** The same attributes as HAST properties. */
const BLOCK_PROP = 'dataReplyBlock';
const QUESTION_PROP = 'dataReplyQuestion';
const OPTIONS_PROP = 'dataReplyOptions';
const UNPLACED_PROP = 'dataReplyUnplaced';
const GUESSED_PROP = 'dataReplyGuessed';

/** Copied or read as they are: no block inside. */
const SKIPPED = new Set(['pre', 'table']);
/** Blocks of their own, so their text is not part of the item around them. */
const NESTED = new Set(['ul', 'ol', 'p']);

const isElement = (node: HastNode, tag?: string): boolean => node.type === 'element' && (!tag || node.tagName === tag);

/** A block's own text, without that of the blocks nested in it, in single spaces. */
export function ownText(node: HastNode): string {
  const parts: string[] = [];
  const visit = (current: HastNode) => {
    if (current.type === 'text') parts.push(current.value ?? '');
    for (const child of current.children ?? []) {
      if (isElement(child) && NESTED.has(child.tagName ?? '')) continue;
      visit(child);
    }
  };
  visit(node);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

/** A list item whose own paragraph is a question, as in a list with blank lines between its items. */
export function holdsQuestion(node: HastNode | undefined): boolean {
  return !!node?.children?.some((child) => isElement(child, 'p') && child.properties?.[QUESTION_PROP] !== undefined);
}

function collectBlocks(tree: HastNode): HastNode[] {
  const blocks: HastNode[] = [];
  const visit = (node: HastNode) => {
    if (isElement(node) && SKIPPED.has(node.tagName ?? '')) return;
    if (isElement(node, 'p') || (isElement(node, 'li') && !node.children?.some((child) => isElement(child, 'p')))) blocks.push(node);
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  return blocks;
}

const stamp = (node: HastNode, props: Record<string, string>) => {
  node.properties = { ...node.properties, ...props };
};

/**
 * A rehype plugin that numbers the message's blocks and marks its questions. `questions`: the end_turn call's
 * questions, matched to the blocks by their text, each carrying its answer options; the ones no block matches are
 * listed under the message, one item each, numbered on as blocks and answerable like the others. null: the turn made no call, so the blocks ending in "?" are the
 * questions, numbered in order. undefined: a message that waits on nothing, numbered only.
 */
export function rehypeReplyBlocks(questions: AskedQuestion[] | null | undefined) {
  const attacher = () => (tree: HastNode) => {
    const blocks = collectBlocks(tree);
    blocks.forEach((block, index) => stamp(block, { [BLOCK_PROP]: String(index) }));
    if (questions === undefined) return;
    const texts = blocks.map(ownText);
    if (questions === null) {
      fallbackQuestions(texts).forEach((block, index) => stamp(blocks[block], { [QUESTION_PROP]: String(index + 1), [GUESSED_PROP]: '' }));
      return;
    }
    const placed = matchQuestions(questions.map((question) => question.text), texts);
    const unplaced: HastNode[] = [];
    placed.forEach((block, index) => {
      const { text, options } = questions[index];
      const marks = { [QUESTION_PROP]: String(index + 1), ...(options.length > 0 ? { [OPTIONS_PROP]: JSON.stringify(options) } : {}) };
      if (block !== null) {
        stamp(blocks[block], marks);
        return;
      }
      unplaced.push({
        type: 'element',
        tagName: 'li',
        properties: { [BLOCK_PROP]: String(blocks.length + unplaced.length), ...marks },
        children: [{ type: 'text', value: text }],
      });
    });
    if (unplaced.length === 0) return;
    tree.children = [...(tree.children ?? []), { type: 'element', tagName: 'ol', properties: { [UNPLACED_PROP]: '' }, children: unplaced }];
  };
  return namedStep(attacher, 'rehypeReplyBlocks', questions === undefined ? 'blocks' : questions);
}
