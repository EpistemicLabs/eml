// Which agent message waits on the user, and which of its blocks are the questions it asks. The questions come
// from the turn's end_turn call (turnEndOfTool); they are matched to the rendered message's blocks by their words.
// A turn that ended without an end_turn call falls back to the blocks that end in a question mark. No DOM here.
import type { Activity, ChatItem } from './chat-state';
import { turnEndOfTool, type AskedQuestion } from './turn-end-line';

/**
 * The message that waits on the user. `questions`: the end_turn call's questions with their answer options; null when
 * the turn made no call, so the "?" fallback applies.
 */
export interface Waiting { messageId: string; questions: AskedQuestion[] | null }

/** The share of words a question and a block must have in common (Dice coefficient) to count as a paraphrase. */
export const MATCH_OVERLAP = 0.6;
/** The fewest words a block needs to count as the question it appears in; shorter ones are too common to tell. */
export const MIN_BLOCK_WORDS = 3;

const isUserMessage = (item: ChatItem): boolean => item.type === 'user' && !item.origin;

/**
 * The latest agent message, as long as the user has not written since and it is no longer streaming. Lines the cockpit
 * wrote (user items with an origin) are not the user. The questions are those of the last end_turn call since the
 * user's previous message: a call with questions names them, a call without marks nothing, and with no call the turn
 * must be over (idle) before the message's own question marks count.
 *
 * `answered`: the message whose questions the reply being collected answers (answeredMessage). While it is shown and
 * its questions are known, it stays the waiting message, whatever came after it (an Explain this round trip): the
 * questions are what it waited on when its turn ended.
 */
export function waitingMessage(items: ChatItem[], activity: Activity, answered: string | null = null): Waiting | null {
  const at = answered === null ? -1 : items.findIndex((item) => item.type === 'assistant' && item.id === answered);
  if (at >= 0) {
    let end = at + 1;
    while (end < items.length && !isUserMessage(items[end])) end += 1;
    // Its turn ends at the user's next message, and past that message it is over.
    const then = latestWaiting(items.slice(0, end), end < items.length ? 'idle' : activity);
    if (then?.messageId === answered) return then;
  }
  return latestWaiting(items, activity);
}

function latestWaiting(items: ChatItem[], activity: Activity): Waiting | null {
  let at = items.length - 1;
  while (at >= 0 && items[at].type !== 'assistant') {
    if (isUserMessage(items[at])) return null;
    at -= 1;
  }
  const message = items[at];
  if (!message || message.type !== 'assistant' || message.streaming) return null;
  let start = at;
  while (start >= 0 && !isUserMessage(items[start])) start -= 1;
  let questions: AskedQuestion[] | undefined;
  for (const item of items.slice(start + 1)) {
    if (item.type !== 'tool') continue;
    const call = turnEndOfTool(item);
    if (call) questions = call.questions;
  }
  if (questions === undefined) return activity === 'idle' ? { messageId: message.id, questions: null } : null;
  return questions.length > 0 ? { messageId: message.id, questions } : null;
}

/** A text reduced to its words: no list number or bullet in front, no markdown or punctuation, lower case, single spaces. */
export function questionKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^\s*(?:\d+[.)]|[-*+])\s+/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const words = (key: string): Set<string> => new Set(key ? key.split(' ') : []);

/** How much two word sets share: twice the common words over both sizes. */
function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  for (const word of a) if (b.has(word)) common += 1;
  return (2 * common) / (a.size + b.size);
}

const holds = (outer: string, inner: string): boolean => ` ${outer} `.includes(` ${inner} `);

/** How well a block fits a question in one stage; null when it does not. Higher is better. */
type Stage = (question: string, block: string) => number | null;

const STAGES: Stage[] = [
  (question, block) => (question === block ? 0 : null),
  // The tightest block that holds the whole question.
  (question, block) => (holds(block, question) ? -block.length : null),
  // The block that covers most of a question that says more.
  (question, block) => (words(block).size >= MIN_BLOCK_WORDS && holds(question, block) ? block.length : null),
  (question, block) => {
    const score = overlap(words(question), words(block));
    return score >= MATCH_OVERLAP ? score : null;
  },
];

/**
 * The block index each question stands in, or null when none fits. Stages run in order for all questions before the
 * next: equal words, the block holds the question, the question holds the block, words in common. Each block answers
 * one question; among equally good blocks the first in the message wins.
 */
export function matchQuestions(questions: string[], blocks: string[]): Array<number | null> {
  const questionKeys = questions.map(questionKey);
  const blockKeys = blocks.map(questionKey);
  const placed: Array<number | null> = questions.map(() => null);
  const used = new Set<number>();
  for (const stage of STAGES) {
    for (const [q, question] of questionKeys.entries()) {
      if (placed[q] !== null || !question) continue;
      let best: { block: number; score: number } | null = null;
      for (const [b, block] of blockKeys.entries()) {
        if (used.has(b) || !block) continue;
        const score = stage(question, block);
        if (score !== null && (!best || score > best.score)) best = { block: b, score };
      }
      if (best) {
        placed[q] = best.block;
        used.add(best.block);
      }
    }
  }
  return placed;
}

/** A question mark at the end, before any closing quote or bracket. */
const ENDS_IN_QUESTION = /\?["'”’)\]]*$/;

/** The blocks that end in a question mark: the questions of a message whose turn named none. */
export function fallbackQuestions(blocks: string[]): number[] {
  return blocks.flatMap((block, index) => (ENDS_IN_QUESTION.test(block.trim()) ? [index] : []));
}
