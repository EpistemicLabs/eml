// The text a collected reply is sent as, and how a sent one is read back: the agent receives plain text, and history
// replays only that text, so the chat's bubble parses the same shape. No DOM in this module, so it is unit-tested as it is.

/**
 * How a passage was answered: one of the four fixed answers to a question, one of the answer options the agent gave
 * for it, the user's own words, or a request to explain the passage.
 */
export type AnswerKind = 'yes' | 'no' | 'decide' | 'ignore' | 'option' | 'comment' | 'explain';

/**
 * One collected answer: the question's number (null for a comment on any passage), the passage, and the answer; its
 * text is the comment's words or the option's label.
 */
export interface ReplyLine { question: number | null; quote: string; kind: AnswerKind; text: string }

/** A question of the agent's that the reply leaves unanswered. */
export interface OpenQuestion { n: number; text: string }

export interface ParsedReply { lines: ReplyLine[]; open: number[]; free: string }

/** A quoted passage longer than this is cut, so a long selection never repeats the agent's whole message. */
export const QUOTE_MAX = 600;
/** How much of an unanswered question the reply repeats. */
export const OPEN_PREVIEW = 48;

/** What the four fixed answers say to the agent; part of the wire format (see HEADER). */
export const ANSWER_TEXT: Record<Exclude<AnswerKind, 'option' | 'comment' | 'explain'>, string> = {
  yes: 'Yes',
  no: "No: don't do it.",
  decide: 'You decide: go with what you think is best.',
  // Not No: No answers the question; Ignore takes it off the table, also for later turns and sessions on the task.
  ignore: "Ignore: drop this question. Don't do it and don't ask it again.",
};

/**
 * What an Explain says to the agent: a comment on its passage with these words, it adds no item shape to the grammar, so a
 * frontend that knows no Explain reads it as that comment. Part of the wire format (see HEADER).
 */
export const EXPLAIN_TEXT = 'Explain this.';

// The wire format: HEADER, ITEM, OPEN_LEAD, OPTION_LEAD, ANSWER_TEXT and EXPLAIN_TEXT are fixed English, never reworded or
// localised. A sent reply is read back from history by parseReply, so every message sent with them must keep parsing.
const HEADER = 'Replying to your message:';
const INDENT = '   ';
const QUOTE_MARK = '> ';
const OPEN_LEAD = 'Not answered yet: ';
/** A picked answer option, before its label: "Option: Cards". */
const OPTION_LEAD = 'Option: ';
const ITEM = /^(Question|Comment) (\d+):$/;
const OPEN_ITEM = /^question (\d+) \("(.*?)"\)(, |\.$)/;

/** Text on one line, whitespace collapsed, cut after max characters with a mark. */
function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max).trimEnd()}…` : line;
}

/**
 * The answer's lines as the agent reads them: the fixed sentence, the option's label, the Explain's sentence, or every
 * non-blank line of the comment.
 */
function answerLines(line: ReplyLine): string[] {
  if (line.kind === 'option') return [`${OPTION_LEAD}${oneLine(line.text, QUOTE_MAX)}`];
  if (line.kind === 'explain') return [EXPLAIN_TEXT];
  if (line.kind !== 'comment') return [ANSWER_TEXT[line.kind]];
  return line.text.split('\n').map((part) => part.trimEnd()).filter((part) => part.trim() !== '');
}

/**
 * The reply as one message: a header, each answer under its quoted passage (a question by its number, a comment or an
 * Explain by its position in the reply), the questions left open, then the free text. Without answers it is the free
 * text alone.
 */
export function formatReply(lines: ReplyLine[], open: OpenQuestion[], free: string): string {
  const answered = lines.map((line) => ({ line, answer: answerLines(line) })).filter(({ answer }) => answer.length > 0);
  if (answered.length === 0) return free;
  const items = answered.flatMap(({ line, answer }, index) => [
    line.question === null ? `Comment ${index + 1}:` : `Question ${line.question}:`,
    `${INDENT}${QUOTE_MARK}${oneLine(line.quote, QUOTE_MAX)}`,
    ...answer.map((part) => INDENT + part),
  ]);
  const parts = [[HEADER, '', ...items].join('\n')];
  if (open.length > 0) {
    parts.push(`${OPEN_LEAD}${open.map((question) => `question ${question.n} ("${oneLine(question.text, OPEN_PREVIEW)}")`).join(', ')}.`);
  }
  if (free) parts.push(free);
  return parts.join('\n\n');
}

/** The numbers an open-questions line names; null when the line is not one. */
function openNumbers(line: string): number[] | null {
  if (!line.startsWith(OPEN_LEAD)) return null;
  let rest = line.slice(OPEN_LEAD.length);
  const numbers: number[] = [];
  for (;;) {
    const match = OPEN_ITEM.exec(rest);
    if (!match) return null;
    numbers.push(Number(match[1]));
    if (match[3] !== ', ') return numbers;
    rest = rest.slice(match[0].length);
  }
}

/**
 * What a question's answer stands for: one of the fixed sentences, a picked option (one line), else the user's own
 * words. Never an Explain: that is a comment on a passage, not an answer.
 */
function answerOf(answer: string): { kind: AnswerKind; text: string } {
  const fixed = (Object.keys(ANSWER_TEXT) as Array<keyof typeof ANSWER_TEXT>).find((kind) => ANSWER_TEXT[kind] === answer);
  if (fixed) return { kind: fixed, text: '' };
  if (answer.startsWith(OPTION_LEAD) && !answer.includes('\n')) return { kind: 'option', text: answer.slice(OPTION_LEAD.length) };
  return { kind: 'comment', text: answer };
}

/** What a comment's words stand for: the Explain's sentence, else the user's own words. */
function commentOf(answer: string): { kind: AnswerKind; text: string } {
  return answer === EXPLAIN_TEXT ? { kind: 'explain', text: '' } : { kind: 'comment', text: answer };
}

/** A sent reply read back into its parts; null unless the text follows formatReply's shape exactly. */
export function parseReply(text: string): ParsedReply | null {
  const rows = text.split('\n');
  if (rows[0] !== HEADER || rows[1] !== '') return null;
  const lines: ReplyLine[] = [];
  let at = 2;
  for (let head = ITEM.exec(rows[at] ?? ''); head; head = ITEM.exec(rows[at] ?? '')) {
    const quoteRow = rows[at + 1] ?? '';
    if (!quoteRow.startsWith(INDENT + QUOTE_MARK)) return null;
    at += 2;
    const answer: string[] = [];
    while (at < rows.length && rows[at].startsWith(INDENT)) answer.push(rows[at++].slice(INDENT.length));
    if (answer.length === 0) return null;
    const joined = answer.join('\n');
    const question = head[1] === 'Question' ? Number(head[2]) : null;
    const { kind, text: answerText } = question !== null ? answerOf(joined) : commentOf(joined);
    lines.push({ question, quote: quoteRow.slice((INDENT + QUOTE_MARK).length), kind, text: answerText });
  }
  if (lines.length === 0) return null;
  if (at === rows.length) return { lines, open: [], free: '' };
  if (rows[at] !== '') return null;
  at += 1;
  const open = openNumbers(rows[at] ?? '');
  if (!open) return { lines, open: [], free: rows.slice(at).join('\n') };
  at += 1;
  if (at === rows.length) return { lines, open, free: '' };
  if (rows[at] !== '') return null;
  return { lines, open, free: rows.slice(at + 1).join('\n') };
}
