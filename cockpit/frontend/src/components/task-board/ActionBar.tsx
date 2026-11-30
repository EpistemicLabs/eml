// The buttons of an open task, right under Now: at most one filled, beside it You decide, Got it and Later, and a line
// that says what they do. What a task offers comes from panelBar (lib/task-board.ts).
import { useRef, useState } from 'react';

import { dayTime, type MainAction, type PanelBar, snoozeTimes } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { BUTTON, Menu, PRIMARY } from '@/shared/view/ui';

import { PickTime } from './PickTime';

/** What the viewer chose. `until`: 'open' or an instant (ISO). */
export type BarAction = { kind: MainAction | 'decide' | 'got_it' } | { kind: 'later'; until: string };

export function ActionBar({ bar, now, busy, onAct }: {
  bar: PanelBar;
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
  const buttons = bar.main || bar.decide || bar.gotIt || bar.later;
  return (
    <div role="group" aria-label="What to do" className="flex flex-col gap-2">
      {buttons && (
        <div className="flex flex-wrap gap-2">
          {bar.main && <button type="button" className={PRIMARY} disabled={busy} onClick={() => void act({ kind: bar.main! })}>{bar.label}</button>}
          {bar.decide && <button type="button" className={BUTTON} disabled={busy} onClick={() => void act({ kind: 'decide' })}>You decide</button>}
          {bar.gotIt && <button type="button" className={BUTTON} disabled={busy} onClick={() => void act({ kind: 'got_it' })}>Got it</button>}
          {bar.later && (
            <Menu label="Later" align="start" buttonRef={laterButton} className={cn(BUTTON, 'inline-flex size-auto')} items={[
              { label: `Tomorrow: ${dayTime(times.tomorrow)}`, disabled: busy, onSelect: () => later(times.tomorrow) },
              { label: `Next Monday: ${dayTime(times.monday)}`, disabled: busy, onSelect: () => later(times.monday) },
              { label: 'Pick a date…', disabled: busy, onSelect: () => setPicking(true) },
              ...(bar.noDate ? [{ label: 'No date', disabled: busy, onSelect: () => later('open') }] : []),
            ]}>Later ▾</Menu>
          )}
        </div>
      )}
      {picking && bar.later && <PickTime label="Later: pick a date" start={times.tomorrow} now={now} busy={busy} onPick={later} onCancel={() => { setPicking(false); laterButton.current?.focus(); }} />}
      <p className="m-0 text-ui text-muted-foreground">
        {bar.effect}
        {bar.decide && <span className="block">You decide: the agent uses its own judgement and goes on.</span>}
        {bar.gotIt && <span className="block">Got it: out of your Inbox, the task stays as it is.</span>}
      </p>
    </div>
  );
}
