// The chat view of a session: conversation, tool rows, permission and question
// cards, input. Everything it shows comes from the session's event log.
import { Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Streamdown } from 'streamdown';
import { StickToBottom, useStickToBottomContext } from 'use-stick-to-bottom';
import {
  AlertCircle, ArrowDown, Brain, ChevronRight, Copy, Image as ImageIcon, Loader2,
} from 'lucide-react';

import SessionStatusBar from '@/components/main-content/view/subcomponents/SessionStatusBar';
import { isTouchScreen, useCompactLayout } from '@/hooks/useCompactLayout';
import { count } from '@/lib/count';
import { cn } from '@/lib/utils';
import { buttonVariants, FIELD, FOCUS } from '@/shared/view/ui';
import type { ProjectSession } from '@/types/app';
import { copyTextToClipboard } from '@/utils/clipboard';
import { closesPaneOnUndo, sessionToOpen, sortSummary, undoSplit } from '@/lib/split';
import { closeTask, useTaskBoard } from '@/lib/task-board';
import { useTimeZone } from '@/lib/time-zone';
import { activatePane, getDeskOfPane, openInPane, paneHoldingSession, removePane } from '@/stores/usePaneStore';
import { useSpaces } from '@/stores/useSpaceStore';

import { AgentCard } from './AgentCard';
import type { SentFile } from './attachments';
import { latestUserMessageId, wasAtBottom, editDiff, foldSummary, groupItems, keysToReveal, outputPreview, type DiffLine, latestToolId, statusLine, type AgentTask, type AgentTool, type FoldedItem, type ChatItem, type RenderGroup, type SortProposal, type SplitOffer, createdTaskName, keepItHereMessage, SORT_LATER_MESSAGE, isPaneCommand, hasFeature, takeBackTarget, type ChatFile, type Question, type RequestOutcome } from './chat-state';
import { restoreToBox, setProblem, useChatSession } from './chat-store';
import { earlierStart, initialStart, startIncluding, STEP, WINDOW } from './chat-window';
import { Composer, EffortPicker, ModelPicker } from './Composer';
import { TARGET, TOOL_ICONS } from './tool-icons';
import { CARD_BUTTON } from './card-button';
import { StepsReadLine, SystemLines, TreeReadLine } from './SystemLines';
import { LimitsBadge } from './LimitsBadge';
import { RestartButton } from './RestartButton';
import { ToolServersPanel } from './ToolServersPanel';
import { openNewTask, type SplitDone } from '@/lib/new-task';
import { closeSearchWindow } from '@/components/search/openTask';
import { CreatedMarker, MessageActions, OfferCard, SortCard, SplitMarker, type SplitMark } from './SplitParts';
import { SortDialog } from './SortDialog';
import { ChatSearch } from './ChatSearch';
import { ExplainSelection } from './ExplainSelection';
import { AnswerLine, answerWord, CommentEditor, OPEN_ATTR, PART_ATTR, ReplyContext, ReplyMessage, replyComponents, type ReplyContextValue } from './ReplyBlocks';
import { QUESTION_ATTR, rehypeReplyBlocks } from './reply-blocks';
import { answeredMessage, dispatchReply, openQuestions, useReplyDraft, type ReplyItem } from './reply-draft';
import { parseReply, type OpenQuestion } from './reply-format';
import { commentAt, locatePassage, paintComments, selectionAnchor } from './reply-locate';
import { replyRehypePlugins } from './reply-markdown';
import { waitingMessage, type Waiting } from './reply-questions';
import { SentReply, type SentPassage } from './SentReply';
import { FILE_CHIP, FileChipParts, FileChips, openChatFile, resolvedRefs, useChatFiles } from '@/components/media/FileChips';
import { fileUrl } from '@/components/media/files';
import { FILE_REF_ATTR, rehypeFileRefs } from '@/components/media/inline-refs';
import { turnEndLine, type AskedQuestion, type TurnEndCall } from './turn-end-line';
import { useChatShortcuts, useRewindEscape } from './useChatShortcuts';
import { RewindMenu } from './RewindMenu';
import { localRestore, restoresAnything, type RestoreChoice, type RewindPoint, type RewindResult } from './rewind';
import { useChatSocket, type PermissionReply } from './useChatSocket';

type ToolItem = Extract<ChatItem, { type: 'tool' }>;
type PermissionItem = Extract<ChatItem, { type: 'permission' }>;
type QuestionItem = Extract<ChatItem, { type: 'question' }>;

// Centered, as wide as one of two panes side by side on a large screen. chat-column: room at its start for the
// margin icons of a message's paragraphs (index.css).
const COLUMN = 'chat-column mx-auto w-full max-w-(--size-chat-column) px-3 md:px-4';
/** The host is told of input at most this often: its window is a minute. */
const PRESENCE_EVERY_MS = 5_000;

const OUTCOME_LABEL: Record<RequestOutcome, string> = {
  allowed: 'Allowed once',
  always: 'Always allowed',
  denied: 'Denied',
  answered: 'Answered',
  cancelled: 'No longer asked',
};

const Assistant = memo(function Assistant({ text, streaming, fileRefs = '', questions, onOpenRef }: {
  text: string;
  streaming: boolean;
  /** The file paths in the text to make clickable, one per line (a string, so the memo holds). */
  fileRefs?: string;
  /**
   * The questions the message waits on (rehypeReplyBlocks): the end_turn call's, null for those ending in "?",
   * undefined for a message that waits on nothing. Kept the same array while they stay, so the memo holds.
   */
  questions?: AskedQuestion[] | null;
  onOpenRef?: (ref: string) => void;
}) {
  // A finished message takes part in the reply: its blocks are numbered and its questions marked.
  const plugins = useMemo(() => {
    const base = fileRefs ? [...replyRehypePlugins, rehypeFileRefs(fileRefs.split('\n'))] : replyRehypePlugins;
    return streaming ? base : [...base, rehypeReplyBlocks(questions)];
  }, [fileRefs, questions, streaming]);
  const asked = streaming ? '' : questions === undefined ? 'blocks' : JSON.stringify(questions);
  // One handler for every path in the reply. Mouse only: the chip under the reply is the keyboard's way in.
  const open = (event: React.MouseEvent) => {
    const ref = (event.target as HTMLElement).closest?.(`[${FILE_REF_ATTR}]`)?.getAttribute(FILE_REF_ATTR);
    if (!ref || !onOpenRef) return;
    event.preventDefault();
    onOpenRef(ref);
  };
  return (
    <div
      className="min-w-0 break-words text-foreground"
      onClick={fileRefs ? open : undefined}
    >
      {/* Keyed by the paths and the questions: the renderer keeps its rendered blocks while the text stays, so new plugins need a fresh one. */}
      <Streamdown
        key={`${fileRefs}\n${asked}`}
        mode={streaming ? 'streaming' : 'static'}
        isAnimating={streaming}
        rehypePlugins={plugins}
        {...(streaming ? {} : { components: replyComponents })}
      >
        {text}
      </Streamdown>
    </div>
  );
});

function ToolStatusMark({ tool }: { tool: ToolItem }) {
  if (tool.status === 'running') return <Loader2 className="size-3.5 flex-shrink-0 animate-spin text-muted-foreground" aria-label="Running" />;
  if (tool.status === 'failed') return <AlertCircle className="size-3.5 flex-shrink-0 text-stopped-ink" aria-label="Failed" />;
  if (tool.status === 'launched') return <span className="flex-shrink-0 text-muted-foreground">in background</span>;
  if (tool.status === 'interrupted') return <span className="flex-shrink-0 text-muted-foreground">stopped</span>;
  return null;
}

function DiffBlock({ lines }: { lines: DiffLine[] }) {
  return (
    <pre className="mt-1 mb-1 max-h-72 overflow-auto rounded bg-muted p-2 pr-8 font-code whitespace-pre-wrap break-words text-foreground">
      {lines.map((line, index) => (
        // A diff doesn't reorder, and its lines may repeat.
        <div key={index} className={line.sign === '+' ? 'text-(--diff-added)' : line.sign === '-' ? 'text-(--diff-removed)' : undefined}>{line.sign} {line.text}</div>
      ))}
    </pre>
  );
}

/** A few lines of a command's output, in place; the row or the count opens all of it. */
function OutputPreview({ output, onOpen }: { output: string; onOpen: () => void }) {
  const { head, hidden, tail } = outputPreview(output);
  const block = 'whitespace-pre-wrap break-words';
  return (
    <div className="mt-0.5 ml-(--indent-chat-work) border-l border-border pl-3 font-code text-muted-foreground">
      <div className={block}>{head.join('\n')}</div>
      {hidden > 0 && <button type="button" onClick={onOpen} className={cn('rounded hover:text-foreground', FOCUS, TARGET)}>… +{hidden} lines</button>}
      {tail.length > 0 && <div className={block}>{tail.join('\n')}</div>}
    </div>
  );
}

/** Open rows stay open across new events: `opened` lives in the pane. */
function ToolRow({ tool, opened, onToggle }: { tool: ToolItem; opened: boolean; onToggle: (id: string) => void }) {
  const Icon = TOOL_ICONS[tool.toolKind];
  const open = opened;
  const failed = tool.status === 'failed';
  const diff = tool.toolKind === 'edit' && !failed ? editDiff(tool.input) : null;
  const preview = !open && !!tool.output.trim() && (failed || tool.toolKind === 'execute');
  return (
    <div data-chat-item={tool.id} className="chat-work">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onToggle(tool.id)}
        className={cn('flex w-full items-center gap-2 rounded px-1 text-left font-code text-muted-foreground hover:bg-(--color-v2-hover)', FOCUS, TARGET)}
      >
        <Icon className="size-3.5 flex-shrink-0" strokeWidth={1.8} />
        <span className={cn('min-w-0 flex-1 truncate', failed && 'text-stopped-ink')}>{tool.title}</span>
        {diff && (
          <span className="flex-shrink-0">
            <span className="text-(--diff-added)">+{diff.added}</span> <span className="text-(--diff-removed)">−{diff.removed}</span>
          </span>
        )}
        <ToolStatusMark tool={tool} />
      </button>
      {preview && <OutputPreview output={tool.output} onOpen={() => onToggle(tool.id)} />}
      {open && (
        <>
          {tool.approval && <div className="px-1 pt-0.5 text-muted-foreground">{OUTCOME_LABEL[tool.approval]}</div>}
          <div className="relative">
            {diff ? <DiffBlock lines={diff.lines} /> : (
              <pre className="mt-1 mb-1 max-h-72 overflow-auto rounded bg-muted p-2 pr-8 font-code whitespace-pre-wrap break-words text-foreground">
                {tool.output || (tool.status === 'running' ? 'Running…' : 'No output')}
              </pre>
            )}
            <button
              type="button"
              aria-label="Copy the call and its output"
              title="Copy the call and its output"
              onClick={() => { void copyTextToClipboard(tool.output ? `${tool.title}\n\n${tool.output}` : tool.title); }}
              className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), 'absolute top-1 right-1 rounded-md')}
            >
              <Copy aria-hidden className="size-3.5" strokeWidth={1.8} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function ThinkingRow({ item, opened, onToggle }: { item: Extract<FoldedItem, { type: 'thinking' }>; opened: boolean; onToggle: (id: string) => void }) {
  return (
    <div data-chat-item={item.id} className="chat-work">
      <button
        type="button"
        aria-expanded={opened}
        onClick={() => onToggle(item.id)}
        className={cn('flex w-full items-center gap-2 rounded px-1 text-left text-muted-foreground hover:bg-(--color-v2-hover)', FOCUS, TARGET)}
      >
        <Brain className="size-3.5 flex-shrink-0" strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate">{item.streaming ? 'Thinking…' : 'Thinking'}</span>
      </button>
      {opened && <div className="px-1 pt-0.5 pb-1 whitespace-pre-wrap break-words text-muted-foreground">{item.text}</div>}
    </div>
  );
}

function FoldedRow({ item, opened, onToggle }: { item: FoldedItem; opened: Set<string>; onToggle: (id: string) => void }) {
  return item.type === 'thinking'
    ? <ThinkingRow item={item} opened={opened.has(item.id)} onToggle={onToggle} />
    : <ToolRow tool={item} opened={opened.has(item.id)} onToggle={onToggle} />;
}

function ToolGroup({ tools, id, opened, onToggle }: { tools: FoldedItem[]; id: string; opened: Set<string>; onToggle: (id: string) => void }) {
  if (tools.length === 1) return <FoldedRow item={tools[0]} opened={opened} onToggle={onToggle} />;
  const groupKey = `group:${id}`;
  const open = opened.has(groupKey);
  const running = tools.some((item) => (item.type === 'tool' ? item.status === 'running' : item.streaming));
  return (
    <div className="chat-work">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onToggle(groupKey)}
        className={cn('flex w-full items-center gap-2 rounded px-1 text-left text-muted-foreground hover:bg-(--color-v2-hover)', FOCUS, TARGET)}
      >
        <ChevronRight className={cn('size-3.5 flex-shrink-0 transition-transform', open && 'rotate-90')} strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate">{foldSummary(tools)}</span>
        {running && <Loader2 className="size-3.5 flex-shrink-0 animate-spin" aria-label="Running" />}
      </button>
      {open && (
        <div className="ml-3 border-l border-border pl-2">
          {tools.map((item) => <FoldedRow key={item.id} item={item} opened={opened} onToggle={onToggle} />)}
        </div>
      )}
    </div>
  );
}

/** The exact thing being approved: the command, or the path with the change. */
function PermissionPreview({ item }: { item: PermissionItem }) {
  const { input } = item;
  const path = typeof input.file_path === 'string' ? input.file_path : null;
  const code = 'max-h-72 overflow-auto rounded bg-muted p-2 font-code whitespace-pre-wrap break-words';
  if (typeof input.command === 'string') return <pre className={code}>{input.command}</pre>;
  if (typeof input.old_string === 'string' || typeof input.new_string === 'string') {
    return (
      <div className="space-y-1">
        {path && <div className="font-code break-all">{path}</div>}
        <pre className={code}>
          {String(input.old_string ?? '').split('\n').map((line, i) => <div key={`o${i}`} className="text-(--diff-removed)">- {line}</div>)}
          {String(input.new_string ?? '').split('\n').map((line, i) => <div key={`n${i}`} className="text-(--diff-added)">+ {line}</div>)}
        </pre>
      </div>
    );
  }
  if (typeof input.content === 'string') {
    return (
      <div className="space-y-1">
        {path && <div className="font-code break-all">{path}</div>}
        <pre className={code}>{input.content}</pre>
      </div>
    );
  }
  return <pre className={code}>{JSON.stringify(input, null, 2)}</pre>;
}

function SettledRow({ label, outcome }: { label: string; outcome: RequestOutcome }) {
  return <div className="px-1 text-muted-foreground">{OUTCOME_LABEL[outcome]}: <span className="font-code">{label}</span></div>;
}

function PermissionCard({ item, onAnswer }: { item: PermissionItem; onAnswer: (id: string, reply: PermissionReply) => void }) {
  // Why not, for the agent: opened on demand, sent with either refusal.
  const [note, setNote] = useState<string | null>(null);
  if (item.outcome) return <SettledRow label={item.title} outcome={item.outcome} />;
  const button = CARD_BUTTON;
  const deny = (interrupt: boolean) => onAnswer(item.id, { decision: 'deny', ...(note?.trim() ? { message: note.trim() } : {}), ...(interrupt ? { interrupt: true } : {}) });
  return (
    <div className="space-y-2 rounded-xl border border-status-you/40 bg-card p-3">
      {/* Plain text: tool and server names come from configuration. */}
      <div className="font-code font-medium break-words">{item.title}</div>
      {item.reason && <div className="text-muted-foreground">{item.reason}</div>}
      <PermissionPreview item={item} />
      {note !== null && (
        <input
          type="text"
          aria-label="Why not, for the agent"
          placeholder="Why not? (optional, sent with Deny)"
          value={note}
          autoFocus
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); deny(!!item.denyStopsTurn); } }}
          className={FIELD}
        />
      )}
      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
        <button type="button" className={button} onClick={() => onAnswer(item.id, { decision: 'allow' })}>Allow once</button>
        {item.alwaysScope && (
          <button type="button" className={button} title={item.alwaysScope} onClick={() => onAnswer(item.id, { decision: 'always' })}>Always</button>
        )}
        {/* Where refusing ends the turn anyway, one button says so; elsewhere the agent goes on, or stops too. */}
        {item.denyStopsTurn ? (
          <button type="button" className={button} title="Refuses this call; the turn ends with it" onClick={() => deny(true)}>Deny and stop</button>
        ) : (
          <>
            <button type="button" className={button} title="Refuses this call; the agent goes on without it" onClick={() => deny(false)}>Deny</button>
            <button type="button" className={button} title="Refuses this call and stops the turn" onClick={() => deny(true)}>Deny and stop</button>
          </>
        )}
        {note === null && (
          <button type="button" className={cn(buttonVariants({ variant: 'ghost' }), 'max-md:min-h-(--target-touch)')} onClick={() => setNote('')}>Say why…</button>
        )}
      </div>
      {item.alwaysScope && <div className="text-muted-foreground">Always: {item.alwaysScope}</div>}
    </div>
  );
}

function QuestionBlock({ question, chosen, onChange }: { question: Question; chosen: string; onChange: (value: string) => void }) {
  const picked = question.multiSelect ? chosen.split(', ').filter(Boolean) : [chosen];
  const toggle = (label: string) => {
    if (!question.multiSelect) { onChange(label); return; }
    onChange((picked.includes(label) ? picked.filter((p) => p !== label) : [...picked, label]).join(', '));
  };
  return (
    <div className="space-y-1.5">
      <div className="font-medium break-words">{question.question}</div>
      <div className="flex flex-col gap-1.5">
        {question.options.map((option) => (
          <button
            key={option.label}
            type="button"
            aria-pressed={picked.includes(option.label)}
            onClick={() => toggle(option.label)}
            className={cn(
              'rounded-lg border border-border px-3 py-1.5 text-left hover:bg-(--color-v2-hover)', FOCUS, TARGET,
              picked.includes(option.label) && 'border-foreground bg-(--color-v2-selected)',
            )}
          >
            {option.label}
            {option.description && <span className="block text-muted-foreground">{option.description}</span>}
          </button>
        ))}
      </div>
      <input
        type={question.secret ? 'password' : 'text'}
        autoComplete="off"
        aria-label="Your own answer"
        placeholder={question.options.length > 0 ? 'Or your own answer' : 'Your answer'}
        value={question.options.some((option) => picked.includes(option.label)) ? '' : chosen}
        onChange={(event) => onChange(event.target.value)}
        className={FIELD}
      />
    </div>
  );
}

function QuestionCard({ item, onAnswer }: { item: QuestionItem; onAnswer: (id: string, reply: PermissionReply) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  if (item.outcome) return <SettledRow label={item.questions[0]?.question ?? 'Question'} outcome={item.outcome} />;
  const complete = item.questions.every((question) => answers[question.question]?.trim());
  return (
    <div className="space-y-3 rounded-xl border border-status-you/40 bg-card p-3">
      {item.questions.map((question) => (
        <QuestionBlock
          key={question.question}
          question={question}
          chosen={answers[question.question] ?? ''}
          onChange={(value) => setAnswers((prev) => ({ ...prev, [question.question]: value }))}
        />
      ))}
      <div className="flex flex-col gap-2 md:flex-row">
        <button
          type="button"
          disabled={!complete}
          onClick={() => onAnswer(item.id, { decision: 'answer', answers })}
          className={CARD_BUTTON}
        >
          Answer
        </button>
        <button
          type="button"
          onClick={() => onAnswer(item.id, { decision: 'deny' })}
          className={CARD_BUTTON}
        >
          Skip
        </button>
      </div>
    </div>
  );
}

/** Under the user's own message: the comments and Explains on its passages, each with Edit and Remove or Undo, and the open comment box. */
function OwnMessageComments({ messageId }: { messageId: string }) {
  const reply = useContext(ReplyContext);
  if (!reply?.canCollect) return null;
  const { sessionId, draft } = reply;
  const editing = draft.editing?.messageId === messageId ? draft.editing : null;
  const comments = draft.items
    .filter((item) => item.messageId === messageId && (item.kind === 'comment' || item.kind === 'explain') && item.id !== editing?.itemId)
    .sort((a, b) => a.offset - b.offset);
  if (comments.length === 0 && !editing) return null;
  return (
    <div className="flex w-full max-w-(--size-chat-bubble) flex-col gap-1.5">
      {comments.map((item) => (
        <AnswerLine
          key={item.id}
          item={item}
          passage={item.quote}
          onEdit={() => dispatchReply(sessionId, { type: 'startEdit', at: item, itemId: item.id })}
          onRemove={() => { dispatchReply(sessionId, { type: 'remove', id: item.id }); reply.onAnswered?.(); }}
        />
      ))}
      {editing && <CommentEditor sessionId={sessionId} quote={editing.quote} text={editing.text} onDone={() => reply.onAnswered?.()} />}
    </div>
  );
}

function JumpToLatest() {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();
  const compact = useCompactLayout();
  if (isAtBottom) return null;
  return (
    <button
      type="button"
      onClick={() => { void scrollToBottom(); }}
      className={cn('absolute bottom-2 left-1/2 z-(--z-chat-jump) flex -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-card px-3 py-1 shadow-raised', FOCUS, TARGET)}
      style={compact ? { bottom: 'calc(var(--composer-offset) + var(--spacing) * 2)' } : undefined}
    >
      <ArrowDown aria-hidden className="size-3" /> Jump to latest
    </button>
  );
}

/**
 * The library follows the content's size only. A phone's keyboard and a growing input
 * shrink the view around it instead, which would leave the newest lines hidden. Whether
 * the reader was at the bottom is measured, not taken from the library's lock: an iOS
 * bounce at the bottom scrolls up a little and releases that lock.
 */
function FollowOnViewResize() {
  const { scrollRef } = useStickToBottomContext();
  useEffect(() => {
    const view = scrollRef.current;
    if (!view || typeof ResizeObserver === 'undefined') return undefined;
    let height = view.clientHeight;
    const observer = new ResizeObserver(() => {
      if (wasAtBottom(view, height)) view.scrollTop = view.scrollHeight;
      height = view.clientHeight;
    });
    observer.observe(view);
    return () => observer.disconnect();
  }, [scrollRef]);
  return null;
}

/** Lets the pane re-pin the scroll when a sent message arrives. */
function PinOnSend({ pinRef, unpinRef }: { pinRef: React.MutableRefObject<(() => void) | null>; unpinRef: React.MutableRefObject<(() => void) | null> }) {
  const { scrollToBottom, stopScroll } = useStickToBottomContext();
  useEffect(() => {
    pinRef.current = () => { void scrollToBottom(); };
    unpinRef.current = stopScroll;
    return () => { pinRef.current = null; unpinRef.current = null; };
  }, [pinRef, unpinRef, scrollToBottom, stopScroll]);
  return null;
}

/**
 * A chat whose history just landed, and one switched to, stands at its end at once: the glide that follows live
 * answers would run through the whole history.
 */
function LandOnHistory({ sessionId, landed }: { sessionId: string; landed: number }) {
  const { scrollRef, scrollToBottom, stopScroll } = useStickToBottomContext();
  useLayoutEffect(() => {
    const view = scrollRef.current;
    if (!view) return;
    // Ends a glide under way, which would pull the view back to where it was heading.
    stopScroll();
    view.scrollTop = view.scrollHeight;
    void scrollToBottom('instant');
    // Only a landing or another session runs this (the rest keeps its identity); the library follows what streams in.
  }, [sessionId, landed, scrollRef, scrollToBottom, stopScroll]);
  return null;
}

/**
 * The window over a long chat (chat-window.ts): it starts over at the last groups when history lands or the session
 * changes, and stays put while live messages are added. `include` and `showAll` bring back what a jump points at.
 */
function useChatWindow(groups: RenderGroup[], key: string) {
  const [shown, setShown] = useState(() => ({ key, start: initialStart(groups, WINDOW) }));
  // Computed while rendering, so a landed history never paints with the window of the one before. A chat that
  // became shorter than what is left out starts over too.
  const stale = shown.key !== key || (shown.start > 0 && shown.start >= groups.length);
  const start = stale ? initialStart(groups, WINDOW) : shown.start;
  if (stale) setShown({ key, start });
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const showEarlier = useCallback(() => setShown((now) => ({ ...now, start: earlierStart(now.start, STEP) })), []);
  const include = useCallback((itemId: string) => setShown((now) => {
    const at = startIncluding(groupsRef.current, itemId, now.start);
    // A step of context above it, so the jump does not end at the very top, where earlier messages load by themselves.
    return at < now.start ? { ...now, start: earlierStart(at, STEP) } : now;
  }), []);
  const showAll = useCallback(() => setShown((now) => ({ ...now, start: 0 })), []);
  return { start, showEarlier, include, showAll };
}

/**
 * Above the first message shown while earlier ones are left out: they come when it scrolls into view, or on its
 * button. What was being read stays where it was.
 */
function EarlierMessages({ start, onShow }: { start: number; onShow: () => void }) {
  const { scrollRef, stopScroll } = useStickToBottomContext();
  const button = useRef<HTMLButtonElement>(null);
  const heightBefore = useRef<number | null>(null);
  const show = useCallback(() => {
    // Reading older messages: the view no longer follows the newest line.
    stopScroll();
    heightBefore.current = scrollRef.current?.scrollHeight ?? null;
    onShow();
  }, [onShow, scrollRef, stopScroll]);
  useLayoutEffect(() => {
    const view = scrollRef.current;
    if (view && heightBefore.current !== null) view.scrollTop += view.scrollHeight - heightBefore.current;
    heightBefore.current = null;
  }, [start, scrollRef]);
  // Watched anew after each step: a button still in view asks again.
  useEffect(() => {
    const element = button.current;
    if (!element || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) show();
    }, { root: scrollRef.current });
    observer.observe(element);
    return () => observer.disconnect();
  }, [start, show, scrollRef]);
  if (start === 0) return null;
  return (
    <div className="flex justify-center">
      <button ref={button} type="button" onClick={show} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'text-muted-foreground max-md:min-h-(--target-touch)')}>
        Show earlier messages
      </button>
    </div>
  );
}

/**
 * Where the agent ended its turn, as one quiet line under its reply: the state in words, so it
 * reads without colour.
 */
function TurnEnd({ call, owner, agent }: { call: TurnEndCall; owner: string | null; agent: string | null }) {
  const { zone } = useTimeZone();
  const { label, detail } = turnEndLine(call, { owner, agent, now: Date.now(), zone });
  return (
    <div className="px-1 text-muted-foreground break-words">
      <span className="font-medium">{label}</span>{detail && ` · ${detail}`}
    </div>
  );
}

/** What goes with the next message, for the line under the message box; null for nothing. */
export const readsNote = (reads: number | undefined): string | null =>
  reads ? `The agent reads ${count(reads, 'sub-task')} before it answers` : null;

/** A passage shown on a jump back to it carries this for a moment: index.css flashes it, or marks it under reduced motion. */
const FLASH_ATTR = 'data-reply-flash';
/** How long the mark stays under reduced motion, which has no animation to end it: the flash's own --duration-highlight. */
export const FLASH_MS = 2000;
/** The reader asked for reduced motion, or the browser cannot say: a scroll then jumps instead of gliding. */
const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;

/**
 * What a change to the collected reply says to a screen reader: the answer added or changed, or a removal. An Explain
 * added says nothing: its row in the reply is what changed.
 */
export function replyChange(before: ReplyItem[], after: ReplyItem[]): string | null {
  const changed = after.find((item) => {
    const was = before.find((one) => one.id === item.id);
    return !was || was.kind !== item.kind || was.text !== item.text;
  });
  if (changed) {
    if (changed.kind === 'explain') return null;
    if (changed.question === null) return 'Comment added.';
    return `Question ${changed.question}: ${changed.kind === 'comment' ? 'comment added' : answerWord(changed)}.`;
  }
  return after.length < before.length ? 'Removed from your reply.' : null;
}

/** The newest item's id: where a split from the end of the chat is marked. */
const latestItemId = (items: ChatItem[]): string | null => items.at(-1)?.id ?? null;

/** The files attached to a message, under it: one that is there opens from the host, one that is gone says so. */
function SentFiles({ files }: { files: ChatFile[] }) {
  return (
    <ul aria-label="Attached files" className="flex max-w-(--size-chat-bubble) flex-wrap justify-end gap-1.5">
      {files.map((file, index) => {
        const parts = <FileChipParts name={file.name} size={file.size} />;
        return (
          <li key={file.path ?? `${index}-${file.name}`} className="flex min-w-0">
            {file.path && file.size !== null ? (
              <a href={fileUrl(file.path)} target="_blank" rel="noreferrer" title={file.path} className={cn(FILE_CHIP, 'transition-colors duration-(--duration-fast) hover:border-border-strong', FOCUS)}>
                {parts}
              </a>
            ) : (
              <span title={file.size === null ? 'This file is gone' : file.name} className={FILE_CHIP}>{parts}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const Messages = memo(function Messages({
  sessionId, items, groups, start, onShowEarlier, waiting, onJumpBack, owner, agent, agents, agentTools, opened, onToggle: toggle, onAnswer, onStopAgent, onSplit, onRewind, onWithdraw, marks, renderMark, offers, onOffer, onKeep, sorts, onSort, onLater, renderCreated,
}: {
  /** The session, for the files its replies name (relative paths are read from its folder). */
  sessionId: string;
  items: ChatItem[];
  /** The items as they are shown, and the first of those groups on the page. */
  groups: RenderGroup[];
  start: number;
  onShowEarlier: () => void;
  /** The agent's message that waits on the user, whose questions are marked; null for none. */
  waiting: Waiting | null;
  /** A quote in a sent reply was picked: show its passage in the messages before that reply. */
  onJumpBack: (replyId: string, passage: SentPassage) => void;
  /** The user's handle and the session's agent's, for the line that ends a turn; null while not known. */
  owner: string | null;
  agent: string | null;
  agents: AgentTask[];
  agentTools: Record<string, AgentTool[]>;
  opened: Set<string>;
  onToggle: (id: string) => void;
  onAnswer: (id: string, reply: PermissionReply) => void;
  /** Null: the runtime cannot stop a subagent on its own. */
  onStopAgent: ((taskId: string) => void) | null;
  /** Split the topic off from this message on (the New task window, split prefill). */
  onSplit: (itemId: string) => void;
  /** Go back to before one of the user's messages (the rewind menu on it); null: the runtime does not rewind. */
  onRewind: ((itemId: string) => void) | null;
  /** Take back a message of the user's that waits for the agent; null: the runtime does not rewind. */
  onWithdraw: ((itemId: string) => void) | null;
  marks: SplitMark[];
  renderMark: (mark: SplitMark) => React.ReactNode;
  /** The user's choice on each offer the agent made, by its tool call's id. */
  offers: Record<string, 'split' | 'kept'>;
  onOffer: (id: string, offer: SplitOffer) => void;
  onKeep: (id: string, offer: SplitOffer) => void;
  /** What came of each sort the agent proposed, by its tool call's id. */
  sorts: Record<string, string>;
  onSort: (id: string, rows: SortProposal[]) => void;
  onLater: (id: string) => void;
  /** A task the agent created, as a bar with Undo. */
  renderCreated: (created: { taskId: string; title: string; displayTitle?: string }) => React.ReactNode;
}) {
  // The files the replies name, looked up once for the chat: a chip opens its file, ← → the chat's others.
  const replyTexts = useMemo(() => items.flatMap((i) => (i.type === 'assistant' && !i.streaming ? [i.text] : [])), [items]);
  const chatFiles = useChatFiles(replyTexts, sessionId);
  const marksAfter = (id: string) => marks.filter((m) => m.afterItemId === id).map((m) => <Fragment key={m.opId}>{renderMark(m)}</Fragment>);
  const known = new Set(items.map((i) => i.id));
  return (
    // Focusable, so the Esc that leaves the empty message box has somewhere to go.
    <div role="log" aria-live="off" tabIndex={-1} className={cn(COLUMN, 'space-y-4 pt-4 pb-1', FOCUS)}>
      <EarlierMessages start={start} onShow={onShowEarlier} />
      {groups.slice(start).map((group) => {
        const rendered = renderGroup(group);
        if (group.kind === 'system') return <Fragment key={`g-${group.id}`}>{rendered}{group.lines.map((line) => marksAfter(line.id))}</Fragment>;
        const id = group.kind === 'item' ? group.item.id : null;
        return id ? <Fragment key={`g-${id}`}>{rendered}{marksAfter(id)}</Fragment> : rendered;
      })}
      {marks.filter((m) => m.afterItemId === null || !known.has(m.afterItemId)).map((m) => <Fragment key={m.opId}>{renderMark(m)}</Fragment>)}
    </div>
  );

  function renderGroup(group: RenderGroup) {
        if (group.kind === 'agent') {
          const { tool } = group;
          return (
            <AgentCard
              key={tool.id}
              tool={tool}
              agent={agents.find((agent) => agent.toolId === tool.id) ?? null}
              tools={agentTools[tool.id] ?? []}
              opened={opened.has(tool.id)}
              onToggle={toggle}
              onStop={onStopAgent}
            />
          );
        }
        if (group.kind === 'tools') return <ToolGroup key={group.id} id={group.id} tools={group.tools} opened={opened} onToggle={toggle} />;
        if (group.kind === 'system') return <SystemLines key={group.id} lines={group.lines} opened={opened} onToggle={toggle} />;
        if (group.kind === 'tree') return <TreeReadLine key={group.tool.id} item={group.tool} opened={opened.has(group.tool.id)} onToggle={toggle} />;
        if (group.kind === 'status') return <TurnEnd key={group.id} call={group.call} owner={owner} agent={agent} />;
        if (group.kind === 'created') return <Fragment key={group.id}>{renderCreated(group)}</Fragment>;
        if (group.kind === 'sort') {
          const { id, rows, reason } = group;
          return <SortCard key={id} topics={rows.length} reason={reason} result={sorts[id] ?? null} onSort={() => onSort(id, rows)} onLater={() => onLater(id)} />;
        }
        if (group.kind === 'offer') {
          const { id, offer } = group;
          return <OfferCard key={id} title={offer.title} reason={offer.reason} decided={offers[id] ?? null} onSplit={() => onOffer(id, offer)} onKeep={() => onKeep(id, offer)} />;
        }
        const { item } = group;
        switch (item.type) {
          case 'user':
            return (
              <div key={item.id} data-chat-item={item.id} className="group/msg relative flex flex-col items-end gap-1 pt-2">
                {item.images.length > 0 && (
                  <div className="flex max-w-(--size-chat-bubble) flex-wrap justify-end gap-1">
                    {item.images.map((image, index) => (image.url ? (
                      <a key={image.url} href={image.url} target="_blank" rel="noreferrer">
                        <img src={image.url} alt="Pasted" className="max-h-40 rounded-md border border-border" />
                      </a>
                    ) : (
                      // A stored image has nothing else to tell it apart.
                      <span key={index} className="flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-muted-foreground">
                        <ImageIcon aria-hidden className="size-3.5" strokeWidth={1.8} /> Image
                      </span>
                    )))}
                  </div>
                )}
                {item.files && item.files.length > 0 && <SentFiles files={item.files} />}
                {item.text && <SentReply text={item.text} onJump={(passage) => onJumpBack(item.id, passage)} />}
                <OwnMessageComments messageId={item.id} />
                {item.queued && <span className="text-muted-foreground">queued</span>}
                <MessageActions
                  onSplit={() => onSplit(item.id)}
                  {...(item.queued ? (onWithdraw ? { onWithdraw: () => onWithdraw(item.id) } : {}) : (onRewind ? { onRewind: () => onRewind(item.id) } : {}))}
                />
              </div>
            );
          case 'assistant':
            return (
              <div key={item.id} data-chat-item={item.id} className="group/msg relative">
                <ReplyMessage id={item.id}>
                  <Assistant
                    text={item.text}
                    streaming={item.streaming}
                    fileRefs={item.streaming ? '' : resolvedRefs(item.text, chatFiles).join('\n')}
                    questions={waiting?.messageId === item.id ? waiting.questions : undefined}
                    onOpenRef={(ref) => { const file = chatFiles.byRef.get(ref); if (file) openChatFile(chatFiles, file); }}
                  />
                </ReplyMessage>
                {!item.streaming && <FileChips text={item.text} files={chatFiles} />}
                {!item.streaming && <MessageActions onSplit={() => onSplit(item.id)} />}
              </div>
            );
          case 'permission':
            return <PermissionCard key={item.id} item={item} onAnswer={onAnswer} />;
          case 'question':
            return <QuestionCard key={item.id} item={item} onAnswer={onAnswer} />;
          case 'steps_read':
            return <StepsReadLine key={item.id} item={item} opened={opened.has(item.id)} onToggle={toggle} />;
          case 'notice':
            return <div key={item.id} className="px-1 text-muted-foreground">{item.text}</div>;
          case 'error':
            return <div key={item.id} role="alert" className="rounded-lg border border-status-stopped/40 px-3 py-2 text-stopped-ink break-words">{item.text}</div>;
          case 'interrupted':
            return <div key={item.id} className="px-1 text-muted-foreground">Stopped.</div>;
          default:
            return null;
        }
  }
});

export function ChatPane({
  paneId, projectId, sessionId, session, isActive, whenIdle = false, spaceId, composer, placeholder,
}: {
  paneId: string; projectId: string; sessionId: string; session: ProjectSession | null; isActive: boolean; whenIdle?: boolean;
  /** Outside the desks (the task panel): the session's space, which a pane takes from its desk. */
  spaceId?: string | null;
  /**
   * In place of the session's own input and status bar: a closed task's chat (task panel), where writing
   * reopens the task or starts a follow-up instead of going to the session straight away.
   */
  composer?: React.ReactNode;
  /** What its input says while it is empty and no turn runs. */
  placeholder?: string;
}) {
  const { chat, connection, switching, problem, terminalBusy, toolServers, toolServersError, toolServerSignIns, refused, restored, landed } = useChatSession(sessionId);
  const { start, send, interrupt, answer, setMode, setModel, setEffort, stopAgent, reconnect, takeOver, restart, askToolServers, changeToolServer, finishToolServerSignIn, presence, rewindPoints, rewindPreview, rewind, withdraw } = useChatSocket(paneId, projectId, sessionId, whenIdle, spaceId);
  const pinRef = useRef<(() => void) | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [serversOpen, setServersOpen] = useState(false);
  const running = chat.activity !== 'idle';
  const unpinRef = useRef<(() => void) | null>(null);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [searching, setSearching] = useState(false);
  const groups = useMemo(() => groupItems(chat.items), [chat.items]);
  const { start: firstShown, showEarlier, include, showAll } = useChatWindow(groups, `${sessionId}:${landed}`);
  const toggle = useCallback((id: string) => {
    setOpened((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  const reveal = useCallback((keys: string[], itemId: string) => {
    include(itemId);
    setOpened((prev) => (keys.every((key) => prev.has(key)) ? prev : new Set([...prev, ...keys])));
  }, [include]);
  const itemsRef = useRef(chat.items);
  itemsRef.current = chat.items;
  const expandLatest = useCallback(() => {
    const id = latestToolId(itemsRef.current);
    if (!id) return;
    const keys = keysToReveal(itemsRef.current, id);
    setOpened((prev) => {
      const next = new Set(prev);
      // Closing leaves the group open: it may hold other rows being read.
      if (prev.has(id)) next.delete(id); else keys.forEach((key) => next.add(key));
      return next;
    });
  }, []);
  const openSearch = useCallback(() => setSearching(true), []);
  const closeSearch = useCallback(() => setSearching(false), []);
  // Rewinding (rewind.ts): the menu above the box, what runs now, and why the last one failed.
  const rewinds = hasFeature(chat, 'rewind');
  const [rewindMenu, setRewindMenu] = useState<{ initial: string | null } | null>(null);
  const [rewinding, setRewinding] = useState<'rewind' | 'take_back' | null>(null);
  const [rewindError, setRewindError] = useState<string | null>(null);
  // A rewind asked from another session answers into that session's box (chat-store), not this view's state.
  useEffect(() => { setRewindMenu(null); setRewindError(null); setRewinding(null); }, [sessionId]);
  const inputRef = useRef<HTMLDivElement>(null);
  const focusComposer = useCallback(() => { inputRef.current?.querySelector('textarea')?.focus(); }, []);
  const openRewind = useCallback((initial: string | null) => {
    if (!rewinds) return;
    setRewindError(null);
    setRewindMenu({ initial });
  }, [rewinds]);
  const openRewindMenu = useCallback(() => openRewind(null), [openRewind]);
  const closeRewind = useCallback(() => {
    setRewindMenu(null);
    setRewindError(null);
    focusComposer();
  }, [focusComposer]);
  // What a rewind gave back goes into the box; the menu is done with.
  const gaveBack = useCallback((result: Extract<RewindResult, { ok: true }>) => {
    setRewindMenu(null);
    setRewindError(null);
    if (restoresAnything(result.restored)) restoreToBox(sessionId, result.restored);
    focusComposer();
  }, [sessionId, focusComposer]);
  // A rewind that did not happen may still give back messages that waited: they go into the box.
  const keptBack = useCallback((result: Extract<RewindResult, { ok: false }>) => {
    if (result.restored && restoresAnything(result.restored)) restoreToBox(sessionId, result.restored);
  }, [sessionId]);
  const restorePoint = useCallback((point: RewindPoint, choice: RestoreChoice) => {
    setRewindError(null);
    setRewinding('rewind');
    // What goes back into the box, as this view has it: for when the host's answer can't be had.
    const held = choice === 'code' ? localRestore([], point.id, false) : localRestore(itemsRef.current, point.id, true);
    void rewind(point.id, { conversation: choice !== 'code', code: choice !== 'conversation' }, held).then((result) => {
      setRewinding(null);
      if (result.ok) { gaveBack(result); return; }
      keptBack(result);
      setRewindError(result.message);
    });
  }, [rewind, gaveBack, keptBack]);
  // A queued message, from its row or the menu: a failure is said where it was asked.
  const withdrawMessage = useCallback((id: string) => {
    setRewindError(null);
    setRewinding('take_back');
    void withdraw(id, localRestore(itemsRef.current, id, false)).then((result) => {
      setRewinding(null);
      if (result.ok) gaveBack(result);
      else if (rewindMenu) setRewindError(result.message);
      else setProblem(sessionId, result.message);
    });
  }, [withdraw, gaveBack, rewindMenu, sessionId]);
  // Esc and Stop: a turn that produced nothing yet gives its message back into the box; any other only stops.
  const stopOrTakeBack = useCallback(() => {
    const target = rewinds && running && !rewinding ? takeBackTarget(itemsRef.current) : null;
    if (!target) { interrupt(); return; }
    setRewinding('take_back');
    void rewind(target, { conversation: true, code: false, onlyUnanswered: true }, localRestore(itemsRef.current, target, true)).then((result) => {
      setRewinding(null);
      if (result.ok) { gaveBack(result); return; }
      keptBack(result);
      // Answered meanwhile: it was only stopped, as asked.
      if (result.reason !== 'answered') setProblem(sessionId, result.message);
    });
  }, [rewinds, running, rewinding, interrupt, rewind, gaveBack, keptBack, sessionId]);
  useChatShortcuts(rootRef, running, isActive, stopOrTakeBack, expandLatest, openSearch);
  const escape = useRewindEscape(rewinds, running, openRewindMenu);
  const { left } = escape;
  const logOf = useCallback(() => rootRef.current?.querySelector<HTMLElement>('[role="log"]') ?? null, []);
  // Esc left the empty box: for the open questions it went to, else for the conversation.
  const leaveBox = useCallback(() => {
    left();
    const log = logOf();
    if (log && !log.contains(document.activeElement)) log.focus({ preventScroll: true });
  }, [left, logOf]);
  const queued = useMemo(() => chat.items.flatMap((item) => (item.type === 'user' && !item.origin && item.queued ? [{ id: item.id, text: item.text }] : [])), [chat.items]);
  const status = (rewinding === 'rewind' ? 'Rewinding…' : rewinding === 'take_back' ? 'Taking the message back…' : null)
    ?? switching
    ?? (connection === 'closed' ? 'Reconnecting…' : connection === 'connecting' ? 'Connecting…' : statusLine(chat));

  const [offers, setOffers] = useState<Record<string, 'split' | 'kept'>>({});
  const [sortOpen, setSortOpen] = useState<{ id: string; rows: SortProposal[] } | null>(null);
  const [sorts, setSorts] = useState<Record<string, string>>({});
  const openSort = useCallback((id: string, rows: SortProposal[]) => setSortOpen({ id, rows }), []);
  // Tasks the agent created: Undo drops one through the board's close (it waits out the board's undo window).
  const { data: board } = useTaskBoard();
  // The agent the session runs as: its space's (a pane's space is its desk's; null is the main space).
  const spaces = useSpaces();
  const spaceKey = spaceId !== undefined ? spaceId : getDeskOfPane(paneId)?.spaceId ?? null;
  const agent = (spaceKey ? spaces.find((s) => s.id === spaceKey) : spaces.find((s) => s.main))?.agent ?? null;
  const [dropped, setDropped] = useState<Record<string, 'undoing' | 'undone' | { error: string }>>({});
  const renderCreated = useCallback((created: { taskId: string; title: string; displayTitle?: string }) => {
    const { taskId } = created;
    const task = board?.tasks.find((t) => t.id === taskId);
    const local = dropped[taskId];
    const state = local ?? (!task ? 'unknown' : task.status === 'planned' || task.status === 'active' ? 'open' : 'undone');
    return (
      <CreatedMarker
        title={createdTaskName(created, task ?? board?.closed?.find((t) => t.id === taskId))}
        state={state}
        onUndo={() => {
          if (!task) return;
          setDropped((prev) => ({ ...prev, [taskId]: 'undoing' }));
          void closeTask(task).then((answer) => {
            setDropped((prev) => ({ ...prev, [taskId]: answer.ok ? 'undone' : { error: answer.message } }));
            window.dispatchEvent(new Event('cockpit:tasks'));
          });
        }}
      />
    );
  }, [board, dropped]);
  const [marks, setMarks] = useState<SplitMark[]>([]);
  const [announced, setAnnounced] = useState('');
  // The pane of a session a split started or went to: the one that shows it, else a new one.
  const openSplitSession = useCallback((id: string) => {
    closeSearchWindow();
    const pane = paneHoldingSession(id);
    if (pane) activatePane(pane.id);
    else openInPane({ surface: 'session', projectId, sessionId: id });
  }, [projectId]);
  const renderMark = useCallback((mark: SplitMark) => (
    <SplitMarker
      mark={mark}
      now={Date.now()}
      onOpen={() => { if (mark.sessionId) openSplitSession(mark.sessionId); }}
      onUndo={() => {
        void undoSplit(mark.opId).then((answer) => {
          if (!answer.ok) return;
          // A session the existing task already had keeps running after Undo, and so does its pane.
          const pane = closesPaneOnUndo(mark) ? paneHoldingSession(mark.sessionId!) : undefined;
          if (pane) removePane(pane.id);
          setMarks((prev) => prev.map((m) => (m.opId === mark.opId ? { ...m, undone: true } : m)));
        });
      }}
    />
  ), [openSplitSession]);

  // Split: the New task window opens with the draft (lib/new-task.ts); once it went through, the chat marks it here.
  const startSplit = useCallback((from: { upTo?: string; offer?: { id: string; draft: SplitOffer } }) => {
    const offered = from.offer ? { title: from.offer.draft.title, relation: from.offer.draft.relation, projectId: from.offer.draft.project, brief: from.offer.draft.brief, existingTaskId: from.offer.draft.task } : undefined;
    openNewTask({ split: { sessionId, projectId, upTo: from.upTo, ...(offered ? { offered } : {}), onDone: (result: SplitDone) => {
      const offerId = from.offer?.id;
      if (offerId) setOffers((prev) => ({ ...prev, [offerId]: 'split' }));
      setMarks((prev) => [...prev, {
        opId: result.opId, title: result.title, afterItemId: from.upTo ?? latestItemId(itemsRef.current),
        ...(result.sessionId ? { sessionId: result.sessionId } : {}), ...(result.routed ? { routed: true } : {}), parked: result.parked, undoUntil: result.undoUntil,
      }]);
      // A task has one session at a time: onto a task that had its session, the brief went there and it opens.
      const toOpen = sessionToOpen(result);
      if (toOpen) openSplitSession(toOpen);
      // A session of its own, with the user: its pane opens by itself, and nothing stays over it.
      else if (!result.parked) closeSearchWindow();
      setAnnounced(`Split off ${result.title}${result.parked ? ', parked in Plan' : result.routed ? ', sent to the session the task already had' : ', opened in a new pane'}.`);
      // The new task and session show in the tasks card now, not at the next poll.
      window.dispatchEvent(new Event('cockpit:tasks'));
    } } });
  }, [sessionId, projectId, openSplitSession]);
  const openSplit = useCallback((itemId: string) => startSplit({ upTo: itemId }), [startSplit]);
  const openOffer = useCallback((id: string, offer: SplitOffer) => startSplit({ offer: { id, draft: offer } }), [startSplit]);

  // Keep it here: the agent hears it as the user's reply, so it carries on and does not offer the topic again.
  const keepOffer = useCallback((id: string, offer: SplitOffer) => {
    if (send(keepItHereMessage(offer.title), [])) setOffers((prev) => ({ ...prev, [id]: 'kept' }));
  }, [send]);

  // Later: the agent hears it, so it does not propose the sort again before the next compaction.
  const sortLater = useCallback((id: string) => {
    if (send(SORT_LATER_MESSAGE, [])) setSorts((prev) => ({ ...prev, [id]: 'Later.' }));
  }, [send]);

  // The host holds the last step's close back while someone types, scrolls or clicks here, or has a draft (host hand-backs.ts).
  const draftRef = useRef(false);
  const inputToldAt = useRef(0);
  const onDraft = useCallback((holds: boolean) => { draftRef.current = holds; presence(holds, false); }, [presence]);
  const onInput = useCallback(() => {
    const now = Date.now();
    if (now - inputToldAt.current < PRESENCE_EVERY_MS) return;
    inputToldAt.current = now;
    presence(draftRef.current, true);
  }, [presence]);

  // A collected reply that went out: the message box clears it next, which says nothing more.
  const replySent = useRef(false);
  const onSend = useCallback((text: string, images: string[], files: SentFile[]) => {
    const alone = images.length === 0 && files.length === 0;
    if (text.trim() === '/mcp' && alone) { setServersOpen(true); return true; }
    if (isPaneCommand(text, 'split') && alone) { startSplit({}); return true; }
    if (isPaneCommand(text, 'rewind') && alone && rewinds) { openRewind(null); return true; }
    if (text.trim() === '/restart' && alone) { restart(); return true; }
    const sent = send(text, images, files);
    if (sent) pinWhenSentArrives.current = true;
    replySent.current = sent && parseReply(text) !== null;
    if (replySent.current) setAnnounced(running ? 'Reply queued.' : 'Reply sent.');
    return sent;
  }, [send, restart, running, rewinds, openRewind, startSplit]);

  // Pinned on arrival, not on send: the message comes back from the host, and an input
  // shrinking in between scrolls the view up, which the library takes for the reader's doing.
  const pinWhenSentArrives = useRef(false);
  const latestSentId = latestUserMessageId(chat.items);
  useEffect(() => {
    if (!latestSentId || !pinWhenSentArrives.current) return;
    pinWhenSentArrives.current = false;
    pinRef.current?.();
  }, [latestSentId]);

  // On a phone the input floats over the conversation, so the view keeps its height
  // and the input's height goes into the conversation's bottom padding.
  const compact = useCompactLayout();
  useEffect(() => {
    const input = inputRef.current;
    const root = rootRef.current;
    if (!compact || !input || !root || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => root.style.setProperty('--composer-height', `${input.offsetHeight}px`));
    observer.observe(input);
    return () => observer.disconnect();
  }, [compact]);

  // The reply being collected: answers to the waiting message's questions and comments on any passage. A closed
  // task's chat and one the terminal fallback holds collect nothing: their input does not send to the session.
  const reply = useReplyDraft(sessionId);
  const canCollect = !composer && !terminalBusy;
  // The block whose margin icons a tap showed; a tap elsewhere or a scroll hides them.
  const [touched, setTouched] = useState<string | null>(null);
  const messageOrder = useMemo(() => chat.items.map((item) => item.id), [chat.items]);
  // The same object while the questions stay, so only the messages they concern render again. A message whose
  // questions the reply answers keeps waiting until the reply is sent or its answers are taken out.
  const waitingKey = JSON.stringify(waitingMessage(chat.items, chat.activity, answeredMessage(reply.items, messageOrder)));
  const waiting = useMemo(() => JSON.parse(waitingKey) as Waiting | null, [waitingKey]);
  // After the last answer: on a touch screen the message box comes into view without the focus, which would bring up
  // the keyboard over the chat; elsewhere it takes the focus.
  const onAnswered = useCallback(() => {
    if (!isTouchScreen()) { focusComposer(); return; }
    inputRef.current?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [focusComposer]);
  // A part of a message taking the focus: the view stops following the newest line and scrolls it into view.
  const revealPart = useCallback((element: HTMLElement) => {
    unpinRef.current?.();
    element.focus({ preventScroll: true });
    element.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, []);
  const replyContext = useMemo<ReplyContextValue>(() => ({
    sessionId,
    draft: reply,
    canCollect,
    touched,
    setTouched,
    reveal: revealPart,
    onAnswered,
  }), [sessionId, reply, canCollect, touched, revealPart, onAnswered]);
  const untouch = (event: React.PointerEvent) => {
    if (!(event.target as Element).closest?.(`[${PART_ATTR}]`)) setTouched(null);
  };

  // Without an end_turn call the questions are the blocks that end in "?", as the message rendered them.
  const [fallbackAsked, setFallbackAsked] = useState<OpenQuestion[]>([]);
  useEffect(() => {
    const log = logOf();
    const found = waiting && waiting.questions === null && log
      ? Array.from(log.querySelectorAll(`[data-chat-item="${CSS.escape(waiting.messageId)}"] [${QUESTION_ATTR}]`)).map((element) => ({
        n: Number(element.getAttribute(QUESTION_ATTR)),
        text: (element.textContent ?? '').replace(/\s+/g, ' ').trim(),
      }))
      : [];
    setFallbackAsked((prev) => (JSON.stringify(prev) === JSON.stringify(found) ? prev : found));
  }, [waiting, chat.items, logOf]);
  const asked = useMemo(() => (waiting ? {
    messageId: waiting.messageId,
    questions: waiting.questions ? waiting.questions.map(({ text }, index) => ({ n: index + 1, text })) : fallbackAsked,
  } : null), [waiting, fallbackAsked]);

  // A jump to a passage: the view stops following the newest line, centres the passage and flashes it.
  const stillMark = useRef<ReturnType<typeof setTimeout>>(undefined);
  const showPassage = useCallback((found: { element: Element } | null) => {
    if (!found) return;
    const { element } = found;
    unpinRef.current?.();
    const still = reducedMotion();
    element.scrollIntoView?.({ block: 'center', behavior: still ? 'auto' : 'smooth' });
    element.removeAttribute(FLASH_ATTR);
    // Read back so a second jump to the same passage starts the flash again.
    void (element as HTMLElement).offsetWidth;
    element.setAttribute(FLASH_ATTR, '');
    clearTimeout(stillMark.current);
    if (still) stillMark.current = setTimeout(() => element.removeAttribute(FLASH_ATTR), FLASH_MS);
    else element.addEventListener('animationend', () => element.removeAttribute(FLASH_ATTR), { once: true });
  }, []);
  const jumpToItem = useCallback((item: ReplyItem) => {
    const log = logOf();
    if (!log) return;
    // On the page before it is looked for.
    flushSync(() => include(item.messageId));
    showPassage(locatePassage(log, item));
  }, [logOf, showPassage, include]);
  // The user's step from the message box to the waiting message's first open question; the cockpit never takes it.
  const focusQuestion = useCallback((): boolean => {
    const log = logOf();
    const first = waiting && log
      ? log.querySelector<HTMLElement>(`[data-chat-item="${CSS.escape(waiting.messageId)}"] [${OPEN_ATTR}]`)
      : null;
    if (!first) return false;
    revealPart(first);
    return true;
  }, [waiting, logOf, revealPart]);
  // A sent reply's quote is found in the messages before that reply.
  const jumpBack = useCallback((replyId: string, passage: SentPassage) => {
    const log = logOf();
    if (!log) return;
    const find = () => {
      const sent = log.querySelector(`[data-chat-item="${CSS.escape(replyId)}"]`) ?? undefined;
      return locatePassage(log, { messageId: '', block: -1, quote: passage.quote }, sent);
    };
    let found = find();
    if (!found) {
      // The passage is in a message left out of the page.
      flushSync(showAll);
      found = find();
    }
    showPassage(found);
  }, [logOf, showPassage, showAll]);

  // Comment on the selected text: anchored to its passage while the selection is still in place. A comment of its
  // own even inside a question, which keeps its answer: only the question's buttons and margin answer it.
  const commentOnSelection = useCallback(() => {
    const log = logOf();
    const selection = window.getSelection();
    const at = log && selection ? selectionAnchor(log, selection) : null;
    if (!log || !at) return;
    dispatchReply(sessionId, { type: 'startEdit', at: { ...at, question: null } });
  }, [logOf, sessionId]);
  // Explain the selected text: added to the reply, anchored like a comment. False when the selection lies in no block
  // (a code block, a table): the question is sent at once then.
  const explainSelection = useCallback((): boolean => {
    const log = logOf();
    const selection = window.getSelection();
    const at = log && selection ? selectionAnchor(log, selection) : null;
    if (!at) return false;
    dispatchReply(sessionId, { type: 'explain', ...at });
    return true;
  }, [logOf, sessionId]);

  // Passages with a comment or an Explain carry a grey mark; a click on a comment's opens the comment.
  useEffect(() => {
    const log = logOf();
    if (!log) return undefined;
    paintComments(log, canCollect ? reply.items : []);
    return () => paintComments(log, []);
  }, [logOf, reply.items, chat.items, canCollect, firstShown]);
  const editCommentAt = (event: React.MouseEvent) => {
    const log = logOf();
    if (!canCollect || !log || (event.target as Element).closest?.('button, a, textarea, input') || !window.getSelection()?.isCollapsed) return;
    // Only a comment opens: an Explain's passage is marked too, and a box opened on it would take its place.
    const item = commentAt(log, reply.items.filter((one) => one.kind === 'comment'), event.clientX, event.clientY);
    if (item) dispatchReply(sessionId, { type: 'startEdit', at: item, itemId: item.id });
  };

  // Each answer, comment and removal is said through the pane's status line, with the questions still open.
  const lastReply = useRef({ sessionId, items: reply.items });
  useEffect(() => {
    const last = lastReply.current;
    lastReply.current = { sessionId, items: reply.items };
    if (last.sessionId !== sessionId || last.items === reply.items) return;
    if (replySent.current) { replySent.current = false; return; }
    const said = replyChange(last.items, reply.items);
    if (!said) return;
    if (!asked || asked.questions.length === 0) { setAnnounced(said); return; }
    const open = openQuestions(asked.questions, reply.items, asked.messageId).length;
    setAnnounced(`${said} ${open > 0 ? `${count(open, 'question')} open.` : 'No question open.'}`);
  }, [sessionId, reply.items, asked]);

  return (
    <div
      ref={rootRef}
      onKeyDownCapture={onInput}
      onKeyDown={escape.onKeyDown}
      onPointerDownCapture={(event) => { onInput(); untouch(event); }}
      onScrollCapture={() => setTouched(null)}
      onWheelCapture={onInput}
      onTouchMoveCapture={onInput}
      className="chat-pane relative flex h-full min-h-0 flex-col"
      // --composer-gap above the keyboard; with it closed, partly into the home indicator's inset.
      style={compact ? ({ '--composer-bottom': 'max(var(--composer-gap), calc(var(--bottom-inset, 0px) - var(--composer-gap)))', '--composer-offset': 'calc(var(--composer-height, var(--composer-height-initial)) + var(--composer-bottom))' } as React.CSSProperties) : undefined}
    >
      <StickToBottom className="relative min-h-0 flex-1 overflow-hidden" resize="smooth" initial="instant">
        {/* Earlier messages keep the reader's place themselves; the browser's own anchoring would move it twice. */}
        <StickToBottom.Content scrollClassName="[overflow-anchor:none]">
          <div onClick={editCommentAt} style={compact ? { paddingTop: 'calc(var(--spacing) * 3)', paddingBottom: 'calc(var(--composer-offset) + var(--spacing) * 3)' } : undefined}>
          <ReplyContext.Provider value={replyContext}>
          <Messages sessionId={sessionId} items={chat.items} groups={groups} start={firstShown} onShowEarlier={showEarlier} waiting={waiting} onJumpBack={jumpBack} owner={board?.viewer || null} agent={agent} agents={chat.agents} agentTools={chat.agentTools} opened={opened} onToggle={toggle} onAnswer={answer} onStopAgent={hasFeature(chat, 'stopAgent') ? stopAgent : null} onSplit={openSplit} onRewind={rewinds ? openRewind : null} onWithdraw={rewinds ? withdrawMessage : null} marks={marks} renderMark={renderMark} offers={offers} onOffer={openOffer} onKeep={keepOffer} sorts={sorts} onSort={openSort} onLater={sortLater} renderCreated={renderCreated} />
          </ReplyContext.Provider>
          {chat.items.length === 0 && chat.process === 'unknown' && connection !== 'superseded' && !problem && !terminalBusy && (
            <div role="status" className={cn(COLUMN, 'py-6 text-center text-muted-foreground')}>Loading conversation…</div>
          )}
          {connection === 'superseded' && (
            <div className={cn(COLUMN, 'flex items-center gap-2 pb-1 text-muted-foreground')}>
              This session is open elsewhere, for example in the terminal fallback.
              <button type="button" onClick={reconnect} className={cn('rounded underline', FOCUS, TARGET)}>Bring it back here</button>
            </div>
          )}
          </div>
        </StickToBottom.Content>
        <LandOnHistory sessionId={sessionId} landed={landed} />
        <JumpToLatest />
        <PinOnSend pinRef={pinRef} unpinRef={unpinRef} />
        <FollowOnViewResize />
      </StickToBottom>
      <ExplainSelection
        root={rootRef}
        onSend={(text) => onSend(text, [], [])}
        hidden={!!sortOpen || searching || serversOpen || !!rewindMenu}
        onComment={canCollect ? commentOnSelection : undefined}
        onCollect={canCollect ? explainSelection : undefined}
      />
      {compact && <div aria-hidden="true" className="glass-edge-bottom pointer-events-none absolute inset-x-0 bottom-0 z-(--z-chat-fade)" style={{ height: 'calc(var(--composer-offset) + var(--spacing) * 4)' }} />}
      <div
        ref={inputRef}
        className={compact ? 'absolute inset-x-2 z-(--z-sticky) space-y-2' : cn(COLUMN, 'flex-shrink-0 space-y-2 pt-3 pb-(--pad-composer-bottom)')}
        style={compact ? { bottom: 'var(--composer-bottom)' } : undefined}
      >
        {problem && <div role="alert" className={cn('text-stopped-ink break-words', compact && 'rounded-lg border border-border bg-card px-3 py-2')}>{problem}</div>}
        {searching && (
          <ChatSearch
            items={chat.items}
            opened={opened}
            firstShown={firstShown}
            root={rootRef}
            onReveal={reveal}
            onUnpin={() => unpinRef.current?.()}
            onClose={closeSearch}
          />
        )}
        <span role="status" className="sr-only">{announced}</span>
        {sortOpen && (
          <SortDialog
            sessionId={sessionId}
            rows={sortOpen.rows}
            onClose={() => setSortOpen(null)}
            onDone={(result) => {
              setSorts((prev) => ({ ...prev, [sortOpen.id]: sortSummary(result) }));
              setSortOpen(null);
              window.dispatchEvent(new Event('cockpit:tasks'));
            }}
          />
        )}
        {/* On a phone the pane has no header for the badge: it sits above the input. */}
        {compact && <LimitsBadge sessionId={sessionId} />}
        {serversOpen && (
          <ToolServersPanel
            servers={toolServers}
            error={toolServersError}
            signIns={toolServerSignIns}
            can={{
              toggle: hasFeature(chat, 'toolServerToggle'),
              reconnect: hasFeature(chat, 'toolServerReconnect'),
              signIn: hasFeature(chat, 'toolServerSignIn'),
            }}
            onAsk={askToolServers}
            onChange={changeToolServer}
            onFinishSignIn={finishToolServerSignIn}
            onRestart={restart}
            onClose={() => setServersOpen(false)}
          />
        )}
        {composer ?? (<>
        {terminalBusy ? (
          <div role="status" className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
            <span className="min-w-0 flex-1">
              {terminalBusy === 'waiting' ? 'The terminal fallback is waiting for an answer.' : 'Working in the terminal fallback. This opens here when the turn ends.'}
            </span>
            <button type="button" onClick={takeOver} className={cn(CARD_BUTTON, 'flex-shrink-0')}>
              Take over
            </button>
          </div>
        ) : (
        // The rewind menu opens above the box, as the / menu does.
        <div className="relative">
        {rewindMenu && (
          <RewindMenu
            load={rewindPoints}
            preview={rewindPreview}
            queued={queued}
            initial={rewindMenu.initial}
            busy={rewinding !== null}
            error={rewindError}
            onRestore={restorePoint}
            onWithdraw={withdrawMessage}
            onClose={closeRewind}
          />
        )}
        <Composer
          placeholder={placeholder}
          refused={refused}
          restored={restored}
          rewinding={rewinding !== null}
          {...(rewinds ? { onLeave: leaveBox } : {})}
          sessionId={sessionId}
          running={running}
          status={status}
          chat={chat}
          onUse={start}
          onSend={onSend}
          onStop={stopOrTakeBack}
          onSetMode={setMode}
          onStopAgent={stopAgent}
          session={session}
          onSetModel={setModel}
          onDraft={onDraft}
          note={readsNote(board?.tasks.find((t) => t.sessionIds.includes(sessionId))?.reads)}
          waiting={asked}
          messageOrder={messageOrder}
          onJump={jumpToItem}
          onToQuestions={focusQuestion}
        />
        </div>
        )}
        {!compact && <SessionStatusBar
          session={session}
          live={{ model: chat.model, contextTokens: chat.context?.usedTokens ?? null, contextWindow: chat.context?.maxTokens ?? null }}
          modelSlot={<div className="flex items-center gap-1"><ModelPicker chat={chat} onSetModel={setModel} /><EffortPicker chat={chat} onSetEffort={setEffort} /></div>}
          endSlot={<RestartButton running={running} onRestart={restart} />}
          className="mt-0 border-t-0 px-1 pt-0.5 text-muted-foreground"
        />}
        </>)}
      </div>
    </div>
  );
}
