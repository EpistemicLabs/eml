// @vitest-environment jsdom
// The cases of the Inbox, each button by what it really sends to the host.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router';

import { type Board, type BoardTask, type InboxItem, snoozeLabel, snoozeTimes } from '@/lib/task-board';

const live = vi.hoisted(() => ({ sessions: [] as unknown[], shown: [] as string[] }));
vi.mock('@/components/sidebar/useAllSessions', () => ({ useAllSessions: () => ({ sessions: live.sessions, queued: [], refresh: () => {} }) }));
vi.mock('@/components/ui/session-chat', () => ({ SessionChat: ({ sessionId, placeholder }: { sessionId: string; placeholder?: string }) => { live.shown.push(sessionId); return <div data-testid="session-chat">{sessionId} {placeholder}</div>; } }));
vi.mock('@/lib/queries', () => ({ useEngram: () => ({ data: undefined }) }));

import { getDesks } from '@/stores/usePaneStore';
import { resetTaskBoardPage } from '@/stores/useTaskBoardPageStore';
import { setTaskView } from '@/stores/useTaskViewStore';

import { TaskBoard } from './TaskBoard';
import { NewTaskWindow } from '@/components/new-task/NewTaskWindow';

const NOW = Date.now();
const DAY = 24 * 3600_000;
const CHECK = new Date(NOW + 2 * DAY).toISOString();
const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'the-task', status: 'active', parentId: null, updatedAt: new Date(NOW).toISOString(),
  turn: 'needs_you', group: 'asked', coverage: { ok: false, group: 'ask' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, owner: 'lara', agent: 'atlas', mode: 'autonomous', goal: 'Done', ...patch,
});
const item = (kind: InboxItem['kind'], patch: Partial<InboxItem> = {}): InboxItem => ({ key: 'task:t@x', kind, space: 'main', title: 'the-task', text: 'What it asks', since: new Date(NOW - 60_000).toISOString(), taskId: 't', waitId: 'w1', ...patch });

let posts: Array<{ url: string; body: Record<string, unknown> }>;
let refuse: ((url: string, body: Record<string, unknown>) => Response | null) | null;
let gone: () => void;
let where = '';
const Where = () => { const at = useLocation(); where = `${at.pathname}${at.search}`; return null; };
let update: (patch: Partial<BoardTask>) => void;
const serve = (t: BoardTask, inbox: InboxItem[], snoozed: InboxItem[] = [], more: BoardTask[] = [], closed: Board['closed'] = []) => {
  const b: Board = { at: new Date(NOW).toISOString(), viewer: 'lara', spaces: [{ id: 'main', name: 'Main', agents: ['atlas'] }], projects: [], tasks: [t, ...more], closed, inbox, snoozed, events: [], counts: { inbox: inbox.length } };
  gone = () => { b.tasks = more; b.inbox = []; window.dispatchEvent(new Event('cockpit:tasks')); };
  update = (patch) => { b.tasks = [{ ...t, ...patch }, ...more]; window.dispatchEvent(new Event('cockpit:tasks')); };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/v1/tasks/board') return new Response(JSON.stringify(b));
    if (url.startsWith('/api/v1/tasks/t/bound')) return new Response(JSON.stringify({ items: [{ id: 'd1', type: 'decision', title: 'fresh-every-day' }, { id: 'n1', type: 'note', title: 'report-format' }] }));
    if (init?.method !== 'POST') return new Response('{}', { status: 404 });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    posts.push({ url: url.replace('/api/v1/tasks/t/', ''), body });
    return refuse?.(url, body) ?? new Response(JSON.stringify({ opId: 'op', state: 'pending', undoUntil: new Date(Date.now() + 8000).toISOString() }), { status: 202 });
  }));
  setTaskView('inbox');
  render(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TaskBoard /><NewTaskWindow /><Where /></QueryClientProvider></MemoryRouter>);
};
/** Pick a session in the chat header's switcher. */
const session = (name: RegExp, nth = 0) => { fireEvent.click(screen.getByRole('button', { name: 'Sessions on it' })); fireEvent.click(screen.getAllByRole('menuitem', { name })[nth]); };
/** An Inbox row by its ask (its wait's id, else its key): a row says what is needed, not always the ask's text. */
const rowOf = (ask: string) => document.querySelector<HTMLElement>(`nav[aria-label="Inbox list"] [data-ask="${ask}"]`)!;
/** Opens the first row that is not one of the other asks (w2, w9) a case adds. */
const open = async () => {
  await screen.findByRole('navigation', { name: 'Inbox list' });
  const first = await waitFor(() => {
    const row = Array.from(document.querySelectorAll<HTMLElement>('nav[aria-label="Inbox list"] [data-ask]')).find((r) => !['w2', 'w9'].includes(r.dataset.ask!));
    if (!row) throw new Error('no row');
    return row;
  });
  fireEvent.click(first);
  return within(await screen.findByRole('region', { name: 'Task' }));
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
// The menus offer the day word and the date: "Tomorrow · 6 Dec 09:00", "Monday · 8 Dec 09:00".
const TOMORROW = () => snoozeLabel('tomorrow', snoozeTimes(Date.now()).tomorrow);
const MONDAY = () => snoozeLabel('monday', snoozeTimes(Date.now()).monday);
const pick = (menu: string, entry: string | RegExp) => { click(menu); fireEvent.click(screen.getByRole('menuitem', { name: entry })); };
const sent = async (url: string, body: object = {}) => { await waitFor(() => expect(posts.length).toBeGreaterThan(0)); expect(posts[0]).toMatchObject({ url, body: { spaceId: 'main', ...body } }); };
const boundRefusal = (_url: string, body: Record<string, unknown>) => (body.keep ? null : new Response(JSON.stringify({ error: { code: 'bound_items', message: 'x', retry: false } }), { status: 409 }));

beforeEach(() => { posts = []; refuse = null; live.sessions = []; resetTaskBoardPage(); document.documentElement.style.setProperty('--duration-toast', '5s'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('each main button, by what it sends', () => {
  it('a question has none: Let Atlas decide names its ask, and its session\'s box says Answer', async () => {
    live.sessions = [{ id: 's1', spaceId: 'main', __projectId: 'bp-acme', lastActivity: null }];
    serve(task({ sessionIds: ['s1'] }), [item('question', { sessionId: 's1' })]);
    const panel = await open();
    expect(panel.queryByRole('button', { name: /Approve|Close task|Done|Try again|Start/ })).toBeNull();
    expect(screen.getByTestId('session-chat').textContent).toBe('s1 Answer Atlas…');
    click('Let Atlas decide');
    await sent('tell', { how: 'decide', waitId: 'w1' });
  });

  it('a question whose session is gone: writing starts one', async () => {
    serve(task(), [item('question')]);
    await open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer Atlas…' }), { target: { value: 'Keep it' } });
    click('Send');
    await sent('tell', { how: 'message', message: 'Keep it' });
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Answer Atlas…' }) as HTMLTextAreaElement).value).toBe(''));
  });

  it('a message the host could not pass on stays in the box', async () => {
    refuse = () => new Response(JSON.stringify({ error: { code: 'not_delivered', message: 'The agent could not be told.', retry: true } }), { status: 503 });
    serve(task(), [item('question')]);
    await open();
    const box = screen.getByRole('textbox', { name: 'Answer Atlas…' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Keep it' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText('The agent could not be told.')).toBeTruthy();
    expect(box.value).toBe('Keep it');
  });

  it('your move: Done marks that step done', async () => {
    serve(task(), [item('do')]);
    await open();
    click('Done');
    await sent('done', { waitId: 'w1' });
  });

  it('a result with nothing coming: Close task closes, with Undo', async () => {
    serve(task({ turn: 'review', group: undefined }), [item('review')]);
    const panel = await open();
    expect(panel.queryByRole('button', { name: 'Approve' })).toBeNull();
    click('Close task');
    await sent('approve', { waitId: 'w1' });
    expect(posts[0].body).not.toHaveProperty('keep');
    expect(await screen.findByText('Closed as done.')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('a result with a check coming: the same Approve, and the line says the check stays', async () => {
    serve(task({ turn: 'review', group: undefined, hasSchedule: true, schedule: { at: CHECK, by: 'atlas' } }), [item('review')]);
    const panel = await open();
    expect(panel.getByText(/^Clears the review\. Atlas still checks back/)).toBeTruthy();
    expect(panel.queryByRole('button', { name: 'Close task' })).toBeNull();
    click('Approve');
    await sent('approve');
    expect(await screen.findByText(/^Approved\. The check .* stays\.$/)).toBeTruthy();
  });

  it('a routine\'s run: Approve approves the run; Pause runs sits in its Schedule block, the end at ⋯ › Close as done', async () => {
    serve(task({ turn: 'review', group: undefined, hasSchedule: true, nextRunAt: CHECK, schedule: { crons: ['0 8 * * *'] } }), [item('review')]);
    const panel = await open();
    expect(panel.queryByRole('button', { name: 'Close task' })).toBeNull();
    click('Approve');
    await sent('approve');
    expect(await screen.findByText('Run approved. The task stays open.')).toBeTruthy();
    posts = [];
    click('Pause runs');
    await sent('pause-schedule');
    posts = [];
    await waitFor(() => { click('More task actions'); expect((screen.getByRole('menuitem', { name: 'Close as done' }) as HTMLButtonElement).disabled).toBe(false); });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close as done' }));
    await sent('end-schedule');
  });

  // On a review the box's Close task closes it, so the ⋯ menu has no Close as done there (decision 4e85c9b7): that one is tried on a question.
  it.each([['Close task', 'approve', 'review'], ['Close as done', 'review', 'question'], ['Not needed', 'close', 'review']] as const)('%s on a task with decisions tied to it asks which stay, and closes with the answer', async (name, url, kind) => {
    refuse = boundRefusal;
    serve(task(kind === 'review' ? { turn: 'review', group: undefined } : {}), [item(kind)]);
    const panel = await open();
    if (kind === 'review') expect(await panel.findByText(/asks first which of the 2 decisions and notes/)).toBeTruthy();
    if (name === 'Close task') click('Close task'); else pick('More task actions', name);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Report format/ }));
    click('Close with these');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ url, body: { keep: ['d1'], asked: ['d1', 'n1'] } });
  });

  it('what is tied to it that does not load can be tried again', async () => {
    refuse = boundRefusal;
    serve(task({ hasSchedule: true, schedule: { crons: ['0 8 * * *'] } }), [item('question')]);
    const real = globalThis.fetch;
    let down = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => (down && String(url).includes('/bound') ? new Response('{}', { status: 503 }) : real(url, init))));
    await open();
    pick('More task actions', 'Not needed');
    expect((await screen.findByRole('alert')).textContent).toContain('did not load');
    expect((screen.getByRole('button', { name: 'Close with these' }) as HTMLButtonElement).disabled).toBe(true);
    down = false;
    click('Try again');
    expect(await screen.findByRole('checkbox', { name: /Fresh every day/ })).toBeTruthy();
  });

  it('a question row puts the cursor in the box, and no other row does', async () => {
    serve(task(), [item('question'), item('review', { key: 'k2', waitId: 'w2', text: 'Another ask' })]);
    await open();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox')));
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(rowOf('w2'));
    await new Promise((r) => setTimeout(r, 200));
    expect(document.activeElement).not.toBe(screen.getByRole('textbox'));
  });

  it('Cancel closes nothing', async () => {
    refuse = boundRefusal;
    serve(task({ turn: 'review', group: undefined }), [item('review')]);
    await open();
    click('Close task');
    await screen.findByRole('checkbox', { name: /Fresh every day/ });
    click('Cancel');
    expect(posts).toHaveLength(1);
  });

  it('a stopped agent: Try again', async () => {
    serve(task({ group: 'failed' }), [item('stopped')]);
    await open();
    click('Try again');
    await sent('tell', { how: 'again', waitId: 'w1' });
  });

  it('a stalled step: Start asks for the goal and hands it over; Later puts it off', async () => {
    serve(task({ group: 'nobody', agent: undefined, mode: 'with_you', goal: undefined }), [item('stalled', { key: 'stall:t@x', waitId: undefined })]);
    await open();
    pick('Park', MONDAY());
    await sent('snooze', { key: 'stall:t@x' });
    posts = [];
    await waitFor(() => expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(false));
    click('Start');
    // The New task window opens on the task, Autonomous: Done when is needed before it switches.
    fireEvent.change(await screen.findByRole('textbox', { name: 'Done when' }), { target: { value: 'Listed' } });
    click('Switch to autonomous');
    await sent('mode', { mode: 'autonomous', agent: 'atlas', goal: 'Listed' });
  });

  it('with two asks on it, the panel acts on the row that was opened', async () => {
    serve(task(), [item('question', { key: 'k2', waitId: 'w2', text: 'Another ask' }), item('do')]);
    await open();
    click('Done');
    await sent('done', { waitId: 'w1' });
  });

  it('opening the other ask of the task opens the session that asked it, and its box says so', async () => {
    live.sessions = [{ id: 's1', spaceId: 'main', __projectId: 'bp-acme', lastActivity: null }, { id: 's2', spaceId: 'main', __projectId: 'bp-acme', lastActivity: null }];
    serve(task({ sessionIds: ['s1', 's2'] }), [item('question', { sessionId: 's1' }), item('review', { key: 'k2', waitId: 'w2', sessionId: 's2', text: 'Another ask' })]);
    await open();
    expect(screen.getByTestId('session-chat').textContent).toBe('s1 Answer Atlas…');
    fireEvent.click(rowOf('w2'));
    await waitFor(() => expect(screen.getByTestId('session-chat').textContent).toBe('s2 Ask for changes…'));
    session(/Atlas · /);
    await waitFor(() => expect(screen.getByTestId('session-chat').textContent).toMatch(/^s1 Message Atlas…$/));
  });

  it('clicking the same row again brings its session\'s chat back', async () => {
    live.sessions = [{ id: 's1', spaceId: 'main', __projectId: 'bp-acme', lastActivity: null }, { id: 's2', spaceId: 'main', __projectId: 'bp-acme', lastActivity: null }];
    serve(task({ sessionIds: ['s1', 's2'] }), [item('review', { sessionId: 's1' })]);
    await open();
    session(/Atlas · /, 1);
    await waitFor(() => expect(screen.getByTestId('session-chat').textContent).toMatch(/^s2/));
    expect(screen.getByText(/Another session asks this/)).toBeTruthy();
    await open();
    await waitFor(() => expect(screen.getByTestId('session-chat').textContent).toMatch(/^s1/));
  });

  it('an ask from another member\'s cockpit is never told to the viewer\'s own session', async () => {
    live.sessions = [{ id: 's1', spaceId: 'main', __projectId: 'bp-acme', lastActivity: null }];
    serve(task({ sessionIds: ['s1'], runs: [{ id: 'k', member: 'kim', agent: 'nova', state: 'idle', lastActivityAt: null, here: false }] }), [item('question', { sessionId: 'k' })]);
    await open();
    expect(screen.queryByRole('button', { name: 'Let Atlas decide' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Got it' })).toBeTruthy();
    cleanup(); resetTaskBoardPage(); live.sessions = [];
    serve(task({ runs: [{ id: 'k', member: 'kim', agent: 'nova', state: 'idle', lastActivityAt: null, here: false }] }), [item('do')]);
    await open();
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
  });

  it('a session opened from elsewhere shows its own chat, not that of the session that asks', async () => {
    live.sessions = [{ id: 's1', spaceId: 'main', __projectId: 'bp-acme', lastActivity: null }, { id: 's2', spaceId: 'main', __projectId: 'bp-acme', lastActivity: null }];
    const { setOpenItem } = await import('@/stores/useTaskBoardPageStore');
    serve(task({ sessionIds: ['s1', 's2'] }), [item('question', { sessionId: 's1' })]);
    setOpenItem({ taskId: 't', sessionId: 's2' }, 'inbox');
    expect((await screen.findByTestId('session-chat')).textContent).toMatch(/^s2/);
  });

  it('Park and Close as done stay put while an action is under way', async () => {
    serve(task({ hasSchedule: true, schedule: { crons: ['0 8 * * *'] } }), [item('review')]);
    const real = globalThis.fetch;
    let release = () => {};
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { if (String(url).endsWith('/got-it')) await new Promise<void>((r) => { release = r; }); return real(url, init); }));
    await open();
    click('Got it');
    click('Park');
    expect(screen.getAllByRole('menuitem').every((m) => (m as HTMLButtonElement).disabled)).toBe(true);
    click('More task actions');
    expect((screen.getByRole('menuitem', { name: 'Close as done' }) as HTMLButtonElement).disabled).toBe(true);
    click('Park');
    release();
    await waitFor(() => expect((screen.getAllByRole('menuitem')[0] as HTMLButtonElement).disabled).toBe(false));
  });

  it('an action under way on one task holds no other task', async () => {
    serve(task(), [item('review'), item('review', { key: 'task:u@x', taskId: 'u', waitId: 'w9', text: 'Second task' })], [], [task({ id: 'u', title: 'second' })]);
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => (String(url).includes('/tasks/t/got-it') ? new Promise<Response>(() => {}) : real(url, init))));
    await open();
    click('Got it');
    expect((screen.getByRole('button', { name: 'Got it' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(rowOf('w9'));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Got it' }) as HTMLButtonElement).disabled).toBe(false));
    click('Got it');
    await waitFor(() => expect(posts.at(-1)).toMatchObject({ body: { waitId: 'w9' } }));
  });

  it('a sheet whose task left the board still closes it and holds up no other', async () => {
    refuse = boundRefusal;
    serve(task(), [item('review')], [], [task({ id: 'u', title: 'second' })]);
    await open();
    pick('More task actions', 'Not needed');
    await screen.findByRole('checkbox', { name: /Fresh every day/ });
    gone();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Task' })).toBeNull());
    click('Close with these');
    await waitFor(() => expect(posts.at(-1)).toMatchObject({ url: 'close', body: { keep: ['d1', 'n1'] } }));
    await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
  });

  it('opened without a session, the first chat shown is that of the session that asks', async () => {
    live.sessions = [{ id: 's1', spaceId: 'main', __projectId: 'bp-acme', lastActivity: null }, { id: 's2', spaceId: 'main', __projectId: 'bp-acme', lastActivity: CHECK }];
    live.shown = [];
    const { setOpenItem } = await import('@/stores/useTaskBoardPageStore');
    serve(task({ sessionIds: ['s1', 's2'] }), [item('question', { sessionId: 's1' })]);
    setOpenItem({ taskId: 't' }, 'inbox');
    await screen.findByTestId('session-chat');
    expect(new Set(live.shown)).toEqual(new Set(['s1']));
  });

  it('two closes that both have something tied to them ask one after the other, and none is dropped', async () => {
    refuse = boundRefusal;
    serve(task(), [item('review'), item('review', { key: 'task:u@x', taskId: 'u', waitId: 'w9', text: 'Second task' })], [], [task({ id: 'u', title: 'second' })]);
    const real = globalThis.fetch;
    let release = () => {};
    let held = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/tasks/u/bound')) return new Response(JSON.stringify({ items: [{ id: 'd9', type: 'decision', title: 'theirs' }] }));
      if (!held && String(url).endsWith('/tasks/t/close')) { held = true; await new Promise<void>((r) => { release = r; }); }
      return real(url, init);
    }));
    await open();
    pick('More task actions', 'Not needed');
    fireEvent.click(rowOf('w9'));
    await screen.findByRole('heading', { name: 'second' });
    pick('More task actions', 'Not needed');
    await screen.findByRole('checkbox', { name: /theirs/ });
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('checkbox', { name: /theirs/ })).toBeTruthy();
    click('Close with these');
    await screen.findByRole('checkbox', { name: /Fresh every day/ });
    click('Close with these');
    await waitFor(() => expect(posts.filter((p) => p.body.keep).map((p) => p.body.keep)).toEqual([['d9'], ['d1', 'n1']]));
  });

  it('a text stays with the task when an earlier session looked at comes back, and the row leads back to it', async () => {
    const at = new Date(NOW - DAY).toISOString();
    live.sessions = [{ id: 'old', spaceId: 'main', __projectId: 'bp-acme', lastActivity: at, archivedAt: at }];
    serve(task({ id: 't', earlierRuns: [{ id: 'old', member: 'lara', agent: 'atlas', startedAt: at, endedAt: at, endReason: 'finished', result: null, here: true }] }), [item('review')]);
    await open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Ask for changes…' }), { target: { value: 'Kept' } });
    session(/Atlas · .* finished/);
    expect(screen.getByTestId('session-chat').textContent).toMatch(/^old/);
    expect(localStorage.getItem('cockpit-chat-draft:old')).toBeNull();
    session(/Atlas · .* finished/);
    expect((screen.getByRole('textbox', { name: 'Ask for changes…' }) as HTMLTextAreaElement).value).toBe('Kept');
    // Written to, it is open again while its chat is on screen: that chat would not read the text.
    session(/Atlas · .* finished/);
    update({ sessionIds: ['old'], displayTitle: 'The board moved' });
    await screen.findByRole('heading', { name: 'The board moved' });
    expect(localStorage.getItem('cockpit-chat-draft:old')).toBeNull();
  });

  it('a text written before there was a session goes into its chat', async () => {
    const t = task({ id: 'passed' });
    const { passDraft } = await import('./MessageBox');
    serve(t, [item('review', { taskId: 'passed' })]);
    await open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Ask for changes…' }), { target: { value: 'Half a thought' } });
    passDraft('passed', 's-new');
    expect(localStorage.getItem('cockpit-chat-draft:s-new')).toBe('Half a thought');
    localStorage.clear();
  });

  it('a task nobody started: Start, and Take it makes it yours', async () => {
    serve(task({ status: 'planned', place: 'not_started', group: 'nobody', owner: undefined, agent: undefined, mode: 'with_you', goal: undefined }), []);
    setTaskView('mine');
    const column = await screen.findByRole('region', { name: 'Open' });
    fireEvent.click(within(column).getByText('The task'));
    const panel = within(await screen.findByRole('region', { name: 'Task' }));
    expect(panel.getByRole('button', { name: 'Start' })).toBeTruthy();
    click('Take it');
    await sent('take');
  });

  it('a parked task opens from Tasks › Parked: Resume', async () => {
    serve(task({ turn: 'parked', group: undefined }), [], [item('question', { until: 'open' })]);
    setTaskView('mine');
    fireEvent.click(within(await screen.findByRole('region', { name: 'Parked' })).getByText('The task'));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    await sent('snooze', { until: 'now', waitId: 'w1' });
  });

  it.each<[string, Partial<BoardTask>]>([
    ['its steps', { turn: 'agent_scheduled', group: 'steps', steps: { covered: true, open: [{ id: 'a', name: 'A', how: 'working' }] } }],
    ['its check', { turn: 'agent_scheduled', group: 'mission', hasSchedule: true, nextRunAt: CHECK, schedule: { at: CHECK, by: 'atlas' } }],
    ['someone outside', { turn: 'waiting_on_others', group: undefined, waitingOn: { who: 'outside:Kevin', kind: 'outside' } }],
  ])('what waits on %s has no row; its owner can only park it, someone else has no button', async (_, patch) => {
    serve(task(patch), []);
    setTaskView('mine');
    fireEvent.click(await screen.findByText('The task'));
    // The grey activity box says what goes on; with nothing else to do there is only Park, and no "Nothing to do." line.
    const box = within(await screen.findByRole('region', { name: 'Activity' }));
    expect(box.queryAllByRole('button').map((b) => b.textContent)).toEqual(['Park ▾']);
    expect(screen.queryByText('Nothing to do.')).toBeNull();
    pick('Park', 'No date');
    await sent('park', { until: 'open' });
  });

  // Decision 4e85c9b7: Park ▸ in the ⋯ menu parks the whole task, only while it asks the viewer nothing; an ask is parked in the box.
  it('the task menu parks the whole task only while it asks you nothing', async () => {
    serve(task(), [item('question')]);
    await open();
    click('More task actions');
    expect(screen.queryByRole('menuitem', { name: 'Park' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    cleanup();
    serve(task({ turn: 'waiting_on_others', group: undefined, waitingOn: { who: 'outside:Kevin', kind: 'outside' } }), []);
    setTaskView('mine');
    fireEvent.click(await screen.findByText('The task'));
    await screen.findByRole('region', { name: 'Activity' });
    pick('More task actions', 'Park');
    fireEvent.click(screen.getByRole('menuitem', { name: 'No date' }));
    await sent('park', { until: 'open' });
  });

  it('a channel waiting for the OK is allowed in the activity box, where the wait shows', async () => {
    serve(task({ turn: 'waiting_on_others', group: undefined, waitingOn: { who: 'outside:Kevin', kind: 'outside' }, needsOk: true }), []);
    setTaskView('mine');
    fireEvent.click(await screen.findByText('The task'));
    const box = within(await screen.findByRole('region', { name: 'Activity' }));
    expect(box.getByText('Waiting for your OK')).toBeTruthy();
    fireEvent.click(box.getByRole('button', { name: 'Allow' }));
    await sent('record/approve');
  });

  it('a task parked as a whole comes back as a whole', async () => {
    serve(task({ turn: 'parked', group: undefined, waitingOn: { who: 'outside:Kevin', kind: 'outside' } }), []);
    setTaskView('mine');
    fireEvent.click(within(await screen.findByRole('region', { name: 'Parked' })).getByText('The task'));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    await sent('park', { until: 'now' });
  });
});

describe('the quiet buttons', () => {
  it.each(['question', 'review', 'do'] as const)('Got it on a %s takes that ask off', async (kind) => {
    serve(task(), [item(kind)]);
    await open();
    click('Got it');
    await sent('got-it', { waitId: 'w1' });
  });

  it.each(['stopped', 'stalled'] as const)('a %s has no Got it and no Later without a date', async (kind) => {
    serve(task(), [item(kind)]);
    await open();
    expect(screen.queryByRole('button', { name: 'Got it' })).toBeNull();
    click('Park');
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([TOMORROW(), MONDAY(), 'Pick a date…']);
  });

  it('the buttons wait until the board shows the effect, and a date picker never carries over to another ask', async () => {
    let boardAsked = 0;
    serve(task(), [item('question'), item('review', { key: 'k2', waitId: 'w2', text: 'Another ask' })]);
    const real = globalThis.fetch;
    let release = () => {};
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/tasks/board' && ++boardAsked > 1) await new Promise<void>((r) => { release = r; });
      return real(url, init);
    }));
    await open();
    boardAsked = 1;
    click('Got it');
    await sent('got-it', { waitId: 'w1' });
    await waitFor(() => expect(boardAsked).toBeGreaterThan(1));
    expect((screen.getByRole('button', { name: 'Got it' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Got it' }) as HTMLButtonElement).disabled).toBe(false));
    pick('Park', 'Pick a date…');
    expect(screen.getByRole('group', { name: 'Park until: pick a date' })).toBeTruthy();
    fireEvent.click(rowOf('w2'));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Park until: pick a date' })).toBeNull());
  });

  it('Esc leaves the date picker and gives the focus back, and leaves the task open', async () => {
    serve(task(), [item('review')]);
    await open();
    pick('Park', 'Pick a date…');
    fireEvent.keyDown(screen.getByLabelText('Date'), { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Park until: pick a date' })).toBeNull();
    expect(document.activeElement?.textContent).toBe('Park ▾');
    expect(screen.getByRole('region', { name: 'Task' })).toBeTruthy();
  });

  it('an unsent text survives closing the task, and sending it again is the same operation', async () => {
    refuse = () => new Response(JSON.stringify({ error: { code: 'x', message: 'no', retry: true } }), { status: 503 });
    serve(task(), [item('review')]);
    await open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Ask for changes…' }), { target: { value: 'Fewer columns' } });
    click('Send');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false));
    click('Send');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[0].body.opId).toBe(posts[1].body.opId);
    click('Close');
    await open();
    expect((screen.getByRole('textbox', { name: 'Ask for changes…' }) as HTMLTextAreaElement).value).toBe('Fewer columns');
    refuse = null;
    click('Send');
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Ask for changes…' }) as HTMLTextAreaElement).value).toBe(''));
  });

  it('the Schedule block offers nothing the host would refuse: someone else\'s task, a paused routine, a session at work', async () => {
    serve(task({ owner: 'kim', hasSchedule: true, schedule: { at: CHECK, by: 'atlas' } }), [item('question')]);
    await open();
    expect(screen.queryByRole('button', { name: 'Check back' })).toBeNull();
    cleanup(); resetTaskBoardPage();
    serve(task({ hasSchedule: true, schedule: { crons: ['0 8 * * *'], paused: true } }), [item('question')]);
    await open();
    expect(screen.queryByRole('button', { name: 'Check back' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run now' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Resume runs' })).toBeTruthy();
    cleanup(); resetTaskBoardPage();
    serve(task({ working: true, hasSchedule: true, nextRunAt: CHECK, schedule: { crons: ['0 8 * * *'], at: CHECK, by: 'atlas' } }), [item('question')]);
    await open();
    expect((screen.getByRole('button', { name: 'Run now' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Later: tomorrow, no date, or a date picked', async () => {
    serve(task(), [item('review')]);
    await open();
    pick('Park', TOMORROW());
    await sent('snooze', { key: 'task:t@x', waitId: 'w1' });
    posts = [];
    await waitFor(() => expect((screen.getByRole('button', { name: 'Got it' }) as HTMLButtonElement).disabled).toBe(false));
    pick('Park', 'No date');
    await sent('snooze', { until: 'open' });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Parked with no date: find it under Tasks › Parked.'));
    posts = [];
    await waitFor(() => expect((screen.getByRole('button', { name: 'Got it' }) as HTMLButtonElement).disabled).toBe(false));
    pick('Park', 'Pick a date…');
    const form = within(screen.getByRole('group', { name: 'Park until: pick a date' }));
    fireEvent.change(form.getByLabelText('Date'), { target: { value: '2020-01-01' } });
    expect((form.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(form.getByLabelText('Date'), { target: { value: '2099-01-01' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await sent('snooze');
    expect(String(posts[0].body.until)).toMatch(/^(2098-12-31|2099-01-0[12])T/);
  });

  it('a click while the first one is under way sends nothing twice', async () => {
    serve(task(), [item('do')]);
    await open();
    const button = screen.getByRole('button', { name: 'Done' });
    fireEvent.click(button);
    fireEvent.click(button);
    await sent('done');
    expect(posts).toHaveLength(1);
  });

  it('a check-back is moved, removed, or set where there is none', async () => {
    serve(task({ hasSchedule: true, nextRunAt: CHECK, schedule: { at: CHECK, by: 'atlas' } }), [item('question')]);
    await open();
    for (const [entry, url] of [[TOMORROW(), 'reschedule-wake'], ['No more check-backs', 'remove-wake']] as const) {
      posts = [];
      await waitFor(() => { if (!screen.queryByRole('menu')) click('Check back'); expect((screen.getByRole('menuitem', { name: entry }) as HTMLButtonElement).disabled).toBe(false); });
      fireEvent.click(screen.getByRole('menuitem', { name: entry }));
      await sent(url);
    }
    cleanup();
    resetTaskBoardPage();
    posts = [];
    serve(task(), [item('question')]);
    await open();
    pick('Check back', MONDAY());
    await sent('set-wake');
  });

  it('Open on desk shows the same session in a pane, and Bring back here takes it off again', async () => {
    live.sessions = [{ id: 's-desk', spaceId: 'main', __projectId: 'bp-acme', lastActivity: null }];
    serve(task({ sessionIds: ['s-desk'] }), [item('question', { sessionId: 's-desk' })]);
    await open();
    const panes = () => getDesks().flatMap((d) => d.panes).filter((p) => p.sessionId === 's-desk');
    fireEvent.click(screen.getByRole('button', { name: 'Open on desk' }));
    await waitFor(() => expect(panes()).toHaveLength(1));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Bring back here' }))[0]);
    await waitFor(() => expect(panes()).toHaveLength(0));
    expect(posts).toEqual([]);
  });

  it('Not needed on a routine ends its schedule with it', async () => {
    serve(task({ hasSchedule: true, schedule: { crons: ['0 8 * * *'] } }), [item('question')]);
    await open();
    pick('More task actions', 'Not needed');
    await sent('close', { endSchedule: true });
  });
});

describe('a step has news since the ask', () => {
  const news = { taskId: 'links', name: 'repair-the-links', text: 'The links work again', at: new Date(NOW - 30_000).toISOString() };
  const links = task({ id: 'links', title: 'repair-the-links', parentId: 't', turn: 'agent_working', group: undefined });

  it('a question: the hint opens that step and disables nothing', async () => {
    serve(task(), [item('question', { news })], [], [links]);
    const panel = await open();
    expect(panel.getByRole('button', { name: 'Let Atlas decide' })).toHaveProperty('disabled', false);
    fireEvent.click(panel.getByRole('button', { name: /^A step has news since this question · Repair the links · / }));
    expect(await screen.findByRole('heading', { name: 'Repair the links' })).toBeTruthy();
  });

  it('a step of the viewer\'s own: since this ask', async () => {
    serve(task(), [item('do', { news })], [], [links]);
    const panel = await open();
    expect(panel.getByRole('button', { name: /^A step has news since this ask · / })).toBeTruthy();
    expect(panel.getByRole('button', { name: 'Done' })).toHaveProperty('disabled', false);
  });

  it('a step that closed opens too', async () => {
    serve(task(), [item('question', { news: { ...news, taskId: 'done' } })], [], [], [{ id: 'done', spaceId: 'main', spaceName: 'Main', project: null, title: 'checked-list', status: 'resolved', closedAt: new Date(NOW).toISOString(), parentId: 't', originId: null, sessionIds: [] }]);
    const panel = await open();
    fireEvent.click(panel.getByRole('button', { name: /has news since this question/ }));
    expect(await screen.findByRole('heading', { name: 'Checked list' })).toBeTruthy();
  });

  it('one the board does not hold opens as its engram, also when another space has a task of that id', async () => {
    serve(task(), [item('question', { news: { ...news, taskId: 'elsewhere' } })], [], [{ ...links, id: 'elsewhere', spaceId: 'other' }], [{ id: 'elsewhere', spaceId: 'other', spaceName: 'Other', project: null, title: 'not-this-one', status: 'resolved', closedAt: new Date(NOW).toISOString(), parentId: null, originId: null, sessionIds: [] }]);
    const panel = await open();
    fireEvent.click(panel.getByRole('button', { name: /has news since this question/ }));
    await waitFor(() => expect(where).toContain('elsewhere'));
    expect(screen.queryByRole('heading', { name: 'Repair the links' })).toBeNull();
  });

  it('none without news', async () => {
    serve(task(), [item('question')], [], [links]);
    const panel = await open();
    expect(panel.queryByRole('button', { name: /has news/ })).toBeNull();
  });
});
