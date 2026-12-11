// A new contact of the Inbox (host contacts-api.ts): a WhatsApp chat no open task holds, opened where an Inbox item
// opens (beside the list, full screen on a phone with "‹ Inbox" back). One header row with the number; under it the
// name the sender gave themselves, labelled as theirs, the task that held the chat before, and the messages oldest
// first, each a quoted block of plain text marked "From outside" (never markdown or HTML), images as thumbnails.
// Pinned under them: Create task (the one filled action, in the project picked, the last used one first), Add to
// task… (an open task of the space) and Ignore (until the next message). The list's row has no buttons.
import { useCallback, useEffect, useState } from 'react';

import { CloseTool } from '@/components/ui/pane-tools';
import { addContact, contactImageUrl, type Contact, type ContactAction, ignoreContact, lastProject, readContact, rememberProject, startContact } from '@/lib/contacts';
import { type Board, taskName, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { Button, FIELD, FOCUS, LABEL, PhoneBack, PhoneHeader, PhoneScreen } from '@/shared/view/ui';

import { TASK_TITLE_ID } from './TaskPanel';

type Load = { kind: 'loading' } | { kind: 'contact'; contact: Contact } | { kind: 'off' } | { kind: 'gone' };

/** The shared field, sized to its content; on a phone as tall as a finger and big enough that iOS does not zoom. */
const SELECT = cn(FIELD, 'w-auto min-w-0 max-md:min-h-(--target-touch) max-md:text-(length:--text-field-touch)');

export function ContactPanel({ contactRef, spaceId, board, now, phone, onClose, onDone }: {
  /** The chat: `<accountId>:<chatId>`. */
  contactRef: string;
  /** The space it was opened in: the task it becomes or joins is one of this space. */
  spaceId: string;
  board: Pick<Board, 'projects' | 'tasks'>;
  now: number;
  phone: boolean;
  onClose: () => void;
  /** It was handled: the page says so and closes the panel. */
  onDone: (text: string) => void;
}) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const projects = board.projects.filter((p) => p.spaceId === spaceId);
  const tasks = board.tasks.filter((t) => t.spaceId === spaceId);
  const [projectId, setProjectId] = useState(() => {
    const last = lastProject(spaceId);
    return projects.some((p) => p.id === last) ? (last as string) : (projects[0]?.id ?? '');
  });
  const [adding, setAdding] = useState(false);
  const [taskId, setTaskId] = useState(tasks[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    setLoad({ kind: 'loading' });
    readContact(contactRef, spaceId).then((read) => { if (!gone) setLoad(read); }, () => { if (!gone) setLoad({ kind: 'off' }); });
    return () => { gone = true; };
  }, [contactRef, spaceId, attempt]);

  const act = useCallback(async (run: () => Promise<ContactAction>, done: string) => {
    setBusy(true);
    setProblem(null);
    const answer = await run();
    setBusy(false);
    if (answer.ok) onDone(done);
    else setProblem(answer.message);
  }, [onDone]);

  const contact = load.kind === 'contact' ? load.contact : null;
  const number = contact?.address ?? 'A number WhatsApp does not show';
  const earlier = contact?.earlierTaskId ? board.tasks.find((t) => t.id === contact.earlierTaskId) : undefined;

  const body = (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
      {load.kind === 'loading' && <p className="m-0 text-ui text-muted-foreground">Loading the messages…</p>}
      {load.kind === 'off' && (
        <div className="flex flex-col items-start gap-2 text-ui text-muted-foreground">
          <p className="m-0">WhatsApp cannot be reached now. The messages are kept; try again in a minute.</p>
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        </div>
      )}
      {load.kind === 'gone' && <p className="m-0 text-ui text-muted-foreground">This contact is no longer in the Inbox.</p>}
      {contact && (
        <>
          <p className="m-0 text-ui text-muted-foreground">
            {contact.name ? <>WhatsApp · calls themselves <span className="text-foreground">{contact.name}</span></> : 'WhatsApp'}
            {contact.earlierTaskId && <> · was with task {earlier ? taskName(earlier) : 'that is closed now'}</>}
          </p>
          {contact.handled && <p className="m-0 text-ui text-muted-foreground">Someone took this contact on or ignored it meanwhile. Nothing is left to do here.</p>}
          <ul aria-label="Messages" className="m-0 flex list-none flex-col gap-3 p-0">
            {contact.messages.map((message) => (
              <li key={message.id} className="flex flex-col gap-1">
                <span className={LABEL}>{message.from === 'you' ? 'You' : 'From outside'} · {when(message.receivedAt, now)}</span>
                <blockquote className="m-0 border-l-2 border-border pl-3 text-body whitespace-pre-wrap break-words text-foreground">{message.text}</blockquote>
                {message.files.map((file) => (
                  <img key={file.id} src={contactImageUrl(contactRef, spaceId, file.id)} alt={`Image from the contact (${message.text ? 'with the text above' : 'no text'})`}
                    loading="lazy" className="max-h-48 w-fit max-w-full rounded-lg border border-border object-contain" />
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );

  const actions = contact && !contact.handled ? (
    <div className="flex shrink-0 flex-col gap-2 border-t border-border px-4 py-3">
      {adding ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2 text-ui text-muted-foreground">
            Task
            <select aria-label="Task" className={cn(SELECT, 'flex-1')} value={taskId} onChange={(e) => setTaskId(e.target.value)}>
              {tasks.map((t) => <option key={t.id} value={t.id}>{taskName(t)}</option>)}
            </select>
          </label>
          <Button disabled={busy || !taskId} onClick={() => void act(() => addContact(contactRef, spaceId, taskId), 'Added: the chat\'s messages now reach that task.')}>Add</Button>
          <Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-0 items-center gap-2 text-ui text-muted-foreground">
            Project
            <select aria-label="Project" className={SELECT} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <Button disabled={busy || !projectId} onClick={() => { rememberProject(spaceId, projectId); void act(() => startContact(contactRef, spaceId, projectId), 'A session starts for this contact: agree on the task with it there.'); }}>Create task</Button>
          <Button variant="outline" disabled={busy || tasks.length === 0} onClick={() => setAdding(true)}>Add to task…</Button>
          <Button variant="ghost" disabled={busy} onClick={() => void act(() => ignoreContact(contactRef, spaceId, contact.messages.map((m) => m.id)), 'Ignored until the next message.')}>Ignore</Button>
        </div>
      )}
      {problem && <p role="alert" className="m-0 text-ui text-muted-foreground">{problem}</p>}
    </div>
  ) : null;

  if (phone) {
    return (
      <PhoneScreen label="New contact" header={(
        <PhoneHeader leading={<PhoneBack label="Inbox" onClick={onClose} />}>
          <h2 id={TASK_TITLE_ID} className="m-0 min-w-0 truncate text-body font-semibold">{number}</h2>
        </PhoneHeader>
      )} footer={actions}>
        {body}
      </PhoneScreen>
    );
  }
  return (
    <section aria-label="New contact" className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pl-4 pr-2">
        <h2 id={TASK_TITLE_ID} tabIndex={-1} data-autofocus className={cn('m-0 min-w-0 truncate text-body font-semibold tabular-nums', FOCUS)}>{number}</h2>
        <span className="shrink-0 text-ui text-muted-foreground">new contact</span>
        <span className="flex-1" />
        <CloseTool label="Close" onClick={onClose} />
      </div>
      {body}
      {actions}
    </section>
  );
}
