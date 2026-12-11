// A task's Schedule block in its panel (decision f06cea3c): one block for when the task comes back, on every open task.
// Its first line always says it: "Next run …", "<Agent> checks back …" (with its why), "Reminder for you …", "Paused",
// "Next run waits …" or "Nothing scheduled"; a routine with a wake-up shows both. "Check back ▾" sets, moves or removes
// the one wake-up; a routine has Run now and Pause runs / Resume runs. Below: the repeating times, each with Remove, and
// what only this cockpit keeps for the task (its record): the last runs, and the settings of a task that messages wake
// or that runs limited. Only the task's owner gets the buttons and links. Everything applies at once and cannot be
// undone, so nothing offers Undo; ending a routine is the task menu's Close as done.
import { type ReactNode, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { activeGrants, type BoardTask, checkBackWho, type GrantTool, GRANT_TOOLS, isDue, isLastTime, NEEDS_OK, RECORD_KEY, type RecordChange, recordShows, repeats, REPLY_CHANNELS, runLine, type ScheduleAction, scheduleZone, snoozeLabel, snoozeTimes, timeText, unrunText, useTaskRecord, waitsForSession, when, yourTimes } from '@/lib/task-board';
import type { RunTone } from '@/lib/job-run-label';
import { cn } from '@/lib/utils';
import { Chip, FOCUS, HUE, LABEL, LINK, Menu, type MenuItem, BUTTON_SM } from '@/shared/view/ui';

import { PickTime } from './PickTime';

/** The second step of something that cannot be taken back: red. */
const CONFIRM = cn(BUTTON_SM, HUE.stopped.edge, HUE.stopped.ink, 'hover:text-stopped-ink');
// Colour only for meaning: a run that waits for you, a run that failed.
const TONE: Record<RunTone, string> = { ok: 'text-foreground', attention: 'text-you-ink', bad: 'text-stopped-ink', muted: 'text-muted-foreground' };
const TOOL_NAME: Record<GrantTool, string> = { chrome: 'Chrome', SendMessage: 'Messages' };
/** How many of the last runs the fold lists. */
const RUNS_SHOWN = 5;
/** The first line's lead words. */
const LEAD = 'font-semibold';

/** Asks before something that cannot be taken back: what happens, the step itself, and Cancel. */
function ConfirmRow({ text, action, busy, onConfirm, onCancel }: { text: string; action: string; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div role="group" aria-label={action} className="flex flex-wrap items-center gap-2 text-ui">
      <span className="basis-full text-foreground">{text}</span>
      <button type="button" className={CONFIRM} disabled={busy} onClick={onConfirm}>{action}</button>
      <button type="button" className={BUTTON_SM} disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  );
}

export function ScheduleSection({ task, viewer, now, mine, canSet, onAct, onAddTime }: {
  task: BoardTask;
  viewer: string;
  now: number;
  /** The task is the viewer's: only its owner changes its schedule and this cockpit's settings for it. */
  mine: boolean;
  /** A check-back can be set on a task without one: the space has an agent to check back. */
  canSet: boolean;
  /** Carries the action out and says how it went (or why it was refused). True once done. */
  onAct: (task: BoardTask, action: ScheduleAction) => Promise<boolean>;
  /** Add a repeating time: the hand-over dialog's Schedule. */
  onAddTime: (task: BoardTask) => void;
}) {
  const client = useQueryClient();
  const { data } = useTaskRecord(task, true);
  const [busy, setBusy] = useState(false);
  /** The one step that waits for its second click: a time's rule, a channel, or the limits. */
  const [asking, setAsking] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const checkBack = useRef<HTMLButtonElement>(null);

  const schedule = task.schedule;
  const record = data?.record ?? null;
  const settings = recordShows(record, now);

  const act = async (action: ScheduleAction) => {
    setBusy(true);
    setPicking(false);
    try {
      await onAct(task, action);
      await client.invalidateQueries({ queryKey: [...RECORD_KEY, task.spaceId, task.id] });
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };
  const change = (c: RecordChange) => act({ kind: 'record', change: c });

  const crons = schedule?.crons ?? [];
  const zone = scheduleZone(schedule);
  const paused = Boolean(schedule?.paused);
  const wake = schedule?.at;
  const routine = repeats(task);
  // The end is the repeating times' end: a wake-up fires at its own time, also after it.
  const ended = crons.length > 0 && isDue(schedule?.ends_at, now);
  const kept = data?.runs ?? [];
  const waits = kept.some(waitsForSession);
  const channels = REPLY_CHANNELS.filter((c) => record?.triggers.some((t) => t.type === c));
  const grants = activeGrants(record, now);
  const runs = kept.slice(0, RUNS_SHOWN);
  const unrun = unrunText(data?.unrun);
  const newest = runs[0] ? runLine(runs[0], now, true) : { text: '', tone: 'muted' as const };

  // A wake-up can be set where an agent can check back; a schedule another member's cockpit holds is not spelled out
  // here, so nothing is set over it.
  const settable = mine && (Boolean(wake) || (canSet && !paused && !(task.hasSchedule && !schedule)));
  const times = snoozeTimes(now);
  const to = (at: string) => void act(wake ? { kind: 'reschedule_wake', at } : { kind: 'set_wake', at });
  const checkBackItems: MenuItem[] = [
    { label: snoozeLabel('tomorrow', times.tomorrow), onSelect: () => to(times.tomorrow) },
    { label: snoozeLabel('monday', times.monday), onSelect: () => to(times.monday) },
    { label: 'Pick a date…', onSelect: () => setPicking(true) },
    ...(wake ? [{ label: 'No more check-backs', onSelect: () => void act({ kind: 'remove_wake' }) }] : []),
  ];
  const checkBackMenu = settable && (
    <Menu label="Check back" align="start" buttonRef={checkBack} className={cn(LINK, 'inline-flex size-auto min-w-(--target-min)')}
      items={checkBackItems.map((i) => ({ ...i, disabled: busy }))}>Check back ▾</Menu>
  );

  // The routine's next run: with a wake-up the board's next run is the earlier of the two, so the host names the times' own.
  const routineAt = wake ? (task.nextTimeAt ?? (task.nextRunAt !== wake ? task.nextRunAt : null)) : task.nextRunAt;
  let runs1: ReactNode = null;
  if (paused) {
    runs1 = record?.pausedReason
      ? <span><span className={LEAD}>Paused</span> · <span className="text-warn-ink">by the cockpit: {record.pausedReason}</span></span>
      : <span><span className={LEAD}>Paused</span> · nothing runs</span>;
  } else if (routine) {
    if (waits) runs1 = <span><span className={LEAD}>Next run waits</span> until the current session is done</span>;
    else if (ended) runs1 = <span>Its end has passed ({when(schedule?.ends_at, now)}): {wake ? 'the repeating times no longer run.' : 'nothing runs any more.'}</span>;
    else if (routineAt) {
      runs1 = (
        <span className="tabular-nums">
          <span className={LEAD}>{isDue(routineAt, now) ? `Run due since ${when(routineAt, now)}` : `Next run ${when(routineAt, now)}`}</span>
          {crons.length > 0 && schedule?.ends_at && <span className="text-muted-foreground"> · ends {when(schedule.ends_at, now)}</span>}
        </span>
      );
    }
  }
  // A routine's Run now; a task with this cockpit's settings but no times keeps its Run now as before.
  const runNow = (routine && !paused && !waits) || (!task.hasSchedule && settings);

  return (
    <section aria-label="Schedule" className="flex flex-col gap-2 rounded-xl border border-border px-3 py-2.5 text-body">
      <div className="flex flex-wrap items-center gap-2">
        <span className={LABEL}>Schedule</span>
        {record?.pendingApproval && <Chip hue="you">{NEEDS_OK}</Chip>}
      </div>

      {runs1 && <div>{runs1}</div>}
      {wake && (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className={cn(LEAD, 'tabular-nums')}>{checkBackWho(schedule?.by, viewer, { own: 'Reminder for you' })} {when(wake, now)}</span>
            {checkBackMenu}
          </span>
          {schedule?.why && <span title={schedule.why} className="line-clamp-3 whitespace-pre-wrap text-ui text-muted-foreground">{schedule.why}</span>}
        </div>
      )}
      {!runs1 && !wake && (
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-muted-foreground">Nothing scheduled</span>
          {checkBackMenu}
        </span>
      )}
      {picking && <PickTime label="Check back: pick a date" start={wake ?? times.tomorrow} now={now} busy={busy} onPick={to} onCancel={() => { setPicking(false); checkBack.current?.focus(); }} />}

      {mine && (runNow || routine) && (
        <div className="flex flex-wrap items-center gap-2">
          {runNow && (
            <button type="button" className={BUTTON_SM} disabled={busy || (routine && (task.working || task.needsOk))} title="Starts a run now, whatever its times say." onClick={() => void act({ kind: 'run_now' })}>Run now</button>
          )}
          {routine && (paused
            ? <button type="button" className={BUTTON_SM} disabled={busy} onClick={() => void act({ kind: 'resume' })}>Resume runs</button>
            : <button type="button" className={BUTTON_SM} disabled={busy} onClick={() => void act({ kind: 'pause' })}>Pause runs</button>)}
        </div>
      )}

      {crons.length > 0 && (
        <ul aria-label="Repeating times" className="m-0 flex list-none flex-col p-0">
          {crons.map((cron, i) => {
            const text = timeText(cron);
            const yours = yourTimes(cron, schedule, task.nextRunAt ? Date.parse(task.nextRunAt) : now);
            const last = isLastTime(schedule, cron);
            return (
              <li key={cron} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span title={cron}>{text}{yours && <span className="text-muted-foreground"> · {yours} your time</span>}</span>
                  {mine && asking !== cron && (
                    <button type="button" className={LINK} disabled={busy} aria-label={`Remove the time: ${text}`}
                      onClick={() => (last ? setAsking(cron) : void act({ kind: 'remove_time', cron }))}>Remove</button>
                  )}
                  {mine && i === crons.length - 1 && (
                    <>
                      <span aria-hidden className="text-muted-foreground">·</span>
                      <button type="button" className={LINK} onClick={() => onAddTime(task)}>Add a time…</button>
                    </>
                  )}
                </div>
                {asking === cron && (
                  <ConfirmRow text="This is its only time: removing it ends the schedule. The task stays open." action="Remove and end schedule" busy={busy}
                    onConfirm={() => void act({ kind: 'remove_time', cron })} onCancel={() => setAsking(null)} />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {/* A task with only a wake-up gets its first repeating time here too (Dominik 2026-12-08). */}
      {mine && task.hasSchedule && schedule && crons.length === 0 && (
        <button type="button" className={cn(LINK, 'self-start')} onClick={() => onAddTime(task)}>Add a time…</button>
      )}
      {crons.length > 0 && zone && <span className="text-caption text-muted-foreground">Times in {zone}.</span>}

      {crons.length > 0 && record && (
        <div className="flex flex-wrap items-baseline gap-x-2 text-ui text-muted-foreground">
          <span>{record.sameSession ? 'Its runs continue the same session.' : 'Each run starts a new session.'}</span>
          {mine && (
            <button type="button" className={LINK} disabled={busy} onClick={() => void change({ kind: 'same-session', same: !record.sameSession })}>
              {record.sameSession ? 'Start a new one each time' : 'Continue the same one'}
            </button>
          )}
        </div>
      )}

      {runs.length > 0 && (
        <details className="group text-ui text-muted-foreground">
          <summary className={cn('inline-flex cursor-pointer list-none gap-1.5', FOCUS)}>
            <span aria-hidden className="inline-block transition-transform duration-(--duration-fast) group-open:rotate-90">›</span>
            {/* The newest run is read without opening the fold: a failed or missed one must not hide. */}
            <span>Last run <span className={cn('tabular-nums', TONE[newest.tone])}>{newest.text}</span></span>
          </summary>
          {runs.length > 1
            ? (
              <ul aria-label="Earlier runs" className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0 pl-3.5 tabular-nums">
                {runs.slice(1).map((run) => { const line = runLine(run, now); return <li key={run.id} className={TONE[line.tone]}>{line.text}</li>; })}
              </ul>
            )
            : <p className="m-0 mt-1 pl-3.5">No earlier run.</p>}
          {unrun && <p className="m-0 mt-1 pl-3.5 tabular-nums">{unrun}</p>}
        </details>
      )}

      {record && settings && (
        <div aria-label="On this cockpit" className="flex flex-col gap-1.5 border-t border-border pt-2 text-ui text-muted-foreground">
          <span className={LABEL}>On this cockpit</span>
          {channels.map((channel) => {
            const sends = record.reply[channel] === 'send';
            const key = `send:${channel}`;
            return (
              <div key={channel} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span>Replies on {channel}: <span className="text-foreground">{sends ? 'sent without asking' : 'drafts you approve'}</span></span>
                  {mine && (sends
                    ? <button type="button" className={LINK} disabled={busy} onClick={() => void change({ kind: 'reply', channel, mode: 'draft' })}>Back to drafts</button>
                    : asking !== key && <button type="button" className={LINK} disabled={busy} onClick={() => setAsking(key)}>Let it send…</button>)}
                </div>
                {asking === key && (
                  <ConfirmRow text={`Its ${channel} replies go out without you reading them first.`} action="Send without asking" busy={busy}
                    onConfirm={() => void change({ kind: 'reply', channel, mode: 'send' })} onCancel={() => setAsking(null)} />
                )}
              </div>
            );
          })}
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              {record.limited ? (
                <>
                  <span><span className="text-foreground">Limited</span>: no shell, no messages to sessions, only the brain</span>
                  {mine && asking !== 'free' && <button type="button" className={LINK} disabled={busy} onClick={() => setAsking('free')}>Remove limits…</button>}
                </>
              ) : (
                <>
                  <span>Its sessions run with all their tools</span>
                  {mine && <button type="button" className={LINK} disabled={busy} onClick={() => void change({ kind: 'limited', limited: true })}>Limit it</button>}
                </>
              )}
            </div>
            {asking === 'free' && (
              <ConfirmRow text="Its sessions get the shell and every tool back." action="Remove limits" busy={busy}
                onConfirm={() => void change({ kind: 'limited', limited: false })} onCancel={() => setAsking(null)} />
            )}
          </div>
          {record.limited && (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              {grants.map((grant) => (
                <span key={grant.tool} className="inline-flex flex-wrap items-baseline gap-x-1.5">
                  <span><span className="text-foreground">{TOOL_NAME[grant.tool]}</span> lent until {when(grant.until, now)}</span>
                  {mine && <button type="button" className={LINK} disabled={busy} aria-label={`Take ${TOOL_NAME[grant.tool]} back`} onClick={() => void change({ kind: 'revoke', tool: grant.tool })}>Take back</button>}
                </span>
              ))}
              {mine && GRANT_TOOLS.filter((tool) => !grants.some((g) => g.tool === tool)).map((tool) => (
                <button key={tool} type="button" className={LINK} disabled={busy} onClick={() => void change({ kind: 'grant', tool })}>Lend {TOOL_NAME[tool]} for 1 h</button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
