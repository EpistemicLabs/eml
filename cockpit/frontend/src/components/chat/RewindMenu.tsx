// The rewind menu: opens above the message box, as the `/` menu does. Step 1 lists the messages you sent, newest
// first (a queued one on top, which is taken back instead); step 2 says what goes back to before the one you picked
// and restores it. ↑ ↓ and Enter in the list, Esc one step back, × closes.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { TriangleAlert, X } from 'lucide-react';

import { cn } from '@/lib/utils';
import { BUTTON, FOCUS, POPOVER, PRIMARY, RadioCard } from '@/shared/view/ui';

import { KEY_HINT } from './ReplyBlocks';
import { clockTime, pointDetail, restoreChoices, type RestoreChoice, type RewindPoint } from './rewind';
import { TARGET } from './tool-icons';

/** How many pages the menu reads at most to find the message it was opened on. */
const FIND_PAGES = 20;

const CHOICES: Record<RestoreChoice, { title: string; description: (files: boolean) => string }> = {
  both: { title: 'Restore code and conversation', description: () => 'The files and the chat go back to before this message.' },
  conversation: { title: 'Restore conversation', description: (files) => (files ? 'The chat goes back; the files stay as they are now.' : 'The chat goes back to before this message.') },
  code: { title: 'Restore code', description: () => 'The files go back; the chat stays.' },
};

// On a phone each control is a finger's size.
const TOUCH = 'max-md:min-h-(--target-touch)';

type Row = { kind: 'queued'; id: string; text: string } | { kind: 'point'; point: RewindPoint };

/** Whether the files of the picked point are known, being looked at, or could not be looked at. */
type Files = 'known' | 'checking' | 'unknown';

type View =
  | { step: 'list'; active: number }
  | { step: 'point'; point: RewindPoint; choice: RestoreChoice; files: Files };

type Loading = 'loading' | 'failed' | 'loaded';

export function RewindMenu({ load, preview, queued, initial, busy, error, onRestore, onWithdraw, onClose }: {
  /** The messages to rewind to, a page after the message `before`; null when they could not be loaded. */
  load: (before?: string) => Promise<{ points: RewindPoint[]; more: boolean } | null>;
  /** The point picked, with what restoring its files changes (it may start a sleeping session); null when it can't be had. */
  preview: (id: string) => Promise<RewindPoint | null>;
  /** Messages that wait for the agent: listed on top, taken back instead of rewound to. */
  queued: Array<{ id: string; text: string }>;
  /** The message it opens on (the ↺ of a message); null: the list. */
  initial: string | null;
  /** A restore or a withdrawal runs. */
  busy: boolean;
  /** Why the last one failed, and what to do. */
  error: string | null;
  onRestore: (point: RewindPoint, choice: RestoreChoice) => void;
  onWithdraw: (id: string) => void;
  onClose: () => void;
}) {
  const [points, setPoints] = useState<RewindPoint[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState<Loading>('loading');
  const [view, setView] = useState<View>({ step: 'list', active: 0 });
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  const rows: Row[] = [...queued.map((message): Row => ({ kind: 'queued', ...message })), ...points.map((point): Row => ({ kind: 'point', point }))];

  // A point whose files nobody looked at (the session sleeps) is looked at now: the user picked it.
  const open = useCallback((point: RewindPoint) => {
    if (point.code) {
      setView({ step: 'point', point, choice: restoreChoices(point.code)[0], files: 'known' });
      return;
    }
    setView({ step: 'point', point, choice: 'conversation', files: 'checking' });
    void preview(point.id).then((looked) => {
      const code = looked?.code ?? null;
      setView((now) => (now.step !== 'point' || now.point.id !== point.id ? now
        : code ? { step: 'point', point: { ...point, code }, choice: restoreChoices(code)[0], files: 'known' }
          : { ...now, files: 'unknown' }));
      if (code) setPoints((shown) => shown.map((one) => (one.id === point.id ? { ...one, code } : one)));
    });
  }, [preview]);

  // The first page, and on the ↺ of an older message the pages up to it.
  const loadFirst = useCallback(async () => {
    setLoading('loading');
    const found: RewindPoint[] = [];
    let page = await load();
    for (let read = 1; page && initial && page.more && !found.concat(page.points).some((point) => point.id === initial) && read < FIND_PAGES; read += 1) {
      found.push(...page.points);
      page = await load(page.points.at(-1)?.id);
    }
    if (!page) { setLoading('failed'); return; }
    const all = [...found, ...page.points];
    setPoints(all);
    setMore(page.more);
    setLoading('loaded');
    const picked = initial ? all.find((point) => point.id === initial) : undefined;
    if (picked) open(picked);
  }, [load, initial, open]);
  useEffect(() => { void loadFirst(); }, [loadFirst]);

  const loadOlder = async () => {
    const page = await load(points.at(-1)?.id);
    if (!page) { setLoading('failed'); return; }
    setPoints((shown) => [...shown, ...page.points]);
    setMore(page.more);
  };

  // The keys work where the focus is: the list in step 1, the chosen option in step 2 (once its files are looked at).
  const looked = view.step === 'point' ? view.files : null;
  useEffect(() => {
    if (loading !== 'loaded') return;
    const target = view.step === 'list'
      ? root.current?.querySelector<HTMLElement>('[role="listbox"]')
      : root.current?.querySelector<HTMLElement>('input[type="radio"]:checked');
    target?.focus({ preventScroll: true });
  }, [view.step, loading, looked]);

  const active = view.step === 'list' ? Math.min(view.active, Math.max(rows.length - 1, 0)) : 0;
  useEffect(() => {
    root.current?.querySelector(`[data-row="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const pick = (index: number) => {
    const row = rows[index];
    if (!row) return;
    if (row.kind === 'queued') onWithdraw(row.id);
    else open(row.point);
  };
  const back = () => {
    if (view.step !== 'point') return;
    setView({ step: 'list', active: Math.max(0, rows.findIndex((row) => row.kind === 'point' && row.point.id === view.point.id)) });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (view.step === 'point') back(); else onClose();
      return;
    }
    if (view.step === 'list') {
      if (rows.length === 0) return;
      if (event.key === 'ArrowDown') { event.preventDefault(); setView({ step: 'list', active: Math.min(rows.length - 1, active + 1) }); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); setView({ step: 'list', active: Math.max(0, active - 1) }); }
      else if (event.key === 'Enter' && event.target instanceof HTMLElement && event.target.getAttribute('role') === 'listbox') { event.preventDefault(); pick(active); }
      return;
    }
    // In step 2, Enter on a choice restores it; on a button it does what the button does.
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !busy && view.files !== 'checking') {
      event.preventDefault();
      onRestore(view.point, view.choice);
    }
  };

  const time = view.step === 'point' ? clockTime(view.point.time) : null;
  const title = view.step === 'point' ? `Rewind to before ${time ?? 'this message'}` : 'Rewind to before…';
  const closeButton = (
    <button type="button" aria-label="Close" onClick={onClose} className={cn('flex size-(--target-min) flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-(--color-v2-hover) hover:text-foreground max-md:size-(--target-touch)', FOCUS)}>
      <X aria-hidden className="size-3.5" />
    </button>
  );

  return (
    <div
      ref={root}
      role="dialog"
      aria-label="Rewind"
      data-escape="within"
      onKeyDown={onKeyDown}
      className={cn(POPOVER, 'absolute right-0 bottom-full left-0 mb-1 flex max-h-(--size-rewind-menu) flex-col gap-1 p-2')}
    >
      <div className="flex items-center gap-2 px-1">
        <h2 className="m-0 min-w-0 flex-1 truncate text-body font-semibold">{title}</h2>
        <span className={KEY_HINT}>{view.step === 'list' ? '↑↓ choose · Enter open · Esc close' : 'Esc back'}</span>
        {closeButton}
      </div>
      {loading === 'loading' && <div role="status" className="px-1 py-2 text-muted-foreground">Loading your messages…</div>}
      {loading === 'failed' && (
        <div role="alert" className="flex flex-wrap items-center gap-2 px-1 py-2 text-stopped-ink">
          <span className="min-w-0 flex-1">Couldn&apos;t load your messages. Check the connection and try again.</span>
          <button type="button" onClick={() => { void loadFirst(); }} className={cn(BUTTON, TOUCH)}>Try again</button>
        </div>
      )}
      {loading === 'loaded' && view.step === 'list' && (rows.length === 0 ? (
        <div className="px-1 py-2 text-muted-foreground">You haven&apos;t sent a message in this chat yet</div>
      ) : (
        <div className="min-h-0 overflow-auto">
          <div
            role="listbox"
            tabIndex={0}
            aria-label="Your messages"
            aria-activedescendant={`${listId}-${active}`}
            className={cn('rounded-md', FOCUS)}
          >
            {rows.map((row, index) => (
              <div
                key={row.kind === 'queued' ? `q-${row.id}` : row.point.id}
                id={`${listId}-${index}`}
                data-row={index}
                role="option"
                aria-selected={index === active}
                onMouseEnter={() => setView({ step: 'list', active: index })}
                onClick={() => pick(index)}
                className={cn('grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] gap-x-2 rounded-md px-2 py-1', TARGET, index === active && 'bg-(--color-v2-selected)')}
              >
                <span className="truncate text-foreground">{row.kind === 'queued' ? row.text : row.point.text}</span>
                <span className="text-muted-foreground tabular-nums">{row.kind === 'point' ? clockTime(row.point.time) : null}</span>
                {(row.kind === 'queued' || row.point.code) && (
                  <span className="col-span-2 truncate text-ui text-muted-foreground">{row.kind === 'queued' ? 'Queued, not sent yet' : pointDetail(row.point.code)}</span>
                )}
              </div>
            ))}
          </div>
          {more && <button type="button" onClick={() => { void loadOlder(); }} className={cn(BUTTON, TOUCH, 'mt-1 w-full')}>Show older</button>}
        </div>
      ))}
      {loading === 'loaded' && view.step === 'point' && (
        <PointStep point={view.point} choice={view.choice} files={view.files} time={time} onChoose={(choice) => setView({ ...view, choice })} />
      )}
      {error && <div role="alert" className="px-1 text-stopped-ink break-words">{error}</div>}
      {loading === 'loaded' && view.step === 'point' && (
        <div className="flex justify-end gap-2 px-1 pt-1">
          <button type="button" onClick={back} className={cn(BUTTON, TOUCH)}>Back</button>
          <button type="button" disabled={busy || view.files === 'checking'} onClick={() => onRestore(view.point, view.choice)} className={cn(PRIMARY, TOUCH)}>Restore</button>
        </div>
      )}
    </div>
  );
}

/** Step 2: the message, what can go back to before it, and the files that would. */
function PointStep({ point, choice, files: looked, time, onChoose }: { point: RewindPoint; choice: RestoreChoice; files: Files; time: string | null; onChoose: (choice: RestoreChoice) => void }) {
  const name = useId();
  const choices = restoreChoices(point.code);
  const changes = point.code?.state === 'changes' ? point.code : null;
  const files = changes !== null;
  const showFiles = changes !== null && choice !== 'conversation';
  if (looked === 'checking') {
    return (
      <div className="flex min-h-0 flex-col gap-2 overflow-auto px-1 [&>*]:shrink-0">
        <blockquote className="m-0 line-clamp-3 border-l-2 border-border pl-2 break-words text-muted-foreground">{point.text}</blockquote>
        <div role="status" className="text-muted-foreground">Checking the files…</div>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-col gap-2 overflow-auto px-1 [&>*]:shrink-0">
      <blockquote className="m-0 line-clamp-3 border-l-2 border-border pl-2 break-words text-muted-foreground">{point.text}</blockquote>
      <div role="radiogroup" aria-label="What to restore" className="grid gap-1.5">
        {choices.map((option, index) => (
          <RadioCard
            key={option}
            name={name}
            value={option}
            checked={choice === option}
            onChange={() => onChoose(option)}
            title={<>{CHOICES[option].title}{index === 0 && choices.length > 1 && <span className="font-normal text-muted-foreground"> · usual</span>}</>}
            description={CHOICES[option].description(files)}
          />
        ))}
      </div>
      {point.code?.state === 'unavailable' && (
        <p className="m-0 text-ui text-muted-foreground">The files can&apos;t be restored: this session started before rewind was switched on.</p>
      )}
      {looked === 'unknown' && (
        <p className="m-0 text-ui text-muted-foreground">The files can&apos;t be checked right now, so only the conversation can go back.</p>
      )}
      {showFiles && changes && (
        <>
          <div className="rounded-lg border border-border px-2 py-1.5">
            <ul aria-label="Files that go back" className="m-0 grid list-none gap-0.5 p-0 font-code text-ui">
              {changes.files.map((file) => {
                const cut = file.search(/[^\\/]*$/);
                return (
                  <li key={file} title={file} className="flex min-w-0 gap-2">
                    <span className="flex-shrink-0">{file.slice(cut)}</span>
                    <span className="min-w-0 truncate text-muted-foreground">{file.slice(0, cut).replace(/[\\/]$/, '')}</span>
                  </li>
                );
              })}
            </ul>
            <div className="mt-1 font-code text-ui text-muted-foreground tabular-nums">{`+${changes.insertions} −${changes.deletions}`}</div>
          </div>
          <p className="m-0 flex items-start gap-1.5 text-ui text-foreground">
            <TriangleAlert aria-hidden className="mt-0.5 size-3.5 flex-shrink-0 text-warn-ink" />
            <span>{`Changes made to these files ${time ? `after ${time}` : 'since that message'}, also yours, are overwritten. Files created since then are deleted.`}</span>
          </p>
        </>
      )}
    </div>
  );
}
