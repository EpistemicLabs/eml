import { afterEach, describe, expect, it, vi } from 'vitest';

import { activeGrants, changeRecord, cronWords, fetchTaskRecord, isDue, isLastTime, nextRunText, pauseSchedule, recordShows, removeTime, resumeSchedule, runLine, runNow, scheduleDone, scheduleZone, timeText, type TaskRecord, type TaskRun, modeWords, setMode, withYou, taskMode, cardLine, closeTask, earlierRunLine, endSchedule, isScheduled, panelBar, reviewOutcome, messageHint, ownAgent, ownItem, repeatsText, sessionState, waitingLine, continueMode, REOPEN_DAYS, dueLabel, fetchClosedTasks, hueOf, inFilter, readable, resolveFilter, snoozeLabel, snoozeTimes, startTaskSession, taskSessionsKey, when, whenDay, type BoardTask, askDueLabel, checkBackText, checkBackWho, checkWhy, markDone, removeWake, repeats, rescheduleWake, agoShort, boardColumnOf, boardColumns, boardTime, parkedUntil, putOffUntil, cardStatus, cardWaiting, doneOf, doneTasks, isBacklog, inPeople, isMine, lastActive, peopleOf, routineRows, stateName, stuckHelp, stuckNote, workerOf, type TaskFilter } from './task-board';
import { DAY_MS } from './time';
import { setTimeZoneForTest } from './time-zone';

const NOW = new Date(2026, 10, 19, 10, 35).getTime(); // Thu 19 Nov 2026, 10:35 local
const local = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).toISOString();
const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'acme-cancellation-rescue', status: 'active', parentId: null, updatedAt: local(19, 9),
  turn: 'needs_you', group: 'own', coverage: { ok: false, group: 'mine' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, owner: 'lara', ...patch,
});

describe('times', () => {
  it('says a moment the way a person does', () => {
    expect(when(local(19, 10, 27), NOW)).toBe('10:27');
    expect(when(local(20, 9), NOW)).toBe('20 Nov 09:00');
    expect(when(local(18, 22, 9), NOW)).toBe('18 Nov 22:09');
    expect(when(local(23, 9), NOW)).toBe('23 Nov 09:00');
    expect(when(local(30, 9), NOW)).toBe('30 Nov 09:00');
    expect(when(null, NOW)).toBe('');
  });

  it('says only the day of a moment for an Inbox row: today its time, else its date without a time', () => {
    expect(whenDay(local(19, 10, 27), NOW)).toBe('10:27');
    expect(whenDay(local(18, 22, 9), NOW)).toBe('18 Nov');
    expect(whenDay(local(3, 9), NOW)).toBe('3 Nov');
    expect(whenDay(new Date(2025, 11, 3, 9).toISOString(), NOW)).toBe('3 Dec 2025');
    expect(whenDay(null, NOW)).toBe('');
    expect(whenDay('not a date', NOW)).toBe('');
  });

  it('says a due date', () => {
    // Always "due" and the date, never today / tomorrow / in N days; red (overdue) once the day is over.
    expect(dueLabel('2026-11-19', NOW)).toEqual({ text: 'due 19 Nov', overdue: false });
    expect(dueLabel('2026-11-20', NOW)).toEqual({ text: 'due 20 Nov', overdue: false });
    expect(dueLabel('2026-11-18', NOW)).toEqual({ text: 'due 18 Nov', overdue: true });
    expect(dueLabel('2027-02-15', NOW)).toEqual({ text: 'due 15 Feb 2027', overdue: false });
  });

  it('snoozes to tomorrow 09:00 and next Monday 09:00', () => {
    expect(snoozeTimes(NOW)).toEqual({ tomorrow: local(20, 9), monday: local(23, 9) });
    // The menu choices put the day word before the date (Lasse 2026-12-05).
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(snoozeLabel('tomorrow', local(20, 9), zone, NOW)).toBe('Tomorrow · 20 Nov 09:00');
    expect(snoozeLabel('monday', local(23, 9), zone, NOW)).toBe('Monday · 23 Nov 09:00');
  });

  describe('in the user\'s time zone, not the browser\'s (the tests run in UTC)', () => {
    afterEach(() => setTimeZoneForTest(null));
    // Thu 19 Nov 2026 22:00 UTC is already Fri 20 Nov 05:00 in Bangkok (UTC+7).
    const LATE = Date.parse('2026-11-19T22:00:00Z');

    it('says a moment on the user\'s clock and calendar', () => {
      setTimeZoneForTest('Asia/Bangkok');
      expect(when('2026-11-19T22:30:00Z', LATE)).toBe('05:30');
      expect(when('2026-11-20T13:15:00Z', LATE)).toBe('20:15');
      expect(when('2026-11-20T20:15:00Z', LATE)).toBe('21 Nov 03:15');
      expect(when('2026-11-19T16:00:00Z', LATE)).toBe('19 Nov 23:00');
      // An explicit zone wins over the setting.
      expect(when('2026-11-20T13:15:00Z', LATE, 'UTC')).toBe('20 Nov 13:15');
    });

    it('counts a due date from the user\'s today', () => {
      setTimeZoneForTest('Asia/Bangkok');
      expect(dueLabel('2026-11-20', LATE).overdue).toBe(false);
      expect(dueLabel('2026-11-19', LATE).overdue).toBe(true);
      expect(dueLabel('2026-11-19', LATE, 'UTC').overdue).toBe(false);
    });

    it('parks until 09:00 on the user\'s clock: tomorrow and next Monday there', () => {
      setTimeZoneForTest('Asia/Makassar');
      // Fri 20 Nov in Makassar (UTC+8): tomorrow is Sat 21, next Monday 23 Nov, each 09:00 = 01:00 UTC.
      expect(snoozeTimes(LATE)).toEqual({ tomorrow: '2026-11-21T01:00:00.000Z', monday: '2026-11-23T01:00:00.000Z' });
    });
  });
});

describe('what a card says', () => {
  it('says what someone outside has to do instead of naming the owner who keeps an eye on it', () => {
    const outside = { who: 'lara', kind: 'outside', why: 'Waiting for the supplier: API access, key, filters' };
    const scheduled = task({ turn: 'agent_scheduled', group: 'routine', agent: 'atlas', mode: 'autonomous', nextRunAt: local(23, 9), waitingOn: outside, coverage: { ok: true, how: 'checks_back', at: local(23, 9) } });
    expect(cardLine(scheduled, NOW)).toBe('Waiting for the supplier: API access, key, filters; Atlas checks again 23 Nov 09:00.');
    const waiting = task({ turn: 'waiting_on_others', group: undefined, waitingOn: { who: 'lara', kind: 'outside', why: 'The accountant has not filed the VAT return yet.' }, coverage: { ok: false, group: 'nofollow' } });
    expect(cardLine(waiting, NOW)).toBe('The accountant has not filed the VAT return yet.');
    const customer = task({ turn: 'waiting_on_others', group: undefined, waitingOn: { who: 'kim', kind: 'outside', why: 'reply to the offer' }, coverage: { ok: false, group: 'nofollow' } });
    expect(cardLine(customer, NOW)).toBe('Waiting on kim.');
  });

  it('names the event that put it in its column', () => {
    const asked = task({ group: 'asked', waitingOn: { who: 'lara', kind: 'question', why: 'Count the 07.11. booking?', since: local(19, 10, 27) }, agent: 'atlas', mode: 'autonomous' });
    expect(cardLine(asked, NOW)).toBe('Count the 07.11. booking?');
    const scheduled = task({ turn: 'agent_scheduled', group: 'at_time', agent: 'atlas', mode: 'autonomous', nextRunAt: local(23, 9) });
    expect(cardLine(scheduled, NOW)).toBe('Atlas starts 23 Nov 09:00.');
    expect(cardLine(task({ turn: 'review', group: undefined, waitingOn: { who: 'lara', why: 'Review: draft written' } }), NOW)).toBe('draft written');
    expect(cardLine(task({ pending: { opId: 'o', kind: 'mode', undoUntil: '' }, agent: 'atlas', mode: 'autonomous' }), NOW)).toMatch(/^Autonomous: Atlas works on it on its own/);
    expect(cardLine(task({ pending: { opId: 'o', kind: 'mode', undoUntil: '' }, agent: 'atlas', mode: 'with_you' }), NOW)).toMatch(/^With you: Atlas works on it with you/);
  });

  it('says why the runner does not start an autonomous task, naming the step it waits for and where that step stands', () => {
    const blocked = (runner: BoardTask['runner'], patch: Partial<BoardTask> = {}) => task({ turn: 'agent_scheduled', group: 'blocked', agent: 'atlas', mode: 'autonomous', runner, ...patch });
    const dep = (step: NonNullable<Extract<NonNullable<BoardTask['runner']>, { kind: 'depends' }>['step']>, more = 0) =>
      ({ kind: 'depends' as const, stepId: 'pr', title: 'open-the-pr', status: 'active', more, step });
    expect(cardLine(blocked(dep({ turn: 'review', waitingOn: { who: 'lara', kind: 'review', why: 'Review: PR #252 is open against alpha' } })), NOW)).toBe('Waits for your review of PR #252.');
    expect(cardLine(blocked(dep({ turn: 'review', waitingOn: { who: 'lara', kind: 'review', why: 'Review: copy done' } })), NOW)).toBe('Waits for your review of “Open the pr”.');
    expect(cardLine(blocked(dep({ turn: 'needs_you', group: 'asked', waitingOn: { who: 'lara', kind: 'go' } })), NOW)).toBe('Waits for your go on “Open the pr”.');
    expect(cardLine(blocked(dep({ turn: 'agent_working', agent: 'motti', mode: 'autonomous' }, 2)), NOW)).toBe('Waits for “Open the pr”, which Motti is working on (and 2 more sub-tasks).');
    expect(cardLine(blocked(dep({ turn: 'waiting_on_others', waitingOn: { who: 'kim@acme' } })), NOW)).toBe('Waits for “Open the pr”, which waits on kim@acme.');
    expect(cardLine(blocked({ kind: 'cap', running: 5, max: 5, standalone: true }), NOW)).toBe('Waits for a free slot: 5 of 5 autonomous tasks run.');
    expect(cardLine(blocked({ kind: 'cap', running: 5, max: 5, standalone: false }), NOW)).toBe('Waits for a free slot: 5 of 5 sub-tasks of its parent run.');
    expect(cardLine(blocked({ kind: 'busy' }), NOW)).toBe('A session is open on it, so the runner leaves it to that session.');
    expect(cardLine(blocked({ kind: 'held' }), NOW)).toMatch(/^Just switched to autonomous, or you work on it with Atlas/);
    expect(cardLine(task({ turn: 'needs_you', group: 'nobody', reason: 'step_dropped', agent: 'atlas', mode: 'autonomous', runner: { kind: 'depends', stepId: 'x', title: 'old-step', status: 'invalidated', more: 0 } }), NOW)).toBe('Waits for “Old step”, which was dropped. Remove the dependency or drop this sub-task.');
    expect(cardLine(task({ turn: 'needs_you', group: 'nobody', reason: 'no_project', agent: 'atlas', mode: 'autonomous', runner: { kind: 'no_project', scope: 'global' } }), NOW)).toMatch(/^Autonomous outside a project/);
    expect(cardLine(task({ turn: 'agent_scheduled', group: 'runner', agent: 'motti', mode: 'autonomous', runner: { kind: 'other_member', owner: 'dominik' } }), NOW)).toBe("Motti is next in line on Dominik's cockpit.");
    expect(cardLine(task({ turn: 'agent_scheduled', group: 'runner', agent: 'atlas', mode: 'autonomous' }), NOW)).toBe('Atlas is next in line for the runner.');
    const line = { position: 2, reason: 'cap' as const, running: 5, cap: 5 };
    const says = (over: object) => { const t = task({ agent: 'atlas', mode: 'autonomous', line, ...over } as never); return [cardLine(t, NOW)]; };
    const place = 'Waits for a free place, 2nd in line: 5 of 5 sessions are running.';
    const short = 'waits for a free place, 2nd in line';
    // A place is what it waits for: that comes first, also before a status line and a guess that nobody is on it.
    for (const over of [
      { turn: 'agent_scheduled', group: 'runner' }, { turn: 'agent_scheduled', group: 'at_time' }, { turn: 'agent_scheduled', group: 'routine' }, { turn: 'agent_scheduled', group: 'mission' },
      { turn: 'agent_scheduled', group: 'blocked', runner: { kind: 'busy' } }, { turn: 'agent_scheduled', group: 'blocked', runner: { kind: 'held' } },
      { turn: 'needs_you', group: 'nobody', reason: 'stopped' }, { turn: 'needs_you', group: 'own', place: 'not_running' },
    ]) {
      expect(says(over)).toEqual([place]);
    }
    // Something else comes first: it keeps its words, and the place is added.
    for (const [over, words] of [
      [{ turn: 'agent_scheduled', group: 'blocked', runner: { kind: 'depends', stepId: 'x', title: 'old-step', status: 'active', more: 0 }, coverage: { ok: true, how: 'runner' } }, 'old'],
      [{ turn: 'agent_scheduled', group: 'blocked', runner: { kind: 'cap', running: 5, max: 5, standalone: true }, coverage: { ok: true, how: 'runner' } }, 'free slot'],
      [{ turn: 'agent_scheduled', group: 'runner', runner: { kind: 'other_member', owner: 'dominik' }, coverage: { ok: true, how: 'runner' } }, 'cockpit'],
      [{ turn: 'agent_scheduled', group: 'steps', coverage: { ok: true, how: 'steps' } }, 'on its sub-tasks'],
      [{ turn: 'waiting_on_others', waitingOn: { who: 'outside:Kim', kind: 'outside', why: 'the invoice' }, coverage: { ok: false, group: 'nofollow' } }, 'Kim'],
      [{ turn: 'agent_scheduled', group: 'at_time', waitingOn: { who: 'outside:Kim', kind: 'outside', why: 'the invoice' }, nextRunAt: '2030-01-01T09:00:00.000Z', coverage: { ok: true, how: 'checks_back', at: '2030-01-01T09:00:00.000Z' } }, 'Kim'],
    ] as Array<[object, string]>) {
      for (const text of says(over)) {
        expect(text.toLowerCase()).toContain(words.toLowerCase());
        expect(text).toMatch(new RegExp(`${short}\\.?$`));
      }
    }
    // What needs the person, is in review, worked on, parked or closed says only that.
    for (const over of [
      { turn: 'agent_working' }, { turn: 'review' }, { turn: 'done', status: 'resolved' }, { turn: 'parked', coverage: { ok: true, how: 'parked' } },
      { turn: 'needs_you', group: 'asked', waitingOn: { who: 'lara', kind: 'question', why: 'Which one?' } }, { turn: 'needs_you', group: 'nobody', reason: 'no_owner' },
    ]) for (const text of says(over)) expect(text).not.toContain('free place');
    // The reason wins over a status line, as a question or a stop does.
  });

  it('colours only Needs you and what is stuck', () => {
    expect(hueOf(task())).toBe('you');
    expect(hueOf(task({ group: 'nobody' }))).toBe('stopped');
    expect(hueOf(task({ turn: 'agent_working', group: undefined }))).toBe('agent');
    expect(hueOf(task({ turn: 'agent_working', group: 'stale' }))).toBe('stopped');
  });

  it('says when a parked task comes back, or that it has no date', () => {
  });

  it('reads anchors as titles', () => {
    expect(readable('acme-cancellation-rescue')).toBe('Acme cancellation rescue');
    expect(readable('Already a title')).toBe('Already a title');
    expect(readable('session-2026-11-18-fa1d29c3')).toBe('Session 18 Nov · fa1d29c3');
    expect(readable('single')).toBe('single');
  });
});

describe('the Tasks page', () => {
  const filter = (patch: Partial<TaskFilter> = {}): TaskFilter => ({ spaceId: null, people: null, layout: 'board', ...patch });

  it('puts each task in one column: Waiting before a command that runs, what asks nobody in Open, a routine on no board', () => {
    const col = (patch: Partial<BoardTask>) => boardColumnOf(task(patch), NOW);
    expect(col({ group: 'asked', waitingOn: { who: 'lara', kind: 'question' } })).toBe('waiting');
    expect(col({ turn: 'review', group: undefined })).toBe('waiting');
    expect(col({ group: 'failed', reason: 'stopped' })).toBe('waiting');
    expect(col({ turn: 'waiting_on_others', group: undefined, waitingOn: { who: 'kim' } })).toBe('waiting');
    // Waiting means waiting (decision task-waiting-column-means-waiting): another member's task, its own steps, a step
    // it depends on, a check-back a session set, and a wait with a check-back.
    expect(col({ turn: 'waiting_on_others', group: undefined })).toBe('waiting');
    expect(col({ turn: 'waiting_on_others', group: 'steps' })).toBe('waiting');
    expect(col({ turn: 'waiting_on_others', group: 'depends' })).toBe('waiting');
    expect(col({ turn: 'waiting_on_others', group: 'mission', nextRunAt: new Date(NOW + DAY_MS).toISOString() })).toBe('waiting');
    expect(col({ turn: 'waiting_on_others', group: undefined, waitingOn: { who: 'kim', kind: 'outside' }, nextRunAt: new Date(NOW + DAY_MS).toISOString() })).toBe('waiting');
    expect(col({ turn: 'agent_scheduled', group: 'at_time', nextRunAt: new Date(NOW + DAY_MS).toISOString() })).toBe('scheduled');
    expect(col({ turn: 'agent_scheduled', group: 'blocked', runner: { kind: 'cap', running: 5, max: 5, standalone: true } })).toBe('scheduled');
    expect(col({ group: 'asked', waitingOn: { who: 'lara', kind: 'question' }, commands: [{ id: 'c', command: 'npm test', since: local(19, 10) }] as never })).toBe('waiting');
    expect(col({ turn: 'agent_working', group: undefined })).toBe('running');
    expect(col({ turn: 'needs_you', group: 'own', place: 'nobody', commands: [{ id: 'c', command: 'npm test', since: local(19, 10) }] as never })).toBe('running');
    expect(col({ turn: 'agent_scheduled', group: 'runner' })).toBe('scheduled');
    expect(col({ place: 'not_started' })).toBe('open');
    expect(col({ place: 'nobody', group: 'nobody' })).toBe('open');
    expect(col({ group: 'own' })).toBe('open');
    expect(col({ turn: 'parked', group: undefined })).toBe('parked');
    expect(col({ turn: 'done', status: 'resolved' })).toBe('done');
    expect(col({ turn: 'done', status: 'invalidated' })).toBeNull();
    expect(col({ turn: 'agent_scheduled', group: 'routine', hasSchedule: true, schedule: { crons: ['0 8 * * *'] } })).toBeNull();
  });

  it('puts a stalled step the viewer put off under Parked with when it comes back, unless an agent works on it', () => {
    const at = new Date(NOW + DAY_MS).toISOString();
    const stalled = (taskId: string, until: string) => ({ key: `stall:${taskId}@x`, kind: 'stalled' as const, space: 'main', title: taskId, text: '', since: '', taskId, until });
    const snoozed = [stalled('a', 'open'), stalled('b', at), stalled('c', 'open')];
    const tasks = [task({ id: 'a', place: 'not_started' }), task({ id: 'b', group: 'own' }), task({ id: 'c', turn: 'agent_working', group: undefined }), task({ id: 'd', place: 'not_started' })];
    expect(putOffUntil(tasks[0], snoozed)).toBe('open');
    expect(putOffUntil(tasks[3], snoozed)).toBeNull();
    const cols = boardColumns({ viewer: 'lara', spaces: [{ id: 'main', name: 'Main', agents: [] }], tasks, closed: [], snoozed }, filter(), 'mine', NOW);
    const ids = (key: string) => cols.find((c) => c.key === key)!.tasks.map((t) => t.id);
    expect(ids('parked')).toEqual(expect.arrayContaining(['a', 'b']));
    expect(ids('running')).toEqual(['c']);
    expect(ids('open')).toEqual(['d']);
    expect(boardTime(tasks[0], 'parked', NOW, 'open')).toMatchObject({ label: 'no date' });
    expect(boardTime(tasks[1], 'parked', NOW, at)).toMatchObject({ label: `back ${when(at, NOW)}`, future: true });
  });

  it('says when every Parked card comes back: the viewer\'s own put-off item first, else the host\'s parked coverage, else nothing', () => {
    const at = new Date(NOW + 2 * DAY_MS).toISOString();
    const parked = (patch: Partial<BoardTask>) => task({ id: 'p', turn: 'parked', group: undefined, ...patch });
    expect(parkedUntil(parked({ coverage: { ok: true, how: 'parked', at } }), [])).toBe(at);
    expect(parkedUntil(parked({ coverage: { ok: true, how: 'parked' } }), [])).toBe('open');
    const own = { key: 'task:p@x', kind: 'question' as const, space: 'main', title: 'p', text: '', since: '', taskId: 'p', until: 'open' };
    expect(parkedUntil(parked({ coverage: { ok: true, how: 'parked', at } }), [own])).toBe('open');
    // An older host leaves out the parked coverage: the card keeps its last activity.
    expect(parkedUntil(parked({ coverage: { ok: false, group: 'idle' } }), [])).toBeNull();
    expect(parkedUntil(task({ id: 'p', coverage: { ok: true, how: 'at_time', at } }), [])).toBeNull();
    expect(boardTime(parked({}), 'parked', NOW, at)).toMatchObject({ label: `back ${when(at, NOW)}`, future: true });
    expect(boardTime(parked({}), 'parked', NOW, 'open')).toMatchObject({ label: 'no date' });
  });

  it('puts a task with a start time still to come in Scheduled, with that time; Waiting still wins', () => {
    const at = new Date(NOW + DAY_MS).toISOString();
    // The shape of task 3a19cd3f on dev a: the viewer's own, nobody on it, a wake-up by its agent.
    const woken = task({ turn: 'needs_you', place: 'nobody', group: 'own', agent: undefined, mode: 'with_you', coverage: { ok: true, how: 'at_time', at }, nextRunAt: at, schedule: { at, by: 'motti' } as never });
    expect(boardColumnOf(woken, NOW)).toBe('scheduled');
    expect(boardTime(woken, 'scheduled', NOW)).toMatchObject({ future: true, label: when(at, NOW) });
    expect(boardColumnOf(task({ turn: 'needs_you', place: 'nobody', group: 'own', coverage: { ok: true, how: 'checks_back', at } }), NOW)).toBe('scheduled');
    expect(boardColumnOf(task({ turn: 'needs_you', place: 'nobody', group: 'own', schedule: { at } as never }), NOW)).toBe('scheduled');
    expect(boardColumnOf(task({ turn: 'needs_you', place: 'nobody', group: 'own', schedule: { at: new Date(NOW - DAY_MS).toISOString() } as never }), NOW)).toBe('open');
    expect(boardColumnOf(task({ group: 'asked', waitingOn: { who: 'lara', kind: 'question' }, coverage: { ok: true, how: 'at_time', at }, nextRunAt: at }), NOW)).toBe('waiting');
    expect(boardColumnOf(task({ turn: 'agent_scheduled', group: 'routine', hasSchedule: true, nextRunAt: at, schedule: { crons: ['0 8 * * *'] } }), NOW)).toBeNull();
    // The runner's, covered by its steps: Scheduled with no time.
    const steps = task({ turn: 'agent_scheduled', group: undefined, coverage: { ok: true, how: 'steps' } });
    expect(boardColumnOf(steps, NOW)).toBe('scheduled');
    expect(boardTime(steps, 'scheduled', NOW)).toBeNull();
  });

  it('folds open tasks nobody touched for 4 weeks into the Backlog; parked ones stay in Parked, nothing that waits or runs', () => {
    const old = new Date(NOW - 29 * DAY_MS).toISOString();
    expect(isBacklog(task({ place: 'not_started', updatedAt: old }), NOW)).toBe(true);
    expect(isBacklog(task({ turn: 'parked', group: undefined, updatedAt: old }), NOW)).toBe(false);
    expect(boardColumnOf(task({ turn: 'parked', group: undefined, updatedAt: old }), NOW)).toBe('parked');
    expect(isBacklog(task({ place: 'not_started', updatedAt: old, runs: [{ id: 'r', member: 'lara', agent: null, state: 'idle', lastActivityAt: local(19, 9), here: true }] }), NOW)).toBe(false);
    expect(isBacklog(task({ group: 'asked', waitingOn: { who: 'lara' }, updatedAt: old }), NOW)).toBe(false);
    expect(isBacklog(task({ turn: 'agent_scheduled', group: 'runner', updatedAt: old }), NOW)).toBe(false);
  });

  it('Mine holds the viewer\'s and unowned tasks, Team narrows by people, both by space; Open keeps its Backlog apart; Done only when on', () => {
    const old = new Date(NOW - 40 * DAY_MS).toISOString();
    const b = {
      viewer: 'lara', spaces: [{ id: 'main', name: 'Main', agents: ['atlas'] }],
      tasks: [task({ id: 'mine', place: 'not_started' }), task({ id: 'free', owner: undefined, place: 'nobody', group: 'nobody', reason: 'no_owner' }), task({ id: 'other', owner: 'dominik', place: 'not_started' }),
        task({ id: 'ebisu', spaceId: 'ebisu', place: 'not_started' }), task({ id: 'old', place: 'not_started', updatedAt: old }), task({ id: 'atlas', owner: 'dominik', agent: 'atlas', mode: 'autonomous', turn: 'agent_working', group: undefined })],
      closed: [
        { id: 'closed', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'closed', status: 'resolved', closedAt: local(17, 9), owner: 'lara', parentId: null, originId: null, sessionIds: [] },
        { id: 'dropped', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'dropped', status: 'invalidated', closedAt: local(18, 9), owner: 'lara', parentId: null, originId: null, sessionIds: [] },
        { id: 'long-ago', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'long-ago', status: 'resolved', closedAt: local(1, 9), owner: 'lara', parentId: null, originId: null, sessionIds: [] },
      ],
    };
    const ids = (f: TaskFilter, tab: 'mine' | 'team') => Object.fromEntries(boardColumns(b, f, tab, NOW).map((c) => [c.key, c.tasks.map((t) => t.id)]));
    expect(ids(filter(), 'mine')).toEqual({ waiting: [], running: [], scheduled: [], open: ['mine', 'free', 'ebisu'], parked: [] });
    expect(boardColumns(b, filter(), 'mine', NOW).find((c) => c.key === 'open')!.backlog.map((t) => t.id)).toEqual(['old']);
    // Done is no column: the panel's doneOf has it, resolved in the last 7 days only.
    expect(doneOf(b, filter(), 'mine', NOW).map((t) => t.id)).toEqual(['closed']);
    expect(ids(filter({ spaceId: 'ebisu' }), 'mine').open).toEqual(['ebisu']);
    expect(ids(filter(), 'team').open).toEqual(['mine', 'free', 'other', 'ebisu']);
    expect(ids(filter({ people: ['atlas'] }), 'team')).toMatchObject({ running: ['atlas'], open: [] });
    expect(isMine(task({ owner: undefined }), 'lara')).toBe(true);
    expect(inPeople(task({ owner: 'dominik', runs: [{ id: 'r', member: 'kim', agent: 'nova', state: 'running', lastActivityAt: null, here: false }] }), ['nova'])).toBe(true);
    expect(peopleOf(b)).toEqual([{ id: 'dominik', kind: 'person' }, { id: 'lara', kind: 'person' }, { id: 'atlas', kind: 'agent' }]);
    expect(doneTasks(b, NOW).map((t) => t.id)).toEqual(['closed']);
    const spaces = [{ id: 'main', name: 'Main', agents: [] }];
    expect(resolveFilter(filter({ spaceId: 'gone' }), spaces).spaceId).toBeNull();
    expect(resolveFilter(filter({ spaceId: 'main' }), spaces).spaceId).toBe('main');
  });

  it('says what a task waits on: your OK, your move by kind, or someone else; green only when it is yours', () => {
    const wait = (w: BoardTask['waitingOn'], patch: Partial<BoardTask> = {}) => cardWaiting(task({ group: 'asked', waitingOn: w, ...patch }), 'lara');
    expect(wait({ who: 'lara', kind: 'go' })).toEqual({ text: 'Your OK', you: true });
    expect(wait({ who: 'lara', kind: 'question' })).toEqual({ text: 'Question', you: true });
    expect(wait({ who: 'lara', kind: 'review' })).toEqual({ text: 'Review', you: true });
    expect(wait({ who: 'lara', kind: 'do' })).toEqual({ text: 'Your move', you: true });
    expect(wait({ who: 'elif' })).toEqual({ text: "Elif's move", you: false });
    expect(wait({ who: 'jonas', kind: 'review' }, { owner: 'dominik' })).toEqual({ text: "Jonas's move · review", you: false });
    expect(wait({ who: 'jonas', kind: 'review' })).toEqual({ text: "Jonas's move · review", you: true });
    expect(wait({ who: 'lara', kind: 'outside', why: 'The supplier sends the key.' })).toEqual({ text: 'The supplier sends the key', you: false });
    // Waiting without a person's wait says on what: its steps, the step it depends on, a session's check, another member.
    expect(cardWaiting(task({ turn: 'waiting_on_others', group: 'steps', steps: { open: [{ id: 's', name: 'Build', how: 'working', who: 'nova' }], covered: true } as never }), 'lara', NOW)).toEqual({ text: 'Sub-task “Build” · Nova working', you: false });
    expect(cardWaiting(task({ turn: 'waiting_on_others', group: 'depends', runner: { kind: 'depends', stepId: 'pr', title: 'open-the-pr', status: 'active', more: 0 } as never }), 'lara')).toEqual({ text: 'Sub-task “Open the pr”', you: false });
    expect(cardWaiting(task({ turn: 'waiting_on_others', group: 'mission', agent: 'atlas', mode: 'autonomous', schedule: { at: local(20, 9), by: 'atlas', by_session: 's1', why: 'Check the CI run.' } }), 'lara')).toEqual({ text: 'Check the CI run.', you: false });
    expect(cardWaiting(task({ turn: 'waiting_on_others', group: 'mission', agent: 'atlas', mode: 'autonomous', schedule: { at: local(20, 9), by: 'atlas', by_session: 's1' } }), 'lara')).toEqual({ text: 'Atlas\'s check', you: false });
    expect(cardWaiting(task({ turn: 'waiting_on_others', group: undefined, owner: 'kim' }), 'lara')).toEqual({ text: 'Kim\'s move', you: false });
    // A card in Waiting with a check-back shows when it checks back.
    expect(boardTime(task({ turn: 'waiting_on_others', group: 'mission', nextRunAt: local(20, 9) }), 'waiting', NOW)).toMatchObject({ future: true, title: 'When it checks back' });
  });

  it('puts a red ! on what is stuck, never on the viewer\'s own task nobody started', () => {
    expect(stuckNote(task({ owner: undefined, place: 'nobody', group: 'nobody', reason: 'no_owner' }))).toBe('No owner');
    expect(stuckNote(task({ group: 'failed', reason: 'stopped' }))).toBe('Agent stopped');
    // The note for a delegate nothing starts is gone: autonomous always carries its start (decision task-agent-and-mode-fields).
    expect(stuckNote(task({ place: 'not_started', agent: 'atlas', mode: 'autonomous', coverage: { ok: false, group: 'idle' } }))).toBeNull();
    expect(stuckNote(task({ place: 'nobody', group: 'nobody', reason: 'stopped' }))).toBe('Nobody on it');
    expect(stuckNote(task({ place: 'not_started', group: 'own' }))).toBeNull();
    expect(stuckNote(task({ status: 'resolved', turn: 'done', owner: undefined }))).toBeNull();
  });

  it('explains each red ! note: No owner and Nobody on it say different things', () => {
    expect(stuckHelp(task({ owner: undefined, place: 'nobody', group: 'nobody', reason: 'no_owner' }))).toContain('No person owns this task');
    expect(stuckHelp(task({ place: 'nobody', group: 'nobody', reason: 'step_dropped' }))).toBe('Waits for a sub-task that will never finish: change the plan.');
    expect(stuckHelp(task({ place: 'with_you', group: 'own' }))).toBeNull();
    expect(stuckHelp(task({ place: 'idle', group: 'own' }))).toBeNull();
    expect(stuckHelp(task({ place: 'not_running', group: 'own', mode: 'autonomous' }))).toBeNull();
    expect(stuckHelp(task({ group: 'failed', reason: 'stopped' }))).toBeTruthy();
    expect(stuckHelp(task({ place: 'not_started', group: 'own' }))).toBeNull();
  });

  it('shows the task\'s own status line or "Command still running", and names who works on it, never the viewer', () => {
    expect(cardStatus(task({ statusLine: { now: 'Moved the data.', next: null, at: local(19, 9) } }), 'open', NOW)).toBe('Moved the data.');
    expect(cardStatus(task({}), 'open', NOW)).toBeNull();
    expect(cardStatus(task({ commands: [{ id: 'c' }] as never, statusLine: { now: 'x', next: null, at: '' } }), 'running', NOW)).toBe('Command still running');
    // An instant written into the line is said as a person does.
    expect(cardStatus(task({ turn: 'parked', statusLine: { now: `Parked by the owner until ${local(23, 9)}.`, next: null, at: '' } }), 'parked', NOW)).toBe('Parked by the owner until 23 Nov 09:00.');
    const agents = new Set(['atlas', 'nova']);
    expect(workerOf(task({ agent: 'atlas', mode: 'autonomous' }), 'lara', agents)).toEqual({ id: 'atlas', kind: 'agent' });
    expect(workerOf(task({ owner: 'jonas', agent: 'atlas', mode: 'autonomous' }), 'lara', agents)).toEqual({ id: 'jonas', kind: 'person' });
    expect(workerOf(task({}), 'lara', agents)).toBeNull();
    expect(workerOf(task({ runs: [{ id: 'r', member: 'lara', agent: 'nova', state: 'running', lastActivityAt: null, here: true }] }), 'lara', agents)).toEqual({ id: 'nova', kind: 'agent' });
  });

  it('times a card by its last activity in one word; a Scheduled card by when it starts', () => {
    const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
    expect(lastActive(task({ updatedAt: at(90), runs: [{ id: 'r', member: 'lara', agent: 'atlas', state: 'running', lastActivityAt: at(2), here: true }] }))).toBe(Date.parse(at(2)));
    expect([agoShort(NOW - 20_000, NOW), agoShort(NOW - 5 * 60_000, NOW), agoShort(NOW - 3 * 3600_000, NOW), agoShort(NOW - 2 * DAY_MS, NOW), agoShort(NOW - 21 * DAY_MS, NOW), agoShort(NOW - 120 * DAY_MS, NOW)])
      .toEqual(['now', '5m ago', '3h ago', '2d ago', '3w ago', '4mo ago']);
    expect(boardTime(task({ updatedAt: at(5) }), 'open', NOW)).toEqual({ label: '5m ago', future: false, title: 'Last activity' });
    expect(boardTime(task({ turn: 'agent_scheduled', nextRunAt: local(23, 9) }), 'scheduled', NOW)).toEqual({ label: '23 Nov 09:00', future: true, title: 'When the agent starts' });
    // Ahead on the board is always the date and the time, never "tomorrow" or a weekday; the year only outside this one.
    expect(when(local(19, 17), NOW)).toBe('17:00');
    expect(when(local(20, 9), NOW)).toBe('20 Nov 09:00');
    expect(when(new Date(2027, 0, 4, 8, 0).toISOString(), NOW)).toBe('4 Jan 2027 08:00');
    expect(when('soon', NOW)).toBe('');
    expect(boardTime(task({ turn: 'agent_scheduled', schedule: { at: local(20, 9) } }), 'scheduled', NOW)?.label).toBe('20 Nov 09:00');
    expect(boardTime(task({ turn: 'agent_scheduled', group: 'runner', updatedAt: local(19, 9) }), 'scheduled', NOW)).toBeNull();
  });

  it('lists routines by their next run: running first, paused last, with the last run in short and a failed one marked', () => {
    const routine = (id: string, patch: Partial<BoardTask>) => task({ id, title: id, turn: 'agent_scheduled', group: 'routine', agent: 'atlas', mode: 'autonomous', hasSchedule: true, schedule: { crons: ['0 8 * * 1-5'] }, ...patch });
    const b = { viewer: 'lara', tasks: [
      routine('later', { nextRunAt: local(23, 9) }),
      routine('paused', { nextRunAt: null, schedule: { crons: ['0 8 * * 1-5'], paused: true } }),
      routine('now', { turn: 'agent_working', group: undefined }),
      routine('soon', { nextRunAt: local(19, 17), earlierRuns: [{ id: 'e', member: 'lara', agent: 'atlas', startedAt: local(18, 17), endedAt: local(18, 17, 5), endReason: 'failed', result: null, here: true }] }),
      task({ id: 'one-off', place: 'not_started' }),
    ] };
    const rows = routineRows(b, filter(), NOW);
    expect(rows.map((r) => [r.task.id, r.next])).toEqual([['now', 'Running'], ['soon', '17:00'], ['later', '23 Nov 09:00'], ['paused', 'Paused']]);
    expect(rows[1]).toMatchObject({ failed: true, last: 'failed 18 Nov 17:05', repeats: 'On weekdays at 08:00' });
    expect(routineRows(b, filter({ people: ['nova'] }), NOW)).toEqual([]);
  });
});

describe('loading a project\'s closed tasks', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for the space, project and limit, and throws on an error', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ tasks: [], more: false }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchClosedTasks('main', 'eml-ui-ux', 40)).toEqual({ tasks: [], more: false });
    expect(fetchMock.mock.calls[0]).toEqual(['/api/v1/tasks/closed?spaceId=main&project=eml-ui-ux&limit=40', expect.anything()]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 502 })));
    await expect(fetchClosedTasks('main', 'eml-ui-ux', 20)).rejects.toThrow('HTTP 502');
  });
});

describe('starting a session on a task', () => {
  const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
  afterEach(() => vi.unstubAllGlobals());

  it('answers the started session', async () => {
    answer(202, { sessionId: 's1' });
    expect(await startTaskSession({ id: 't', spaceId: 'main' })).toEqual({ kind: 'started', sessionId: 's1' });
  });

  it('passes the host\'s refusal on, so nothing starts on a closed task', async () => {
    answer(409, { error: { code: 'task_closed', message: 'The task is closed.', retry: false } });
    expect(await startTaskSession({ id: 't', spaceId: 'main' })).toEqual({ kind: 'refused', message: 'The task is closed.' });
  });

  it('does not know when the host answers without a reason', async () => {
    answer(404, 'Not found');
    expect(await startTaskSession({ id: 't', spaceId: 'main' })).toEqual({ kind: 'unknown' });
  });

  it('does not know when the host did not answer, since it may have started the session already', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    expect(await startTaskSession({ id: 't', spaceId: 'main' })).toEqual({ kind: 'unknown' });
    answer(502, {});
    expect(await startTaskSession({ id: 't', spaceId: 'main' })).toEqual({ kind: 'unknown' });
  });
});

describe('continueMode', () => {
  const NOW = Date.parse('2026-11-24T10:00:00Z');
  const at = (ms: number) => new Date(ms).toISOString();

  it('reopens within 7 days, makes a follow-up the main way after, and only a follow-up for a blocked task', () => {
    expect(continueMode({ owner: 'lara', closedAt: at(NOW - DAY_MS) }, 'lara', NOW)).toEqual({ primary: 'reopen', reopen: true });
    expect(continueMode({ owner: 'lara', closedAt: null }, 'lara', NOW)).toEqual({ primary: 'reopen', reopen: true });
    expect(continueMode({ owner: 'lara', closedAt: at(NOW - (REOPEN_DAYS * DAY_MS + 1)) }, 'lara', NOW)).toMatchObject({ primary: 'follow_up', reopen: true });
    expect(continueMode({ owner: 'lara', closedAt: at(NOW - DAY_MS), blocked: 'superseded' }, 'lara', NOW)).toMatchObject({ primary: 'follow_up', reopen: false });
    expect(continueMode({ owner: 'lara', closedAt: at(NOW - DAY_MS), blocked: 'parent_closed' }, 'lara', NOW)).toMatchObject({ primary: 'follow_up', reopen: false });
  });

  it('offers neither on someone else\'s task', () => {
    expect(continueMode({ owner: 'dominik', closedAt: at(NOW) }, 'lara', NOW)).toBeNull();
    expect(continueMode({ closedAt: at(NOW) }, 'lara', NOW)).toEqual({ primary: 'reopen', reopen: true });
  });
});

describe('the task state screens (v0.23)', () => {
  const run = (patch: Partial<NonNullable<BoardTask['runs']>[number]>) => ({ id: 'r', member: 'dominik', agent: 'motti', state: 'running' as const, lastActivityAt: new Date(NOW - 3 * 60_000).toISOString(), result: null, here: false, ...patch });

  it('says whose cockpit works on a task, and when a run went silent', () => {
    expect(cardLine(task({ turn: 'agent_working', group: undefined, agent: 'atlas', mode: 'autonomous', runs: [run({})] }), NOW)).toBe("Motti is working on it, on Dominik's cockpit.");
    expect(cardLine(task({ turn: 'agent_working', group: undefined, agent: 'atlas', mode: 'autonomous', runs: [run({ here: true, agent: 'atlas' })] }), NOW)).toBe('Atlas is working on it.');
    expect(cardLine(task({ turn: 'agent_working', group: 'stale', agent: 'atlas', mode: 'autonomous', runs: [run({ state: 'stale', agent: 'atlas' })] }), NOW)).toMatch(/^Atlas has been silent since .*It may have crashed: open it or run it again\.$/);
  });

  it('names a mission, a routine and work that starts later', () => {
    const at = new Date(NOW + DAY_MS).toISOString();
    // A check-back a session set says what it checks: the agent's why, never the sentence the cockpit wrote for it.
    expect(cardLine(task({ turn: 'waiting_on_others', group: 'mission', agent: 'atlas', mode: 'autonomous', nextRunAt: at, schedule: { at, by: 'atlas', by_session: 's1', why: 'Check whether CI on PR #12 is green.' } }), NOW)).toMatch(/^Atlas checks back .+: Check whether CI on PR #12 is green\.$/);
    expect(cardLine(task({ turn: 'waiting_on_others', group: 'mission', agent: 'atlas', mode: 'autonomous', nextRunAt: at, schedule: { at, by: 'atlas', by_session: 's1', why: 'The check you set with end_turn is due. See where the task stands and act on it.' } }), NOW)).toBe(`Atlas checks back ${when(at, NOW)}.`);
    expect(checkWhy({ at, why: `${'word '.repeat(60)}end` })).toMatch(/^(word ){31}word…$/);
    // Waiting on its sub-tasks or on a step it depends on adds when an agent checks back.
    expect(cardLine(task({ turn: 'waiting_on_others', group: 'steps', agent: 'atlas', mode: 'autonomous', nextRunAt: at, steps: { open: [{ id: 's', name: 'Build', how: 'working', who: 'nova' }], covered: true } as never }), NOW)).toMatch(/^Waiting on sub-task “Build” · Nova working; Atlas checks back /);
    expect(cardLine(task({ turn: 'waiting_on_others', group: 'depends', agent: 'atlas', mode: 'autonomous', runner: { kind: 'depends', stepId: 'pr', title: 'open-the-pr', status: 'active', more: 0 } as never }), NOW)).toBe('Waits for “Open the pr” (active).');
    expect(cardLine(task({ turn: 'agent_scheduled', group: 'routine', agent: 'atlas', mode: 'autonomous', nextRunAt: at, schedule: { crons: ['0 8 * * 1-5'] } }), NOW)).toMatch(/^Repeats on weekdays at 08:00\. Next /);
    // past its end the repeating times repeat no more; a wake-up ahead is still its next run
    expect(cardLine(task({ turn: 'agent_scheduled', group: 'routine', agent: 'atlas', mode: 'autonomous', nextRunAt: local(23, 9), schedule: { crons: ['0 8 * * 1-5'], at: local(23, 9), ends_at: local(18, 9) } }), NOW)).toBe('Its repeating times have ended. Next 23 Nov 09:00.');
    expect(repeatsText({ crons: ['30 9 * * 1'] })).toBe('Repeats every Monday at 09:30');
    expect(repeatsText({ crons: ['0 7 1 1 *'] })).toBe('Repeats (0 7 1 1 *)');
  });

});

describe('a task whose schedule is still on', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is scheduled while it is open and the host says its schedule is on, with or without a next run', () => {
    const next = new Date(NOW + DAY_MS).toISOString();
    expect(isScheduled(task({ hasSchedule: true, nextRunAt: next }))).toBe(true);
    expect(isScheduled(task({ turn: 'review', hasSchedule: true }))).toBe(true);
    // a paused schedule: no run is coming up, the schedule is on all the same
    expect(isScheduled(task({ hasSchedule: true, nextRunAt: null, schedule: { crons: ['0 8 * * 1-5'], paused: true } }))).toBe(true);
    expect(isScheduled(task())).toBe(false);
    // a next run alone does not decide it: the host does
    expect(isScheduled(task({ nextRunAt: next }))).toBe(false);
    expect(isScheduled(task({ status: 'resolved', hasSchedule: true }))).toBe(false);
    expect(isScheduled(task({ status: 'invalidated', hasSchedule: true }))).toBe(false);
  });

  it('says what a click that can still be undone does: a run approved, a task closed as reviewed, a schedule ended', () => {
    const pending = (kind: string) => ({ opId: 'o', kind, undoUntil: '' });
    // The host shows a scheduled task as still open while its review is pending, any other as closed.
    expect(cardLine(task({ hasSchedule: true, pending: pending('review') }), NOW)).toBe('Run approved. You can undo this for a few seconds.');
    expect(cardLine(task({ status: 'resolved', turn: 'done', pending: pending('review') }), NOW)).toBe('Closing as reviewed. You can undo this for a few seconds.');
    expect(cardLine(task({ status: 'resolved', turn: 'done', hasSchedule: true, pending: pending('end_schedule') }), NOW)).toBe('Ending its schedule and closing. You can undo this for a few seconds.');
  });

  it('ends its schedule through end-schedule, with the op id and the space', async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ opId: 'op-9', state: 'pending', undoUntil: '2026-11-19T10:35:08.000Z' }), { status: 202 }));
    vi.stubGlobal('fetch', fetched);
    expect(await endSchedule({ id: 'daily brief', spaceId: 'main' }, undefined, 'op-9')).toEqual({ ok: true, opId: 'op-9', state: 'pending', undoUntil: '2026-11-19T10:35:08.000Z' });
    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe('/api/v1/tasks/daily%20brief/end-schedule');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ opId: 'op-9', spaceId: 'main' });
  });

  it('switches a task to with you without a desk, and passes on the session it opens', async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ opId: 'op-7', state: 'applied', undoUntil: '2026-11-25T10:00:08.000Z', sessionId: 's1' }), { status: 202 }));
    vi.stubGlobal('fetch', fetched);
    expect(await withYou({ id: 't', spaceId: 'main' }, 'op-7')).toEqual({ ok: true, opId: 'op-7', state: 'applied', undoUntil: '2026-11-25T10:00:08.000Z', sessionId: 's1' });
    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe('/api/v1/tasks/t/mode');
    expect(JSON.parse(String(init?.body))).toEqual({ opId: 'op-7', spaceId: 'main', mode: 'with_you' });
    await setMode({ id: 't', spaceId: 'main' }, { mode: 'autonomous', agent: 'atlas', checkpoint: 'before' }, 'op-8');
    expect(JSON.parse(String(fetched.mock.calls[1][1]?.body))).toEqual({ opId: 'op-8', spaceId: 'main', mode: 'autonomous', agent: 'atlas', checkpoint: 'before' });
  });

  it('passes on why the host refused: Close on a scheduled task, End schedule with open steps', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'scheduled', message: 'Its schedule is still on: use End schedule and close.', retry: false } }), { status: 409 })));
    expect(await closeTask({ id: 't', spaceId: 'main' })).toEqual({ ok: false, code: 'scheduled', message: 'Its schedule is still on: use End schedule and close.', retry: false });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'open_steps', message: 'Two steps are still open.', retry: false } }), { status: 409 })));
    expect(await endSchedule({ id: 't', spaceId: 'main' })).toEqual({ ok: false, code: 'open_steps', message: 'Two steps are still open.', retry: false });
  });
});

describe('the task panel logic (v0.23)', () => {
  const run = (state: 'running' | 'idle' | 'stale') => ({ id: 's1', member: 'lara', agent: 'atlas', state, lastActivityAt: new Date(NOW - 60_000).toISOString(), here: true });

  it('names a session by what it needs: the task waits on it, put away, silent, working, idle', () => {
    const asked = task({ waitingOn: { who: 'lara', kind: 'question', session_id: 's1' } });
    expect(sessionState(asked, 's1', false, run('running'))).toBe('needs input');
    expect(sessionState(task({ waitingOn: { who: 'lara', kind: 'review', session_id: 's1' } }), 's1', false, undefined)).toBe('review');
    expect(sessionState(task(), 's1', true, run('running'))).toBe('done');
    expect(sessionState(task(), 's1', false, run('stale'))).toBe('silent');
    expect(sessionState(task(), 's1', false, run('running'))).toBe('working');
    expect(sessionState(task(), 's1', false, undefined)).toBe('idle');
  });

  it('says whose move it is in one line', () => {
    expect(waitingLine(task({ agent: 'atlas', mode: 'autonomous', waitingOn: { who: 'lara', kind: 'question', why: 'A? · B?' } }), 'lara')).toBe('You · 2 questions from Atlas');
    expect(waitingLine(task({ waitingOn: { who: 'kim', kind: 'outside', why: 'reply to the offer' } }), 'lara')).toBe('kim · reply to the offer');
    expect(waitingLine(task({ waitingOn: { who: 'lara', kind: 'outside', why: 'Waiting for the supplier' } }), 'lara')).toBe('Outside · Waiting for the supplier');
  });

  it('names the mode: autonomous or with you, from the task\'s mode, not from whether it has an agent', () => {
    expect(taskMode(task())).toBe('with_you');
    expect(modeWords(task())).toBe('with you');
    expect(taskMode(task({ agent: 'atlas', mode: 'autonomous' }))).toBe('autonomous');
    expect(modeWords(task({ agent: 'atlas', mode: 'autonomous' }))).toBe('autonomous');
    expect(modeWords(task({ agent: 'atlas', mode: 'with_you' }))).toBe('with you');
  });

});

describe('an autonomous task nothing starts', () => {
  it('says so and how to go on, without the red of a stop, also with its session open', () => {
    const at = new Date(NOW - 45 * 60_000).toISOString();
    const idle = task({ turn: 'needs_you', group: 'own', place: 'not_running', agent: 'atlas', mode: 'autonomous', runs: [{ id: 's1', member: 'lara', agent: 'atlas', state: 'idle' as const, lastActivityAt: at, here: true }] });
    expect(cardLine(idle, NOW)).toBe('Its agent works alone but nothing starts it. Start it, or set a time.');
    expect(hueOf(idle)).toBe('waiting');
    expect(stateName(idle)).toBe('Autonomous, not running');
    expect(stuckNote(idle)).toBeNull();
  });
});

describe('an earlier session in one line', () => {
  it('says the agent, when, how it ended and its result line', () => {
    const run = { id: 'r', member: 'lara', agent: 'atlas', startedAt: new Date(NOW - DAY_MS).toISOString(), endedAt: null, endReason: 'finished', result: '4 mails need you', here: true };
    expect(earlierRunLine(run, NOW)).toBe(`Atlas · ${when(run.startedAt, NOW)} · finished · 4 mails need you`);
    expect(earlierRunLine({ ...run, endReason: 'crashed', result: null }, NOW)).toBe(`Atlas · ${when(run.startedAt, NOW)} · stopped with the cockpit`);
  });
});

describe('taskSessionsKey', () => {
  it('changes when any task is renamed, closed and lineage ones included, and not when only the order moves', () => {
    const a = task({ id: 'a', title: 'fix-stock', displayTitle: 'Fix the stock' });
    const b = task({ id: 'b', title: 'plain-anchor' });
    const closed = { ...task({ id: 'c', title: 'done-one' }), closedAt: null } as never;
    const lineage = { id: 'l', spaceId: 'main', project: 'acme', title: 'root', status: 'resolved', parentId: null, originId: null };
    const key = taskSessionsKey({ tasks: [a, b], closed: [closed], lineage: [lineage] });
    expect(taskSessionsKey({ tasks: [b, a], closed: [closed], lineage: [lineage] })).toBe(key);
    expect(taskSessionsKey({ tasks: [{ ...a, displayTitle: 'Fix the stock answers' }, b], closed: [closed], lineage: [lineage] })).not.toBe(key);
    expect(taskSessionsKey({ tasks: [a, { ...b, title: 'other-anchor' }], closed: [closed], lineage: [lineage] })).not.toBe(key);
    expect(taskSessionsKey({ tasks: [a, b], closed: [{ ...(closed as object), displayTitle: 'Renamed' } as never], lineage: [lineage] })).not.toBe(key);
    expect(taskSessionsKey({ tasks: [a, b], closed: [closed], lineage: [{ ...lineage, displayTitle: 'Root' }] })).not.toBe(key);
    expect(taskSessionsKey({ tasks: [a, b] })).toBe(taskSessionsKey({ tasks: [a, b], closed: [], lineage: [] }));
  });

  it('changes when a task closes or its wait moves to another session: its sessions may no longer wait for you', () => {
    const a = task({ id: 'a', title: 'fix-stock', status: 'active' });
    const key = taskSessionsKey({ tasks: [a] });
    expect(taskSessionsKey({ tasks: [{ ...a, status: 'resolved' }] })).not.toBe(key);
    const waiting = { ...a, waitingOn: { who: 'lara', kind: 'question' as const, why: 'Which one?', since: '2026-11-25T10:00:00Z', session_id: 's1' } };
    expect(taskSessionsKey({ tasks: [waiting] })).not.toBe(key);
    expect(taskSessionsKey({ tasks: [{ ...waiting, waitingOn: { ...waiting.waitingOn, why: 'Reworded' } }] })).toBe(taskSessionsKey({ tasks: [waiting] }));
  });
});

describe('a task holds its schedule', () => {
  afterEach(() => { vi.unstubAllGlobals(); setTimeZoneForTest(null); });

  it('says a repeating time in words, as the host says it to a session; a rule the words do not fit stays a rule', () => {
    expect(cronWords('0 8 * * 1-5')).toBe('on weekdays at 08:00');
    expect(cronWords('0 18,22 * * *')).toBe('every day at 18:00 and 22:00');
    expect(cronWords('30 9 * * 1,4')).toBe('every Monday and Thursday at 09:30');
    expect(cronWords('0 10 * * 0,6')).toBe('at the weekend at 10:00');
    expect(cronWords('0 9 * * 7')).toBe('every Sunday at 09:00');
    expect(cronWords('0 7 1 * *')).toBe('on day 1 of every month at 07:00');
    expect(cronWords('15 * * * *')).toBe('every hour at :15');
    expect(cronWords('15 * * * 1')).toBe('every hour at :15 on Monday');
    expect(cronWords('*/5 * * * *')).toBe('every 5 minutes');
    expect(cronWords('0 8 1 * 1')).toBeNull();
    expect(cronWords('0 8 * 6 *')).toBeNull();
    expect(cronWords('0 25 * * *')).toBeNull();
    expect(cronWords('not a cron')).toBeNull();
    expect(timeText('0 8 * * 1-5')).toBe('On weekdays at 08:00');
    expect(timeText('*/20 8,18 * * *')).toBe('*/20 8,18 * * *');
  });

  it('says several repeating times one after the other, and names their zone only when it is not the user\'s', () => {
    setTimeZoneForTest('Asia/Makassar');
    const schedule = { crons: ['0 13 * * 1-5', '0 18,22 * * 1-5', '*/20 8,18 * * *'], time_zone: 'Asia/Makassar' };
    expect(repeatsText(schedule)).toBe('Repeats on weekdays at 13:00; on weekdays at 18:00 and 22:00; (*/20 8,18 * * *)');
    expect(scheduleZone(schedule)).toBeNull();
    setTimeZoneForTest('Europe/Berlin');
    expect(scheduleZone(schedule)).toBe('Asia/Makassar');
    expect(repeatsText({ crons: ['0 8 * * *'], time_zone: 'Asia/Makassar' })).toBe('Repeats every day at 08:00 (Asia/Makassar)');
    // a wake-up alone repeats nothing
    expect(repeatsText({ at: local(23, 9) })).toBe('Repeats');
    expect(repeatsText(undefined)).toBe('Repeats');
  });

  it('reads a next run whose time has come as due, not as a time in the past', () => {
    const past = local(19, 10, 27), ahead = local(23, 9);
    expect(isDue(past, NOW)).toBe(true);
    expect(isDue(ahead, NOW)).toBe(false);
    expect(isDue(null, NOW)).toBe(false);
    expect(nextRunText(ahead, NOW)).toBe('next 23 Nov 09:00');
    expect(nextRunText(past, NOW)).toBe('due since 10:27');
    expect(nextRunText(null, NOW)).toBe('');
    const scheduled = (patch: Partial<BoardTask>) => task({ turn: 'agent_scheduled', agent: 'atlas', mode: 'autonomous', nextRunAt: past, hasSchedule: true, ...patch });
    expect(cardLine(scheduled({ group: 'at_time' }), NOW)).toBe('Atlas\'s run is due since 10:27.');
    expect(cardLine(scheduled({ turn: 'waiting_on_others', group: 'mission' }), NOW)).toBe('Atlas\'s check is due since 10:27.');
    expect(cardLine(scheduled({ group: 'routine', schedule: { crons: ['0 8 * * 1-5'] } }), NOW)).toBe('Repeats on weekdays at 08:00. Due since 10:27.');
    expect(cardLine(scheduled({ group: 'routine', nextRunAt: ahead, schedule: { crons: ['0 8 * * 1-5'] } }), NOW)).toBe('Repeats on weekdays at 08:00. Next 23 Nov 09:00.');
    expect(cardLine(task({ turn: 'waiting_on_others', agent: 'atlas', mode: 'autonomous', nextRunAt: past, waitingOn: { who: 'supplier', kind: 'outside' } }), NOW)).toBe('Waiting on supplier; Atlas\'s run is due since 10:27.');
  });

  it('knows the one time whose removal ends the schedule: the only repeating time of a task without a wake-up', () => {
    expect(isLastTime({ crons: ['0 8 * * 1-5'] }, '0 8 * * 1-5')).toBe(true);
    expect(isLastTime({ crons: ['0 8 * * 1-5', '0 18 * * *'] }, '0 8 * * 1-5')).toBe(false);
    expect(isLastTime({ crons: ['0 8 * * 1-5'], at: local(23, 9) }, '0 8 * * 1-5')).toBe(false);
  });

  it('sends each control of the schedule to its route with the op id and the space; a time to remove by its rule', async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ opId: 'op-1', state: 'applied', undoUntil: '2026-11-19T10:35:00.000Z' }), { status: 202 }));
    vi.stubGlobal('fetch', fetched);
    const t = { id: 'daily brief', spaceId: 'main' };
    expect(await pauseSchedule(t, 'op-1')).toEqual({ ok: true, opId: 'op-1', state: 'applied', undoUntil: '2026-11-19T10:35:00.000Z' });
    await resumeSchedule(t, 'op-2');
    await runNow(t, 'op-3');
    await removeTime(t, '0 8 * * 1-5', 'op-4');
    expect(fetched.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ['/api/v1/tasks/daily%20brief/pause-schedule', { opId: 'op-1', spaceId: 'main' }],
      ['/api/v1/tasks/daily%20brief/resume-schedule', { opId: 'op-2', spaceId: 'main' }],
      ['/api/v1/tasks/daily%20brief/run-now', { opId: 'op-3', spaceId: 'main' }],
      ['/api/v1/tasks/daily%20brief/remove-time', { opId: 'op-4', spaceId: 'main', cron: '0 8 * * 1-5' }],
    ]);
  });

  it('passes on why the host refused a control', async () => {
    const refuse = (code: string, message: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code, message, retry: false } }), { status: 409 })));
    refuse('run_open', 'Its last run is still going or waits to start: wait for it to finish.');
    expect(await runNow({ id: 't', spaceId: 'main' })).toEqual({ ok: false, code: 'run_open', message: 'Its last run is still going or waits to start: wait for it to finish.', retry: false });
    refuse('unknown_time', 'Its schedule has no repeating time "0 9 * * *".');
    expect(await removeTime({ id: 't', spaceId: 'main' }, '0 9 * * *')).toMatchObject({ ok: false, code: 'unknown_time' });
  });

  it('says what a control did once it went through', () => {
    const t = task({ schedule: { crons: ['0 8 * * 1-5', '0 18 * * *'] } });
    expect(scheduleDone(t, { kind: 'pause' })).toBe('Schedule paused: nothing runs until you resume it.');
    expect(scheduleDone(t, { kind: 'resume' })).toBe('Schedule resumed.');
    expect(scheduleDone(t, { kind: 'run_now' })).toBe('Run started: how it goes shows under its last runs.');
    expect(scheduleDone(t, { kind: 'remove_time', cron: '0 18 * * *' })).toBe('Time removed.');
    expect(scheduleDone(task({ schedule: { crons: ['0 18 * * *'] } }), { kind: 'remove_time', cron: '0 18 * * *' })).toBe('Time removed and schedule ended. The task stays open.');
    expect(scheduleDone(t, { kind: 'record', change: { kind: 'approve' } })).toBe('Approved: its messages wake the task from now.');
    expect(scheduleDone(t, { kind: 'record', change: { kind: 'reply', channel: 'mail', mode: 'send' } })).toBe('Its mail replies are sent without asking.');
    expect(scheduleDone(t, { kind: 'record', change: { kind: 'reply', channel: 'mail', mode: 'draft' } })).toBe('Its mail replies are drafts you approve.');
    expect(scheduleDone(t, { kind: 'record', change: { kind: 'limited', limited: true } })).toBe('Its sessions are limited.');
    expect(scheduleDone(t, { kind: 'record', change: { kind: 'grant', tool: 'chrome' } })).toBe('Chrome lent for 1 h.');
    expect(scheduleDone(t, { kind: 'record', change: { kind: 'revoke', tool: 'SendMessage' } })).toBe('Messages taken back.');
  });

  const record = (patch: Partial<TaskRecord> = {}): TaskRecord => ({ id: 't', triggers: [], reply: {}, pausedReason: null, ...patch });

  it('reads what this cockpit keeps for the task, in the task\'s space', async () => {
    const view = { record: record(), runs: [], held: false, running: false };
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(view), { status: 200 }));
    vi.stubGlobal('fetch', fetched);
    expect(await fetchTaskRecord({ id: 'daily brief', spaceId: 'team space' })).toEqual(view);
    expect(fetched.mock.calls[0][0]).toBe('/api/v1/tasks/daily%20brief/record?spaceId=team+space');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
    await expect(fetchTaskRecord({ id: 't', spaceId: 'main' })).rejects.toThrow('HTTP 503');
  });

  it('changes a setting of the record through its route, and passes on a refusal', async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ text: 'ok', record: record() }), { status: 200 }));
    vi.stubGlobal('fetch', fetched);
    const t = { id: 't', spaceId: 'main' };
    expect(await changeRecord(t, { kind: 'approve' })).toEqual({ ok: true });
    await changeRecord(t, { kind: 'reply', channel: 'mail', mode: 'send' });
    await changeRecord(t, { kind: 'limited', limited: false });
    await changeRecord(t, { kind: 'grant', tool: 'chrome' });
    await changeRecord(t, { kind: 'revoke', tool: 'SendMessage' });
    expect(fetched.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ['/api/v1/tasks/t/record/approve', { spaceId: 'main' }],
      ['/api/v1/tasks/t/record/reply', { spaceId: 'main', channel: 'mail', mode: 'send' }],
      ['/api/v1/tasks/t/record/limited', { spaceId: 'main', limited: false }],
      ['/api/v1/tasks/t/record/grant', { spaceId: 'main', tool: 'chrome' }],
      ['/api/v1/tasks/t/record/revoke', { spaceId: 'main', tool: 'SendMessage' }],
    ]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'no_record', message: 'This cockpit keeps no schedule settings for the task yet.' } }), { status: 404 })));
    expect(await changeRecord(t, { kind: 'approve' })).toEqual({ ok: false, code: 'no_record', message: 'This cockpit keeps no schedule settings for the task yet.' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect(await changeRecord(t, { kind: 'approve' })).toEqual({ ok: false, code: 'offline', message: 'The cockpit did not answer.' });
  });

  it('shows the record\'s settings only when it has something to show', () => {
    const lent = { tool: 'chrome' as const, until: new Date(NOW + 60_000).toISOString(), reason: null };
    const over = { tool: 'SendMessage' as const, until: new Date(NOW - 60_000).toISOString(), reason: null };
    expect(recordShows(null, NOW)).toBe(false);
    expect(recordShows(record(), NOW)).toBe(false);
    expect(recordShows(record({ grants: [over] }), NOW)).toBe(false);
    expect(recordShows(record({ triggers: [{ type: 'mail' }] }), NOW)).toBe(true);
    expect(recordShows(record({ pendingApproval: true }), NOW)).toBe(true);
    expect(recordShows(record({ limited: true }), NOW)).toBe(true);
    expect(recordShows(record({ grants: [lent] }), NOW)).toBe(true);
    expect(activeGrants(record({ grants: [lent, over] }), NOW)).toEqual([lent]);
  });

  it('says a run in one line: when, what fired it besides its schedule, how it went and why not', () => {
    const run = (patch: Partial<TaskRun>): TaskRun => ({ id: 'r', number: 1, trigger: 'schedule', dueAt: local(19, 8), status: 'finished', sessionId: 's', startedAt: local(19, 8, 1), finishedAt: local(19, 8, 9), outcome: 'review', note: null, session: { projectId: null, chat: true, attention: 'review' }, ...patch });
    expect(runLine(run({}), NOW, true)).toEqual({ text: '08:01 · your move · review', tone: 'attention' });
    expect(runLine(run({ session: { projectId: null, chat: true, attention: null } }), NOW, true)).toEqual({ text: '08:01 · seen', tone: 'muted' });
    expect(runLine(run({ trigger: 'manual', outcome: 'done' }), NOW)).toEqual({ text: '08:01 · run by hand · done', tone: 'ok' });
    expect(runLine(run({ trigger: 'mail', outcome: 'done' }), NOW)).toEqual({ text: '08:01 · on mail · done', tone: 'ok' });
    expect(runLine(run({ number: 0, status: 'skipped', startedAt: null, finishedAt: null, sessionId: null, session: null, outcome: null, note: 'a session of the task was working' }), NOW))
      .toEqual({ text: '08:00 · skipped · a session of the task was working', tone: 'muted' });
  });
});

describe('asks and check-backs', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends Done, Remove and Reschedule of the wake-up to their routes, with the op id and the space', async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ opId: 'op-1', state: 'applied', undoUntil: '2026-11-19T10:35:00.000Z' }), { status: 202 }));
    vi.stubGlobal('fetch', fetched);
    const t = { id: 'offer 1', spaceId: 'main' };
    expect(await markDone({ taskId: 'offer 1', space: 'main', waitId: 'w1' }, 'op-1')).toMatchObject({ ok: true, opId: 'op-1' });
    await removeWake(t, 'op-2');
    await rescheduleWake(t, '2026-11-23T07:30:00.000Z', 'op-3');
    expect(fetched.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ['/api/v1/tasks/offer%201/done', { opId: 'op-1', spaceId: 'main', waitId: 'w1' }],
      ['/api/v1/tasks/offer%201/remove-wake', { opId: 'op-2', spaceId: 'main' }],
      ['/api/v1/tasks/offer%201/reschedule-wake', { opId: 'op-3', spaceId: 'main', at: '2026-11-23T07:30:00.000Z' }],
    ]);
  });

  it('passes a refusal on in the host\'s words', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'unknown_wait', message: 'That step is not open any more.', retry: false } }), { status: 409 })));
    expect(await markDone({ taskId: 't', space: 'main', waitId: 'gone' })).toEqual({ ok: false, code: 'unknown_wait', message: 'That step is not open any more.', retry: false });
  });

  it('says what Remove and Reschedule did', () => {
    expect(scheduleDone(task(), { kind: 'remove_wake' })).toBe('Wake-up removed.');
    // Said against the real clock: the day part depends on today.
    expect(scheduleDone(task(), { kind: 'reschedule_wake', at: local(19, 15) })).toMatch(/^Wake-up moved to .*15:00\.$/);
  });

  it('a task repeats only with repeating times: a wake-up alone ends with it', () => {
    expect(repeats(task({ hasSchedule: true, schedule: { crons: ['0 8 * * 1-5'] } }))).toBe(true);
    expect(repeats(task({ hasSchedule: true, schedule: { crons: ['0 8 * * 1-5'], at: local(20, 9) } }))).toBe(true);
    expect(repeats(task({ hasSchedule: true, schedule: { at: local(20, 9), by: 'atlas' } }))).toBe(false);
    // A schedule the board does not spell out counts as repeating.
    expect(repeats(task({ hasSchedule: true }))).toBe(true);
    expect(repeats(task({ status: 'resolved', hasSchedule: true, schedule: { crons: ['0 8 * * 1-5'] } }))).toBe(false);
  });

  it('says when a step is due: "due" and the date, red once over; an instant with its time', () => {
    expect(askDueLabel('2026-11-19', NOW)).toEqual({ text: 'due 19 Nov', overdue: false });
    expect(askDueLabel('2026-11-18', NOW)).toEqual({ text: 'due 18 Nov', overdue: true });
    expect(askDueLabel('2026-12-02', NOW)).toEqual({ text: 'due 2 Dec', overdue: false });
    expect(askDueLabel(local(19, 17), NOW)).toEqual({ text: 'due 17:00', overdue: false });
    expect(askDueLabel(local(23, 9), NOW)).toEqual({ text: 'due 23 Nov 09:00', overdue: false });
    expect(askDueLabel(local(19, 9), NOW)).toEqual({ text: 'due 09:00', overdue: true });
  });

  it('says who checks back and when: an agent, a reminder for the viewer, or a wake-up that names nobody', () => {
    expect(checkBackText({ at: local(20, 9), by: 'nova' }, 'dev-user', NOW)).toBe('Nova checks back 20 Nov 09:00');
    expect(checkBackText({ at: local(20, 9), by: 'dev-user' }, 'dev-user', NOW)).toBe('Reminder 20 Nov 09:00');
    expect(checkBackText({ at: local(20, 9), by: 'dev-user' }, 'dev-user', NOW, 'Reminder for you')).toBe('Reminder for you 20 Nov 09:00');
    expect(checkBackText({ at: local(19, 15), by: null }, 'dev-user', NOW)).toBe('Wake-up 15:00');
    expect(checkBackWho('nova', 'dev-user')).toBe('Nova checks back');
    expect(checkBackWho('nova', 'dev-user', { short: true })).toBe('Nova');
    expect(checkBackWho('dev-user', 'dev-user', { own: 'Reminder for you' })).toBe('Reminder for you');
    expect(checkBackWho(undefined, 'dev-user')).toBe('Wake-up');
  });

  it('a do wait is the viewer\'s move: on the card, in the panel and as a step another task waits for', () => {
    const mine = task({ group: 'asked', agent: 'atlas', mode: 'autonomous', waitingOn: { who: 'dev-user', kind: 'do', why: 'Send the signed offer' } });
    expect(cardLine(mine, NOW)).toBe('Your move: Send the signed offer.');
    expect(cardLine(task({ group: 'asked', waitingOn: { who: 'dev-user', kind: 'do' } }), NOW)).toBe('Your move.');
    expect(waitingLine(mine, 'dev-user')).toBe('Your move · Send the signed offer');
    expect(waitingLine(task({ waitingOn: { who: 'dev-user', kind: 'do' } }), 'dev-user')).toBe('Your move');
    const after = task({ group: 'blocked', agent: 'atlas', mode: 'autonomous', runner: { kind: 'depends', stepId: 's', title: 'sign-offer', status: 'active', more: 0, step: { turn: 'needs_you', group: 'asked', waitingOn: { who: 'dev-user', kind: 'do' } } } });
    expect(cardLine(after, NOW)).toBe('Waits for your move on “Sign offer”.');
  });
});

describe('waiting on its steps', () => {
  const steps = (open: NonNullable<BoardTask['steps']>['open']) => ({ covered: true, open });
  const waiting = (open: NonNullable<BoardTask['steps']>['open']) => task({ agent: 'atlas', mode: 'autonomous', turn: 'agent_scheduled', group: 'steps', coverage: { ok: true, how: 'steps' }, steps: steps(open), statusLine: { now: 'Moved the data.' } as BoardTask['statusLine'] });

  it('says which step it waits on and what covers it', () => {
    const working = waiting([{ id: 'a', name: 'Delete the legacy service', how: 'working', who: 'atlas' }, { id: 'b', name: 'Tell Acme', how: 'waits', who: 'outside:Kim' }]);
    expect(cardLine(working, NOW)).toBe('Waiting on 2 sub-tasks · Atlas working on “Delete the legacy service”.');
    expect(cardLine(waiting([{ id: 'a', name: 'Check the service', how: 'checks_back', at: local(20, 9), who: 'atlas' }]), NOW)).toBe('Waiting on sub-task “Check the service” · checks back 20 Nov 09:00.');
    expect(cardLine(waiting([{ id: 'b', name: 'Tell Acme', how: 'waits', who: 'outside:Kim' }]), NOW)).toBe('Waiting on sub-task “Tell Acme” · waits on Kim.');
  });

  it('with several steps and none working, names the first and what covers it', () => {
    expect(cardLine(waiting([{ id: 'a', name: 'Check', how: 'checks_back', at: local(20, 9) }, { id: 'b', name: 'B', how: 'parked' }]), NOW)).toBe('Waiting on 2 sub-tasks · checks back 20 Nov 09:00: “Check”.');
  });

});

it('a session whose review is held back is not a review on its tab', () => {
  const waitingOn = { who: 'lara', kind: 'review', session_id: 's1' };
  expect(sessionState(task({ waitingOn, heldReview: true }), 's1', false, undefined)).toBe('idle');
  expect(sessionState(task({ waitingOn }), 's1', false, undefined)).toBe('review');
});

describe('the panel\'s bar (panelBar)', () => {
  const item = (patch: object) => ({ item: { key: 'task:t@x', kind: 'question' as const, space: 'main', title: 't', text: '', since: '', taskId: 't', waitId: 'w', ...patch }, parked: false });
  const bar = (patch: Partial<BoardTask>, own: ReturnType<typeof item> | null, facts: Parameters<typeof panelBar>[4] = {}) => panelBar(task(patch), own, 'lara', NOW, facts);
  const offers = (b: ReturnType<typeof bar>) => [b.label || null, b.decide, b.gotIt, b.later, b.noDate];
  it('names the decide button after the task\'s agent, else the space\'s, else the agent', () => {
    expect(bar({ agent: 'motti' }, item({ kind: 'question' })).decideLabel).toBe('Let Motti decide');
    expect(bar({ agent: undefined }, item({ kind: 'question' }), { spaceAgent: 'atlas' }).decideLabel).toBe('Let Atlas decide');
    expect(bar({ agent: undefined }, item({ kind: 'question' })).decideLabel).toBe('Let the agent decide');
  });

  it('has at most one main button by kind, Got it and Later where they mean something', () => {
    expect(offers(bar({}, item({ kind: 'question' })))).toEqual([null, true, true, true, true]);
    expect(offers(bar({}, item({ kind: 'do' })))).toEqual(['Done', false, true, true, true]);
    expect(offers(bar({}, item({ kind: 'review' })))).toEqual(['Close task', false, true, true, true]);
    expect(offers(bar({}, item({ kind: 'stopped' })))).toEqual(['Try again', false, false, true, false]);
    expect(offers(bar({}, item({ kind: 'stalled', waitId: undefined })))).toEqual(['Start', false, false, true, false]);
    expect(offers(bar({ place: 'not_started' }, null))).toEqual(['Start', false, false, true, true]);
    expect(offers(bar({ place: 'not_started', owner: 'kim' }, null))).toEqual(['Start', false, false, false, false]);
    expect(offers(bar({}, { ...item({}), parked: true }))).toEqual(['Resume', false, false, false, false]);
    // Without an ask, Later parks the whole task: its owner's, and not while its agent works on it.
    expect(offers(bar({ turn: 'agent_working', group: undefined }, null))).toEqual([null, false, false, false, false]);
    for (const quiet of [{ turn: 'agent_scheduled' as const, group: 'steps' as const }, { turn: 'waiting_on_others' as const, group: undefined }, { place: 'nobody' as const }]) {
      expect(offers(bar(quiet, null))).toEqual([null, false, false, true, true]);
      expect(offers(bar({ ...quiet, owner: 'kim' }, null))).toEqual([null, false, false, false, false]);
    }
  });

  it('names a review\'s main button by what it does: Close task where the task closes, Approve where it goes on', () => {
    const review = item({ kind: 'review' });
    const said = (b: ReturnType<typeof bar>) => [b.label, b.effect];
    expect(said(bar({}, review))).toEqual(['Close task', 'Closes the task as done. You can undo for a few seconds.']);
    expect(said(bar({}, review, { others: 1 }))).toEqual(['Close task', 'Closes the task as done. You can undo for a few seconds. Its 1 other open ask to you ends with it.']);
    expect(said(bar({ hasSchedule: true, schedule: { at: local(20, 9), by: 'atlas' } }, review))).toEqual(['Approve', 'Clears the review. Atlas still checks back 20 Nov 09:00.']);
    expect(said(bar({ hasSchedule: true, schedule: { at: local(20, 9), by: 'atlas' } }, review, { bound: 2 }))).toEqual(['Approve', 'Clears the review. Atlas still checks back 20 Nov 09:00.']);
    expect(said(bar({ hasSchedule: true, schedule: { crons: ['0 8 * * *'] }, nextRunAt: local(20, 8) }, review))).toEqual(['Approve', 'Approves this run. The routine goes on: next run 20 Nov 08:00.']);
    expect(said(bar({}, review, { bound: 2 }))).toEqual(['Close task', 'Closes the task, and asks first which of the 2 decisions and notes tied to it stay valid.']);
    expect(said(bar({}, review, { bound: 2, others: 1 }))).toEqual(['Close task', 'Closes the task, and asks first which of the 2 decisions and notes tied to it stay valid. Its 1 other open ask to you ends with it.']);
    expect(bar({}, review).main).toBe('accept_review');
    expect(bar({ steps: { covered: true, open: [{ id: 'a', name: 'A', how: 'working' }] } }, review).main).toBeNull();
  });

  it('knows what accepting a review does to the task: approves a run, keeps the check, or closes it', () => {
    expect(reviewOutcome(task({ hasSchedule: true, schedule: { crons: ['0 8 * * *'] } }))).toBe('run');
    // A schedule the board does not spell out counts as repeating, the careful reading.
    expect(reviewOutcome(task({ hasSchedule: true }))).toBe('run');
    expect(reviewOutcome(task({ hasSchedule: true, schedule: { at: local(20, 9) } }))).toBe('check');
    expect(reviewOutcome(task())).toBe('close');
    expect(reviewOutcome(task({ status: 'resolved', hasSchedule: true, schedule: { crons: ['0 8 * * *'] } }))).toBe('close');
  });

  it('a reminder of their own clears without telling anyone, and an older host still offers Start', () => {
    expect(bar({}, item({ kind: 'do' })).effect).toBe('Clears the reminder. No agent is on this task, so it stays with you.');
    expect(bar({ status: 'planned' }, null).label).toBe('Start');
  });

  it('reads the row it was opened from, then its session\'s, then the first live one', () => {
    const rows = [item({ waitId: 'a', sessionId: 's1' }).item, item({ waitId: 'b', sessionId: 's2' }).item], parked = [item({ waitId: 'c', sessionId: 's3' }).item];
    const own = (opened?: object) => { const o = ownItem(task({ id: 't', turn: 'needs_you' }), { inbox: rows, snoozed: parked }, opened); return [o?.item.waitId, o?.parked]; };
    expect(own({ ask: 'c' })).toEqual(['c', true]);
    expect(own({ sessionId: 's2' })).toEqual(['b', false]);
    expect(own({ ask: 'gone', sessionId: 's3' })).toEqual(['a', false]);
    expect(own()).toEqual(['a', false]);
    expect(ownItem(task({ id: 'x' }), { inbox: rows, snoozed: parked })).toBeNull();
  });

  it('a parked ask stands for the task only when the task is parked, and another member\'s parking is theirs to end', () => {
    const snoozed = [item({ waitId: 'c' }).item];
    expect(ownItem(task({ id: 't', turn: 'agent_working' }), { inbox: [], snoozed })).toBeNull();
    expect(ownItem(task({ id: 't', turn: 'parked' }), { inbox: [], snoozed })?.parked).toBe(true);
    expect(bar({ turn: 'parked', group: undefined, waitingOn: { who: 'kim' } }, null).main).toBeNull();
    // A task parked as a whole on a wait on someone outside: its owner brings it back.
    expect(bar({ turn: 'parked', group: undefined, waitingOn: { who: 'acme', kind: 'outside' } }, null).main).toBe('bring_back');
  });

  it('a put-off stalled step stands for its step wherever it opens, so the panel offers Resume', () => {
    const stalled = { ...item({ kind: 'stalled' }).item, waitId: undefined, key: 'stall:t@x', until: 'open' };
    const own = ownItem(task({ id: 't', turn: 'needs_you' }), { inbox: [], snoozed: [stalled] });
    expect(own).toMatchObject({ parked: true, item: { key: 'stall:t@x' } });
    expect(panelBar(task({ id: 't', turn: 'needs_you' }), own, 'lara', NOW).main).toBe('bring_back');
  });

  it('a session on another cockpit cannot be told anything from here; seeing it and putting it off stay', () => {
    for (const kind of ['question', 'do', 'stopped']) expect(bar({}, item({ kind }), { elsewhere: true })).toMatchObject({ main: null, decide: false, later: true });
  });

  it('names the message box by kind', () => {
    const hint = (kind: string | null, agent?: string) => messageHint({ agent }, kind ? item({ kind: kind as 'review' }) : null, 'nova');
    expect([hint('question', 'atlas'), hint('review'), hint('stopped', 'atlas'), hint('stalled'), hint('do', 'atlas'), hint(null)])
      .toEqual(['Answer Atlas…', 'Ask for changes…', 'Tell Atlas what to do differently…', 'Write to start Nova…', 'Message Atlas…', 'Message Nova…']);
  });

  it('means the home\'s own agent in a shared space, not the first of the space\'s brain', () => {
    const shared = { agents: ['atlas', 'motti'], agent: 'motti' };
    expect(ownAgent(shared)).toBe('motti');
    expect(messageHint({}, null, ownAgent(shared))).toBe('Message Motti…');
    expect(messageHint({ agent: 'atlas' }, null, ownAgent(shared))).toBe('Message Atlas…');
    // A private space, an unbound home or an older host without the field: the space's first agent.
    expect([ownAgent({ agents: ['nova'] }), ownAgent({ agents: ['nova'], agent: null }), ownAgent({ agents: [] }), ownAgent(undefined)]).toEqual(['nova', 'nova', undefined, undefined]);
  });
});
