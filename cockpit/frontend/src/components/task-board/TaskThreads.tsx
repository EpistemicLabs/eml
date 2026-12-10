// The linked chats of an opened task: the Slack threads and WhatsApp chats its agents wrote in. Answers there reach the
// task until a conversation is unlinked or the task closes. Nothing is drawn for a task without one.
import { type ReactNode, useEffect, useState } from 'react';

import { when } from '@/lib/task-board';
import { channelName, readTaskThreads, unlinkTaskThread, type TaskThread } from '@/lib/task-threads';
import { LABEL, LINK, BUTTON_SM } from '@/shared/view/ui';

const key = (t: TaskThread) => `${t.accountId}:${t.channelId}:${t.threadTs}`;

/** The list's title: the one channel it holds, or linked chats when it holds more than one. */
function titleOf(threads: TaskThread[]): string {
  const channels = new Set(threads.map((thread) => thread.channel));
  const [only] = channels;
  return channels.size === 1 && only ? channelName(only) : 'Linked chats';
}

/** A conversation's name: a chat by its number, a thread by its channel, numbered only among several of one channel. */
function nameOf(thread: TaskThread, all: TaskThread[], now: number): string {
  const since = `since ${when(thread.linkedAt, now)}`;
  if (thread.channel === 'whatsapp') return `WhatsApp chat with ${thread.address ?? 'a number WhatsApp does not show'}, ${since}`;
  const same = all.filter((other) => other.channel === thread.channel);
  const label = thread.channel === 'slack' ? 'Slack thread' : 'Thread';
  return same.length > 1 ? `${label} ${same.indexOf(thread) + 1}, ${since}` : `${label}, ${since}`;
}

export function TaskThreads({ taskId, frame }: {
  taskId: string;
  /** Draws the list in a frame of the caller's (the task column's fold) instead of under its own heading. */
  frame?: (list: ReactNode, count: number, title: string) => ReactNode;
}) {
  const [threads, setThreads] = useState<TaskThread[]>([]);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    readTaskThreads(taskId).then((read) => { if (!gone) setThreads(read); }, () => {});
    return () => { gone = true; };
  }, [taskId]);

  if (threads.length === 0) return null;
  const unlink = async (thread: TaskThread) => {
    const done = await unlinkTaskThread(taskId, thread).catch(() => false);
    setFailed(done ? null : key(thread));
    if (done) setThreads((all) => all.filter((t) => key(t) !== key(thread)));
  };

  const list = (
    <ul className="flex flex-col gap-1">
      {threads.map((thread) => {
        const name = nameOf(thread, threads, Date.now());
        return (
          <li key={key(thread)} className="flex flex-wrap items-center justify-between gap-2 text-body">
            <span className="min-w-0">
              {thread.url ? <a className={LINK} href={thread.url} target="_blank" rel="noreferrer">{name}</a> : name}
              {thread.endedAt && <span className="text-caption text-muted-foreground"> · ended</span>}
              {thread.waiting > 0 && <span className="text-caption text-muted-foreground"> · {thread.waiting === 1 ? '1 answer' : `${thread.waiting} answers`} for you in {channelName(thread.channel)}</span>}
              {failed === key(thread) && <span role="alert" className="text-caption text-muted-foreground"> · not unlinked, try again</span>}
            </span>
            <button type="button" className={BUTTON_SM} aria-label={`Unlink ${name}`} onClick={() => void unlink(thread)}>Unlink</button>
          </li>
        );
      })}
    </ul>
  );
  const title = titleOf(threads);
  if (frame) return frame(list, threads.length, title);

  return (
    <section aria-labelledby="task-threads-label" className="flex flex-col gap-1">
      <h3 id="task-threads-label" className={LABEL}>{title}</h3>
      {list}
    </section>
  );
}
