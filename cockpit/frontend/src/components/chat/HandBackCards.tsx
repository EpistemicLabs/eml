// What the steps of this session's task handed back and its agent has not read yet: quiet cards above the message box.
// They take no focus, make no sound and start no turn. The host decides when the agent gets them
// (host application/hand-backs.ts); here the user brings one in at once, puts it off or dismisses it.
import { useEffect, useState } from 'react';

import { formatAgo } from '@/lib/time';
import { cn } from '@/lib/utils';
import { buttonVariants } from '@/shared/view/ui';

/** One hand-back as the host sends it. */
export interface HandBackCard {
  id: string;
  stepId: string;
  stepName: string;
  trigger: 'update' | 'failed' | 'closed';
  urgency: 'fyi' | 'normal' | 'blocking';
  text: string;
  /** Further items it holds beside the one shown. */
  more: number;
  createdAt: string;
  /** The step waits on the answer: it can be put off, not dismissed. */
  blocks: boolean;
}

export type HandBackAction = 'bring_in' | 'later' | 'dismiss';

/** The state of a card in a word or two: never by color alone. */
export const cardState = (card: HandBackCard): string =>
  card.blocks ? 'waits on this task' : card.trigger === 'failed' ? 'failed' : card.trigger === 'closed' ? 'done' : 'update';

/** What goes with the next message, for the line under the message box; null for nothing. */
export const ridingNote = (cards: readonly HandBackCard[]): string | null =>
  cards.length === 0 ? null : `${cards.length} update${cards.length === 1 ? '' : 's'} ${cards.length === 1 ? 'goes' : 'go'} with your next message`;

/** More than this many are folded into a count, so the cards never push the conversation off the screen. */
const SHOWN = 2;
const BUTTON = cn(buttonVariants({ variant: 'outline' }), 'max-md:min-h-(--target-touch)');

export function HandBackCards({ cards, onAct }: { cards: readonly HandBackCard[]; onAct: (action: HandBackAction, ids: string[]) => void }) {
  // The ages move on while the cards wait.
  const [, setNow] = useState(0);
  const any = cards.length > 0;
  useEffect(() => {
    if (!any) return undefined;
    const timer = window.setInterval(() => setNow((n) => n + 1), 30_000);
    return () => window.clearInterval(timer);
  }, [any]);
  if (!any) return null;
  const rest = cards.slice(SHOWN);
  return (
    <section aria-label="From this task's steps" className="space-y-2">
      {cards.slice(0, SHOWN).map((card) => {
        const state = cardState(card);
        return (
          <div key={card.id} className="rounded-lg border border-border bg-card px-3 py-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate text-caption font-medium text-agent-ink">From step · {card.stepName}</span>
              <span className={cn('flex-shrink-0 text-caption', card.urgency === 'blocking' ? 'text-stopped-ink' : 'text-muted-foreground')}>{state} · {formatAgo(card.createdAt)}</span>
            </div>
            <p className="line-clamp-2 break-words">{card.text}{card.more > 0 && <span className="text-muted-foreground"> +{card.more} more</span>}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button type="button" className={cn(buttonVariants({ variant: 'default' }), 'max-md:min-h-(--target-touch)')} onClick={() => onAct('bring_in', [card.id])}>Bring it in</button>
              <button type="button" className={BUTTON} onClick={() => onAct('later', [card.id])}>Later</button>
              {!card.blocks && <button type="button" className={BUTTON} onClick={() => onAct('dismiss', [card.id])}>Dismiss</button>}
            </div>
          </div>
        );
      })}
      {rest.length > 0 && (
        <div className="flex items-center justify-between gap-2 px-3 text-muted-foreground">
          <span>{rest.length} more from this task's steps</span>
          <button type="button" className={BUTTON} onClick={() => onAct('bring_in', cards.map((card) => card.id))}>Bring all in</button>
        </div>
      )}
    </section>
  );
}
