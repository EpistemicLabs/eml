// The buttons of an open task, in its activity box: at most one filled (on a phone a question's is Answer in chat), beside it Let <agent> decide, Got it and Park, and
// one line that says what the main one does (the activity box shows that line as its Next step instead: showEffect). What a task offers comes from panelBar (lib/task-board.ts).
import { useRef, useState } from 'react';

import { type MainAction, type PanelBar, snoozeLabel, snoozeTimes } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { BUTTON, Menu, PRIMARY } from '@/shared/view/ui';

import { PickTime } from './PickTime';

/** What the viewer chose. `until`: 'open' or an instant (ISO). */
export type BarAction = { kind: MainAction | 'decide' | 'got_it' } | { kind: 'later'; until: string };

export function ActionBar({ bar, now, busy, onAct, onAnswer, showEffect = true }: {
  bar: PanelBar;
  /** On a phone, a question: "Answer in chat" leads as the filled button where the task offers no main one. */
  onAnswer?: () => void;
  /** Says what the main button does under the buttons; false where the caller shows bar.effect itself. */
  showEffect?: boolean;
  now: number;
  /** An action is under way until the board shows its effect: a second click sends nothing and reaches no other ask. */
  busy: boolean;
  onAct: (action: BarAction) => Promise<void>;
}) {
  const [picking, setPicking] = useState(false);
  const laterButton = useRef<HTMLButtonElement>(null);
  const times = snoozeTimes(now);
  const act = async (action: BarAction) => {
    if (busy) return;
    setPicking(false);
    await onAct(action);
  };
  const later = (until: string) => void act({ kind: 'later', until });
  const answer = !bar.main ? onAnswer : undefined;
  const buttons = bar.main || bar.decide || bar.gotIt || bar.later || answer;
  return (
    <div role="group" aria-label="What to do" className="flex flex-col gap-2">
      {buttons && (
        <div className="flex flex-wrap gap-2">
          {answer && <button type="button" className={cn(PRIMARY, 'w-full justify-center')} onClick={answer}>Answer in chat</button>}
          {bar.main && <button type="button" className={PRIMARY} disabled={busy} onClick={() => void act({ kind: bar.main! })}>{bar.label}</button>}
          {bar.decide && <button type="button" className={BUTTON} disabled={busy} onClick={() => void act({ kind: 'decide' })}>{bar.decideLabel}</button>}
          {bar.gotIt && <button type="button" className={BUTTON} disabled={busy} title="Takes task out of Inbox" aria-description="Takes task out of Inbox" onClick={() => void act({ kind: 'got_it' })}>Got it</button>}
          {bar.later && (
            <Menu label="Park" align="start" buttonRef={laterButton} className={cn(BUTTON, 'inline-flex size-auto')} items={[
              { label: snoozeLabel('tomorrow', times.tomorrow), disabled: busy, onSelect: () => later(times.tomorrow) },
              { label: snoozeLabel('monday', times.monday), disabled: busy, onSelect: () => later(times.monday) },
              { label: 'Pick a date…', disabled: busy, onSelect: () => setPicking(true) },
              ...(bar.noDate ? [{ label: 'No date', disabled: busy, onSelect: () => later('open') }] : []),
            ]}>Park ▾</Menu>
          )}
        </div>
      )}
      {picking && bar.later && <PickTime label="Park until: pick a date" start={times.tomorrow} now={now} busy={busy} onPick={later} onCancel={() => { setPicking(false); laterButton.current?.focus(); }} />}
      {showEffect && <p className="m-0 text-ui text-muted-foreground">{bar.effect}</p>}
    </div>
  );
}
