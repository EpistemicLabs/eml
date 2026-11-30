// The buttons of an open task, right under Now: at most one filled, beside it You decide, Got it and Later, and a line
// that says what they do. What a task offers comes from panelBar (lib/task-board.ts).
import { useState } from 'react';

import { type MainAction, type PanelBar, snoozeTimes, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { BUTTON, Menu, PRIMARY } from '@/shared/view/ui';

import { PickTime } from './PickTime';

/** What the viewer chose. `until`: 'open' or an instant (ISO). */
export type BarAction = { kind: MainAction | 'decide' | 'got_it' } | { kind: 'later'; until: string };

export function ActionBar({ bar, now, onAct }: {
  bar: PanelBar;
  now: number;
  /** Carries it out; the buttons wait for it, so a second click never sends it twice. */
  onAct: (action: BarAction) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const times = snoozeTimes(now);
  const act = async (action: BarAction) => {
    if (busy) return;
    setBusy(true);
    setPicking(false);
    try { await onAct(action); } finally { setBusy(false); }
  };
  const later = (until: string) => void act({ kind: 'later', until });
  const buttons = bar.main || bar.decide || bar.gotIt || bar.later;
  return (
    <div role="group" aria-label="What to do" className="flex flex-col gap-2">
      {buttons && (
        <div className="flex flex-wrap gap-2">
          {bar.main && <button type="button" className={PRIMARY} disabled={busy} onClick={() => void act({ kind: bar.main! })}>{bar.label}</button>}
          {bar.decide && <button type="button" className={BUTTON} disabled={busy} title="The agent uses its own judgement and goes on." onClick={() => void act({ kind: 'decide' })}>You decide</button>}
          {bar.gotIt && <button type="button" className={BUTTON} disabled={busy} onClick={() => void act({ kind: 'got_it' })}>Got it</button>}
          {bar.later && (
            <Menu label="Later" align="start" className={cn(BUTTON, 'inline-flex size-auto')} items={[
              { label: `Tomorrow: ${when(times.tomorrow, now)}`, onSelect: () => later(times.tomorrow) },
              { label: `Next Monday: ${when(times.monday, now)}`, onSelect: () => later(times.monday) },
              { label: 'Pick a date…', onSelect: () => setPicking(true) },
              ...(bar.noDate ? [{ label: 'No date', onSelect: () => later('open') }] : []),
            ]}>Later ▾</Menu>
          )}
        </div>
      )}
      {picking && <PickTime label="Later: pick a date" start={times.tomorrow} now={now} busy={busy} onPick={later} onCancel={() => setPicking(false)} />}
      <p className="m-0 text-ui text-muted-foreground">
        {bar.effect}
        {bar.gotIt && <span className="block">Got it: out of your Inbox, the task stays as it is.</span>}
      </p>
    </div>
  );
}
