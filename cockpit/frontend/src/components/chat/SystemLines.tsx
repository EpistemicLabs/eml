// What the cockpit or another session wrote into the chat: a narrow grey line each, the full text behind a click.
// A line says what it is and when, nothing of the text and no name.
import { AlertCircle } from 'lucide-react';

import { count } from '@/lib/count';
import { clock, useTimeZone } from '@/lib/time-zone';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import type { ChatItem, StepsRead, SystemMessage } from './chat-state';
import { TARGET } from './tool-icons';

const LABELS: Record<string, string> = {
  brief: 'Task brief', session: 'Message from another session', outside: 'Message from an outside service', schedule: 'Scheduled run',
  reminder: 'Reminder', hand_back: 'Hand-back from a sub-task', restart: 'Continued after a restart', notice: 'Note from the cockpit',
};

/** The host marked the message: its text is only read for the count and for what a hand-back is about, never to tell who wrote it. */
export function systemLabel({ origin, text }: Pick<SystemMessage, 'origin' | 'text'>): string {
  if (origin.kind === 'slack') {
    const answers = Number(/(\d+) new answers?/.exec(text)?.[1] ?? 0);
    return answers > 0 ? `Slack · ${count(answers, 'new answer')} in a thread` : 'Slack · new answers in a thread';
  }
  if (origin.kind === 'whatsapp') {
    const messages = Number(/(\d+) new messages?/.exec(text)?.[1] ?? 0);
    return messages > 0 ? `WhatsApp · ${count(messages, 'new message')} in a chat` : 'WhatsApp · new messages in a chat';
  }
  // A hand-back that starts the goal check (host domain/hand-back.ts GOAL); any other is a step's update.
  if (origin.kind === 'hand_back' && /No (?:sub-task|step) of your task is open any more/.test(text)) return 'All sub-tasks done';
  return LABELS[origin.kind] ?? 'Message from the cockpit';
}

/** From this many in a row they fold into one line. */
const FOLD_FROM = 3;

const LINE = cn('mx-auto block max-w-full break-words rounded px-2 py-1 text-center text-ui text-muted-foreground tabular-nums hover:bg-(--color-v2-hover) max-md:min-h-(--target-touch)', FOCUS, TARGET);

const OPENED = 'ml-3 border-l border-border pl-2 whitespace-pre-wrap break-words text-muted-foreground';

/** What a read says of itself, after the words before it. */
const readWords = ({ count: n, same }: Pick<StepsRead, 'count' | 'same'>): string => (n === 0 ? 'sub-tasks could not be read' : `read ${count(n, 'sub-task')}${same ? ', nothing new' : ''}`);

/** The steps as the agent read them, without the ids only it needs. */
const readText = (lines: readonly string[]): string => lines.join('\n').replace(/ \([0-9a-f]{8}-[0-9a-f-]{27}\)/g, '');

function Line({ message, shown, onToggle }: { message: SystemMessage; shown: boolean; onToggle: () => void }) {
  const { zone } = useTimeZone();
  return (
    <div data-chat-item={message.id}>
      <button type="button" className={LINE} aria-expanded={shown} onClick={onToggle}>
        {systemLabel(message)}{message.read && ` · ${readWords(message.read)}`} · {clock(message.origin.at, zone)}{message.queued && ' · queued'} <span aria-hidden>{shown ? '⌄' : '›'}</span>
      </button>
      {shown && <div className={OPENED}>{message.text}</div>}
      {shown && message.read && message.read.lines.length > 0 && <div data-chat-item={message.read.id} className={cn(OPENED, 'mt-1')}>{readText(message.read.lines)}</div>}
    </div>
  );
}

export function SystemLines({ lines, opened, onToggle }: { lines: SystemMessage[]; opened: Set<string>; onToggle: (id: string) => void }) {
  const { zone } = useTimeZone();
  const fold = lines.length >= FOLD_FROM;
  const key = (id: string) => `system:${id}`;
  const groupKey = `group:${lines[0].id}`;
  const closed = fold && !opened.has(groupKey);
  return (
    <div>
      {fold && (
        <button type="button" data-chat-item={closed ? lines[0].id : undefined} className={LINE} aria-expanded={!closed} onClick={() => onToggle(groupKey)}>
          {lines.length} messages from the cockpit · {clock(lines[0].origin.at, zone)} to {clock(lines[lines.length - 1].origin.at, zone)} <span aria-hidden>{closed ? '›' : '⌄'}</span>
        </button>
      )}
      {!closed && lines.map((line) => <Line key={line.id} message={line} shown={opened.has(key(line.id))} onToggle={() => onToggle(key(line.id))} />)}
    </div>
  );
}

/** One grey line of its own; without a body it does not open. */
function GreyLine({ id, label, body, opened, failed = false, onToggle }: { id: string; label: string; body: string; opened: boolean; failed?: boolean; onToggle: (id: string) => void }) {
  const mark = failed && <AlertCircle className="mr-1 inline size-3.5 align-text-bottom" aria-hidden />;
  return (
    <div data-chat-item={id}>
      {body
        ? <button type="button" className={LINE} aria-expanded={opened} onClick={() => onToggle(id)}><span className={cn(failed && 'text-stopped-ink')}>{mark}{label}</span> <span aria-hidden>{opened ? '⌄' : '›'}</span></button>
        : <div className={cn('px-2 py-1 text-center text-ui break-words tabular-nums', failed ? 'text-stopped-ink' : 'text-muted-foreground')}>{mark}{label}</div>}
      {body && opened && <div className={OPENED}>{body}</div>}
    </div>
  );
}

type LineProps<T extends ChatItem['type']> = { item: Extract<ChatItem, { type: T }>; opened: boolean; onToggle: (id: string) => void };

/** The steps of the session's task were read for the message above. */
export function StepsReadLine({ item, opened, onToggle }: LineProps<'steps_read'>) {
  const { zone } = useTimeZone();
  const words = readWords(item);
  const what = item.count === 0 ? `The ${words}` : `${words[0].toUpperCase()}${words.slice(1)}`;
  return <GreyLine id={item.id} label={`${what} · ${clock(item.at, zone)}`} body={readText(item.lines)} opened={opened} failed={item.count === 0} onToggle={onToggle} />;
}

/** "Before loading the model." as the words after "before". */
const beforeWhat = (value: unknown): string =>
  (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim().replace(/^before\s+/i, '').replace(/[\s.]+$/, '');

/** When the tree was read, as the tool's answer says it (host domain/step-tree.ts treeText). */
const readAt = (output: string): number | null => {
  const at = Date.parse(/read at [^(\n]*\((\d{4}-\d\d-\d\dT[\d:.]+Z)\)/.exec(output)?.[1] ?? '');
  return Number.isFinite(at) ? at : null;
};

/** The agent read the whole tree before it acts. */
export function TreeReadLine({ item, opened, onToggle }: LineProps<'tool'>) {
  const { zone } = useTimeZone();
  const before = beforeWhat(item.input.before);
  const then = before && ` before ${before}`;
  const failed = item.status === 'failed';
  const at = readAt(item.output);
  const what = failed ? `The tree could not be read${then}`
    : item.status === 'running' ? `Checking the whole tree${then}…`
      : item.status === 'interrupted' ? `The check of the whole tree${then} was stopped`
        : `Checked the whole tree${then}`;
  return (
    <GreyLine id={item.id} label={`${what}${at !== null ? ` · ${clock(at, zone)}` : ''}`}
      body={readText([item.output]) || (item.status === 'running' ? 'Reading…' : 'No output')} opened={opened} failed={failed} onToggle={onToggle} />
  );
}
