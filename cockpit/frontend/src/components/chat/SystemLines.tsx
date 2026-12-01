// What the cockpit or another session wrote into the chat: a narrow grey line each, the full text behind a click.
// A line says what it is and when, nothing of the text and no name.
import { AlertCircle } from 'lucide-react';

import { count } from '@/lib/count';
import { clock, useTimeZone } from '@/lib/time-zone';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import type { ChatItem, SystemMessage } from './chat-state';
import { TARGET } from './tool-icons';

const LABELS: Record<string, string> = {
  brief: 'Task brief', session: 'Message from another session', outside: 'Message from an outside service', schedule: 'Scheduled run',
  reminder: 'Reminder', hand_back: 'Hand-back from a step', restart: 'Continued after a restart', notice: 'Note from the cockpit',
};

/** The host marked the message: its text is only read for the count and for what a hand-back is about, never to tell who wrote it. */
export function systemLabel({ origin, text }: Pick<SystemMessage, 'origin' | 'text'>): string {
  if (origin.kind === 'slack') {
    const count = Number(/(\d+) new answers?/.exec(text)?.[1] ?? 0);
    return count > 0 ? `Slack · ${count} new ${count === 1 ? 'answer' : 'answers'} in a thread` : 'Slack · new answers in a thread';
  }
  // The one hand-back there still is; older chats hold others (host domain/hand-back.ts GOAL).
  if (origin.kind === 'hand_back' && text.includes('No step of your task is open any more')) return 'Last step done';
  return LABELS[origin.kind] ?? 'Message from the cockpit';
}

/** From this many in a row they fold into one line. */
const FOLD_FROM = 3;

const LINE = cn('mx-auto block max-w-full break-words rounded px-2 py-1 text-center text-ui text-muted-foreground tabular-nums hover:bg-muted max-md:min-h-(--target-touch)', FOCUS, TARGET);

const OPENED = 'ml-3 border-l border-border pl-2 whitespace-pre-wrap break-words text-muted-foreground';

function Line({ message, shown, onToggle }: { message: SystemMessage; shown: boolean; onToggle: () => void }) {
  const { zone } = useTimeZone();
  return (
    <div data-chat-item={message.id}>
      <button type="button" className={LINE} aria-expanded={shown} onClick={onToggle}>
        {systemLabel(message)} · {clock(message.origin.at, zone)}{message.queued && ' · queued'} <span aria-hidden>{shown ? '⌄' : '›'}</span>
      </button>
      {shown && <div className={OPENED}>{message.text}</div>}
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
  const mark = failed && <AlertCircle className="mr-1 inline size-3.5 align-text-bottom" aria-label="Failed" />;
  return (
    <div data-chat-item={id}>
      {body
        ? <button type="button" className={cn(LINE, failed && 'text-stopped-ink')} aria-expanded={opened} onClick={() => onToggle(id)}>{mark}{label} <span aria-hidden>{opened ? '⌄' : '›'}</span></button>
        : <p className="m-0 px-2 py-1 text-center text-ui break-words text-muted-foreground tabular-nums">{label}</p>}
      {body && opened && <div className={OPENED}>{body}</div>}
    </div>
  );
}

type LineProps<T extends ChatItem['type']> = { item: Extract<ChatItem, { type: T }>; opened: boolean; onToggle: (id: string) => void };

/** The steps of the session's task were read for the message above. */
export function StepsReadLine({ item, opened, onToggle }: LineProps<'steps_read'>) {
  const { zone } = useTimeZone();
  const what = item.count === 0 ? 'The steps could not be read' : `Read ${count(item.count, 'step')}${item.same ? ', nothing new' : ''}`;
  return <GreyLine id={item.id} label={`${what} · ${clock(item.at, zone)}`} body={item.count === 0 ? '' : item.lines.join('\n')} opened={opened} onToggle={onToggle} />;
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
      body={item.output || (item.status === 'running' ? 'Reading…' : 'No output')} opened={opened} failed={failed} onToggle={onToggle} />
  );
}
