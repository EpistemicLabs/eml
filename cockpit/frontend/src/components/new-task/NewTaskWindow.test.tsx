// @vitest-environment jsdom
// The New task window (note new-task-window-change-list, section 4): it opens pre-filled from each entry, starts an
// existing task, keeps going with Create another, and splits a chat off through the split's own route.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { Board, BoardTask } from '@/lib/task-board';

const DESKS = [{ id: 'd1', name: 'Desk 1', spaceId: null, activePaneId: 'p1', panes: [{ id: 'p1', paneView: 'chat', sessionId: null }] }];
vi.mock('@/stores/usePaneStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDesks: () => DESKS,
  getDesks: () => DESKS,
  useActiveDeskId: () => 'd1',
  useActiveSpaceId: () => null,
}));
vi.mock('@/stores/useSpaceStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSpaces: () => [{ id: 'main', name: 'Main', main: true }],
}));
const live = vi.hoisted(() => ({ board: undefined as unknown }));
vi.mock('@/lib/task-board', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTaskBoard: () => ({ data: live.board }),
}));
vi.mock('@/lib/split', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  splitContext: async () => ({ projects: [{ id: 'bp-eml', name: 'EML UI/UX', brainProjectId: 'eml' }], openTasks: [], matchTaskId: null, hasTask: true }),
  draftSplit: async () => ({ ok: true, draft: { title: 'Phone menu', relation: 'spun', projectId: 'bp-eml', brief: 'Came up in: phone round.' }, context: { projects: [{ id: 'bp-eml', name: 'EML UI/UX', brainProjectId: 'eml' }], openTasks: [], matchTaskId: null, hasTask: true } }),
}));

import { openNewTask, type NewTaskPrefill } from '@/lib/new-task';
import { NewTaskWindow } from './NewTaskWindow';

const task = (patch: Partial<BoardTask>): BoardTask => ({
  id: 't1', spaceId: 'main', spaceName: 'Main', project: 'eml', title: 'phone-menu', status: 'active', parentId: null, updatedAt: null,
  turn: null, coverage: { ok: true }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, owner: 'dominik', ...patch,
} as BoardTask);
const board = (tasks: BoardTask[] = []): Board => ({
  at: '', viewer: 'dominik', spaces: [{ id: 'main', name: 'Main', agents: ['atlas'], agent: 'atlas' }],
  projects: [{ spaceId: 'main', id: 'eml', name: 'EML UI/UX', goal: null }], tasks, inbox: [], snoozed: [], events: [], counts: { inbox: 0 },
} as unknown as Board);

let posts: Array<{ url: string; body: Record<string, unknown> }>;
beforeEach(() => {
  document.documentElement.style.setProperty('--duration-toast', '5s');
  posts = [];
  live.board = board([task({}), task({ id: 'parent', title: 'redesign-v2' })]);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/projects') return new Response(JSON.stringify({ projects: [{ projectId: 'bp-eml', displayName: 'EML UI/UX', brainProjectId: 'eml' }] }));
    if (init?.method === 'POST') {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ opId: 'op', state: 'pending', undoUntil: new Date(Date.now() + 8000).toISOString(), taskId: 'new' }), { status: 202 });
    }
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = (prefill: NewTaskPrefill = {}) => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><NewTaskWindow /></QueryClientProvider>);
  act(() => openNewTask(prefill));
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const enabled = (name: string) => waitFor(() => expect((button(name) as HTMLButtonElement).disabled).toBe(false));
/** The text of the option a select (by its label) shows. */
const picked = (name: string) => (screen.getByRole('combobox', { name }) as HTMLSelectElement).selectedOptions[0]?.textContent;
const missionIs = (name: string) => waitFor(() => expect(picked('Mission')).toBe(name));

describe('the New task window', () => {
  it('from the sidebar: empty, With you, the mission picked from the space; Start waits for the text', async () => {
    open();
    expect(screen.getByRole('heading', { name: 'New task' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'With you' }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByRole('textbox', { name: 'Task' }) as HTMLTextAreaElement).value).toBe('');
    await missionIs('EML UI/UX');
    expect(picked('Desk')).toBe('Desk 1');
    expect(screen.getByText(/A chat with .* opens now on desk Desk 1\./)).toBeTruthy();
    expect((button('Start') as HTMLButtonElement).disabled).toBe(true);
    // Only create: no How block; Priority and Due sit under Optional, as in every mode.
    fireEvent.click(screen.getByRole('radio', { name: 'Only create' }));
    expect(screen.queryByRole('heading', { name: 'How' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Priority' })).toBeNull();
    fireEvent.click(button(/^Optional/));
    expect(picked('Priority')).toBe('normal');
    expect(screen.getByLabelText('Due')).toBeTruthy();
  });

  it('closes the search window when a With you session shows on a desk, and leaves it for Only create', async () => {
    const closed = vi.fn();
    window.addEventListener('cockpit:search-close', closed);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/projects') return new Response(JSON.stringify({ projects: [{ projectId: 'bp-eml', displayName: 'EML UI/UX', brainProjectId: 'eml' }] }));
      if (init?.method === 'POST') return new Response(JSON.stringify({ opId: 'op', state: 'pending', undoUntil: new Date(Date.now() + 8000).toISOString(), taskId: 'new', sessionId: 's-new' }), { status: 202 });
      return new Response('{}', { status: 404 });
    }));
    open({ mode: 'only', text: 'Write it down' });
    await missionIs('EML UI/UX');
    await enabled('Create');
    await act(async () => { fireEvent.click(button('Create')); });
    expect(closed).not.toHaveBeenCalled();
    cleanup();
    open({ mode: 'with_me', text: 'Do it with me' });
    await missionIs('EML UI/UX');
    await enabled('Start');
    await act(async () => { fireEvent.click(button('Start')); });
    expect(closed).toHaveBeenCalledTimes(1);
    window.removeEventListener('cockpit:search-close', closed);
  });

  it('with text and mission (the Brain): Only create sends both', async () => {
    open({ text: 'Check this entry', projectId: 'bp-eml', mode: 'only' });
    await enabled('Create');
    fireEvent.click(button('Create'));
    await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/tasks'));
    expect(posts[0].body).toMatchObject({ spaceId: 'main', text: 'Check this entry', projectId: 'bp-eml', mode: 'only' });
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'New task' })).toBeNull());
  });

  it('Add step: Part of is fixed and shown, not offered as a choice; it is sent', async () => {
    open({ mode: 'only', projectId: 'bp-eml', partOf: { taskId: 'parent', name: 'Redesign v2', relation: 'sub', fixed: true } });
    expect(screen.getByText('a sub-task of Redesign v2')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Part of' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Task' }), { target: { value: 'Get the signature' } });
    await enabled('Create');
    fireEvent.click(button('Create'));
    await waitFor(() => expect(posts[0]?.body).toMatchObject({ partOf: { taskId: 'parent', relation: 'sub' } }));
  });

  it('Review\'s + New task: names the entry and links it derived_from', async () => {
    open({ mode: 'only', projectId: 'bp-eml', derivedFrom: { id: 'e1', name: 'Old pricing rule' } });
    expect(screen.getByText('Old pricing rule')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Task' }), { target: { value: 'Update it' } });
    await enabled('Create');
    fireEvent.click(button('Create'));
    await waitFor(() => expect(posts[0]?.body).toMatchObject({ derivedFrom: 'e1' }));
  });

  it('Create another: the window stays with its choices, the text empties, the next one is a new operation', async () => {
    open({ mode: 'only', projectId: 'bp-eml' });
    const text = screen.getByRole('textbox', { name: 'Task' }) as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create another' }));
    fireEvent.change(text, { target: { value: 'First' } });
    await enabled('Create');
    fireEvent.click(button('Create'));
    await waitFor(() => expect(posts).toHaveLength(1));
    await waitFor(() => expect(text.value).toBe(''));
    expect(screen.getByRole('heading', { name: 'New task' })).toBeTruthy();
    fireEvent.change(text, { target: { value: 'Second' } });
    await enabled('Create');
    fireEvent.click(button('Create'));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1].body.text).toBe('Second');
    expect(posts[1].body.opId).not.toBe(posts[0].body.opId);
  });

  it('Autonomous needs Done when before it starts', async () => {
    open({ text: 'List the paths', projectId: 'bp-eml', mode: 'alone' });
    await missionIs('EML UI/UX');
    expect((button('Start autonomous') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Done when' }), { target: { value: 'A table' } });
    await enabled('Start autonomous');
    fireEvent.click(button('Start autonomous'));
    await waitFor(() => expect(posts[0]?.body).toMatchObject({ mode: 'alone', goal: 'A table', agentMode: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } }));
  });

  it('an existing task (Start): its name and goal instead of fields, no Only create; it switches to autonomous', async () => {
    live.board = board([task({ goal: 'Lasse picked a way', agent: 'atlas', mode: 'with_you' })]);
    open({ existing: { taskId: 't1', spaceId: 'main' } });
    expect(screen.getByRole('heading', { name: 'Start task' })).toBeTruthy();
    expect(screen.getByText('Phone menu')).toBeTruthy();
    expect(screen.getByText('Lasse picked a way')).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Only create' })).toBeNull();
    fireEvent.click(button('Switch to autonomous'));
    await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/tasks/t1/mode'));
    expect(posts[0].body).toMatchObject({ spaceId: 'main', mode: 'autonomous', agent: 'atlas', checkpoint: 'after' });
    expect(posts[0].body).not.toHaveProperty('goal');
  });

  it('Advance task alone runs the task-run prompt on the host, with no time or checkpoint to pick', async () => {
    live.board = board([task({ goal: 'Shipped' })]);
    open({ existing: { taskId: 't1', spaceId: 'main', mode: 'alone', advance: { prompt: 'Use the task-run skill for task t1.', projectId: 'bp-eml', title: 'phone-menu', promptByUser: false, opId: 'run-1' } } });
    expect(screen.queryByRole('combobox', { name: 'When' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Autonomy level' })).toBeNull();
    fireEvent.click(button('Switch to autonomous'));
    await waitFor(() => expect(posts[0]).toEqual({ url: '/api/tasks/run', body: { opId: 'run-1', projectId: 'bp-eml', prompt: 'Use the task-run skill for task t1.', promptByUser: false, title: 'phone-menu', taskId: 't1' } }));
  });

  it('the empty pane: With you opens in this pane, on this desk', async () => {
    open({ mode: 'with_me', paneId: 'p1', deskId: 'd1', spaceId: 'main' });
    expect(screen.getByText('Desk 1 · this pane')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Desk' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Task' }), { target: { value: 'Mock the window' } });
    await missionIs('EML UI/UX');
    await enabled('Start');
    fireEvent.click(button('Start'));
    await waitFor(() => expect(posts[0]?.body).toMatchObject({ mode: 'with_me', deskId: 'd1', text: 'Mock the window', projectId: 'bp-eml' }));
  });

  it('a split: drafted from the chat, Autonomous goes through the split route with its mode', async () => {
    const onDone = vi.fn();
    open({ split: { sessionId: 's1', projectId: 'bp-eml', onDone } });
    expect(screen.getByRole('heading', { name: 'Split off as a task' })).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLTextAreaElement).value).toBe('Phone menu'));
    expect((screen.getByRole('textbox', { name: 'Brief' }) as HTMLTextAreaElement).value).toBe('Came up in: phone round.');
    fireEvent.click(screen.getByRole('radio', { name: 'Autonomous' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Done when' }), { target: { value: 'Lasse picked' } });
    await enabled('Start autonomous');
    fireEvent.click(button('Start autonomous'));
    await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/sessions/s1/split'));
    // Done when goes onto the task the split makes; its mode carries no goal of its own.
    expect(posts[0].body).toMatchObject({ title: 'Phone menu', brief: 'Came up in: phone round.', relation: 'spun', when: 'park', projectId: 'bp-eml', goal: 'Lasse picked', agentMode: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } });
    expect((posts[0].body.agentMode as Record<string, unknown>).goal).toBeUndefined();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ title: 'Phone menu', parked: true })));
  });

  it('a split with Only create sends Done when, Priority and Due with the split itself', async () => {
    open({ split: { sessionId: 's1', projectId: 'bp-eml', onDone: vi.fn() } });
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLTextAreaElement).value).toBe('Phone menu'));
    fireEvent.click(screen.getByRole('radio', { name: 'Only create' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Done when' }), { target: { value: 'Lasse picked' } });
    fireEvent.click(button(/^Optional/));
    fireEvent.change(screen.getByRole('combobox', { name: 'Priority' }), { target: { value: 'high' } });
    fireEvent.change(screen.getByLabelText('Due'), { target: { value: '2099-12-24' } });
    await enabled('Create');
    fireEvent.click(button('Create'));
    await waitFor(() => expect(posts[0]?.url).toBe('/api/v1/sessions/s1/split'));
    expect(posts[0].body).toMatchObject({ when: 'park', goal: 'Lasse picked', priority: 'high', dueDate: '2099-12-24' });
    expect(posts[0].body.agentMode).toBeUndefined();
    expect(posts.some((p) => p.url.includes('/api/brain/'))).toBe(false);
  });
});
