// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { BoardTask } from '@/lib/task-board';
import { setTimeZoneForTest } from '@/lib/time-zone';
import type { WorkingRow } from '@/lib/working-now';

import { NextRuns, Running, runLine } from './WorkingNow';

const row = (patch: Partial<WorkingRow> = {}): WorkingRow => ({
  key: 'w', sessionId: 'w', task: undefined, letter: 'A', agent: 'Atlas', name: 'Grade the batches', where: 'Main · UI',
  kind: 'worker', since: '2026-02-01T11:00:00.000Z', step: 'Grading the batches', waiting: null, command: null, ...patch,
});
const now = Date.parse('2026-02-01T11:05:00.000Z');
const noop = () => {};
const show = (rows: WorkingRow[], patch: Partial<Parameters<typeof Running>[0]> = {}) =>
  render(<Running rows={rows} current={null} onOpen={noop} {...patch} />);

beforeEach(() => setTimeZoneForTest('UTC'));
afterEach(cleanup);

describe('Running', () => {
  it('is headed Running with its count, always in view: no Hide or Show', () => {
    show([row({ key: 'a' }), row({ key: 'b' }), row({ key: 'c' })]);
    const heading = screen.getByRole('heading', { name: 'Running' });
    expect(heading.nextElementSibling?.textContent).toBe('3');
    expect(heading.closest('header')!.className).toContain('h-(--size-v2-band)');
    expect(screen.queryByRole('button', { name: /^(Hide|Show) running$/ })).toBeNull();
  });

  it('lays a row out on one line: the agent (no working dot), the task, the space; agent, where and kind in its tooltip', () => {
    show([row({ task: { spaceName: 'Main' } as never })]);
    const r = screen.getByText('Grade the batches').closest('button')!;
    expect(r.className).toContain('grid-cols-(--grid-inbox-run)');
    expect(r.className).toContain('h-(--size-v2-run-row)');
    const [tile, name, space] = Array.from(r.children);
    expect(tile.getAttribute('aria-label')).toBe('Atlas, working');
    // Every row under Running works: no pulsing dot on its tile.
    expect(tile.getAttribute('data-working')).toBeNull();
    expect(tile.textContent).toBe('A');
    expect(name.textContent).toBe('Grade the batches');
    expect(space.textContent).toBe('Main');
    expect(r.title).toBe('Atlas · Main · UI · worker');
  });

  it('drops the time, the status line and the kind icon from a row; a run on another cockpit names whose', () => {
    const command = { label: 'Waiting for a command', description: 'Run the tests', since: '2026-02-01T10:53:00.000Z' };
    show([row({ key: 'a' }), row({ key: 'm', kind: 'member', member: 'lasse' }), row({ key: 'c', command, waiting: 'Waiting for 2 subagents' })]);
    expect(screen.queryByText('5 min')).toBeNull();
    expect(screen.queryByText('Grading the batches')).toBeNull();
    expect(screen.queryByText(/Waiting for/)).toBeNull();
    expect(screen.queryByText("Lasse's cockpit")).toBeNull();
    expect(screen.queryByTitle('Worker')).toBeNull();
    // Where the session sits stands in for the space when it has no task.
    expect(screen.getAllByText('Main · UI')).toHaveLength(2);
    expect(screen.getByText('Lasse · Main · UI')).toBeTruthy();
  });

  it('says that no agent works, without next runs', () => {
    show([]);
    expect(screen.getByText('No agent is working')).toBeTruthy();
    expect(screen.queryByText(/Next run/)).toBeNull();
  });

  it('opens a row and marks the open one', () => {
    const onOpen = vi.fn();
    show([row({ key: 'a', name: 'First' }), row({ key: 'b', name: 'Second' })], { onOpen, current: 'b' });
    expect(screen.getByText('Second').closest('button')!.getAttribute('aria-current')).toBe('true');
    expect(screen.getByText('First').closest('button')!.getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByText('First'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ key: 'a' }));
  });
});

const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'ops', title: 'mail-ops-start-day', status: 'active', parentId: null, updatedAt: '2026-02-01T08:00:00.000Z',
  turn: 'agent_scheduled', group: 'scheduled', coverage: { ok: true, group: 'scheduled' }, urgency: 0, important: false, sessionIds: [], working: false,
  nextRunAt: '2026-02-01T13:00:00.000Z', hasSchedule: true, schedule: { crons: ['0 13 * * *'] }, owner: 'dev-user', agent: 'atlas', mode: 'autonomous', ...patch,
} as BoardTask);

describe('runLine', () => {
  it('says when and which agent: the time today, the date and time on another day, only the time without an agent', () => {
    expect(runLine(task(), now)).toBe('13:00 · Atlas');
    expect(runLine(task({ nextRunAt: '2026-02-02T08:00:00.000Z', agent: 'otto', mode: 'autonomous' }), now)).toBe('2 Feb 08:00 · Otto');
    expect(runLine(task({ agent: undefined, mode: 'with_you' }), now)).toBe('13:00');
  });
});

describe('NextRuns', () => {
  const tasks = ['a', 'b', 'c', 'd'].map((id, i) => task({ id, title: `run-${id}`, nextRunAt: `2026-02-01T1${3 + i}:00:00.000Z` }));

  it('shows the three soonest on one line each: a dotted ring, the task, when and which agent; the band counts all, no due, no repeats', () => {
    render(<NextRuns tasks={tasks} now={now} current={null} onOpen={noop} />);
    const fold = screen.getByRole('complementary', { name: 'Next runs' });
    const heading = within(fold).getByRole('heading', { name: 'Next runs' });
    expect(heading.closest('header')!.textContent).toBe('Next runs4');
    expect(within(fold).queryByText('Run d')).toBeNull();
    const r = within(fold).getByText('Run a').closest('button')!;
    expect(r.className).toContain('grid-cols-(--grid-inbox-run)');
    expect(r.querySelector('svg')!.getAttribute('data-kind')).toBe('planned');
    expect(within(r).getByText('13:00 · Atlas').tagName).toBe('TIME');
    expect(r.title).toBe('Main · Repeats every day at 13:00');
    expect(within(fold).queryByText(/due|every day/)).toBeNull();
  });

  it('has All schedules in its band only when the page gives a way there', () => {
    const onAll = vi.fn();
    render(<NextRuns tasks={tasks} now={now} current={null} onOpen={noop} />);
    expect(screen.queryByRole('button', { name: /All schedules/ })).toBeNull();
    cleanup();
    render(<NextRuns tasks={tasks} now={now} current={null} onOpen={noop} onAllSchedules={onAll} />);
    fireEvent.click(screen.getByRole('button', { name: 'All schedules' }));
    expect(onAll).toHaveBeenCalled();
  });

  it('opens a row, marks the open one, and says when nothing is scheduled', () => {
    const onOpen = vi.fn();
    render(<NextRuns tasks={tasks} now={now} current="b" onOpen={onOpen} />);
    expect(screen.getByText('Run b').closest('button')!.getAttribute('aria-current')).toBe('true');
    fireEvent.click(screen.getByText('Run a'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
    cleanup();
    render(<NextRuns tasks={[]} now={now} current={null} onOpen={noop} />);
    expect(screen.getByText('Nothing scheduled')).toBeTruthy();
  });
  it('folds Running and Next runs in the Inbox column, keeps the count, and remembers it for this cockpit', () => {
    localStorage.removeItem('cockpit-inbox-run-folds');
    render(<><Running rows={[row({ key: 'a' })]} current={null} onOpen={() => {}} foldable /><NextRuns tasks={[]} now={Date.now()} current={null} onOpen={() => {}} foldable /></>);
    const toggle = screen.getByRole('button', { name: /Running/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: /Running/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Grade the batches')).toBeNull();
    expect(screen.getByRole('button', { name: /Running/ }).textContent).toContain('1');
    expect(JSON.parse(localStorage.getItem('cockpit-inbox-run-folds')!)).toEqual(['running']);
  });
});
