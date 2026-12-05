// When someone looks at the task again, with everything that changes it at that line: look now, another time, no more
// looks; on a routine also pause, resume, and end it with the task. They apply at once.
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { type BoardTask, checkBackWho, isDue, nextRunText, RECORD_KEY, repeats, type ScheduleAction, snoozeLabel, snoozeTimes, useTaskRecord, waitsForSession, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { LINK, Menu, type MenuItem } from '@/shared/view/ui';

import { PickTime } from './PickTime';

export function NextLook({ task, viewer, now, onAct, onEndSchedule, canSet, mine, cannotClose }: {
  task: BoardTask;
  viewer: string;
  now: number;
  onAct: (action: ScheduleAction) => Promise<boolean>;
  onEndSchedule: () => void;
  /** A look can be set on a task without one: the space has an agent to look. */
  canSet: boolean;
  /** The task is the viewer's: only its owner changes its schedule. */
  mine: boolean;
  /** It cannot be closed now, so a routine cannot be ended with it. */
  cannotClose: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const schedule = task.schedule;
  const wake = schedule?.at;
  const paused = Boolean(schedule?.paused);
  const routine = repeats(task);
  const client = useQueryClient();
  const { data } = useTaskRecord(task, routine);
  const button = useRef<HTMLButtonElement>(null);
  // A schedule another member's cockpit holds is not spelled out here: nothing is set over it.
  const settable = wake || (canSet && !paused && !(task.hasSchedule && !schedule));
  const times = snoozeTimes(now);
  const act = async (action: ScheduleAction) => { setBusy(true); setPicking(false); try { await onAct(action); await client.invalidateQueries({ queryKey: [...RECORD_KEY, task.spaceId, task.id] }); } finally { setBusy(false); } };
  const to = (at: string) => void act(wake ? { kind: 'reschedule_wake', at } : { kind: 'set_wake', at });
  const text = paused ? 'paused'
    : wake ? `${checkBackWho(schedule?.by, viewer, { own: 'Reminder for you' })} ${when(wake, now)}`
      : data?.runs?.some(waitsForSession) ? 'waits until the current session is done'
      : task.nextRunAt ? (isDue(task.nextRunAt, now) ? nextRunText(task.nextRunAt, now) : when(task.nextRunAt, now)) : 'none set';
  const items: MenuItem[] = !mine ? [] : [
    ...(task.hasSchedule && !paused ? [{ label: 'Look now', disabled: task.working || task.needsOk, onSelect: () => void act({ kind: 'run_now' }) }] : []),
    ...(settable ? [
      { label: snoozeLabel('tomorrow', times.tomorrow), onSelect: () => to(times.tomorrow) },
      { label: snoozeLabel('monday', times.monday), onSelect: () => to(times.monday) },
      { label: 'Pick a date…', onSelect: () => setPicking(true) },
    ] : []),
    ...(wake ? [{ label: 'No more looks', onSelect: () => void act({ kind: 'remove_wake' }) }] : []),
    ...(paused ? [{ label: 'Resume', onSelect: () => void act({ kind: 'resume' }) }] : routine ? [{ label: 'Pause', onSelect: () => void act({ kind: 'pause' }) }] : []),
    ...(routine ? [{ label: 'End routine and close', disabled: cannotClose, onSelect: onEndSchedule, destructive: true }] : []),
  ];
  const word = wake || task.hasSchedule ? 'Change' : 'Set';
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="tabular-nums">{text}</span>
        {items.length > 0 && <Menu label={`${word} next look`} align="start" buttonRef={button} className={cn(LINK, 'inline-flex size-auto min-w-(--target-min)')} items={items.map((i) => ({ ...i, disabled: busy || i.disabled }))}>{word}</Menu>}
      </span>
      {wake && schedule?.why && <span title={schedule.why} className="line-clamp-3 whitespace-pre-wrap text-ui text-muted-foreground">{schedule.why}</span>}
      {picking && <PickTime label="Next look: pick a date" start={wake ?? times.tomorrow} now={now} busy={busy} onPick={to} onCancel={() => { setPicking(false); button.current?.focus(); }} />}
    </div>
  );
}
