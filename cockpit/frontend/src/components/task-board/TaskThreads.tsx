// The Slack threads block of an opened task: the threads its agents wrote in. Answers there reach the task until a
// thread is unlinked or the task closes. Nothing is drawn for a task without one.
import { type ReactNode, useEffect, useState } from 'react';

import { when } from '@/lib/task-board';
import { readTaskThreads, unlinkTaskThread, type TaskThread } from '@/lib/task-threads';
import { LABEL, LINK, MINI } from '@/shared/view/ui';

const key = (t: TaskThread) => `${t.accountId}:${t.channelId}:${t.threadTs}`;

export function TaskThreads({ taskId, frame }: {
  taskId: string;
  /** Draws the list in a frame of the caller's (the task column's Slack fold) instead of under its own heading. */
  frame?: (list: ReactNode, count: number) => ReactNode;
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
      {threads.map((thread, i) => {
        const name = `Thread ${i + 1}, since ${when(thread.linkedAt, Date.now())}`;
        return (
          <li key={key(thread)} className="flex flex-wrap items-center justify-between gap-2 text-body">
            <span className="min-w-0">
              {thread.url ? <a className={LINK} href={thread.url} target="_blank" rel="noreferrer">{name}</a> : name}
              {thread.endedAt && <span className="text-caption text-muted-foreground"> · ended</span>}
              {thread.waiting > 0 && <span className="text-caption text-muted-foreground"> · {thread.waiting === 1 ? '1 answer' : `${thread.waiting} answers`} for you in Slack</span>}
              {failed === key(thread) && <span role="alert" className="text-caption text-muted-foreground"> · not unlinked, try again</span>}
            </span>
            <button type="button" className={MINI} aria-label={`Unlink ${name}`} onClick={() => void unlink(thread)}>Unlink</button>
          </li>
        );
      })}
    </ul>
  );
  if (frame) return frame(list, threads.length);

  return (
    <section aria-labelledby="task-threads-label" className="flex flex-col gap-1">
      <h3 id="task-threads-label" className={LABEL}>Slack threads</h3>
      {list}
    </section>
  );
}
