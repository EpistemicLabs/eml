// What the cockpit or another session wrote into the chat: a narrow grey line each, the full text behind a click.
// A line says what it is and when, nothing of the text and no name.
import { clock, useTimeZone } from '@/lib/time-zone';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import type { SystemMessage } from './chat-state';
import { TARGET } from './tool-icons';

const LABELS: Record<string, string> = {
  brief: 'Task brief', session: 'Message from another session', outside: 'Message from an outside service', schedule: 'Scheduled run',
  reminder: 'Reminder', hand_back: 'Hand-back from a step', restart: 'Continued after a restart', notice: 'Note from the cockpit',
};

/** The host marked the message: its text is only read for the count, never to tell who wrote it. */
export function systemLabel({ origin, text }: Pick<SystemMessage, 'origin' | 'text'>): string {
  if (origin.kind === 'slack') {
    const count = Number(/(\d+) new answers?/.exec(text)?.[1] ?? 0);
    return count > 0 ? `Slack · ${count} new ${count === 1 ? 'answer' : 'answers'} in a thread` : 'Slack · new answers in a thread';
  }
  return LABELS[origin.kind] ?? 'Message from the cockpit';
}

/** From this many in a row they fold into one line. */
const FOLD_FROM = 3;

const LINE = cn('mx-auto block max-w-full rounded px-2 py-1 text-center text-ui text-muted-foreground tabular-nums hover:bg-muted max-md:min-h-(--target-touch)', FOCUS, TARGET);

function Line({ message, shown, onToggle }: { message: SystemMessage; shown: boolean; onToggle: () => void }) {
  const { zone } = useTimeZone();
  return (
    <div data-chat-item={message.id}>
      <button type="button" className={LINE} aria-expanded={shown} onClick={onToggle}>
        {systemLabel(message)} · {clock(message.origin.at, zone)}{message.queued && ' · queued'} <span aria-hidden>{shown ? '⌄' : '›'}</span>
      </button>
      {shown && <div className="ml-3 border-l border-border pl-2 whitespace-pre-wrap break-words text-muted-foreground">{message.text}</div>}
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
