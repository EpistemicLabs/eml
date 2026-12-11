// The blocks of an agent's message as parts of a reply. Every block (data-reply-block, stamped by rehypeReplyBlocks)
// carries two icons in its margin, Comment on it and Explain it, and takes C and E while it has focus; a question
// (data-reply-question) also carries its number sign and the answers Yes, No (or the agent's own answer options in their
// place), Comment, You decide and Ignore, by button or by key. The blocks of one message are one tab stop, moved with
// ↑ ↓ Home End (ReplyMessage). What the reply holds for a block shows under it: the answer or Explain with Undo, a
// comment with Edit and Remove, the open comment box.
// The block's element stays the paragraph or list item Streamdown renders; its text moves into a span that keeps the
// data attributes, so a quote is found in the text alone and the controls around it stay valid inside a <p>.
import { createContext, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Bot, Check, CircleDot, CircleX, EyeOff, HelpCircle, MessageSquare, type LucideIcon } from 'lucide-react';
import { defaultComponents, type ExtraProps } from 'streamdown';

import { MOD } from '@/components/top-bar/shortcuts';
import { isTouchScreen } from '@/hooks/useCompactLayout';
import type { HastNode } from '@/lib/rehype';
import { cn } from '@/lib/utils';
import { buttonVariants, FIELD, FOCUS, LINK } from '@/shared/view/ui';

import { CARD_BUTTON } from './card-button';
import { BLOCK_ATTR, GUESSED_ATTR, holdsQuestion, OPTIONS_ATTR, ownText, QUESTION_ATTR } from './reply-blocks';
import { dispatchReply, takeEditorFocus, type Passage, type ReplyDraft, type ReplyItem } from './reply-draft';
import type { AnswerKind, ReplyLine } from './reply-format';
import { rovedTo, rovingStop } from './reply-roving';

/** An open question's sign in the colours of "waits for you", as the Inbox row's sign: its ink on its tint. */
export const WAITS_SIGN = 'bg-(--color-v2-you-tint) text-you-ink';

/** What the blocks of every message need from the chat that shows them. */
export interface ReplyContextValue {
  sessionId: string;
  /** The reply being collected (useReplyDraft). */
  draft: ReplyDraft;
  /** A reply can be collected now; without it the blocks render as plain text. */
  canCollect: boolean;
  /** The block whose margin icons a tap showed on a touch screen, by blockKey; one at a time. */
  touched: string | null;
  setTouched: (key: string | null) => void;
  /** Focuses a block and scrolls it into view: the next open question after an answer, the block an arrow key moved to. */
  reveal: (element: HTMLElement) => void;
  /** An answer left no question of the message open: focus goes on to the message box. */
  onAnswered?: () => void;
}

export const ReplyContext = createContext<ReplyContextValue | null>(null);
/** The chat item id of the message being rendered; ReplyMessage provides it. */
const ReplyMessageContext = createContext<string | null>(null);

/** The message's one tab stop among its blocks (roving tabindex); ReplyMessage provides it. */
interface ReplyRoving {
  /** The block number that is the tab stop; null before the blocks are on the page. */
  stop: number | null;
  /** A block came onto the page, or its question was answered or opened again: the stop is worked out anew. */
  changed: () => void;
  /** The block an arrow key, Home or End moves to from this one; null for any other key. */
  target: (from: HTMLElement, key: string) => HTMLElement | null;
}

const ReplyRovingContext = createContext<ReplyRoving | null>(null);

/**
 * Every block's own element, "question" or "block": a tap outside all of them hides the margin icons a tap showed.
 * index.css shows the icons and the band of the innermost one under the pointer or holding the focus.
 */
export const PART_ATTR = 'data-reply-part';
/** A block's number on its own element, where the roving tab stop reads it (BLOCK_ATTR stays on its text). */
const PART_BLOCK_ATTR = 'data-reply-part-block';
/** The focusable element of a question no answer is collected for yet. */
export const OPEN_ATTR = 'data-reply-open';

/**
 * One agent message as a part of the reply: its blocks know which message they belong to, and are one tab stop. The
 * stop is the block the focus was last on while it stays in the message; Tab from outside comes to the first open
 * question, else to the block last focused. The blocks' order is the page's, read when it is needed. ChatPane wraps
 * each agent message in it, outside the message's renderer, so the last block survives the message rendering anew.
 */
export function ReplyMessage({ id, children }: { id: string; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const last = useRef<number | null>(null);
  const inside = useRef(false);
  const [stop, setStop] = useState<number | null>(null);
  const parts = useCallback(() => Array.from(root.current?.querySelectorAll<HTMLElement>(`[${PART_ATTR}]`) ?? []), []);
  const changed = useCallback(() => {
    const found = parts().map((element) => ({ block: Number(element.getAttribute(PART_BLOCK_ATTR)), open: element.hasAttribute(OPEN_ATTR) }));
    setStop(rovingStop(found, last.current, inside.current));
  }, [parts]);
  const target = useCallback((from: HTMLElement, key: string) => {
    const all = parts();
    const at = all.indexOf(from);
    const to = at < 0 ? null : rovedTo(key, at, all.length);
    return to === null ? null : all[to];
  }, [parts]);
  // The blocks' own effects run before this element is on the page the first time: they find it from here on.
  useLayoutEffect(changed, [changed]);
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const part = (event.target as Element).closest(`[${PART_ATTR}]`);
    if (part && root.current?.contains(part)) last.current = Number(part.getAttribute(PART_BLOCK_ATTR));
    inside.current = true;
    changed();
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && root.current?.contains(event.relatedTarget)) return;
    inside.current = false;
    changed();
  };
  const roving = useMemo(() => ({ stop, changed, target }), [stop, changed, target]);
  return (
    <ReplyMessageContext.Provider value={id}>
      <ReplyRovingContext.Provider value={roving}>
        <div ref={root} onFocus={onFocus} onBlur={onBlur}>{children}</div>
      </ReplyRovingContext.Provider>
    </ReplyMessageContext.Provider>
  );
}

/** A block's key among all messages, as `touched` holds it. */
export const blockKey = (messageId: string, block: number) => `${messageId}/${block}`;

/** How a fixed answer or an Explain reads in the chat, short: the agent receives the full sentence (reply-format ANSWER_TEXT, EXPLAIN_TEXT). */
export const ANSWER_WORD: Record<Exclude<AnswerKind, 'option' | 'comment'>, string> = { yes: 'Yes', no: 'No', decide: 'You decide', ignore: 'Ignore', explain: 'Explain' };
/** One icon per kind of answer, wherever an answer shows. You decide is Bot: Split already means "Split from here" in the chat. */
export const ANSWER_ICON: Record<AnswerKind, LucideIcon> = { yes: Check, no: CircleX, decide: Bot, ignore: EyeOff, option: CircleDot, comment: MessageSquare, explain: HelpCircle };

/** How an answer reads in the chat: the fixed answer's or the Explain's word, the option's label, or the comment. */
export const answerWord = (line: Pick<ReplyLine, 'kind' | 'text'>): string =>
  line.kind === 'option' || line.kind === 'comment' ? line.text : ANSWER_WORD[line.kind];

/** One answer a question offers: its kind, its label, and the key that gives it on the focused question. */
interface Answer { kind: Exclude<AnswerKind, 'explain'>; label: string; key: string }

/**
 * The answers a question offers, in order: the agent's options, numbered 1 to 4, else Yes and No; then Comment,
 * You decide and Ignore. The last two are quiet: they hand the question back rather than answer it. A question the chat
 * only guessed from its "?" offers Comment alone: it may well be an open one.
 */
function answersOf(options: string[], guessed = false): Answer[] {
  if (guessed) return [{ kind: 'comment', label: 'Comment', key: 'c' }];
  const given: Answer[] = options.length > 0
    ? options.map((label, index) => ({ kind: 'option', label, key: String(index + 1) }))
    : [{ kind: 'yes', label: ANSWER_WORD.yes, key: 'y' }, { kind: 'no', label: ANSWER_WORD.no, key: 'n' }];
  return [...given, { kind: 'comment', label: 'Comment', key: 'c' }, { kind: 'decide', label: ANSWER_WORD.decide, key: 'd' }, { kind: 'ignore', label: ANSWER_WORD.ignore, key: 'i' }];
}

/** A block's margin icons, a direct child of its element. */
const MARGIN_ATTR = 'data-reply-margin';

const ACTION = cn(CARD_BUTTON, 'gap-1.5 text-ui');
/** The answers shown quieter than the rest. */
const QUIET: ReadonlySet<AnswerKind> = new Set<AnswerKind>(['decide', 'ignore']);
const GHOST_ACTION = cn(buttonVariants({ variant: 'ghost' }), 'max-md:min-h-(--target-touch) gap-1.5 text-ui');
/** A keyboard hint: quiet, and not shown where there is no keyboard. */
export const KEY_HINT = 'font-sans text-caption text-(--color-v2-faint) max-md:hidden pointer-coarse:hidden';
const ICON = 'size-3.5 shrink-0';

/** The open question to focus after this one: the next in the message, else the first; null when none is left. */
function nextOpen(current: Element): HTMLElement | null {
  const scope = current.closest('[data-chat-item]') ?? document;
  const open = Array.from(scope.querySelectorAll<HTMLElement>(`[${OPEN_ATTR}]`)).filter((element) => element !== current);
  return open.find((element) => current.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) ?? open[0] ?? null;
}

/** The element holds the keyboard's focus, not one a click gave it; true where the browser cannot tell them apart. */
function keyboardFocused(element: Element): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    return true;
  }
}

/** Focus back on the block itself, which every block takes. */
function focusBlock(block: HTMLElement | null) {
  if (block?.isConnected) block.focus({ preventScroll: true });
}

interface BlockState {
  reply: ReplyContextValue;
  roving: ReplyRoving;
  messageId: string;
  block: number;
  /** The question's number, or null for any other block. */
  question: number | null;
  /** The answer options the agent gave for the question; none for Yes and No. */
  options: string[];
  /** The chat only guessed the question from its "?": Comment alone. */
  guessed: boolean;
  text: string;
}

/** The options a question's block carries (rehypeReplyBlocks), read tolerantly. */
function optionsOf(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((option): option is string => typeof option === 'string') : [];
  } catch {
    return [];
  }
}

/** The reply's view of a rendered block; null when the block takes no part (no context, nothing to collect, no stamp). */
function useBlock(props: Record<string, unknown> & ExtraProps): BlockState | null {
  const reply = useContext(ReplyContext);
  const messageId = useContext(ReplyMessageContext);
  const roving = useContext(ReplyRovingContext);
  const block = props[BLOCK_ATTR];
  if (!reply || !reply.canCollect || messageId === null || !roving || block === undefined) return null;
  const question = props[QUESTION_ATTR];
  return {
    reply,
    roving,
    messageId,
    block: Number(block),
    question: question === undefined ? null : Number(question),
    options: question === undefined ? [] : optionsOf(props[OPTIONS_ATTR]),
    guessed: question !== undefined && props[GUESSED_ATTR] !== undefined,
    text: props.node ? ownText(props.node as unknown as HastNode) : '',
  };
}

function QuestionSign({ n, open }: { n: number; open: boolean }) {
  return (
    <span
      aria-hidden
      data-reply-sign=""
      className={cn(
        'grid size-(--size-inbox-sign) shrink-0 place-items-center rounded-full text-ui font-medium tabular-nums',
        open ? WAITS_SIGN : 'text-(--color-v2-faint)',
      )}
    >
      {n}
    </span>
  );
}

/** Out of the tab order: on the focused block C comments and E explains, and the band shows which block that is. */
function MarginIcons({ shown, onComment, onExplain }: {
  shown: boolean;
  onComment: () => void;
  onExplain: () => void;
}) {
  const icon = cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), 'pointer-coarse:size-(--target-touch)');
  return (
    // In the message's margin at the block's first line, placed and shown by index.css (data-reply-margin).
    // Hidden, they take no pointer: the column is taller than a one-line block, and the hidden icons of the block
    // under it would cover its own. On a touch screen, shown by a tap on the block, they stand in a row under its
    // text, covering none of it; under any other block they take no room.
    <span
      {...{ [MARGIN_ATTR]: '' }}
      className={cn(
        'pointer-events-none absolute top-0 z-(--z-raised) flex flex-col gap-0.5 pe-1 opacity-0 transition-opacity duration-(--duration-fast)',
        'pointer-coarse:static pointer-coarse:hidden pointer-coarse:flex-row pointer-coarse:justify-end pointer-coarse:gap-1 pointer-coarse:pe-0',
        shown && 'pointer-events-auto opacity-100 pointer-coarse:flex',
      )}
    >
      <button type="button" tabIndex={-1} aria-label="Comment on this paragraph" title="Comment on this paragraph" onClick={onComment} className={icon}>
        <MessageSquare aria-hidden className={ICON} />
      </button>
      <button type="button" tabIndex={-1} aria-label="Explain this paragraph" title="Explain this" onClick={onExplain} className={icon}>
        <HelpCircle aria-hidden className={ICON} />
      </button>
    </span>
  );
}

/** The key that moves the focus in the answers, to the index it moves to; null for any other key. */
function movedTo(key: string, at: number, count: number): number | null {
  if (key === 'ArrowRight') return (at + 1) % count;
  if (key === 'ArrowLeft') return (at - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/**
 * The answers as one toolbar: one tab stop, on the answer last moved to, while its question is the message's tab stop;
 * the arrow keys, Home and End move between them (WAI-ARIA toolbar, roving tabindex).
 */
function QuestionActions({ question, answers, active, onAnswer }: {
  question: number;
  answers: Answer[];
  /** Its question is the message's tab stop. */
  active: boolean;
  onAnswer: (answer: Answer) => void;
}) {
  const [current, setCurrent] = useState(0);
  const bar = useRef<HTMLSpanElement>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const next = movedTo(event.key, current, answers.length);
    if (next === null) return;
    event.preventDefault();
    setCurrent(next);
    bar.current?.querySelectorAll('button')[next]?.focus();
  };
  return (
    <span ref={bar} role="toolbar" aria-label={`Answer question ${question}`} onKeyDown={onKeyDown} className="flex flex-wrap gap-1.5">
      {answers.map((answer, index) => {
        const { kind, label, key } = answer;
        // An option is the agent's own words: no icon of a fixed answer beside it.
        const Icon = kind === 'option' ? null : ANSWER_ICON[kind];
        return (
          <button
            key={key}
            type="button"
            tabIndex={index === current && active ? 0 : -1}
            aria-label={label}
            onFocus={() => setCurrent(index)}
            onClick={() => onAnswer(answer)}
            className={QUIET.has(kind) ? GHOST_ACTION : ACTION}
          >
            {Icon && <Icon aria-hidden className={ICON} />}
            {label}
            <kbd aria-hidden className={KEY_HINT}>{key.toUpperCase()}</kbd>
          </button>
        );
      })}
    </span>
  );
}

/**
 * One collected answer under its block: icon and word (an option's label, Explain), or the comment; Undo, or Edit and
 * Remove for a comment. A comment or an Explain on a passage inside the block names its passage first.
 */
export function AnswerLine({ item, passage, tabbable = true, onEdit, onRemove }: {
  item: ReplyItem;
  passage?: string;
  /** Its buttons in the tab order: under a block, only while the block is the message's tab stop. */
  tabbable?: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const Icon = ANSWER_ICON[item.kind];
  const comment = item.kind === 'comment';
  const tabIndex = tabbable ? undefined : -1;
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-ui text-muted-foreground">
      <span className="inline-flex items-center gap-1 font-medium text-foreground">
        <Icon aria-hidden className={ICON} />
        {!comment && answerWord(item)}
      </span>
      {passage && <span title={passage} className="max-w-full truncate">“{passage}”</span>}
      {comment && <span className="whitespace-pre-wrap break-words text-foreground">{item.text}</span>}
      {comment && <button type="button" tabIndex={tabIndex} onClick={onEdit} className={LINK}>Edit</button>}
      <button type="button" tabIndex={tabIndex} onClick={onRemove} className={LINK}>{comment ? 'Remove' : 'Undo'}</button>
    </span>
  );
}

/**
 * The comment box under a passage. Esc closes it and keeps what was typed (taken here, so the chat's Esc does not also
 * stop a running turn); Cmd/Ctrl+Enter adds the comment; an empty one is not added.
 */
export function CommentEditor({ sessionId, quote, text, onDone }: {
  sessionId: string;
  quote: string;
  text: string;
  /** The box closed: saved true when the comment was added. */
  onDone: (saved: boolean) => void;
}) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  // Opened just now: the focus in it, the caret after what was typed before, so typing goes on from there.
  useEffect(() => {
    const element = box.current;
    if (!element || !takeEditorFocus(sessionId)) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  }, [sessionId]);
  const empty = !text.trim();
  const save = () => {
    if (empty) return;
    dispatchReply(sessionId, { type: 'saveEdit' });
    onDone(true);
  };
  const cancel = () => {
    dispatchReply(sessionId, { type: 'cancelEdit' });
    onDone(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      save();
    }
  };
  return (
    <span className="mt-1.5 flex flex-col gap-1.5">
      <span title={quote} className="block min-w-0 truncate text-ui text-muted-foreground">On “{quote}”</span>
      <label htmlFor={id} className="sr-only">Your comment</label>
      <textarea
        id={id}
        ref={box}
        value={text}
        placeholder="Your comment"
        data-escape="within"
        rows={2}
        onChange={(event) => dispatchReply(sessionId, { type: 'typeEdit', text: event.target.value })}
        onKeyDown={onKeyDown}
        className={cn(FIELD, 'resize-y py-1.5')}
      />
      <span className="flex justify-end gap-1.5">
        <button type="button" onClick={cancel} className={GHOST_ACTION}>
          Cancel <kbd aria-hidden className={KEY_HINT}>Esc</kbd>
        </button>
        <button type="button" onClick={save} disabled={empty} className={ACTION}>
          Add comment <kbd aria-hidden className={KEY_HINT}>{MOD}↵</kbd>
        </button>
      </span>
    </span>
  );
}

/** A block of the reply: its own element (p or li) around the margin icons, the sign, its text and what lies under it. */
function ReplyBlock({ state, as: Element, elementProps, children }: {
  state: BlockState;
  as: 'p' | 'li';
  /** The element's props as Streamdown gives them, without the data attributes and node. */
  elementProps: Record<string, unknown>;
  children: ReactNode;
}) {
  const { reply, roving, messageId, block, question, options, guessed, text } = state;
  const answers = answersOf(options, guessed);
  const { sessionId, draft } = reply;
  const ref = useRef<HTMLElement | null>(null);
  const opener = useRef<Element | null>(null);
  const textId = useId();
  const key = blockKey(messageId, block);
  const answer = question === null ? null : draft.items.find((item) => item.messageId === messageId && item.question === question) ?? null;
  // Every comment and Explain on the block shows under it, in the order of its passages, so each can be edited or
  // removed by keyboard; one on a passage inside also marks the passage (reply-locate).
  const comments = draft.items
    .filter((item) => item.messageId === messageId && item.block === block && item.question === null && (item.kind === 'comment' || item.kind === 'explain'))
    .sort((a, b) => a.offset - b.offset);
  const editing = draft.editing?.messageId === messageId && draft.editing.block === block ? draft.editing : null;
  const passage: Passage = { messageId, block, offset: 0, quote: text, question };
  // A list item's later paragraph lines up with the item's text, which starts past the list number on the first
  // paragraph's first line (index.css --reply-item-indent). Then the block's distance from the message's start,
  // however deep it sits in lists or quotes: its margin icons stand that much further out, in the message's margin
  // (index.css --reply-inset).
  useLayoutEffect(() => {
    const element = ref.current;
    const message = element?.closest('[data-chat-item]');
    if (!element || !message) return;
    const item = element.parentElement;
    const first = item?.tagName === 'LI' ? item.querySelector(':scope > p') : null;
    const line = first && first !== element ? first.getClientRects()[0] : undefined;
    if (item && line) element.style.setProperty('--reply-item-indent', `${Math.max(0, line.left - item.getBoundingClientRect().left)}px`);
    const inset = Math.max(0, element.getBoundingClientRect().left - message.getBoundingClientRect().left);
    element.style.setProperty('--reply-inset', `${inset}px`);
  });

  const isQuestion = question !== null;
  const open = isQuestion && !answer;
  const isStop = roving.stop === block;
  // The message's tab stop is worked out again once the block is on the page and whenever its question opens or closes.
  const { changed } = roving;
  useLayoutEffect(changed, [changed, open]);

  const startEdit = (at: Passage, itemId?: string) => {
    // From a margin icon, out of the tab order, the focus comes back to the block.
    const active = document.activeElement;
    opener.current = active?.closest(`[${MARGIN_ATTR}]`)?.parentElement === ref.current ? ref.current : active;
    dispatchReply(sessionId, { type: 'startEdit', at, itemId });
  };
  /** Adds an Explain of the whole block to the reply; adding it again changes nothing. */
  const explainBlock = () => {
    dispatchReply(sessionId, { type: 'explain', messageId, block, offset: 0, quote: text });
    focusBlock(ref.current);
  };
  /** After an answer: on to the next open question, else to the message box. */
  const moveOn = () => {
    const next = ref.current ? nextOpen(ref.current) : null;
    if (next) reply.reveal(next);
    else reply.onAnswered?.();
  };
  const onAnswer = ({ kind, label }: Answer) => {
    if (question === null) return;
    if (kind === 'comment') {
      startEdit(passage);
      return;
    }
    dispatchReply(sessionId, { type: 'answer', messageId, block, quote: text, question, kind, ...(kind === 'option' ? { text: label } : {}) });
    moveOn();
  };
  const remove = (item: ReplyItem) => {
    dispatchReply(sessionId, { type: 'remove', id: item.id });
    focusBlock(ref.current);
  };
  const doneEditing = (saved: boolean) => {
    if (saved && editing?.question != null && !editing.itemId) {
      moveOn();
      return;
    }
    // Back where the box was opened from; a click that focused nothing (Safari's on a button) leaves the block.
    const from = opener.current;
    if (from instanceof HTMLElement && from !== document.body && from.isConnected) from.focus({ preventScroll: true });
    else focusBlock(ref.current);
  };
  // Keys on the block itself only: a control inside (the toolbar, the comment box) and a nested block keep theirs. A
  // paragraph a click focused (to select its text) takes none: a key typed then must not add to the reply, and the
  // arrows scroll. A question takes its keys either way, focused by click or by keyboard.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (!isQuestion && !keyboardFocused(event.currentTarget)) return;
    const to = roving.target(event.currentTarget, event.key);
    const key = event.key.toLowerCase();
    const answer = isQuestion ? answers.find((one) => one.key === key) : undefined;
    if (!to && key !== 'e' && key !== 'c' && !answer) return;
    event.preventDefault();
    if (to) reply.reveal(to);
    else if (key === 'e') explainBlock();
    else if (answer) onAnswer(answer);
    else startEdit(passage);
  };
  // A tap on a touch screen shows the margin icons, which have no hover to show them there.
  const onClick = (event: MouseEvent<HTMLElement>) => {
    if (!isTouchScreen() || (event.target as Element).closest('button, a, textarea')) return;
    reply.setTouched(key);
  };

  const label = isQuestion ? `Question ${question}, ${answer ? `answered: ${answerWord(answer)}` : 'needs your answer'}` : undefined;
  const editsAnswer = !!editing && !!answer && editing.itemId === answer.id;
  // The label says the question's state; the question's own words follow as its description.
  const textSpan = <span id={textId} {...{ [BLOCK_ATTR]: String(block), ...(isQuestion ? { [QUESTION_ATTR]: String(question) } : {}) }}>{children}</span>;
  const under = (
    <>
      {answer && !editsAnswer && <AnswerLine item={answer} tabbable={isStop} onEdit={() => startEdit(passage, answer.id)} onRemove={() => remove(answer)} />}
      {open && !editing && <QuestionActions question={question} answers={answers} active={isStop} onAnswer={onAnswer} />}
      {comments.filter((item) => editing?.itemId !== item.id).map((item) => (
        <AnswerLine
          key={item.id}
          item={item}
          passage={item.quote === text ? undefined : item.quote}
          tabbable={isStop}
          onEdit={() => startEdit({ messageId, block, offset: item.offset, quote: item.quote, question: null }, item.id)}
          onRemove={() => remove(item)}
        />
      ))}
      {editing && <CommentEditor sessionId={sessionId} quote={editing.quote} text={editing.text} onDone={doneEditing} />}
    </>
  );
  const hasUnder = !!answer || open || comments.length > 0 || !!editing;
  // After the text: placed in the margin with a mouse, the row under the text on a touch screen.
  const margin = <MarginIcons shown={reply.touched === key} onComment={() => startEdit(passage)} onExplain={explainBlock} />;
  const className = cn(
    elementProps.className as string | undefined,
    'relative rounded-md',
    isQuestion && cn('flex list-none flex-col gap-2 py-1', FOCUS),
  );
  return (
    <Element
      {...elementProps}
      ref={(element: HTMLElement | null) => { ref.current = element; }}
      className={className}
      {...{ [PART_ATTR]: isQuestion ? 'question' : 'block', [PART_BLOCK_ATTR]: String(block) }}
      tabIndex={isStop ? 0 : -1}
      onKeyDown={onKeyDown}
      {...(isQuestion ? { role: Element === 'p' ? 'group' : undefined, 'aria-label': label, 'aria-describedby': textId, ...(open ? { [OPEN_ATTR]: '' } : {}) } : {})}
      onClick={onClick}
    >
      {isQuestion ? (
        <>
          <span className="flex gap-2">
            <QuestionSign n={question} open={open} />
            {textSpan}
          </span>
          {margin}
          {/* Past the sign and its gap, so what lies under a question lines up with its text. */}
          {hasUnder && <span className="ps-(--size-inbox-sign)"><span className="ms-2 flex flex-col gap-1.5">{under}</span></span>}
        </>
      ) : (
        <>
          {textSpan}
          {margin}
          {hasUnder && <span className="mt-1 flex flex-col gap-1.5">{under}</span>}
        </>
      )}
    </Element>
  );
}

/** Splits Streamdown's props into the reply's stamps and what the element itself takes. */
function elementPropsOf(props: Record<string, unknown>): Record<string, unknown> {
  const { node: _node, children: _children, [BLOCK_ATTR]: _block, [QUESTION_ATTR]: _question, [OPTIONS_ATTR]: _options, [GUESSED_ATTR]: _guessed, ...rest } = props;
  return rest;
}

type PProps = ComponentProps<'p'> & ExtraProps;
type LiProps = ComponentProps<'li'> & ExtraProps;

const DefaultP = defaultComponents.p as ComponentType<PProps>;
const DefaultLi = defaultComponents.li as ComponentType<LiProps>;

/** A paragraph that is only an image or a code block, which Streamdown renders without the <p> around it. */
function onlyEmbedded(children: ReactNode): boolean {
  const parts = (Array.isArray(children) ? children : [children]).filter((part) => part != null && part !== '');
  if (parts.length !== 1 || !isValidElement<ExtraProps & { 'data-block'?: unknown }>(parts[0])) return false;
  const tag = parts[0].props.node?.tagName;
  return tag === 'img' || (tag === 'code' && 'data-block' in parts[0].props);
}

function ReplyParagraph(props: PProps) {
  const state = useBlock(props as Record<string, unknown> & ExtraProps);
  if (!state || onlyEmbedded(props.children)) return <DefaultP {...props} />;
  return <ReplyBlock state={state} as="p" elementProps={elementPropsOf(props as Record<string, unknown>)}>{props.children}</ReplyBlock>;
}

function ReplyListItem(props: LiProps) {
  const reply = useContext(ReplyContext);
  const state = useBlock(props as Record<string, unknown> & ExtraProps);
  if (!state) {
    // The sign of the question inside is the item's number: no list number beside it, and the question keeps its
    // own layout instead of Streamdown's inline paragraph.
    const signed = !!reply?.canCollect && holdsQuestion(props.node as unknown as HastNode | undefined);
    return <DefaultLi {...props} className={cn(props.className, signed && 'list-none [&>p]:flex')} />;
  }
  // Streamdown's own list-item classes and attributes, which its default li adds.
  return (
    <ReplyBlock state={state} as="li" elementProps={{ ...elementPropsOf(props as Record<string, unknown>), 'data-streamdown': 'list-item', className: cn('py-1 [&>p]:inline', props.className) }}>
      {props.children}
    </ReplyBlock>
  );
}

/** Streamdown's components with paragraphs and list items taking part in the reply; outside a ReplyContext they are Streamdown's own. */
export const replyComponents = { ...defaultComponents, p: ReplyParagraph, li: ReplyListItem };
