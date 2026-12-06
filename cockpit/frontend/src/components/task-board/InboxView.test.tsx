// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { AllSession } from '@/components/sidebar/allSessions';
import type { Board, BoardTask, InboxItem } from '@/lib/task-board';
import { setTimeZoneForTest } from '@/lib/time-zone';
import { resetTaskBoardPage } from '@/stores/useTaskBoardPageStore';

import { askLine, kindOf, needOf } from './InboxRow';
import { firstOpenable, InboxView, inboxRows, isCurrent, type NextRunsProps, type RunningProps, seenKey, type UnreadProps } from './InboxView';

const NOW = Date.parse('2026-11-19T10:35:00Z'); // Thu 19 Nov 2026, 10:35 UTC
const at = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2026, 10, day, hour, minute)).toISOString();
const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 'offer', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'acme-offer', status: 'active', parentId: null, updatedAt: at(19, 9),
  turn: 'needs_you', group: 'asked', coverage: { ok: false, group: 'ask' }, urgency: 0, important: false, sessionIds: ['s1'], working: false, nextRunAt: null, hasSchedule: false,
  owner: 'dev-user', delegate: 'nova', ...patch,
});
const item = (patch: Partial<InboxItem> = {}): InboxItem => ({
  key: 'task:offer@x', kind: 'question', space: 'main', title: 'acme-offer', text: 'Send the signed offer to Acme', since: at(19, 9), taskId: 'offer', sessionId: 's1', waitId: 's1', ...patch,
});
const board = (items: InboxItem[], tasks: BoardTask[] = [task()]): Board => ({
  at: new Date(NOW).toISOString(), viewer: 'dev-user', spaces: [{ id: 'main', name: 'Main', agents: ['nova'] }, { id: 'ebisu', name: 'Ebisu', agents: ['nova'] }],
  projects: [{ spaceId: 'main', id: 'acme', name: 'Acme', goal: null }],
  tasks, inbox: items, snoozed: [], events: [], counts: { needsYou: items.length, inbox: items.length },
});
const noUnread: UnreadProps = { sessions: [], open: false, onToggle: () => {}, onOpen: () => {}, onMarkAllRead: () => {} };
const noRunning: RunningProps = { rows: [], current: null, onOpen: () => {} };
const noNext: NextRunsProps = { tasks: [], current: null, onOpen: () => {} };

function show(b: Board, patch: Partial<Parameters<typeof InboxView>[0]> = {}) {
  const onOpen = vi.fn<(i: InboxItem) => void>();
  const onSpace = vi.fn<(id: string | null) => void>();
  render(<InboxView board={b} rows={b.inbox} spaceId={null} onSpace={onSpace} now={NOW} compact={false} openTaskId={null} openAsk={null} openSessionId={null} seen={new Set()}
    unread={noUnread} running={noRunning} next={noNext} onOpen={onOpen} {...patch} />);
  return { onOpen, onSpace };
}
const row = (text: string) => screen.getByText(text).closest('button')!;

beforeEach(() => { setTimeZoneForTest('UTC'); resetTaskBoardPage(); });
afterEach(() => { cleanup(); setTimeZoneForTest(null); });

describe('the list\'s helpers', () => {
  it('gives each kind its sign and what it needs; a question its own text; an unknown kind reads as a question', () => {
    expect(kindOf(item({ kind: 'question' }))).toEqual({ glyph: '?', tone: 'you', need: null });
    expect(kindOf(item({ kind: 'do' }))).toEqual({ glyph: '→', tone: 'neutral', need: 'Start it or hand it to an agent' });
    expect(kindOf(item({ kind: 'review' }))).toEqual({ glyph: '✓', tone: 'neutral', need: 'Check the result and close it' });
    expect(kindOf(item({ kind: 'stopped' }))).toEqual({ glyph: '!', tone: 'stopped', need: 'Look at why the agent stopped' });
    expect(kindOf(item({ kind: 'stalled' }))).toEqual({ glyph: '!', tone: 'stopped', need: 'Restart, hand over or close the step' });
    expect(kindOf(item({ kind: 'contact' }))).toEqual({ glyph: '+', tone: 'neutral', need: 'Create a task, add it to one or ignore it' });
    expect(needOf(item({ kind: 'contact', text: '2 new messages on WhatsApp' }))).toBe('Create a task, add it to one or ignore it');
    expect(kindOf(item({ kind: 'later' as never }))).toEqual(kindOf(item({ kind: 'question' })));
    expect(needOf(item({ kind: 'question', text: 'Which warehouse?' }))).toBe('Which warehouse?');
    expect(needOf(item({ kind: 'later' as never, text: 'Take over the rollout' }))).toBe('Take over the rollout');
    expect(needOf(item({ kind: 'review', text: 'Review: the draft is ready' }))).toBe('Check the result and close it');
    expect(needOf(item({ kind: 'stalled', text: 'Step x stalled: nothing happened on it for 25 h, and nothing will start it.' }))).toBe('Restart, hand over or close the step');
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

  it('opens a new contact, which has no task, as an item of its own', () => {
    const contact = item({ key: 'contact:wa:491@s.whatsapp.net@x', kind: 'contact', taskId: undefined, sessionId: undefined, waitId: undefined, contact: { ref: 'wa:491@s.whatsapp.net', count: 2 } })
    expect(firstOpenable([item({ taskId: 'gone' }), contact], () => false)?.key).toBe(contact.key);
  });

  it('marks an open contact by its chat and space, and no task row with it', () => {
    const contact = item({ kind: 'contact', taskId: undefined, contact: { ref: 'wa:491@s.whatsapp.net', count: 2 } });
    expect(isCurrent(contact, null, null, { ref: 'wa:491@s.whatsapp.net', space: 'main' })).toBe(true);
    expect(isCurrent(contact, null, null, { ref: 'wa:491@s.whatsapp.net', space: 'ebisu' })).toBe(false);
    expect(isCurrent(contact, null, null)).toBe(false);
    expect(isCurrent(item(), null, null, { ref: 'wa:491@s.whatsapp.net', space: 'main' })).toBe(false);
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

  it.each(['question', 'review', 'stopped', 'do', 'stalled'] as const)('a %s is one row: its sign, the name with the time beside it, then what is needed; it opens on click', (kind) => {
    const one = item({ kind, text: 'The row' });
    const { onOpen } = show(board([one]), { seen: new Set([seenKey(one)]) });
    const r = within(screen.getByRole('navigation', { name: 'Inbox list' })).getByRole('button', { name: /Acme offer/ });
    expect(r.className).toContain('grid-cols-(--grid-inbox-row)');
    expect(r.getAttribute('data-ask')).toBe('s1');
    const [sign, name, time, line] = Array.from(r.children);
    const { glyph, tone } = kindOf(item({ kind }));
    // The sign: a 20px square over both lines; ? and ! on their tint, ✓ and → in ink on the card with a strong hairline.
    expect(sign.textContent).toBe(glyph);
    expect(sign.className).toMatch(/row-span-2 .*size-5 .*self-start rounded-md text-caption font-semibold/);
    expect(sign.className).toContain({ you: 'bg-(--color-v2-you-tint) text-you-ink', neutral: 'border border-border-strong bg-card text-foreground', stopped: 'bg-(--color-v2-stopped-tint) text-stopped-ink' }[tone]);
    expect(name.textContent).toBe('Acme offer');
    expect(name.className).toMatch(/col-start-2 row-start-1 line-clamp-2 .*text-body .*font-medium .*text-foreground/);
    // The time's own column over both lines: neither the title nor the line under it runs under it.
    expect(time.tagName).toBe('TIME');
    expect(time.textContent).toBe('09:00');
    expect(time.className).toMatch(/col-start-3 row-span-2 .*self-start text-right/);
    expect(time.className).toContain('text-(--color-v2-faint)');
    // What is needed: one faint line, no bold kind word.
    expect(line.className).toMatch(/col-start-2 row-start-2 .*truncate text-ui text-\(--color-v2-faint\)/);
    expect(line.textContent).toBe(kind === 'question' ? 'The row' : kindOf(item({ kind })).need);
    expect(line.children).toHaveLength(0);
    fireEvent.click(r);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind }));
  });

  it('says what a stalled step needs, not the host\'s text with its title', () => {
    show(board([item({ kind: 'stalled', title: 'check-the-links', text: 'Step check-the-links stalled: nothing happened on it for 25 h, and nothing will start it.' })]));
    expect(screen.getByText('Restart, hand over or close the step')).toBeTruthy();
    expect(screen.queryByText(/Step check-the-links stalled/)).toBeNull();
  });

  it('shows no mission and no chip on a row', () => {
    show(board([item()]));
    const r = row('Send the signed offer to Acme');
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
    expect(within(row('Send the signed offer to Acme')).getByText('18 Nov')).toBeTruthy();
    expect(within(row('Loose step')).getByText('16 Nov')).toBeTruthy();
    expect(within(row('Old step')).getByText('3 Dec 2025')).toBeTruthy();
    expect(within(row('Today step')).getByText('08:05')).toBeTruthy();
  });

  it('has no FYI or Parked fold', () => {
    const done = task({ id: 'check', title: 'morning-check', status: 'resolved', turn: 'done', checkpoint: 'none' });
    show({ ...board([], [done]), snoozed: [item({ title: 'go-live', until: 'open' })] });
    expect(screen.queryByText(/FYI|Parked/)).toBeNull();
  });

  it('shows nothing for a row that was never open (no dot, no stripe, the same title), but keeps it marked; a new ask on the same task is new again', () => {
    const old = item({ text: 'Seen ask', waitId: 'w1' });
    show(board([old, item({ key: 'b', text: 'Fresh ask', waitId: 'w2' })]), { seen: new Set([seenKey(old)]) });
    const fresh = row('Fresh ask');
    const seen = row('Seen ask');
    expect(fresh.getAttribute('data-new')).toBe('true');
    expect(seen.getAttribute('data-new')).toBeNull();
    expect(within(fresh).getByText('Acme offer').className).toBe(within(seen).getByText('Acme offer').className);
    expect(fresh.className).toBe(seen.className);
    expect(fresh.children).toHaveLength(seen.children.length);
    expect(within(fresh).queryByText('New:')).toBeNull();
    for (const r of [fresh, seen]) expect(r.className).not.toMatch(/shadow-|border-b/);
    expect(seenKey(old)).not.toBe(seenKey({ ...old, since: at(19, 10) }));
  });

  it('shows a new contact as a row like any other, its number as the title, and marks it while it is open', () => {
    const contact = item({ key: 'contact:wa:491@s.whatsapp.net@x', kind: 'contact', title: '+491701234567', text: '2 new messages on WhatsApp', taskId: undefined, sessionId: undefined, waitId: undefined, contact: { ref: 'wa:491@s.whatsapp.net', count: 2 } });
    const { onOpen } = show(board([contact]), { openContact: { ref: 'wa:491@s.whatsapp.net', space: 'main' } });
    const opened = row('+491701234567');
    expect(opened.getAttribute('aria-current')).toBe('true');
    expect(within(opened).getByText('Create a task, add it to one or ignore it')).toBeTruthy();
    fireEvent.click(opened);
    expect(onOpen).toHaveBeenCalledWith(contact);
  });

  it('marks the open row', () => {
    show(board([item({ text: 'First', waitId: 'w1' }), item({ key: 'b', text: 'Second', waitId: 'w2' })]), { openTaskId: 'offer', openAsk: 'w2' });
    expect(row('Second').getAttribute('aria-current')).toBe('true');
    expect(row('First').getAttribute('aria-current')).toBeNull();
    expect(row('Second').className).toMatch(/px-3 py-2\.5 .*hover:bg-muted\/40 aria-\[current=true\]:bg-muted\/60/);
  });

  it('keeps two waits of one task apart: without a time they share the item key, their wait ids differ', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    show(board(['First', 'Second'].map((n) => item({ key: 'task:offer@', title: `${n}-undated`, text: `${n} undated step`, since: '', waitId: n }))));
    expect(screen.getAllByText(/^(First|Second) undated step$/)).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('says Nothing waits for you when empty, with the unread answers counted', () => {
    show(board([]));
    expect(screen.getByText('Nothing waits for you')).toBeTruthy();
    expect(screen.getByText('New questions, reviews, stopped agents and new WhatsApp contacts show up here. Below: what runs now and what runs next.')).toBeTruthy();
    expect(screen.queryByText(/answered since you last looked/)).toBeNull();
    cleanup();
    const session = { id: 's9', name: 'Morning digest', spaceId: 'main' } as unknown as AllSession;
    show(board([]), { unread: { ...noUnread, sessions: [session] } });
    expect(screen.getByText('1 session answered since you last looked.')).toBeTruthy();
  });

  it('pins Unread answers under the list, out of its scroll, above Running, headed by a band', () => {
    const session = { id: 's9', name: 'Morning digest', spaceId: 'main' } as unknown as AllSession;
    show(board([item()]), { unread: { ...noUnread, sessions: [session] } });
    const list = screen.getByRole('navigation', { name: 'Inbox list' });
    const fold = within(list).getByRole('region', { name: 'Unread answers' });
    expect(fold.parentElement).toBe(list);
    expect(fold.compareDocumentPosition(within(list).getByRole('complementary', { name: 'Running' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const band = within(fold).getByRole('button', { name: /^Unread answers/ });
    expect(band.className).toContain('h-(--size-v2-band)');
    expect(band.className).toContain('bg-(--color-v2-band)');
  });

  it('pins Running under the list', () => {
    show(board([item()]));
    const list = screen.getByRole('navigation', { name: 'Inbox list' });
    expect(within(list).getByRole('complementary', { name: 'Running' })).toBeTruthy();
  });

  it('pins Next runs under Running: the three soonest as one-line rows, no count, and All schedules when the page gives it', () => {
    const runs = ['a', 'b', 'c', 'd'].map((id, i) => task({ id, title: `run-${id}`, nextRunAt: at(21 + i, 8), hasSchedule: true, schedule: { crons: ['0 8 * * *'] } }));
    const onOpenTask = vi.fn(), onAllSchedules = vi.fn();
    show(board([item()]), { next: { ...noNext, tasks: runs, current: 'b', onOpen: onOpenTask }, onAllSchedules });
    const fold = screen.getByRole('complementary', { name: 'Next runs' });
    expect(screen.getByRole('complementary', { name: 'Running' }).compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(fold).getByRole('heading', { name: 'Next runs' }).nextElementSibling?.textContent).toBe('');
    expect(within(fold).getAllByRole('button').filter((b) => b.textContent?.includes('Run ')).length).toBe(3);
    expect(within(fold).queryByText('Run d')).toBeNull();
    expect(within(fold).getByText('21 Nov 08:00 · Nova')).toBeTruthy();
    expect(within(fold).getByText('Run b').closest('button')!.getAttribute('aria-current')).toBe('true');
    fireEvent.click(within(fold).getByText('Run a'));
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
    expect(within(fold).queryByRole('button', { name: /Hide|Show/ })).toBeNull();
    fireEvent.click(within(fold).getByRole('button', { name: 'All schedules' }));
    expect(onAllSchedules).toHaveBeenCalled();
  });
});
