// The reply being collected, on top of the composer: how much is in it and how many questions are still open, then
// one row per item in the conversation's order. A row jumps to its passage; its × takes the item out of the reply.
import { useEffect, useId, useRef } from 'react';
import { Check, CircleX, MessageSquare, Split, X, type LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';
import { FOCUS, buttonVariants } from '@/shared/view/ui';

import { dispatchReply, trayHead, type ReplyItem } from './reply-draft';
import type { AnswerKind } from './reply-format';
import { TARGET } from './tool-icons';

/**
 * One icon per kind of answer, the same as on the answer under a question. You decide is Split: the choice between the
 * ways forward is handed to the agent.
 */
export const ANSWER_ICONS: Record<AnswerKind, LucideIcon> = { yes: Check, no: CircleX, decide: Split, comment: MessageSquare };

/** A fixed answer as the tray and the message show it: the word alone, without what the agent is told. */
export const ANSWER_WORD: Record<Exclude<AnswerKind, 'comment'>, string> = { yes: 'Yes', no: 'No', decide: 'You decide' };

/** The passage as a row names it: a question leads with its number. */
const passageOf = (item: ReplyItem): string => (item.question === null ? item.quote : `${item.question} · ${item.quote}`);

export function ReplyTray({
  sessionId, items, open, folded, onJump, onEmptied,
}: {
  sessionId: string;
  /** The collected items, in the conversation's order. */
  items: ReplyItem[];
  /** How many of the waiting message's questions have no answer yet. */
  open: number;
  folded: boolean;
  onJump: (item: ReplyItem) => void;
  /** The last item was removed with its ×: the focus has nowhere left in the tray. */
  onEmptied?: () => void;
}) {
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  // The row whose × was used: the focus goes to the row that takes its place, else the one before it.
  const removedAt = useRef<number | null>(null);
  useEffect(() => {
    const at = removedAt.current;
    if (at === null) return;
    removedAt.current = null;
    const removes = list.current?.querySelectorAll<HTMLButtonElement>('[data-reply-remove]') ?? [];
    const target = removes[Math.min(at, removes.length - 1)];
    if (target) target.focus(); else onEmptied?.();
  }, [items, onEmptied]);

  if (items.length === 0) return null;
  const head = trayHead(items.length, open);
  return (
    <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto border-b border-border p-1.5">
      <div className="flex items-center gap-1.5 px-1.5 text-ui text-muted-foreground">
        <span>{head.count}</span>
        {head.open && <span className="text-you-ink">· {head.open}</span>}
        <button
          type="button"
          aria-expanded={!folded}
          aria-controls={listId}
          onClick={() => dispatchReply(sessionId, { type: 'fold' })}
          className={cn('ml-auto rounded px-1 text-ui text-muted-foreground underline underline-offset-2 hover:text-foreground', FOCUS, TARGET)}
        >
          {folded ? 'Show' : 'Hide'}
        </button>
      </div>
      {!folded && (
        <ul id={listId} ref={list} className="flex flex-col gap-0.5">
          {items.map((item, index) => {
            const Icon = ANSWER_ICONS[item.kind];
            return (
              <li key={item.id} className="flex items-start gap-1">
                <button
                  type="button"
                  title="Show in the message"
                  onClick={() => onJump(item)}
                  className={cn('flex min-w-0 flex-1 items-start gap-2 rounded-md px-1.5 py-1 text-left text-ui hover:bg-muted', FOCUS, TARGET)}
                >
                  <Icon aria-hidden className="mt-0.5 size-3.5 flex-shrink-0 text-muted-foreground" strokeWidth={1.8} />
                  <span className="flex min-w-0 flex-col">
                    <span title={item.quote} className="truncate text-muted-foreground">{passageOf(item)}</span>
                    <span className="break-words text-foreground">{item.kind === 'comment' ? item.text : ANSWER_WORD[item.kind]}</span>
                  </span>
                </button>
                <button
                  type="button"
                  data-reply-remove
                  aria-label="Remove from your reply"
                  onClick={() => {
                    removedAt.current = index;
                    dispatchReply(sessionId, { type: 'remove', id: item.id });
                  }}
                  className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), 'flex-shrink-0 text-muted-foreground max-md:size-(--target-touch)')}
                >
                  <X aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
