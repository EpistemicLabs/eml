// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { BoardTask, ScheduleAction, TaskRecord, TaskRecordView, TaskRun } from '@/lib/task-board';
import { setTimeZoneForTest } from '@/lib/time-zone';

import { ScheduleSection } from './ScheduleSection';

// The Schedule block (decision f06cea3c): when the task comes back first, Check back ▾, a routine's Run now and
// Pause runs / Resume runs, its times, and what this cockpit keeps for it. Only the owner gets the controls.

const NOW = Date.parse('2026-11-19T03:35:00Z'); // Thu 19 Nov 2026, 10:35 in Bangkok
const at = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2026, 10, day, hour - 7, minute)).toISOString();
const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 'daily', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'daily-brief', status: 'active', parentId: null, updatedAt: null,
  turn: 'agent_scheduled', group: 'routine', agent: 'atlas', mode: 'autonomous', coverage: { ok: true, how: 'at_time' }, urgency: 0, important: false, sessionIds: [], working: false,
  nextRunAt: at(20, 8), hasSchedule: true, owner: 'member', schedule: { crons: ['0 8 * * 1-5', '0 18,22 * * 1-5'], time_zone: 'Asia/Bangkok' }, ...patch,
});
const record = (patch: Partial<TaskRecord> = {}): TaskRecord => ({ id: 'daily', triggers: [], reply: {}, pausedReason: null, ...patch });
const run = (patch: Partial<TaskRun>): TaskRun => ({ id: 'r1', number: 1, trigger: 'schedule', dueAt: at(19, 8), status: 'finished', sessionId: 's1', startedAt: at(19, 8, 1), finishedAt: at(19, 8, 9), outcome: 'done', note: null, session: null, ...patch });

/** Renders the section; the record route answers `view` (none: this cockpit keeps nothing). */
function show(t: BoardTask, view: Partial<TaskRecordView> = {}, ok = true, viewer?: string) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify({ record: null, runs: [], held: false, running: false, ...view }), { status: 200 });
  }));
  const onAct = vi.fn(async (_task: BoardTask, _action: ScheduleAction) => ok);
  const onAddTime = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ScheduleSection task={t} viewer={viewer ?? 'member'} now={NOW} mine={(viewer ?? 'member') === (t.owner ?? 'member')} canSet onAct={onAct} onAddTime={onAddTime} /></QueryClientProvider>);
  return { onAct, onAddTime, asked };
}
const section = () => within(screen.getByRole('region', { name: 'Schedule' }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); setTimeZoneForTest(null); });

describe('the schedule section of a task', () => {
  it('lists the repeating times in words, each with Remove, and the next run', () => {
    setTimeZoneForTest('Asia/Bangkok');
    show(task());
    const times = within(section().getByRole('list', { name: 'Repeating times' })).getAllByRole('listitem');
    expect(times.map((li) => li.textContent)).toEqual(['On weekdays at 08:00Remove', 'On weekdays at 18:00 and 22:00Remove·Add a time…']);
    expect(section().getByRole('button', { name: 'Remove the time: On weekdays at 08:00' })).toBeTruthy();
    expect(section().getByText('Next run 20 Nov 08:00')).toBeTruthy();
    // its zone is the user's: not named
    expect(section().queryByText(/^Times in /)).toBeNull();
    expect(section().queryByLabelText('Wake-up')).toBeNull();
  });

  it('names the zone the times are read in when it is not the user\'s, and shows a rule the words do not fit as itself', () => {
    setTimeZoneForTest('Europe/Berlin');
    show(task({ schedule: { crons: ['*/20 8,18 * * *'], time_zone: 'Asia/Bangkok' } }));
    expect(section().getByText('*/20 8,18 * * *')).toBeTruthy();
    expect(section().getByText('Times in Asia/Bangkok.')).toBeTruthy();
  });

  it('shows the user\'s own time beside a time read in another zone', () => {
    setTimeZoneForTest('Asia/Bangkok');
    show(task({ schedule: { crons: ['0 18,22 * * 1-5', '0 0 * * *'], time_zone: 'Asia/Makassar' } }));
    expect(section().getByText('· 17:00 and 21:00 your time')).toBeTruthy();
    expect(section().getByText('· 23:00 the day before your time')).toBeTruthy();
  });

  it('says that a due run waits for the current session, and shows a left-out run and how many never ran', async () => {
    setTimeZoneForTest('Asia/Bangkok');
    const note = 'left out: a session of the task worked until shortly before the next run (Thu 19 Nov 10:00)';
    show(task(), { runs: [
      run({ id: 'w', status: 'waiting', startedAt: null, finishedAt: null, outcome: null, note: 'waits until the current session of the task is done' }),
      run({ id: 'x', number: 0, status: 'skipped', startedAt: null, finishedAt: at(19, 9, 31), outcome: null, note }),
    ], unrun: { skipped: 1, missed: 2 } });
    expect(await section().findByText('Next run waits')).toBeTruthy();
    expect(section().getByText(/until the current session is done/)).toBeTruthy();
    // a run that waits cannot be started again: only Pause runs
    expect(section().queryByRole('button', { name: 'Run now' })).toBeNull();
    expect(section().getByRole('button', { name: 'Pause runs' })).toBeTruthy();
    expect(section().getByText('08:00 · waits until the current session of the task is done')).toBeTruthy();
    expect(section().getByText(`09:31 · ${note}`)).toBeTruthy();
    expect(section().getByText('1 skipped, 2 missed of the runs kept')).toBeTruthy();
  });

  it('removes one of several times at once', async () => {
    const { onAct } = show(task());
    fireEvent.click(section().getByRole('button', { name: 'Remove the time: On weekdays at 08:00' }));
    await waitFor(() => expect(onAct).toHaveBeenCalledWith(expect.objectContaining({ id: 'daily' }), { kind: 'remove_time', cron: '0 8 * * 1-5' }));
  });

  it('says that removing the only time ends the schedule, and asks before it does', async () => {
    const { onAct } = show(task({ schedule: { crons: ['0 8 * * 1-5'] } }));
    fireEvent.click(section().getByRole('button', { name: 'Remove the time: On weekdays at 08:00' }));
    expect(onAct).not.toHaveBeenCalled();
    expect(section().getByText('This is its only time: removing it ends the schedule. The task stays open.')).toBeTruthy();
    fireEvent.click(section().getByRole('button', { name: 'Cancel' }));
    expect(section().queryByText(/removing it ends the schedule/)).toBeNull();
    expect(onAct).not.toHaveBeenCalled();
    fireEvent.click(section().getByRole('button', { name: 'Remove the time: On weekdays at 08:00' }));
    fireEvent.click(section().getByRole('button', { name: 'Remove and end schedule' }));
    await waitFor(() => expect(onAct).toHaveBeenCalledWith(expect.objectContaining({ id: 'daily' }), { kind: 'remove_time', cron: '0 8 * * 1-5' }));
  });

  it('removes the only repeating time at once when a wake-up keeps the schedule', async () => {
    const { onAct } = show(task({ schedule: { crons: ['0 8 * * 1-5'], at: at(23, 9) } }));
    fireEvent.click(section().getByRole('button', { name: 'Remove the time: On weekdays at 08:00' }));
    await waitFor(() => expect(onAct).toHaveBeenCalledTimes(1));
  });

  it('a routine: its next run first, Run now and Pause runs, Add a time; nothing ends it here', async () => {
    setTimeZoneForTest('Asia/Bangkok');
    const { onAct, onAddTime } = show(task());
    expect(section().getByText('Next run 20 Nov 08:00')).toBeTruthy();
    expect(section().queryByRole('button', { name: 'Check back' })).toBeNull();
    expect(section().queryByRole('button', { name: /End/ })).toBeNull();
    fireEvent.click(section().getByRole('button', { name: 'Add a time…' }));
    expect(onAddTime).toHaveBeenCalledWith(expect.objectContaining({ id: 'daily' }));
    fireEvent.click(section().getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(onAct).toHaveBeenLastCalledWith(expect.anything(), { kind: 'run_now' }));
    fireEvent.click(section().getByRole('button', { name: 'Pause runs' }));
    await waitFor(() => expect(onAct).toHaveBeenLastCalledWith(expect.anything(), { kind: 'pause' }));
  });

  it('Run now waits while a session works or the task needs the OK', () => {
    show(task({ working: true }));
    expect((section().getByRole('button', { name: 'Run now' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    show(task({ needsOk: true }));
    expect((section().getByRole('button', { name: 'Run now' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a paused routine says so and offers Resume runs; a pause the cockpit made says why', async () => {
    const { onAct } = show(task({ nextRunAt: null, schedule: { crons: ['0 8 * * 1-5'], paused: true } }));
    expect(section().getByText('Paused')).toBeTruthy();
    expect(section().getByText(/nothing runs/)).toBeTruthy();
    expect(section().queryByRole('button', { name: 'Run now' })).toBeNull();
    fireEvent.click(section().getByRole('button', { name: 'Resume runs' }));
    await waitFor(() => expect(onAct).toHaveBeenLastCalledWith(expect.anything(), { kind: 'resume' }));
    cleanup();
    show(task({ nextRunAt: null, schedule: { crons: ['0 8 * * 1-5'], paused: true } }), { record: record({ pausedReason: '3 runs in a row failed' }) });
    expect(await screen.findByText('by the cockpit: 3 runs in a row failed')).toBeTruthy();
    expect(section().getByRole('button', { name: 'Resume runs' })).toBeTruthy();
  });

  it('an agent\'s check-back: who and when, its why, and Check back ▾ to move or end it', async () => {
    setTimeZoneForTest('Asia/Bangkok');
    const { onAct } = show(task({ hasSchedule: true, nextRunAt: at(23, 9), schedule: { at: at(23, 9), by: 'motti', why: 'waits for Kevin' } }));
    expect(section().getByText('Motti checks back 23 Nov 09:00')).toBeTruthy();
    expect(section().getByText('waits for Kevin')).toBeTruthy();
    // a wake-up alone is no routine, but it can get a first repeating time
    for (const name of ['Run now', 'Pause runs']) expect(section().queryByRole('button', { name })).toBeNull();
    expect(section().getByRole('button', { name: 'Add a time…' })).toBeTruthy();
    fireEvent.click(section().getByRole('button', { name: 'Check back' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Tomorrow · 20 Nov 09:00', 'Monday · 23 Nov 09:00', 'Pick a date…', 'No more check-backs']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'No more check-backs' }));
    await waitFor(() => expect(onAct).toHaveBeenLastCalledWith(expect.anything(), { kind: 'remove_wake' }));
  });

  it('the owner\'s own wake-up is a reminder', () => {
    setTimeZoneForTest('Asia/Bangkok');
    show(task({ nextRunAt: at(23, 9), schedule: { at: at(23, 9), by: 'member' } }));
    expect(section().getByText('Reminder for you 23 Nov 09:00')).toBeTruthy();
  });

  it('nothing scheduled: says so, and Check back ▾ sets one', async () => {
    setTimeZoneForTest('Asia/Bangkok');
    const { onAct } = show(task({ hasSchedule: false, schedule: undefined, nextRunAt: null, turn: 'needs_you', group: 'own' }));
    expect(section().getByText('Nothing scheduled')).toBeTruthy();
    for (const name of ['Run now', 'Pause runs']) expect(section().queryByRole('button', { name })).toBeNull();
    fireEvent.click(section().getByRole('button', { name: 'Check back' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Tomorrow · 20 Nov 09:00', 'Monday · 23 Nov 09:00', 'Pick a date…']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Monday · 23 Nov 09:00' }));
    await waitFor(() => expect(onAct).toHaveBeenLastCalledWith(expect.anything(), { kind: 'set_wake', at: at(23, 9) }));
    cleanup();
    // Pick a date… opens the date and time fields
    show(task({ hasSchedule: false, schedule: undefined, nextRunAt: null }));
    fireEvent.click(section().getByRole('button', { name: 'Check back' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pick a date…' }));
    expect(screen.getByRole('group', { name: 'Check back: pick a date' })).toBeTruthy();
  });

  it('a routine with a wake-up shows both lines, the routine\'s own next run from the host', () => {
    setTimeZoneForTest('Asia/Bangkok');
    // the wake-up comes first: the board's next run is the wake-up, nextTimeAt the routine's
    show(task({ nextRunAt: at(19, 14), nextTimeAt: at(20, 8), schedule: { crons: ['0 8 * * 1-5'], at: at(19, 14), by: 'motti' } }));
    expect(section().getByText('Next run 20 Nov 08:00')).toBeTruthy();
    expect(section().getByText('Motti checks back 14:00')).toBeTruthy();
    expect(section().getByRole('button', { name: 'Check back' })).toBeTruthy();
    expect(section().getByRole('button', { name: 'Run now' })).toBeTruthy();
    cleanup();
    // the routine comes first: the board's next run is its own
    show(task({ nextRunAt: at(20, 8), schedule: { crons: ['0 8 * * 1-5'], at: at(23, 9), by: 'motti' } }));
    expect(section().getByText('Next run 20 Nov 08:00')).toBeTruthy();
    expect(section().getByText('Motti checks back 23 Nov 09:00')).toBeTruthy();
  });

  it('someone else\'s task shows the block without any button or link', async () => {
    setTimeZoneForTest('Asia/Bangkok');
    show(task({ schedule: { crons: ['0 8 * * 1-5'], at: at(23, 9), by: 'atlas' } }), { record: record({ triggers: [{ type: 'mail' }] }) }, true, 'other');
    await screen.findByLabelText('On this cockpit');
    expect(section().getByText('Next run 20 Nov 08:00')).toBeTruthy();
    expect(section().getByText('Atlas checks back 23 Nov 09:00')).toBeTruthy();
    expect(section().queryAllByRole('button')).toHaveLength(0);
  });

  it('says when the schedule ends, and that nothing runs once its end has passed', () => {
    setTimeZoneForTest('Asia/Bangkok');
    show(task({ schedule: { crons: ['0 8 * * 1-5'], ends_at: at(30, 9) } }));
    expect(section().getByText('Next run 20 Nov 08:00')).toBeTruthy();
    expect(section().getByText('· ends 30 Nov 09:00')).toBeTruthy();
    cleanup();
    show(task({ nextRunAt: null, schedule: { crons: ['0 8 * * 1-5'], ends_at: at(18, 9) } }));
    expect(section().getByText('Its end has passed (18 Nov 09:00): nothing runs any more.')).toBeTruthy();
  });

  it('past its end the repeating times have ended, and a wake-up that is still set runs at its time', () => {
    setTimeZoneForTest('Asia/Bangkok');
    show(task({ nextRunAt: at(23, 9), schedule: { crons: ['0 8 * * 1-5'], at: at(23, 9), why: 'Check the answer', by: 'atlas', ends_at: at(18, 9) } }));
    expect(section().queryByText(/nothing runs any more/)).toBeNull();
    expect(section().getByText('Its end has passed (18 Nov 09:00): the repeating times no longer run.')).toBeTruthy();
    expect(section().getByText('Atlas checks back 23 Nov 09:00')).toBeTruthy();
    cleanup();
    // an end on a schedule without a repeating time ends nothing
    show(task({ nextRunAt: at(23, 9), schedule: { at: at(23, 9), by: 'atlas', ends_at: at(18, 9) } }));
    expect(section().getByText('Atlas checks back 23 Nov 09:00')).toBeTruthy();
    expect(section().queryByText(/end has passed/)).toBeNull();
  });

  it('a run whose time has come says it is due', () => {
    setTimeZoneForTest('Asia/Bangkok');
    show(task({ nextRunAt: at(19, 8) }));
    expect(section().getByText('Run due since 08:00')).toBeTruthy();
  });

  it('asks this cockpit for the task\'s record in its space; the newest run reads without opening the fold, four more inside', async () => {
    setTimeZoneForTest('Asia/Bangkok');
    const runs = [
      run({ id: 'r7', status: 'skipped', number: 0, startedAt: null, finishedAt: null, sessionId: null, outcome: null, dueAt: at(19, 10), note: 'a session of the task was working' }),
      run({ id: 'r6', outcome: 'failed' }), run({ id: 'r5' }), run({ id: 'r4' }), run({ id: 'r3' }), run({ id: 'r2' }),
    ];
    const { asked } = show(task(), { record: record(), runs });
    const list = await screen.findByRole('list', { name: 'Earlier runs', hidden: true });
    expect(asked[0]).toBe('/api/v1/tasks/daily/record?spaceId=main');
    expect(section().getByText('10:00 · skipped · a session of the task was working')).toBeTruthy();
    const lines = within(list).getAllByRole('listitem', { hidden: true }).map((li) => li.textContent);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('08:01 · failed');
    expect(within(list).getAllByRole('listitem', { hidden: true })[0].className).toContain('text-stopped-ink');
    // a record that only counts runs shows no settings
    expect(section().queryByLabelText('On this cockpit')).toBeNull();
  });

  describe('what this cockpit keeps for it', () => {
    it('says addresses wait for the user\'s OK, and leaves the OK to the activity box', async () => {
      show(task(), { record: record({ triggers: [{ type: 'mail' }], pendingApproval: true }) });
      expect(await screen.findByText('waiting for your OK')).toBeTruthy();
      expect(screen.queryByRole('group', { name: 'Waiting for your OK' })).toBeNull();
      expect(section().queryByRole('button', { name: 'Approve' })).toBeNull();
    });

    it('a channel drafts its replies until the user lets it send, asked twice; back to drafts at once', async () => {
      const { onAct } = show(task(), { record: record({ triggers: [{ type: 'mail' }] }) });
      const settings = within(await screen.findByLabelText('On this cockpit'));
      expect(settings.getByText('drafts you approve')).toBeTruthy();
      fireEvent.click(settings.getByRole('button', { name: 'Let it send…' }));
      expect(onAct).not.toHaveBeenCalled();
      expect(settings.getByText('Its mail replies go out without you reading them first.')).toBeTruthy();
      fireEvent.click(settings.getByRole('button', { name: 'Send without asking' }));
      await waitFor(() => expect(onAct).toHaveBeenCalledWith(expect.anything(), { kind: 'record', change: { kind: 'reply', channel: 'mail', mode: 'send' } }));
      cleanup();
      const again = show(task(), { record: record({ triggers: [{ type: 'mail' }], reply: { mail: 'send' } }) });
      const sends = within(await screen.findByLabelText('On this cockpit'));
      expect(sends.getByText('sent without asking')).toBeTruthy();
      fireEvent.click(sends.getByRole('button', { name: 'Back to drafts' }));
      await waitFor(() => expect(again.onAct).toHaveBeenCalledWith(expect.anything(), { kind: 'record', change: { kind: 'reply', channel: 'mail', mode: 'draft' } }));
      // not limited, but the record shows: it can be limited from here
      expect(sends.getByRole('button', { name: 'Limit it' })).toBeTruthy();
    });

    it('says which session a run goes to, and switches it', async () => {
      const { onAct } = show(task(), { record: record({}) });
      fireEvent.click(await screen.findByRole('button', { name: 'Continue the same one' }));
      await waitFor(() => expect(onAct).toHaveBeenLastCalledWith(expect.anything(), { kind: 'record', change: { kind: 'same-session', same: true } }));
    });

    it('a limited task lends Chrome or Messages for an hour, takes them back, and asks before its limits go', async () => {
      setTimeZoneForTest('Asia/Bangkok');
      const { onAct } = show(task(), { record: record({ limited: true, grants: [{ tool: 'chrome', until: at(19, 11, 30), reason: null }, { tool: 'SendMessage', until: at(19, 9), reason: null }] }) });
      const settings = within(await screen.findByLabelText('On this cockpit'));
      expect(settings.getByText(/no shell, no messages to sessions, only the brain/)).toBeTruthy();
      expect(settings.getByText(/lent until 11:30/)).toBeTruthy();
      fireEvent.click(settings.getByRole('button', { name: 'Take Chrome back' }));
      await waitFor(() => expect(onAct).toHaveBeenLastCalledWith(expect.anything(), { kind: 'record', change: { kind: 'revoke', tool: 'chrome' } }));
      // the Messages grant is over: it can be lent again
      await waitFor(() => expect((settings.getByRole('button', { name: 'Lend Messages for 1 h' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(settings.getByRole('button', { name: 'Lend Messages for 1 h' }));
      await waitFor(() => expect(onAct).toHaveBeenLastCalledWith(expect.anything(), { kind: 'record', change: { kind: 'grant', tool: 'SendMessage' } }));
      await waitFor(() => expect((settings.getByRole('button', { name: 'Remove limits…' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(settings.getByRole('button', { name: 'Remove limits…' }));
      expect(onAct).toHaveBeenCalledTimes(2);
      fireEvent.click(settings.getByRole('button', { name: 'Remove limits' }));
      await waitFor(() => expect(onAct).toHaveBeenLastCalledWith(expect.anything(), { kind: 'record', change: { kind: 'limited', limited: false } }));
    });

    it('a task with cockpit settings but no times keeps Run now, without Pause runs or Add a time', async () => {
      show(task({ hasSchedule: false, schedule: undefined, nextRunAt: null, turn: 'needs_you', group: 'own' }), { record: record({ triggers: [{ type: 'mail' }] }) });
      await screen.findByLabelText('On this cockpit');
      expect(section().getByRole('button', { name: 'Run now' })).toBeTruthy();
      expect(section().getByText('Nothing scheduled')).toBeTruthy();
      expect(section().getByRole('button', { name: 'Check back' })).toBeTruthy();
      expect(section().queryByRole('button', { name: 'Pause runs' })).toBeNull();
      expect(section().queryByRole('button', { name: 'Add a time…' })).toBeNull();
    });
  });
});
