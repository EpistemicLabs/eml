// The input: text, the `/` command menu, the mode switch and what runs in the
// background, one container. The model picker sits in the status bar below it,
// and on a phone, where there is no status bar, behind the context chip.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Brain, Check, ChevronDown, Cpu, Gauge, Loader2, Paperclip, Shield, Square, Terminal, Users, Workflow, X } from 'lucide-react';

import { contextWindow, formatAge, formatTokens, modelLabel } from '@/components/main-content/view/subcomponents/SessionStatusBar';
import { FILE_CHIP, FileChipParts } from '@/components/media/FileChips';
import { uploadChatFile, uploadPastedImage } from '@/components/shell/utils/hostChannel';
import { IS_MAC, MOD, modHeld } from '@/components/top-bar/shortcuts';
import { isTouchScreen, useCompactLayout } from '@/hooks/useCompactLayout';
import { cn } from '@/lib/utils';
import { FOCUS, POPOVER } from '@/shared/view/ui';
import type { ProjectSession } from '@/types/app';

import { attachmentKind, type SentFile } from './attachments';
import { backgroundLabel, currentModelOption, effortChoice, hasFeature, matchCommands, nextCycleMode, sentMessages, withPaneCommands, stepHistory, workflowDetail, type ChatState, type CommandInfo } from './chat-state';
import { readDraft, takeRefused, takeRestored, writeDraft } from './chat-store';
import { pasteTextDirectly } from './pasteText';
import { KEY_HINT } from './ReplyBlocks';
import { ReplyTray } from './ReplyTray';
import { dispatchReply, openQuestions, orderedItems, useReplyDraft, type ReplyItem } from './reply-draft';
import { formatReply, type OpenQuestion } from './reply-format';
import { imagesLine, type Restored } from './rewind';
import { TARGET } from './tool-icons';

/** A small button opening a list above it. */
function ChipMenu({
  label, icon, title, children, align = 'left', disabled = false, chevron = true,
}: {
  label: ReactNode;
  icon: ReactNode;
  title: string;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'center' | 'right';
  disabled?: boolean;
  chevron?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // In the capture phase: it takes Esc wherever the focus is, also in a dialog that holds the chat.
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setOpen(false); } };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);
  return (
    <div ref={root} data-escape={open ? 'anywhere' : undefined} className="relative min-w-0">
      <button
        type="button"
        title={title}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn('flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-(--color-v2-hover) disabled:opacity-60', FOCUS, TARGET)}
      >
        {icon}
        <span className="truncate">{label}</span>
        {chevron && !disabled && <ChevronDown className="size-3 flex-shrink-0" strokeWidth={1.8} />}
      </button>
      {open && (
        <div
          role="menu"
          className={cn(
            POPOVER, 'absolute bottom-full mb-1 max-h-72 w-80 max-w-(--size-chat-menu-max) overflow-auto',
            align === 'center' ? 'left-1/2 -translate-x-1/2' : align === 'right' ? 'right-0' : 'left-0',
          )}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

function MenuOption({
  label, description, checked, onSelect,
}: { label: string; description: string; checked: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      onClick={onSelect}
      className={cn('flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-(--color-v2-hover)', FOCUS, TARGET)}
    >
      <Check className={cn('mt-1 size-3.5 flex-shrink-0', !checked && 'invisible')} strokeWidth={2} />
      <span className="min-w-0">
        <span className="block text-foreground">{label}</span>
        {description && <span className="block text-muted-foreground">{description}</span>}
      </span>
    </button>
  );
}

export function ModelPicker({ chat, onSetModel }: { chat: ChatState; onSetModel: (model: string) => boolean }) {
  const current = currentModelOption(chat);
  const label = chat.model ? modelLabel(chat.model) : current?.label ?? '—';
  return (
    <div className="justify-self-center">
      <ChipMenu
        label={label}
        title={chat.model ?? 'Model'}
        align="center"
        disabled={chat.models.length === 0}
        icon={<Cpu className="size-3 flex-shrink-0" strokeWidth={1.8} />}
      >
        {(close) => chat.models.map((option) => (
          <MenuOption
            key={option.id}
            label={option.label}
            description={option.description}
            checked={option === current}
            onSelect={() => { onSetModel(option.id); close(); }}
          />
        ))}
      </ChipMenu>
    </div>
  );
}

/** How hard the model thinks, for a runtime that lets the session choose; nothing otherwise. */
export function EffortPicker({ chat, onSetEffort }: { chat: ChatState; onSetEffort: (effort: string) => boolean }) {
  const choice = effortChoice(chat);
  if (!choice) return null;
  const current = choice.options.find((option) => option.id === choice.current) ?? null;
  return (
    <div className="justify-self-center">
      <ChipMenu
        label={current?.label ?? 'Effort'}
        title={`Reasoning effort${choice.isDefault ? ' (the model\'s default)' : ''}`}
        align="center"
        icon={<Brain className="size-3 flex-shrink-0" strokeWidth={1.8} />}
      >
        {(close) => choice.options.map((option) => (
          <MenuOption
            key={option.id}
            label={option.label}
            description={option.description}
            checked={option.id === choice.current}
            onSelect={() => { onSetEffort(option.id); close(); }}
          />
        ))}
      </ChipMenu>
    </div>
  );
}

/** The phone's short context reading; a tap gives the rest of the desktop status bar. */
function ContextChip({ chat, session, onSetModel }: { chat: ChatState; session: ProjectSession | null; onSetModel: (model: string) => boolean }) {
  const current = currentModelOption(chat);
  const tokens = chat.context?.usedTokens ?? session?.contextTokens ?? null;
  const model = chat.model ?? session?.model ?? null;
  const maxTokens = chat.context?.maxTokens ?? contextWindow(model);
  const percent = tokens !== null ? `${Math.min(100, Math.round((tokens / maxTokens) * 100))}%` : '—';
  const lastMessageAt = session?.lastMessageAt ?? null;
  return (
    <div className="flex-shrink-0">
      <ChipMenu label={percent} title="Session details" align="right" chevron={false} icon={<Gauge className="size-3 flex-shrink-0" strokeWidth={1.8} />}>
        {(close) => (
          <>
            <div className="flex justify-between gap-2 px-2 py-1">
              <span className="text-muted-foreground">Context</span>
              <span>{tokens !== null ? `${formatTokens(tokens)} / ${formatTokens(maxTokens)} · ${percent}` : '—'}</span>
            </div>
            <div className="flex justify-between gap-2 px-2 py-1">
              <span className="text-muted-foreground">Last message</span>
              <span>{lastMessageAt ? formatAge(lastMessageAt, new Date()) : 'none yet'}</span>
            </div>
            <div className="mt-1 flex justify-between gap-2 border-t border-border px-2 pt-2 pb-1">
              <span className="text-muted-foreground">Model</span>
              <span>{model ? modelLabel(model) : current?.label ?? '—'}</span>
            </div>
            {chat.models.map((option) => (
              <MenuOption
                key={option.id}
                label={option.label}
                description={option.description}
                checked={option === current}
                onSelect={() => { onSetModel(option.id); close(); }}
              />
            ))}
          </>
        )}
      </ChipMenu>
    </div>
  );
}

/** What runs beside the conversation: workflow runs, subagents and background shells. */
export function BackgroundChip({ chat, onStop }: { chat: ChatState; onStop: (taskId: string) => void }) {
  // A runtime that cannot stop a subagent on its own gets no button for it; workflows and shells keep theirs.
  const stopsAgents = hasFeature(chat, 'stopAgent');
  const label = backgroundLabel(chat);
  if (!label) return null;
  const workflows = chat.workflows.filter((run) => run.status === 'running');
  const agents = chat.agents.filter((agent) => agent.status === 'running');
  const shells = chat.shells.filter((shell) => shell.status === 'running');
  const row = (taskId: string, icon: ReactNode, title: string, detail: string | null, stoppable = true) => (
    <div key={taskId} className="flex items-center gap-2 px-2 py-1.5">
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-foreground" title={title}>{title}</span>
        {detail && <span className="block truncate text-muted-foreground">{detail}</span>}
      </span>
      {stoppable && (
        <button type="button" aria-label={`Stop ${title}`} onClick={() => onStop(taskId)} className={cn('flex-shrink-0 rounded p-1 text-muted-foreground hover:bg-(--color-v2-hover) hover:text-foreground', FOCUS, TARGET)}>
          <Square className="size-3.5" strokeWidth={1.8} />
        </button>
      )}
    </div>
  );
  const iconClass = 'size-3.5 flex-shrink-0 text-muted-foreground';
  return (
    <ChipMenu
      label={label}
      title="Running in the background"
      icon={<Loader2 className="size-3 flex-shrink-0 animate-spin" strokeWidth={1.8} />}
    >
      {() => [
        ...workflows.map((run) => row(run.taskId, <Workflow className={iconClass} strokeWidth={1.8} />, run.name, workflowDetail(run))),
        ...agents.map((agent) => row(agent.taskId, <Users className={iconClass} strokeWidth={1.8} />, agent.description, agent.activity, stopsAgents)),
        ...shells.map((shell) => row(shell.taskId, <Terminal className={iconClass} strokeWidth={1.8} />, shell.description, null)),
      ]}
    </ChipMenu>
  );
}

/** What the `/` menu says under its list: the agent has no commands of its own, or none matches. */
export function commandMenuNote(agentCommands: boolean, matches: number): string | null {
  if (!agentCommands) return matches > 0 ? 'This agent takes no / commands of its own in the chat.' : 'No such command. This agent takes no / commands of its own in the chat; send it as a message.';
  return null;
}

function CommandMenu({
  commands, active, note, onHover, onPick,
}: { commands: CommandInfo[]; active: number; note: string | null; onHover: (index: number) => void; onPick: (command: CommandInfo) => void }) {
  const activeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { activeRef.current?.scrollIntoView({ block: 'nearest' }); }, [active]);
  return (
    <div role="listbox" aria-label="Commands" className={cn(POPOVER, 'absolute right-0 bottom-full left-0 mb-1 max-h-64 overflow-auto')}>
      {commands.map((command, index) => (
        <button
          key={command.name}
          ref={index === active ? activeRef : undefined}
          type="button"
          role="option"
          aria-selected={index === active}
          onMouseEnter={() => onHover(index)}
          // Keeps the focus in the textarea.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(command)}
          className={cn('flex w-full items-baseline gap-2 rounded-md px-2 py-1 text-left', TARGET, index === active && 'bg-(--color-v2-selected)')}
        >
          <span className="flex-shrink-0 font-code text-foreground">/{command.name}</span>
          {command.argumentHint && <span className="flex-shrink-0 font-code text-muted-foreground">{command.argumentHint}</span>}
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{command.description}</span>
        </button>
      ))}
      {note && <div role="note" className="px-2 py-1 text-muted-foreground">{note}</div>}
    </div>
  );
}

type Attachment =
  /** An image the message carries: `name` is the stored image's, null while it uploads. */
  | { id: number; kind: 'image'; preview: string; name: string | null }
  /** Any other file, in the session's folder: `uploadId` null while it uploads. */
  | { id: number; kind: 'file'; name: string; size: number; uploadId: string | null; progress: number };

const NO_MESSAGES: string[] = [];
const NO_REFUSALS: Array<{ id: string; text: string }> = [];

/** The keys that leave the message box for the waiting message's open questions, as the keyboard names them. */
export const QUESTION_KEYS_HINT = `${IS_MAC ? `${MOD}↑` : `${MOD}+↑`} or Esc to answer the questions`;
/** The same keys in the empty message box, with the keys that answer a question once it has the focus. */
export const QUESTION_KEYS_PLACEHOLDER = `Esc or ${IS_MAC ? `${MOD}↑` : `${MOD}+↑`} to answer the questions · Y N C D I`;

/** A command as it is written (host domain/session-runtime.ts COMMAND). */
export const COMMAND = /^\/[\w:-]+(\s|$)/;

export function Composer({
  sessionId, running, status, chat, onUse, onSend, onStop, onSetMode, onStopAgent, session, onSetModel, onDraft, note, placeholder,
  waiting = null, messageOrder = NO_MESSAGES, onJump, onToQuestions, refused = NO_REFUSALS, restored = null, rewinding = false, onLeave,
}: {
  sessionId: string;
  running: boolean;
  /** What the empty input says while no turn runs; its own words without it. */
  placeholder?: string;
  /** One short line on what is going on; empty when nothing is. */
  status: string | null;
  chat: ChatState;
  /** The user reaches for the input: a read-only session gets its process now. An input focused on its own says nothing. */
  onUse: () => void;
  onSend: (text: string, images: string[], files: SentFile[]) => boolean;
  onStop: () => void;
  onSetMode: (mode: string) => boolean;
  onStopAgent: (taskId: string) => void;
  session: ProjectSession | null;
  onSetModel: (model: string) => boolean;
  /** The box holds something not sent yet, or no longer does. */
  onDraft?: (holds: boolean) => void;
  /** What goes along with the message in the box, under it. */
  note?: string | null;
  /** The agent's message that waits on the user, and its questions: the reply names the ones it leaves open. */
  waiting?: { messageId: string; questions: OpenQuestion[] } | null;
  /** The conversation's message ids in order: the reply's items follow it. */
  messageOrder?: string[];
  /** A row of the reply's tray was picked: show its passage. */
  onJump?: (item: ReplyItem) => void;
  /** Focus the waiting message's first open question; false when there is none to focus. */
  onToQuestions?: () => boolean;
  /** The session's refused messages (chat-store.ts): the box takes them, and their text comes back into it while it is empty. */
  refused?: Array<{ id: string; text: string }>;
  /** What a rewind gave back (chat-store.ts): its text goes before the draft, its files are attached again. */
  restored?: Restored | null;
  /** A rewind runs: nothing is sent meanwhile. */
  rewinding?: boolean;
  /** Esc in the empty box while no turn runs leaves it (to the open questions, else wherever the chat puts the focus). Absent: Esc does nothing there. */
  onLeave?: () => void;
}) {
  const compact = useCompactLayout();
  const [draft, setDraft] = useState(() => readDraft(sessionId));
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  // Going through sent messages with the arrow keys; typing ends it.
  const [recalled, setRecalled] = useState<number | null>(null);
  const draftBeforeRecall = useRef('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachProblem, setAttachProblem] = useState<string | null>(null);
  // A rewind gave back a message that had images: they have to be pasted again.
  const [imagesNote, setImagesNote] = useState<string | null>(null);
  const nextAttachment = useRef(0);
  const filePicker = useRef<HTMLInputElement>(null);
  const previews = useRef(new Set<string>());
  const input = useRef<HTMLTextAreaElement>(null);
  const reply = useReplyDraft(sessionId);
  const items = useMemo(() => orderedItems(reply.items, messageOrder), [reply.items, messageOrder]);
  const open = useMemo(() => (waiting ? openQuestions(waiting.questions, reply.items, waiting.messageId) : []), [waiting, reply.items]);
  const focusInput = useCallback(() => input.current?.focus(), []);

  // What was attached belongs to the session it was attached in: a switch starts a new generation, and an upload of
  // an earlier one is forgotten when it ends, also after a switch back to the same session.
  const shownFor = useRef(sessionId);
  const generation = useRef(0);
  // The attachments in the box now, by id: an upload that ends for one taken out says nothing.
  const inBox = useRef(new Set<number>());
  // How to call off each upload under way, by attachment id.
  const uploads = useRef(new Map<number, () => void>());
  const callOff = (id: number) => {
    uploads.current.get(id)?.();
    uploads.current.delete(id);
  };
  useEffect(() => {
    setDraft(readDraft(sessionId));
    if (shownFor.current === sessionId) return;
    shownFor.current = sessionId;
    generation.current += 1;
    previews.current.forEach((preview) => URL.revokeObjectURL(preview));
    previews.current.clear();
    setAttachments([]);
    inBox.current.clear();
    for (const id of [...uploads.current.keys()]) callOff(id);
    setAttachProblem(null);
  }, [sessionId]);
  useEffect(() => {
    const open = previews.current;
    const running = uploads.current;
    return () => {
      open.forEach((preview) => URL.revokeObjectURL(preview));
      open.clear();
      // Nobody is left to wait for an upload under way.
      running.forEach((abort) => abort());
      running.clear();
    };
  }, []);
  // A command goes to the agent as it is: nothing goes along, and a collected reply waits for the next message.
  const along = (draft.trim() || items.length > 0) && !COMMAND.test(draft) ? note : null;
  const holds = !!draft.trim() || attachments.length > 0 || items.length > 0;
  useEffect(() => { onDraft?.(holds); }, [holds, onDraft]);
  // The field grows with its text; the stylesheet's max-height bounds it.
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [draft]);

  const rewinds = hasFeature(chat, 'rewind');
  const matches = useMemo(() => (dismissed ? [] : matchCommands(withPaneCommands(chat.commands, rewinds), draft)), [chat.commands, rewinds, draft, dismissed]);
  // A runtime without commands of its own: the menu says so, also when nothing matches what was typed.
  const agentCommands = hasFeature(chat, 'commands');
  const askingCommand = !dismissed && /^\/\S*$/.test(draft);
  const menuNote = askingCommand ? commandMenuNote(agentCommands, matches.length) : null;
  const selected = Math.min(active, Math.max(matches.length - 1, 0));

  const change = (text: string) => {
    setDraft(text);
    writeDraft(sessionId, text);
    setActive(0);
    setDismissed(false);
    setRecalled(null);
  };
  // Refused messages are taken once, for this session, and come back only into its empty box: words kept there stay,
  // and the refusals are dropped then.
  useEffect(() => {
    if (refused.length === 0) return;
    const taken = takeRefused(sessionId);
    if (taken.length === 0 || readDraft(sessionId).trim()) return;
    const text = taken.map((refusal) => refusal.text).join('\n\n');
    setDraft(text);
    writeDraft(sessionId, text);
  }, [refused, sessionId]);
  // What a rewind gave back is taken once: before the words kept in the box, its files attached as they were sent.
  useEffect(() => {
    if (!restored) return;
    const taken = takeRestored(sessionId);
    if (!taken) return;
    const text = [taken.text, readDraft(sessionId)].filter((part) => part.trim()).join('\n\n');
    setDraft(text);
    writeDraft(sessionId, text);
    for (const file of taken.files) {
      const id = nextAttachment.current;
      nextAttachment.current += 1;
      inBox.current.add(id);
      setAttachments((current) => [...current, { id, kind: 'file', name: file.name, size: file.size, uploadId: file.id, progress: 1 }]);
    }
    setImagesNote(imagesLine(taken.images));
    input.current?.focus();
  }, [restored, sessionId]);
  const recall = (step: -1 | 1) => {
    const sent = sentMessages(chat.items);
    const next = stepHistory(sent.length, recalled, step);
    if (recalled === null) draftBeforeRecall.current = draft;
    setRecalled(next);
    setDraft(next === null ? draftBeforeRecall.current : sent[next]);
  };
  const removeAttachment = (id: number) => {
    inBox.current.delete(id);
    callOff(id);
    setAttachments((current) => current.filter((attachment) => {
      if (attachment.id !== id) return true;
      if (attachment.kind === 'image') {
        URL.revokeObjectURL(attachment.preview);
        previews.current.delete(attachment.preview);
      }
      return false;
    }));
  };
  const addImage = (id: number, file: File) => {
    const started = generation.current;
    const preview = URL.createObjectURL(file);
    previews.current.add(preview);
    inBox.current.add(id);
    setAttachments((current) => [...current, { id, kind: 'image', preview, name: null }]);
    void uploadPastedImage(file, file.type).catch(() => null).then((path) => {
      // Taken out of the box meanwhile, or the box changed session: nobody waits for this upload any more.
      if (generation.current !== started || !inBox.current.has(id)) return;
      const name = path?.split(/[\\/]/).pop() ?? null;
      if (!name) {
        setAttachProblem('The image could not be uploaded.');
        removeAttachment(id);
        return;
      }
      setAttachments((current) => current.map((attachment) => (attachment.id === id && attachment.kind === 'image' ? { ...attachment, name } : attachment)));
    });
  };
  const addFile = (id: number, file: File) => {
    const started = generation.current;
    inBox.current.add(id);
    setAttachments((current) => [...current, { id, kind: 'file', name: file.name, size: file.size, uploadId: null, progress: 0 }]);
    const upload = uploadChatFile(sessionId, file, (progress) => {
      setAttachments((current) => current.map((attachment) => (attachment.id === id && attachment.kind === 'file' ? { ...attachment, progress } : attachment)));
    });
    uploads.current.set(id, upload.abort);
    void upload.done.then((upload) => {
      uploads.current.delete(id);
      // Called off, taken out of the box meanwhile, or the box changed session: nobody waits for this upload any more.
      if (!upload || generation.current !== started || !inBox.current.has(id)) return;
      if (!upload.ok) {
        setAttachProblem(upload.problem);
        removeAttachment(id);
        return;
      }
      const stored = upload.file;
      setAttachments((current) => current.map((attachment) => (
        attachment.id === id && attachment.kind === 'file' ? { ...attachment, name: stored.name, size: stored.size, uploadId: stored.id } : attachment
      )));
    });
  };
  const addFiles = (files: File[]) => {
    setAttachProblem(null);
    for (const file of files) {
      const kind = attachmentKind(file);
      if (kind.kind === 'refused') { setAttachProblem(kind.problem); continue; }
      const id = nextAttachment.current;
      nextAttachment.current += 1;
      if (kind.kind === 'image') addImage(id, file);
      else addFile(id, file);
    }
  };
  const uploading = attachments.some((attachment) => (attachment.kind === 'image' ? attachment.name === null : attachment.uploadId === null));
  // A collected reply goes with any message but a command, so with an empty box too.
  const repliesWith = (text: string) => items.length > 0 && !COMMAND.test(text);
  const canSend = (text: string) => !rewinding && !uploading && (!!text.trim() || attachments.length > 0 || repliesWith(text));
  const sendText = (text: string) => {
    const replying = repliesWith(text);
    const message = replying
      ? formatReply(items.map(({ question, quote, kind, text: answer }) => ({ question, quote, kind, text: answer })), open, text.trim())
      : text;
    const images = attachments.flatMap((attachment) => (attachment.kind === 'image' && attachment.name ? [attachment.name] : []));
    const files = attachments.flatMap((attachment) => (attachment.kind === 'file' && attachment.uploadId ? [{ id: attachment.uploadId, name: attachment.name, size: attachment.size }] : []));
    if (!canSend(text) || !onSend(message, images, files)) return;
    if (replying) dispatchReply(sessionId, { type: 'clear' });
    change('');
    attachments.forEach((attachment) => removeAttachment(attachment.id));
    setAttachProblem(null);
    setImagesNote(null);
  };
  const insert = (command: CommandInfo) => {
    change(`/${command.name} `);
    input.current?.focus();
  };

  const mode = chat.modes.find((option) => option.id === chat.mode) ?? null;
  const cycleMode = () => {
    const next = nextCycleMode(chat.modes, chat.mode);
    if (next) onSetMode(next);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Tab' && event.shiftKey) { event.preventDefault(); cycleMode(); return; }
    if (menuNote && matches.length === 0 && event.key === 'Escape') { event.preventDefault(); setDismissed(true); return; }
    if (matches.length > 0) {
      const command = matches[selected];
      if (event.key === 'ArrowDown') { event.preventDefault(); setActive((selected + 1) % matches.length); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); setActive((selected - 1 + matches.length) % matches.length); return; }
      if (event.key === 'Tab') { event.preventDefault(); insert(command); return; }
      if (event.key === 'Escape') { event.preventDefault(); setDismissed(true); return; }
      if (event.key === 'Enter' && !event.shiftKey && !compact) {
        event.preventDefault();
        // A command that takes arguments waits for them; any other runs, as in the terminal.
        if (command.argumentHint) insert(command); else sendText(`/${command.name}`);
        return;
      }
    }
    // Leaving the box for the open questions is a step the user takes: ⌘↑ (Ctrl+↑ off a Mac) whatever the box holds,
    // Esc only in an empty box while no turn runs, so Esc still stops a running agent. Without an open question the
    // modified ↑ does what it does natively.
    const plain = !event.altKey && !event.shiftKey;
    if (event.key === 'ArrowUp' && plain && modHeld(event)) {
      if (open.length > 0 && onToQuestions?.()) event.preventDefault();
      return;
    }
    if (event.key === 'Escape' && plain && !event.metaKey && !event.ctrlKey && !running && !draft && open.length > 0 && onToQuestions?.()) {
      event.preventDefault();
      onLeave?.();
      return;
    }
    // The empty box is a layer of its own: one Esc leaves it, and only a later one reaches what is around it.
    if (event.key === 'Escape' && plain && !event.metaKey && !event.ctrlKey && !running && !holds && onLeave) {
      event.preventDefault();
      onLeave();
      return;
    }
    if (compact) return;
    // As in a terminal, but never at the cost of moving around in a text being written.
    if (event.key === 'ArrowUp' && (recalled !== null || !draft)) { event.preventDefault(); recall(-1); return; }
    if (event.key === 'ArrowDown' && recalled !== null) { event.preventDefault(); recall(1); return; }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendText(draft); }
    else if (event.key === 'Escape' && running) { event.preventDefault(); onStop(); }
  };

  const noteId = useId();
  const hintId = useId();
  // The way to the questions is named while one is open: in the reply's head when it shows; else in the empty box where
  // a keyboard can take it, and under the box where none is expected (a phone, a touch screen) or a turn runs.
  const questionHint = onToQuestions && open.length > 0 ? QUESTION_KEYS_HINT : null;
  const keysInBox = !!questionHint && items.length === 0 && !running && !compact && !isTouchScreen();
  // Under the box whenever the placeholder does not say it: also once the box holds text, which hides the placeholder.
  const hintUnder = !!questionHint && items.length === 0 && !(keysInBox && !draft);
  const describedBy = [along ? noteId : null, hintUnder ? hintId : null].filter(Boolean).join(' ') || undefined;
  // --size-tab (28 px) to see; on a phone the ::after keeps the tap area at --target-touch.
  const iconButton = cn("relative flex size-(--size-tab) flex-shrink-0 items-center justify-center rounded-full after:absolute after:-inset-2 after:content-[''] md:after:hidden", FOCUS);
  return (
    <div className="relative">
      {(matches.length > 0 || menuNote) && <CommandMenu commands={matches} active={selected} note={menuNote} onHover={setActive} onPick={insert} />}
      <div
        className={compact ? 'glass rounded-3xl' : 'glass rounded-2xl transition-shadow focus-within:border-(--glass-line-strong)'}
        onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
        onDrop={(event) => {
          const files = Array.from(event.dataTransfer.files);
          if (files.length === 0) return;
          event.preventDefault();
          addFiles(files);
        }}
      >
        <ReplyTray sessionId={sessionId} items={items} open={open.length} hint={questionHint} hintId={hintId} folded={reply.folded} onJump={(item) => onJump?.(item)} onEmptied={focusInput} />
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-2.5">
            {attachments.map((attachment) => (
              <div key={attachment.id} className="relative">
                {attachment.kind === 'image' ? (
                  <img src={attachment.preview} alt="To send" className={cn('h-16 rounded-md border border-border', attachment.name === null && 'opacity-50')} />
                ) : (
                  <div title={attachment.name} className={FILE_CHIP}>
                    <FileChipParts name={attachment.name} size={attachment.size} />
                    {attachment.uploadId === null && (
                      <span
                        role="progressbar"
                        aria-label={`Uploading ${attachment.name}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.floor(attachment.progress * 100)}
                        className="whitespace-nowrap text-muted-foreground tabular-nums"
                      >
                        {Math.floor(attachment.progress * 100)}%
                      </span>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  aria-label={attachment.kind === 'image' ? 'Remove image' : 'Remove file'}
                  onClick={() => removeAttachment(attachment.id)}
                  // The ::after brings the tap area to the minimum target around the small mark.
                  className={cn("absolute -top-1.5 -right-1.5 rounded-full border border-border bg-card p-0.5 text-muted-foreground after:absolute after:-inset-1 after:content-[''] hover:text-foreground", FOCUS)}
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
          </div>
        )}
        {attachProblem && <div role="alert" className="px-3 pt-2 text-stopped-ink">{attachProblem}</div>}
        {imagesNote && <div role="status" className="px-3 pt-2 text-muted-foreground">{imagesNote}</div>}
        <textarea
          ref={input}
          data-escape={matches.length > 0 || menuNote ? 'within' : undefined}
          aria-label="Message"
          aria-describedby={describedBy}
          rows={1}
          value={draft}
          placeholder={items.length > 0 ? 'Add a note to your reply…' : keysInBox ? QUESTION_KEYS_PLACEHOLDER : running ? 'Queue a message…' : placeholder ? placeholder : agentCommands ? 'Message, or / for commands' : 'Message'}
          onPointerDown={onUse}
          onChange={(event) => {
            if (!draft) onUse();
            change(event.target.value);
          }}
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files);
            if (files.length === 0) { pasteTextDirectly(event); return; }
            event.preventDefault();
            addFiles(files);
          }}
          className="block max-h-48 min-h-0 w-full resize-none overflow-y-auto bg-transparent px-3 pt-2.5 pb-1 outline-none placeholder:text-(--color-v2-faint)"
        />
        <div className="flex items-center gap-1 px-1.5 pb-1 max-md:[&>*]:-my-2">
          <input
            ref={filePicker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []));
              event.target.value = '';
            }}
          />
          <button
            type="button"
            aria-label="Attach a file"
            title="Attach a file (or paste or drop one)"
            onClick={() => filePicker.current?.click()}
            className={cn('flex items-center rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-(--color-v2-hover)', FOCUS, TARGET)}
          >
            <Paperclip className="size-3.5" strokeWidth={1.8} />
          </button>
          <ChipMenu
            label={mode?.label ?? 'Mode'}
            title="Permission mode (Shift+Tab)"
            disabled={chat.modes.length === 0}
            icon={<Shield className="size-3 flex-shrink-0" strokeWidth={1.8} />}
          >
            {(close) => chat.modes.map((option) => (
              <MenuOption
                key={option.id}
                label={option.label}
                description={option.description}
                checked={option.id === chat.mode}
                onSelect={() => { onSetMode(option.id); close(); }}
              />
            ))}
          </ChipMenu>
          <BackgroundChip chat={chat} onStop={onStopAgent} />
          <div role="status" className={cn('min-w-0 flex-1 truncate px-1', compact ? 'text-left text-foreground' : 'text-right text-muted-foreground')}>{status}</div>
          {compact && <ContextChip chat={chat} session={session} onSetModel={onSetModel} />}
          {running && (
            <button type="button" aria-label="Stop" onClick={onStop} className={cn(iconButton, 'border border-border hover:bg-(--color-v2-hover)')}>
              <Square className="size-3.5" />
            </button>
          )}
          {(!running || draft.trim() || attachments.length > 0 || items.length > 0) && (
            <button
              type="button"
              aria-label="Send"
              disabled={!canSend(draft)}
              onClick={() => sendText(draft)}
              className={cn(iconButton, 'bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-30')}
            >
              <ArrowUp className="size-3.5" strokeWidth={2.2} />
            </button>
          )}
        </div>
        {along && <div id={noteId} className="px-3 pb-2 text-ui break-words text-muted-foreground">{along}</div>}
        {hintUnder && <div id={hintId} className={cn('px-3 pb-2', KEY_HINT)}>{questionHint}</div>}
      </div>
    </div>
  );
}
