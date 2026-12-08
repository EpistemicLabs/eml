// @vitest-environment jsdom
// A split in the New task window (what the split dialog did before): the draft fills the window, a failed split is
// sent again as the same operation, a missing draft says why, a sub-task needs a task, and an open task the topic
// already has is offered instead of a new one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { Board } from '@/lib/task-board';
import type { DraftAnswer, SplitContext } from '@/lib/split';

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
const live = vi.hoisted(() => ({ context: null as unknown, draft: null as unknown }));
vi.mock('@/lib/task-board', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTaskBoard: () => ({ data: {
    at: '', viewer: 'dominik', spaces: [{ id: 'main', name: 'Main', agents: ['atlas'], agent: 'atlas' }],
    projects: [], tasks: [], inbox: [], snoozed: [], events: [], counts: { needsYou: 0, inbox: 0 },
  } as unknown as Board }),
}));
vi.mock('@/lib/split', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  splitContext: async () => live.context,
  draftSplit: async () => live.draft,
}));

import { openNewTask, type SplitPrefill } from '@/lib/new-task';
import { NewTaskWindow } from './NewTaskWindow';

const PROJECTS = [{ id: 'p-ui', name: 'EML UI/UX' }, { id: 'p-code', name: 'EML Code' }];
const context = (patch: Partial<SplitContext> = {}): SplitContext => ({ projects: PROJECTS, openTasks: [], matchTaskId: null, hasTask: true, ...patch });
const drafted = (ctx: SplitContext = context()): DraftAnswer => ({ ok: true, draft: { title: 'Media viewer', relation: 'spun', projectId: 'p-code', brief: 'Goal: open files.' }, context: ctx });

let posts: Array<{ url: string; body: Record<string, unknown> }>;
let failOnce: boolean;
beforeEach(() => {
  document.documentElement.style.setProperty('--duration-toast', '5s');
  posts = [];
  failOnce = false;
  live.context = context();
  live.draft = drafted();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/projects') return new Response(JSON.stringify({ projects: [] }));
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ url, body });
      if (failOnce) { failOnce = false; return new Response(JSON.stringify({ error: { code: 'split_failed', message: 'stopped part-way' } }), { status: 502 }); }
      return new Response(JSON.stringify({ opId: body.opId, state: 'applied', undoUntil: new Date(Date.now() + 8000).toISOString(), taskId: 't-new' }), { status: 202 });
    }
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = (split: Partial<SplitPrefill> = {}) => {
  const onDone = vi.fn();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><NewTaskWindow /></QueryClientProvider>);
  act(() => openNewTask({ split: { sessionId: 's1', projectId: 'p-ui', onDone, ...split } }));
  return onDone;
};
const title = () => screen.getByRole('textbox', { name: 'Title' }) as HTMLTextAreaElement;
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('a split in the New task window', () => {
  it('fills in the draft and its mission, and parks it with Only create', async () => {
    const onDone = open({ upTo: 'u2' });
    await waitFor(() => expect(title().value).toBe('Media viewer'));
    expect((screen.getByRole('combobox', { name: 'Mission' }) as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('EML Code');
    fireEvent.click(screen.getByRole('radio', { name: 'Only create' }));
    fireEvent.click(button('Create'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(posts.at(-1)!.body).toMatchObject({ title: 'Media viewer', brief: 'Goal: open files.', relation: 'spun', when: 'park', projectId: 'p-code' });
    expect(onDone.mock.calls[0][0]).toMatchObject({ taskId: 't-new', title: 'Media viewer', parked: true });
  });

  it('sends the same operation again when it is pressed again after an error, and says the error', async () => {
    failOnce = true;
    const onDone = open();
    await waitFor(() => expect(title().value).toBe('Media viewer'));
    fireEvent.click(screen.getByRole('radio', { name: 'Only create' }));
    fireEvent.click(button('Create'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(button('Create'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(posts).toHaveLength(2);
    expect(posts[1].body.opId).toBe(posts[0].body.opId);
  });

  it('opens editable when no draft could be written, and says why', async () => {
    live.draft = { ok: false, message: 'The brief could not be written: not signed in', context: context() } satisfies DraftAnswer;
    open();
    expect(await screen.findByText(/not signed in\. Write the brief yourself\./)).toBeTruthy();
    expect(title().value).toBe('');
  });

  it('offers no sub-task when the chat has no task', async () => {
    live.context = context({ hasTask: false });
    live.draft = drafted(context({ hasTask: false }));
    open();
    await waitFor(() => expect(title().value).toBe('Media viewer'));
    const partOf = await screen.findByRole('combobox', { name: 'Part of' });
    expect(within(partOf).queryByRole('option', { name: /a step of/ })).toBeNull();
    expect(within(partOf).getByRole('option', { name: /unrelated to/ })).toBeTruthy();
  });

  it('takes the agent\'s own draft without asking for another, and finds its project by name', async () => {
    open({ offered: { title: 'Media viewer', relation: 'spun', projectId: 'EML Code', brief: 'Goal: files.' } });
    await waitFor(() => expect(title().value).toBe('Media viewer'));
    await waitFor(() => expect((screen.getByRole('combobox', { name: 'Mission' }) as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('EML Code'));
    expect(screen.getByText(/written by the agent/i)).toBeTruthy();
  });

  it('preselects the open task the topic looks like, and adds to it without making a new one', async () => {
    const ctx = context({ openTasks: [{ id: 't-open', title: 'media-viewer', project: null }], matchTaskId: 't-open' });
    live.context = ctx;
    live.draft = drafted(ctx);
    const onDone = open();
    expect(await screen.findByText('Media viewer', { selector: 'span' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'A new task instead' })).toBeTruthy();
    // Onto a task there is no Autonomous: that task's mode is switched from the task itself.
    expect(screen.queryByRole('radio', { name: 'Autonomous' })).toBeNull();
    fireEvent.click(button('Add to the task'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(posts.at(-1)!.body).toMatchObject({ existingTaskId: 't-open' });
    expect(posts.at(-1)!.body.agentMode).toBeUndefined();
  });
});
