// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { AllSession } from '@/components/sidebar/allSessions';
import type { Board, BoardTask, InboxItem } from '@/lib/task-board';
import { setTimeZoneForTest } from '@/lib/time-zone';
import { resetTaskBoardPage } from '@/stores/useTaskBoardPageStore';

import { askLine, firstOpenable, InboxView, inboxRows, isCurrent, kindOf, type RunningProps, seenKey, type UnreadProps } from './InboxView';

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
  at: new Date(NOW).toISOString(), viewer: 'dev-user', spaces: [{ id: 'main', name: 'Main', agents: ['nova'] }, { id: 'ebisu', name: 'Ebisu', agents: ['nova'] }],
  projects: [{ spaceId: 'main', id: 'acme', name: 'Acme', goal: null }],
  tasks, inbox: items, snoozed: [], events: [], counts: { needsYou: items.length, inbox: items.length },
});
const noUnread: UnreadProps = { sessions: [], open: false, onToggle: () => {}, onOpen: () => {}, onMarkAllRead: () => {} };
const noRunning: RunningProps = { rows: [], open: true, current: null, onToggle: () => {}, onOpen: () => {} };

function show(b: Board, patch: Partial<Parameters<typeof InboxView>[0]> = {}) {
  const onOpen = vi.fn<(i: InboxItem) => void>();
  const onSpace = vi.fn<(id: string | null) => void>();
  render(<InboxView board={b} rows={b.inbox} spaceId={null} onSpace={onSpace} now={NOW} compact={false} openTaskId={null} openAsk={null} openSessionId={null} seen={new Set()}
    unread={noUnread} running={noRunning} onOpen={onOpen} {...patch} />);
  return { onOpen, onSpace };
}
const row = (text: string) => screen.getByText(text).closest('button')!;

beforeEach(() => { setTimeZoneForTest('UTC'); resetTaskBoardPage(); });
afterEach(() => { cleanup(); setTimeZoneForTest(null); });

describe('the list\'s helpers', () => {
  it('names each kind in its colour; an unknown kind reads as a question', () => {
    expect(kindOf(item({ kind: 'question' }))).toEqual({ word: 'question', tone: 'you' });
    expect(kindOf(item({ kind: 'do' }))).toEqual({ word: 'Your move', tone: 'you' });
    expect(kindOf(item({ kind: 'review' }))).toEqual({ word: 'review', tone: 'review' });
    expect(kindOf(item({ kind: 'stopped' }))).toEqual({ word: 'stopped', tone: 'stopped' });
    expect(kindOf(item({ kind: 'stalled' }))).toEqual({ word: 'step stalled', tone: 'stopped' });
    expect(kindOf(item({ kind: 'later' as never }))).toEqual({ word: 'question', tone: 'you' });
  });

  it('keeps the items of the picked space, all without one, in the host\'s order', () => {
    const items = [item({ key: 'a' }), item({ key: 'b', space: 'ebisu' }), item({ key: 'c' })];
    expect(inboxRows(items, null).map((i) => i.key)).toEqual(['a', 'b', 'c']);
    expect(inboxRows(items, 'main').map((i) => i.key)).toEqual(['a', 'c']);
  });

  it('opens the first item whose task is on the board', () => {
    const items = [item({ key: 'gone', taskId: 'gone' }), item({ key: 'none', taskId: undefined }), item({ key: 'here' })];
    expect(firstOpenable(items, (id) => id === 'offer')?.key).toBe('here');
    expect(firstOpenable([item({ taskId: 'gone' })], () => false)).toBeNull();
  });

  it('marks the open row by its ask, so two waits of one task do not both light up; by its task without an ask', () => {
    const a = item({ waitId: 'w1' });
    const b = item({ waitId: 'w2' });
    expect(isCurrent(a, 'offer', 'w1')).toBe(true);
    expect(isCurrent(b, 'offer', 'w1')).toBe(false);
    expect(isCurrent(b, 'offer', null)).toBe(true);
    expect(isCurrent(a, null, null)).toBe(false);
  });

  it('puts the ask on one line without the host\'s "Review:"', () => {
    expect(askLine(item({ text: 'Review: the draft is ready' }))).toBe('the draft is ready');
    expect(askLine(item({ text: 'Which warehouse?' }))).toBe('Which warehouse?');
  });
});

describe('the list column', () => {
  it('is headed Inbox with the space filter, All spaces by default; picking a space hands it on', () => {
    const { onSpace } = show(board([item()]));
    expect(screen.getByRole('heading', { name: 'Inbox' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Space: All spaces' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Ebisu' }));
    expect(onSpace).toHaveBeenCalledWith('ebisu');
  });

  it.each(['question', 'review', 'stopped', 'do', 'stalled'] as const)('a %s is one row: the name, the ask, then a line with the kind chip, the mission in the middle and the date; it opens on click', (kind) => {
    const one = item({ kind, text: 'The row' });
    const { onOpen } = show(board([one]), { seen: new Set([seenKey(one)]) });
    const r = row('The row');
    const [name, ask, meta] = Array.from(r.children);
    expect(Array.from(meta.children).map((c) => c.textContent)).toEqual([kindOf(item({ kind })).word, 'Acme', '09:00']);
    expect(meta.children[0].className).toContain('rounded-full');
    expect(meta.children[1].className).toContain('justify-self-center');
    expect(name.textContent).toBe('Acme offer');
    expect(ask.textContent).toBe('The row');
    expect(name.className).toContain('line-clamp-2');
    expect(ask.className).toContain('line-clamp-2');
    fireEvent.click(r);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind }));
  });

  it('shows no due date, check-back, news, project, who or day headings on a row', () => {
    const news = { taskId: 'links', name: 'repair-the-links', text: 'The links work again', at: at(19, 9, 53) };
    show(board([item({ due: '2026-11-19', checkBack: { at: at(20, 9), by: 'nova' }, news }), item({ key: 'y', text: 'Yesterday step', since: at(18, 9) })]));
    expect(screen.queryByText(/due today|checks back|has news|Nova|^Today$|^Yesterday$/)).toBeNull();
  });

  it('dates a row with the date and time, never "yesterday" or a weekday, and names its space when the task has no mission', () => {
    show(board([item({ since: at(18, 17, 10) }), item({ key: 'b', taskId: 'loose', text: 'Loose step', since: at(16, 8) })], [task(), task({ id: 'loose', project: null })]));
    expect(within(row('Send the signed offer to Acme')).getByText('18 Nov 17:10')).toBeTruthy();
    expect(within(row('Loose step')).getByText('16 Nov 08:00')).toBeTruthy();
    expect(within(row('Loose step')).getByTitle('Mission: Main')).toBeTruthy();
  });

  it('has no FYI or Parked fold', () => {
    const done = task({ id: 'check', title: 'morning-check', status: 'resolved', turn: 'done', checkpoint: 'none' });
    show({ ...board([], [done]), snoozed: [item({ title: 'go-live', until: 'open' })] });
    expect(screen.queryByText(/FYI|Parked/)).toBeNull();
  });

  it('marks a row that was never open with the orange stripe, and a new ask on the same task as new again', () => {
    const old = item({ text: 'Seen ask', waitId: 'w1' });
    show(board([old, item({ key: 'b', text: 'Fresh ask', waitId: 'w2' })]), { seen: new Set([seenKey(old)]) });
    expect(row('Fresh ask').getAttribute('data-new')).toBe('true');
    expect(row('Fresh ask').className).toContain('shadow-inbox-new');
    expect(within(row('Fresh ask')).getByText('New:')).toBeTruthy();
    expect(row('Seen ask').getAttribute('data-new')).toBeNull();
    expect(row('Seen ask').className).not.toContain('shadow-inbox-new');
    expect(seenKey(old)).not.toBe(seenKey({ ...old, since: at(19, 10) }));
  });

  it('marks the open row', () => {
    show(board([item({ text: 'First', waitId: 'w1' }), item({ key: 'b', text: 'Second', waitId: 'w2' })]), { openTaskId: 'offer', openAsk: 'w2' });
    expect(row('Second').getAttribute('aria-current')).toBe('true');
    expect(row('First').getAttribute('aria-current')).toBeNull();
  });

  it('keeps two waits of one task apart: without a time they share the item key, their wait ids differ', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    show(board(['First', 'Second'].map((n) => item({ key: 'task:offer@', title: `${n}-undated`, text: `${n} undated step`, since: '', waitId: n }))));
    expect(screen.getAllByText(/^(First|Second) undated step$/)).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('says Nothing needs you when empty, with the unread answers counted', () => {
    show(board([]));
    expect(screen.getByText('Nothing needs you')).toBeTruthy();
    expect(screen.getByText('New questions and results land here.')).toBeTruthy();
    cleanup();
    const session = { id: 's9', name: 'Morning digest', spaceId: 'main' } as unknown as AllSession;
    show(board([]), { unread: { ...noUnread, sessions: [session] } });
    expect(screen.getByText('1 session answered since you last looked.')).toBeTruthy();
  });

  it('pins Running under the list', () => {
    show(board([item()]));
    const list = screen.getByRole('navigation', { name: 'Inbox list' });
    expect(within(list).getByRole('complementary', { name: 'Running' })).toBeTruthy();
  });
});
