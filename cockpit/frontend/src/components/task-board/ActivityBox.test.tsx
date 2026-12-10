// @vitest-environment jsdom
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { type BoardTask, type InboxItem, nextLine, nowLine, panelBar } from '@/lib/task-board';
import { setTimeZoneForTest } from '@/lib/time-zone';

import { ActivityBox, askParts } from './ActivityBox';

const NOW = Date.parse('2026-12-04T05:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const task = (patch: Partial<BoardTask>): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'task', status: 'active', parentId: null, updatedAt: null,
  turn: null, coverage: { ok: false, group: 'mine' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, ...patch,
});
const item = (patch: Partial<InboxItem>): InboxItem => ({ key: 'k', kind: 'question', space: 'main', title: 'task', text: 'Go?', since: ago(10), taskId: 't', waitId: 'w', ...patch });

beforeAll(() => setTimeZoneForTest('Asia/Bangkok'));
afterAll(() => setTimeZoneForTest(null));
afterEach(cleanup);

describe('nowLine', () => {
  it('says who works on it and where; a silent run since when', () => {
    const run = { id: 'r', member: 'lasse', agent: 'atlas', state: 'running' as const, lastActivityAt: ago(5), here: true };
    expect(nowLine(task({ turn: 'agent_working', agent: 'nova', mode: 'autonomous', runs: [run] }), 'dominik', NOW)).toMatchObject({ text: 'Atlas is working on it', time: null });
    expect(nowLine(task({ turn: 'agent_working', runs: [{ ...run, here: false }] }), 'dominik', NOW)).toMatchObject({ text: 'Atlas is working on it', time: "on Lasse's cockpit" });
    expect(nowLine(task({ turn: 'agent_working', group: 'stale', runs: [{ ...run, state: 'stale' }] }), 'dominik', NOW))
      .toMatchObject({ text: 'Atlas has gone silent', time: 'since 11:55', note: 'It may have crashed: open it or run it again.' });
  });

  it('says whom a wait is on, since when, and puts the check-back into next', () => {
    const t = task({ turn: 'waiting_on_others', agent: 'atlas', mode: 'autonomous', nextRunAt: '2026-12-05T02:00:00Z', waitingOn: { who: 'lasse', kind: 'question', why: 'Skip test 0.2?', since: '2026-12-03T06:23:00Z' } });
    const now = nowLine(t, 'dominik', NOW);
    expect(now).toEqual({ text: 'Atlas waits on lasse', time: 'since 3 Dec 13:23', note: 'Skip test 0.2?.', look: 'Atlas checks back 5 Dec 09:00' });
    expect(nextLine({ statusLine: { now: 'Ready', next: 'Dominik: say yes', at: ago(60) } }, now.look)).toBe('Dominik: say yes · Atlas checks back 5 Dec 09:00');
    expect(nowLine(task({ turn: 'waiting_on_others', owner: 'dominik', waitingOn: { who: 'dominik', kind: 'outside', why: 'Kevin signs' } }), 'dominik', NOW)).toMatchObject({ text: 'Waits: Kevin signs' });
    expect(nowLine(task({ turn: 'waiting_on_others', owner: 'dominik', waitingOn: { who: 'dominik', kind: 'outside' } }), 'dominik', NOW).text).toBe('Waiting on someone outside');
  });

  it('heads a kept wait that names another task with that task, the why under it', () => {
    const blocker = task({ id: 'b', title: 'pin-op-log-replay-before-schema-22' });
    const t = task({ turn: 'waiting_on_others', agent: 'motti', mode: 'autonomous', owner: 'dominik', waitingOn: { who: 'dominik', kind: 'outside', why: 'PHASE 2 only: pin-op-log-replay-before-schema-22 must land first' } });
    const line = nowLine(t, 'dominik', NOW, null, [t, blocker]);
    expect(line).toMatchObject({ text: 'Waits on', blocking: expect.objectContaining({ id: 'b' }), note: 'PHASE 2 only: pin-op-log-replay-before-schema-22 must land first.' });
    expect(line.text).not.toContain('someone outside');
  });

  it('says a parked task comes back, and by whom it is parked', () => {
    expect(nowLine(task({ turn: 'parked' }), 'dominik', NOW, '2026-12-08T02:00:00Z')).toMatchObject({ text: 'Parked', time: 'back 8 Dec 09:00' });
    expect(nowLine(task({ turn: 'parked', waitingOn: { who: 'lasse' } }), 'dominik', NOW, 'open')).toMatchObject({ text: 'Parked by lasse', time: 'no date' });
  });

  it('says how a closed task ended and when', () => {
    expect(nowLine(task({ status: 'resolved', closedAt: '2026-12-03T10:40:00Z' }), 'dominik', NOW)).toEqual({ text: 'Done', time: '3 Dec 17:40' });
    expect(nowLine(task({ status: 'superseded' }), 'dominik', NOW)).toEqual({ text: 'Replaced', time: null });
  });

  it('says the board\'s sentence otherwise: an undo while switching the mode, a routine, its steps', () => {
    expect(nowLine(task({ agent: 'nova', mode: 'autonomous', pending: { opId: 'o', kind: 'mode', undoUntil: ago(-1) } }), 'dominik', NOW).text).toBe('Autonomous: Nova works on it on its own. You can undo this for a few seconds');
    expect(nowLine(task({ turn: 'agent_scheduled', group: 'steps', steps: { covered: true, open: [{ id: 'a', name: 'A', how: 'working', who: 'atlas' }] } }), 'dominik', NOW).text).toBe('Waiting on sub-task “A” · Atlas working');
    const routine = nowLine(task({ turn: 'agent_scheduled', group: 'routine', agent: 'otto', mode: 'autonomous', hasSchedule: true, schedule: { crons: ['0 8 * * 1-5'], at: '2026-12-05T01:00:00Z' }, nextRunAt: '2026-12-05T01:00:00Z' }), 'dominik', NOW);
    // Its sentence says the next run: no second time in next.
    expect(routine.text).toMatch(/^Repeats/);
    expect(routine.look).toBeUndefined();
  });

  it('adds a wake-up to next where the sentence does not say it', () => {
    const t = task({ turn: 'needs_you', group: 'own', schedule: { at: '2026-12-05T02:00:00Z', by: 'nova' } });
    expect(nowLine(t, 'dominik', NOW).look).toBe('Nova checks back 5 Dec 09:00');
    expect(nextLine({}, undefined)).toBeNull();
  });
});

describe('askParts', () => {
  it('splits several questions and drops a review prefix', () => {
    expect(askParts('Which address? · Which tone?')).toEqual(['Which address?', 'Which tone?']);
    expect(askParts('Review: three mails built')).toEqual(['three mails built']);
  });
});

describe('the activity box', () => {
  const box = (t: BoardTask, ask: { item: InboxItem; parked: boolean } | null, extra: Partial<Parameters<typeof ActivityBox>[0]> = {}) => {
    const onAct = vi.fn(async () => {});
    render(<ActivityBox task={t} viewer="dominik" now={NOW} ask={ask} bar={t.status === 'active' || t.status === 'planned' ? panelBar(t, ask, 'dominik', NOW) : null} busy={false} onAct={onAct} parkedAt={null} commandNote={null} {...extra} />);
    return { region: screen.getByRole('region', { name: 'Activity' }), onAct };
  };

  const tone = (region: HTMLElement) => region.getAttribute('data-tone');
  const points = (region: HTMLElement) => [...region.querySelector('ol')!.children].map((li) => li.textContent);

  it('is green with what is asked and the buttons on the now step; what the main one does is the next step', () => {
    const { region } = box(task({ agent: 'atlas', mode: 'autonomous', group: 'asked', turn: 'needs_you', statusLine: { now: 'Test 0.1 passed.', next: '', at: ago(30) } }), { item: item({ text: 'Refund, or a new tent?' }), parked: false });
    expect(tone(region)).toBe('you');
    expect(region.className).toContain('bg-(--color-v2-you-tint)');
    expect(region.className).not.toContain('border');
    expect(within(region).getByText('Waiting for your answer').className).toContain('text-you-ink');
    expect(within(region).getByText('Refund, or a new tent?')).toBeTruthy();
    expect(within(region).getAllByRole('button').map((b) => b.textContent)).toEqual(['Let Atlas decide', 'Got it', 'Park ▾']);
    expect(within(region).getByRole('button', { name: 'Got it' }).getAttribute('title')).toBe('Takes task out of Inbox');
    expect(within(region).getByRole('button', { name: 'Got it' }).getAttribute('aria-description')).toBe('Takes task out of Inbox');
    expect(points(region)).toEqual([
      '11:30 · Test 0.1 passed.',
      'Waiting for your answer · since 11:50Refund, or a new tent?Let Atlas decideGot itPark ▾',
      'Next · Write your answer in the chat.',
    ]);
    expect(region.querySelector('[aria-current="step"] svg')?.getAttribute('data-kind')).toBe('you');
    expect(screen.queryByText(/^Let Atlas decide:|^Got it:/)).toBeNull();
  });

  it('lists several questions by number', () => {
    const { region } = box(task({ group: 'asked', turn: 'needs_you' }), { item: item({ text: 'Which address? · Which tone?' }), parked: false });
    expect(within(within(region).getByRole('list', { name: 'Questions' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Which address?', 'Which tone?']);
  });

  it('is red when the agent stopped: the stopped tint, its ink and icon, not the green of waits for you', () => {
    const t = task({ agent: 'otto', mode: 'autonomous', group: 'failed', turn: 'needs_you', waitingOn: { who: 'dominik', kind: 'stopped' } });
    const { region } = box(t, { item: item({ kind: 'stopped', text: 'Stopped while fetching stock: API timeout.' }), parked: false });
    expect(tone(region)).toBe('stopped');
    expect(region.className).toContain('bg-(--color-v2-stopped-tint)');
    expect(region.className).not.toContain('you');
    expect(within(region).getByText('Stopped').className).toContain('text-stopped-ink');
    expect(region.querySelector('[aria-current="step"] svg')?.getAttribute('data-kind')).toBe('stopped');
  });

  it('is red for a stalled step with Start', () => {
    const { region } = box(task({ turn: 'needs_you' }), { item: item({ kind: 'stalled', text: 'Step "Run the test" has nobody on it.' }), parked: false });
    expect(tone(region)).toBe('stopped');
    expect(within(region).getByText('A sub-task is stalled')).toBeTruthy();
    expect(within(region).getByRole('button', { name: 'Start' })).toBeTruthy();
  });

  it('is green for a task nobody started, with Start and its effect as next', () => {
    const { region } = box(task({ status: 'planned', turn: 'needs_you', place: 'not_started' }), null);
    expect(tone(region)).toBe('you');
    expect(within(region).getByText('Not started')).toBeTruthy();
    expect(within(region).getByRole('button', { name: 'Start' })).toBeTruthy();
    expect(points(region).at(-1)).toBe('Next · Asks for the goal, then who works on it.');
  });

  it('is red when nobody is on it, with the reason alpha gives and no new button', () => {
    const { region } = box(task({ turn: 'needs_you', place: 'nobody', group: 'nobody', reason: 'no_owner' }), null);
    expect(tone(region)).toBe('stopped');
    expect(within(region).getByText('Nobody on it')).toBeTruthy();
    expect(within(region).getByText('Nobody owns it: claim it or drop it.')).toBeTruthy();
    expect(within(region).queryAllByRole('button')).toEqual([]);
    expect(points(region).at(-1)).toMatch(/^Next · Nobody can move it as it stands/);
  });

  it('is green while a channel waits for the OK, with Allow right there', () => {
    const { region } = box(task({ turn: 'agent_scheduled', group: 'routine', agent: 'otto', mode: 'autonomous', hasSchedule: true, needsOk: true }), null);
    expect(tone(region)).toBe('you');
    expect(within(region).getByText('Waiting for your OK')).toBeTruthy();
    expect(within(region).getByText(/until you allow them\.$/)).toBeTruthy();
    expect(within(region).getByRole('button', { name: 'Allow' })).toBeTruthy();
    expect(points(region).at(-1)).toBe('Next · Its messages wake the task from now on, and its repeating times and Run now go on.');
  });

  it('is grey for a parked ask, with Resume', async () => {
    const { region, onAct } = box(task({ turn: 'parked' }), { item: item({}), parked: true });
    expect(tone(region)).toBe('quiet');
    expect(region.className).toContain('bg-(--color-v2-band)');
    fireEvent.click(within(region).getByRole('button', { name: 'Resume' }));
    expect(onAct).toHaveBeenCalledWith({ kind: 'bring_back' });
  });

  it('draws happened, now and next; a task without a handoff has no happened point', () => {
    const t = task({ turn: 'agent_working', agent: 'nova', mode: 'autonomous', runs: [{ id: 'r', member: 'dominik', agent: 'nova', state: 'running', lastActivityAt: ago(1), here: true }],
      statusLine: { now: 'Day 6 of 14, split even.', next: 'Nova: report on 12 Dec', at: ago(80) } });
    const { region } = box(t, null, { commandNote: 'A command is still running (export, 4 min); the session continues when it finishes.' });
    expect(points(region)).toEqual(['10:40 · Day 6 of 14, split even.', 'Nova is working on itA command is still running (export, 4 min); the session continues when it finishes.', 'Next · Nova: report on 12 Dec']);
    expect(region.querySelector('[aria-current="step"] svg')?.getAttribute('data-kind')).toBe('working');
    cleanup();
    const quiet = box(task({ turn: 'agent_working', agent: 'nova', mode: 'autonomous' }), null).region;
    expect(points(quiet)).toHaveLength(1);
  });

  it('shows a held review as grey, without asking the viewer', () => {
    const { region } = box(task({ turn: 'agent_scheduled', group: 'steps', heldReview: true, steps: { covered: true, open: [{ id: 'a', name: 'A', how: 'working', who: 'atlas' }] } }), null);
    expect(tone(region)).toBe('quiet');
    expect(within(region).queryByText(/your review/)).toBeNull();
  });

  it('on a closed task from Board.closed shows only now, its outcome and the Reopen part', () => {
    const t = task({ status: 'resolved', turn: 'done', closedAt: '2026-12-03T10:40:00Z', outcome: 'Three mails built' });
    const { region } = box(t, null, { closedPart: <button type="button">Reopen</button> });
    expect(points(region)).toEqual(['Done · 3 Dec 17:40 · Three mails builtReopen']);
    expect(within(region).getByRole('button', { name: 'Reopen' })).toBeTruthy();
  });
});
