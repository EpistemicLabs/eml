// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { Board, BoardTask, InboxItem } from '@/lib/task-board';
import { setTimeZoneForTest } from '@/lib/time-zone';
import { resetTaskBoardPage } from '@/stores/useTaskBoardPageStore';

import { InboxView, type UnreadProps } from './InboxView';

// The owner's move and the agent's check-back stand side by side.

const NOW = Date.parse('2026-11-19T10:35:00Z'); // Thu 19 Nov 2026, 10:35 UTC
const at = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2026, 10, day, hour, minute)).toISOString();
const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 'offer', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'acme-offer', status: 'active', parentId: null, updatedAt: at(19, 9),
  turn: 'needs_you', group: 'asked', coverage: { ok: false, group: 'ask' }, urgency: 0, important: false, sessionIds: ['s1'], working: false, nextRunAt: null, hasSchedule: false,
  owner: 'dev-user', delegate: 'nova', ...patch,
});
const item = (patch: Partial<InboxItem> = {}): InboxItem => ({
  key: 'task:offer@x', kind: 'do', space: 'main', title: 'acme-offer', text: 'Send the signed offer to Acme', since: at(19, 9), taskId: 'offer', sessionId: 's1', waitId: 's1', ...patch,
});
const board = (items: InboxItem[], tasks: BoardTask[] = [task()]): Board => ({
  at: new Date(NOW).toISOString(), viewer: 'dev-user', spaces: [{ id: 'main', name: 'Main', agents: ['nova'] }], projects: [{ spaceId: 'main', id: 'acme', name: 'Acme', goal: null }],
  tasks, inbox: items, snoozed: [], events: [], counts: { needsYou: items.length, inbox: items.length },
});
const unread: UnreadProps = { sessions: [], spaces: [], open: false, onToggle: () => {}, onOpen: () => {}, onMarkAllRead: () => {} };

function show(b: Board) {
  const onOpen = vi.fn<(i: InboxItem) => void>();
  const onOpenTask = vi.fn<(t: BoardTask) => void>();
  render(<InboxView board={b} now={NOW} compact={false} currentTaskId={null} unread={unread} onOpen={onOpen} onOpenTask={onOpenTask} />);
  return { onOpen, onOpenTask };
}
const row = (text: string) => screen.getByText(text).closest('button')!.parentElement!;

beforeEach(() => { setTimeZoneForTest('UTC'); resetTaskBoardPage(); });
afterEach(() => { cleanup(); setTimeZoneForTest(null); });

describe('a step that is the viewer\'s to take (do)', () => {
  it('reads Your move, and its row is one button that opens it', () => {
    const { onOpen } = show(board([item()]));
    const r = within(row('Send the signed offer to Acme'));
    expect(r.getByText('Your move')).toBeTruthy();
    fireEvent.click(r.getByRole('button'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ key: 'task:offer@x' }));
  });

  it('says when it is due: today, overdue, or the date', () => {
    show(board([
      item({ key: 'a', text: 'Today step', due: '2026-11-19' }),
      item({ key: 'b', text: 'Late step', due: '2026-11-17' }),
      item({ key: 'c', text: 'Later step', due: '2026-12-02' }),
      item({ key: 'd', text: 'Timed step', due: at(19, 17) }),
    ]));
    expect(within(row('Today step')).getByText('due today')).toBeTruthy();
    expect(within(row('Late step')).getByText('overdue')).toBeTruthy();
    expect(within(row('Later step')).getByText('due 2 Dec')).toBeTruthy();
    expect(within(row('Timed step')).getByText('due today 17:00')).toBeTruthy();
  });
});

describe('the check-back under an item', () => {
  it('names the agent and the time under any item of a task with a wake-up', () => {
    show(board([
      item({ checkBack: { at: at(20, 9), by: 'nova' } }),
      item({ key: 'q', kind: 'question', text: 'Which warehouse?', checkBack: { at: at(19, 15), by: 'nova' } }),
    ]));
    expect(within(row('Send the signed offer to Acme')).getByText('Nova checks back tomorrow 09:00')).toBeTruthy();
    expect(within(row('Which warehouse?')).getByText('Nova checks back 15:00')).toBeTruthy();
  });

  it('reads Reminder when the wake-up is the viewer\'s own', () => {
    show(board([item({ checkBack: { at: at(20, 9), by: 'dev-user' } })]));
    expect(within(row('Send the signed offer to Acme')).getByText('Reminder tomorrow 09:00')).toBeTruthy();
  });

  it('shows no clock line on an item of a task without a wake-up', () => {
    show(board([item()]));
    expect(within(row('Send the signed offer to Acme')).queryByText(/checks back|Reminder/)).toBeNull();
  });
});

describe('rows have no buttons', () => {
  it.each(['question', 'review', 'stopped', 'do', 'stalled'] as const)('a %s is one button that opens it', (kind) => {
    const { onOpen } = show(board([item({ kind, text: 'The row' })]));
    expect(within(row('The row')).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(within(row('The row')).getByRole('button'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind }));
  });

  it('a result in the FYI fold opens its task, a parked row its task', () => {
    const done = task({ id: 'check', title: 'morning-check', status: 'resolved', turn: 'done', checkpoint: 'none' });
    const { onOpen, onOpenTask } = show({ ...board([], [done]), snoozed: [item({ title: 'go-live', until: 'open' })] });
    for (const b of screen.getAllByRole('button', { name: 'Show' })) fireEvent.click(b);
    fireEvent.click(screen.getByRole('button', { name: /Morning check · done by nova/ }));
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ id: 'check' }));
    fireEvent.click(screen.getByRole('button', { name: /Go live/ }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ until: 'open' }));
    expect(screen.queryByRole('button', { name: /Bring back/ })).toBeNull();
  });
});

describe('an item whose wait has no readable time', () => {
  it.each([['no since', ''], ['a since that is no date', 'soon']])('shows every item, the one with %s last under No date', (_, since) => {
    show(board([
      item({ key: 'undated', text: 'Undated step', since }),
      item({ key: 'today', text: 'Today step' }),
      item({ key: 'undated-2', text: 'Second undated step', since }),
      item({ key: 'yesterday', text: 'Yesterday step', since: at(18, 9) }),
    ]));
    const shown = screen.getAllByText(/^(Today|Yesterday|No date|.* step)$/).map((e) => e.textContent);
    expect(shown).toEqual(['Today', 'Today step', 'Yesterday', 'Yesterday step', 'No date', 'Undated step', 'Second undated step']);
  });

  it.each(['list', 'Parked fold'])('keeps two waits of one task apart in the %s: without a time they share the item key, their wait ids differ', (place) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const waits = ['First', 'Second'].map((n) => item({ key: 'task:offer@', title: `${n}-undated`, text: `${n} undated step`, since: '', waitId: n }));
    if (place === 'list') {
      show(board(waits));
    } else {
      show({ ...board([]), snoozed: waits.map((i) => ({ ...i, until: 'open' })) });
      fireEvent.click(within(screen.getByText('Parked · 2').parentElement!).getByRole('button', { name: 'Show' }));
    }
    expect(screen.getAllByText(/^(First|Second)[- ]undated$/i)).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

it('says that a step has news since the question, in words, and nothing without any', () => {
  const news = { taskId: 'links', name: 'repair-the-links', text: 'The links work again', at: at(19, 9, 53) };
  show(board([item({ kind: 'question', text: 'Send the mail?', news }), item({ key: 'b', kind: 'question', text: 'Another one?' })]));
  expect(within(row('Send the mail?')).getByText('A step has news since then · Repair the links: "The links work again"')).toBeTruthy();
  expect(within(row('Another one?')).queryByText(/has news/)).toBeNull();
});
