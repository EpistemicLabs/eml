// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { AllSession } from '@/components/sidebar/allSessions';
import type { Board, BoardTask, InboxItem } from '@/lib/task-board';
import { setTimeZoneForTest } from '@/lib/time-zone';
import { resetTaskBoardPage } from '@/stores/useTaskBoardPageStore';

import { askLine, firstOpenable, InboxView, inboxRows, isCurrent, kindOf, reasonOf, type RunningProps, seenKey, type UnreadProps } from './InboxView';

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
    expect(kindOf(item({ kind: 'question' }))).toEqual({ word: 'Question', tone: 'you' });
    expect(kindOf(item({ kind: 'do' }))).toEqual({ word: 'Your move', tone: 'move' });
    expect(kindOf(item({ kind: 'review' }))).toEqual({ word: 'Review', tone: 'review' });
    expect(kindOf(item({ kind: 'stopped' }))).toEqual({ word: 'Stopped', tone: 'stopped' });
    expect(kindOf(item({ kind: 'stalled' }))).toEqual({ word: 'Stalled', tone: 'stopped' });
    expect(kindOf(item({ kind: 'later' as never }))).toEqual({ word: 'Question', tone: 'you' });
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

  it('gives a stalled step\'s reason without "Step <name> stalled:", a quiet one as "No activity for …"', () => {
    const stalled = (text: string) => item({ kind: 'stalled', title: 'check-the-links', text });
    expect(reasonOf(stalled('Step check-the-links stalled: nothing happened on it for 25 h, and nothing will start it.'))).toBe('No activity for 25h');
    expect(reasonOf(stalled('Step check-the-links stalled: nothing happened on it for 3 days, and nothing will start it.'))).toBe('No activity for 3 days');
    expect(reasonOf(stalled('Step check-the-links stalled: it was due 2026-11-12 and is still open.'))).toBe('It was due 2026-11-12 and is still open.');
    expect(reasonOf(stalled('Step other name stalled: something new.'))).toBe('Something new.');
    expect(reasonOf(item({ kind: 'review', text: 'Review: the draft is ready' }))).toBe('the draft is ready');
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

  it.each(['question', 'review', 'stopped', 'do', 'stalled'] as const)('a %s is one row: its icon, the name with the time, then the kind word and the reason; it opens on click', (kind) => {
    const one = item({ kind, text: 'The row' });
    const { onOpen } = show(board([one]), { seen: new Set([seenKey(one)]) });
    const r = within(screen.getByRole('navigation', { name: 'Inbox list' })).getByRole('button', { name: /Acme offer/ });
    expect(r.className).toContain('grid-cols-(--grid-inbox-row)');
    const [icon, name, time, line] = Array.from(r.children);
    expect(icon.getAttribute('data-tone')).toBe(kindOf(item({ kind })).tone);
    expect(icon.textContent).toBe({ you: '?', review: '✓', move: '→', stopped: '!' }[kindOf(item({ kind })).tone]);
    expect(icon.className).toMatch(/size-7 .*rounded-lg/);
    // Review and Your move: ink on white with a hairline, so they stand out on a hovered or open row; ? and ! on their tint.
    const neutral = ['review', 'move'].includes(kindOf(item({ kind })).tone);
    expect(icon.className.includes('border border-border bg-card text-foreground')).toBe(neutral);
    expect(/bg-\(--color-v2-(you|stopped)-tint\)/.test(icon.className)).toBe(!neutral);
    expect(name.textContent).toBe('Acme offer');
    expect(name.className).toContain('truncate');
    expect(name.className).not.toContain('line-clamp');
    expect(name.className).toContain('font-medium');
    expect(name.className).toContain('text-foreground');
    expect(time.textContent).toBe('09:00');
    expect(time.tagName).toBe('TIME');
    // The time's own column over both lines: neither the title nor the grey line runs under it.
    expect(time.className).toMatch(/col-start-3 row-span-2 .*self-start text-right/);
    expect(time.className).not.toContain('group-aria');
    expect(name.className).toContain('col-start-2');
    expect(line.className).toContain('col-start-2');
    expect(icon.className).toContain('row-span-2');
    expect(time.className).toContain('text-(--color-v2-faint)');
    expect(line.textContent).toBe(`${kindOf(item({ kind })).word} · The row`);
    expect(line.className).toMatch(/truncate.*text-\(--color-v2-faint\)/);
    expect(line.querySelector('b')!.textContent).toBe(kindOf(item({ kind })).word);
    expect(line.querySelector('b')!.className).toBe('font-medium text-muted-foreground');
    fireEvent.click(r);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind }));
  });

  it('reads a stalled step without its title again', () => {
    show(board([item({ kind: 'stalled', title: 'check-the-links', text: 'Step check-the-links stalled: nothing happened on it for 25 h, and nothing will start it.' })]));
    expect(row('· No activity for 25h').textContent).toContain('Stalled · No activity for 25h');
    expect(screen.queryByText(/Step check-the-links stalled/)).toBeNull();
  });

  it('shows no mission and no chip on a row', () => {
    show(board([item()]));
    const r = row('· Send the signed offer to Acme');
    expect(within(r).queryByText('Acme')).toBeNull();
    expect(within(r).queryByTitle(/Mission/)).toBeNull();
    expect(r.querySelector('.rounded-full')).toBeNull();
  });

  it('shows no due date, check-back, news, project, who or day headings on a row', () => {
    const news = { taskId: 'links', name: 'repair-the-links', text: 'The links work again', at: at(19, 9, 53) };
    show(board([item({ due: '2026-11-19', checkBack: { at: at(20, 9), by: 'nova' }, news }), item({ key: 'y', text: 'Yesterday step', since: at(18, 9) })]));
    expect(screen.queryByText(/due today|checks back|has news|Nova|^Today$|^Yesterday$/)).toBeNull();
  });

  it('dates a row with today\'s time, else only the date, never "yesterday" or a weekday', () => {
    show(board([item({ since: at(18, 17, 10) }), item({ key: 'b', taskId: 'loose', text: 'Loose step', since: at(16, 8) }), item({ key: 'c', taskId: 'old', text: 'Old step', since: '2025-12-03T09:00:00Z' }), item({ key: 'd', text: 'Today step', since: at(19, 8, 5) })],
      [task(), task({ id: 'loose', project: null }), task({ id: 'old' })]));
    expect(within(row('· Send the signed offer to Acme')).getByText('18 Nov')).toBeTruthy();
    expect(within(row('· Loose step')).getByText('16 Nov')).toBeTruthy();
    expect(within(row('· Old step')).getByText('3 Dec 2025')).toBeTruthy();
    expect(within(row('· Today step')).getByText('08:05')).toBeTruthy();
  });

  it('has no FYI or Parked fold', () => {
    const done = task({ id: 'check', title: 'morning-check', status: 'resolved', turn: 'done', checkpoint: 'none' });
    show({ ...board([], [done]), snoozed: [item({ title: 'go-live', until: 'open' })] });
    expect(screen.queryByText(/FYI|Parked/)).toBeNull();
  });

  it('shows nothing for a row that was never open (no dot, no stripe, the same title), but keeps it marked; a new ask on the same task is new again', () => {
    const old = item({ text: 'Seen ask', waitId: 'w1' });
    show(board([old, item({ key: 'b', text: 'Fresh ask', waitId: 'w2' })]), { seen: new Set([seenKey(old)]) });
    const fresh = row('· Fresh ask');
    const seen = row('· Seen ask');
    expect(fresh.getAttribute('data-new')).toBe('true');
    expect(seen.getAttribute('data-new')).toBeNull();
    expect(within(fresh).getByText('Acme offer').className).toBe(within(seen).getByText('Acme offer').className);
    expect(fresh.className).toBe(seen.className);
    expect(fresh.children).toHaveLength(seen.children.length);
    expect(within(fresh).queryByText('New:')).toBeNull();
    for (const r of [fresh, seen]) expect(r.className).not.toMatch(/shadow-|border-b/);
    expect(seenKey(old)).not.toBe(seenKey({ ...old, since: at(19, 10) }));
  });

  it('marks the open row', () => {
    show(board([item({ text: 'First', waitId: 'w1' }), item({ key: 'b', text: 'Second', waitId: 'w2' })]), { openTaskId: 'offer', openAsk: 'w2' });
    expect(row('· Second').getAttribute('aria-current')).toBe('true');
    expect(row('· First').getAttribute('aria-current')).toBeNull();
    expect(row('· Second').className).toMatch(/px-3\.5 py-2\.5 .*hover:bg-muted\/40 aria-\[current=true\]:bg-muted\/60/);
  });

  it('keeps two waits of one task apart: without a time they share the item key, their wait ids differ', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    show(board(['First', 'Second'].map((n) => item({ key: 'task:offer@', title: `${n}-undated`, text: `${n} undated step`, since: '', waitId: n }))));
    expect(screen.getAllByText(/^· (First|Second) undated step$/)).toHaveLength(2);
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
