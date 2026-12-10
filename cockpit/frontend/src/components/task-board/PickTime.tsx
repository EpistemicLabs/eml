// A date and a time, read in the user's zone (Settings) as the host reads a time: the one field set of Later's and
// the Schedule block's "Pick a date…".
import { useState } from 'react';

import { escapes } from '@/lib/escapes';
import { inputStamp, parseInZone, useTimeZone } from '@/lib/time-zone';
import { cn } from '@/lib/utils';
import { FIELD, BUTTON_SM } from '@/shared/view/ui';

export function PickTime({ label, start, now, busy = false, onPick, onCancel }: {
  label: string;
  /** The moment the fields begin with (ISO). */
  start: string;
  now: number;
  busy?: boolean;
  onPick: (at: string) => void;
  onCancel: () => void;
}) {
  const { zone } = useTimeZone();
  const [value, setValue] = useState(() => inputStamp(Date.parse(start), zone));
  const at = parseInZone(`${value.date}T${value.time}`, zone);
  const ok = at !== null && at > now;
  return (
    <div role="group" aria-label={label} onKeyDown={escapes(onCancel)} className="flex flex-wrap items-center gap-2 text-ui">
      <input autoFocus type="date" aria-label="Date" value={value.date} min={inputStamp(now, zone).date} onChange={(e) => setValue({ ...value, date: e.target.value })} className={cn(FIELD, 'w-auto')} />
      <input type="time" aria-label="Time" value={value.time} onChange={(e) => setValue({ ...value, time: e.target.value })} className={cn(FIELD, 'w-auto')} />
      <span className="text-caption text-muted-foreground">{zone}</span>
      <button type="button" className={BUTTON_SM} disabled={busy || !ok} title={ok ? undefined : 'Pick a time that is still to come.'} onClick={() => { if (at !== null) onPick(new Date(at).toISOString()); }}>Save</button>
      <button type="button" className={BUTTON_SM} disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  );
}
