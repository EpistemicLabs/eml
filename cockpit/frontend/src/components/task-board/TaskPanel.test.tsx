// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { type ComponentProps, createRef, type ReactNode } from 'react';

import type { Board, BoardTask, InboxItem } from '@/lib/task-board';
import { DAY_MS } from '@/lib/time';

// The journal shows or hides with its engram's load; that is what moved the Related block's copies in.
const live = vi.hoisted(() => ({ engram: undefined as unknown }));
vi.mock('@/lib/queries', () => ({ useEngram: () => ({ data: live.engram }) }));
vi.mock('@/components/task-sections', () => ({
  TaskJournal: () => <div>journal</div>, TaskHubBlocks: () => null,
  useTaskHub: () => ({ parentId: null, children: [], decisions: [], notes: [], rest: [] }),
}));
vi.mock('@/components/ui/session-chat', () => ({ SessionChat: ({ composer }: { composer?: React.ReactNode }) => <div data-testid="session-chat">{composer}</div> }));

import { focusReply, TaskPanel, type TaskSurface } from './TaskPanel';

const NOW = Date.now();
const task = (patch: Partial<BoardTask>): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'task', status: 'active', parentId: null, updatedAt: new Date(NOW).toISOString(),
  turn: 'needs_you', group: 'own', coverage: { ok: false, group: 'mine' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, owner: 'lara', ...patch,
});
const parent = task({ id: 'parent', title: 'claude-mcp-plugin-marketing-channel-research' });
const board = (p: BoardTask): Board => ({
  at: new Date(NOW).toISOString(), viewer: 'lara',
  spaces: [{ id: 'main', name: 'Main', agents: ['atlas'] }],
  projects: [{ spaceId: 'main', id: 'acme', name: 'Acme', goal: null }],
  tasks: [p, task({ id: 'child', title: 'claude-channel-demand-check', parentId: 'parent' })],
  inbox: [], snoozed: [], events: [], counts: { inbox: 0 },
});

const client = new QueryClient();
/** The panel's handlers a test does not look at. */
const acts = { chatRef: createRef<HTMLElement>(), onBar: async () => {}, onTell: async () => true, onTake: () => {}, onAddStep: async () => true, onCloseDone: () => {}, desk: { nameOf: () => null, open: () => {}, back: () => {} } };
afterEach(() => { cleanup(); live.engram = undefined; });

describe('the task panel', () => {
  it('shows the task tree once while the journal and the question box come and go', () => {
    const panel = (t: BoardTask) => (
      <MemoryRouter><QueryClientProvider client={client}>
        <TaskPanel {...acts} task={t} board={board(t)} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
      </QueryClientProvider></MemoryRouter>
    );
    const { rerender } = render(panel(parent));
    for (let i = 0; i < 8; i++) {
      live.engram = i % 2 === 0 ? { id: 'parent' } : undefined;
      const t = i % 3 === 0 ? { ...parent, group: 'asked' as const, waitingOn: { who: 'lara', kind: 'question' as const, why: 'Go?' } } : { ...parent };
      rerender(panel(t));
      expect(screen.getAllByRole('heading', { name: 'Task tree' })).toHaveLength(1);
      expect(screen.getAllByRole('tree', { name: 'Task tree' })).toHaveLength(1);
    }
  });

  it('lists the folds closed, Goal & description first, by title, count and a hint; stage is a plain row; Owner · Agent · mode, with — for no agent', () => {
    live.engram = { id: 't', content: 'The description.', tags: [], subjects: [], properties: { context: 'Came up in a call.' }, entries: [
      { id: 'e1', kind: 'note', text: 'one', at: new Date(NOW).toISOString() }, { id: 'e2', kind: 'change', text: 'two', at: new Date(NOW).toISOString() },
    ] };
    render(
      <MemoryRouter><QueryClientProvider client={client}>
        <TaskPanel {...acts} task={task({ goal: 'Shipped', stage: 'planning', checkpoint: 'after' })} board={board(parent)} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
      </QueryClientProvider></MemoryRouter>,
    );
    const folds = [...document.querySelectorAll('details')];
    expect(folds.map((d) => d.querySelector('summary')!.textContent)).toEqual([
      'Goal & descriptionShipped', 'Detailsstage planning · autonomy level 2 · act, then ask for review', 'ContextCame up in a call.', expect.stringMatching(/^Journal2newest /),
    ]);
    expect(folds.every((d) => !d.open)).toBe(true);
    const details = within(folds[1]);
    expect(details.getByText('Stage').nextElementSibling?.textContent).toBe('planning');
    expect(screen.getByLabelText('Owner, agent and mode').textContent).toMatch(/^Owner .+·Agent —·Mode ?with you/);
    expect(screen.getByLabelText('Owner, agent and mode').textContent).not.toMatch(/Delegat/);
  });

  it('names only the mission in its header, also for a step: no parent there', () => {
    const child = task({ id: 'child', title: 'claude-channel-demand-check', parentId: 'parent' });
    render(
      <MemoryRouter><QueryClientProvider client={client}>
        <TaskPanel {...acts} task={child} board={{ ...board(parent), tasks: [parent, child] }} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
      </QueryClientProvider></MemoryRouter>,
    );
    expect(screen.getByRole('navigation', { name: 'Mission' }).textContent).toBe('Acme');
  });

  it('shows no "from <origin task>" line for a spun-off task: the tree shows where it came from', () => {
    const spun = task({ id: 'spun', title: 'spun-off-task', originId: 'parent', rel: 'spun' });
    render(
      <MemoryRouter><QueryClientProvider client={client}>
        <TaskPanel {...acts} task={spun} board={{ ...board(parent), tasks: [parent, spun] }} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
      </QueryClientProvider></MemoryRouter>,
    );
    expect(screen.queryByText(/^from\b/)).toBeNull();
    expect(screen.getByRole('tree', { name: 'Task tree' })).toBeTruthy();
  });

  describe('a closed task', () => {
    const closed = (patch: Partial<BoardTask>) => task({ id: 'c', status: 'invalidated', turn: null, group: undefined, closedAt: new Date(NOW).toISOString(), outcome: 'Not needed', agent: 'atlas', mode: 'autonomous', checkpoint: 'after', ...patch });
    const show = (t: BoardTask, onReopen = vi.fn(), viewer = 'lara', onContinue = vi.fn(async () => true)) => {
      render(
        <MemoryRouter><QueryClientProvider client={client}>
          <TaskPanel {...acts} task={t} board={{ ...board(parent), viewer, closed: [] }} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={onReopen} onContinue={onContinue} />
        </QueryClientProvider></MemoryRouter>,
      );
      return onReopen;
    };
    const input = () => screen.getByRole('textbox', { name: /Write to reopen it|What should the follow-up do/ });

    it('keeps an input under its chat: Enter reopens with the message, ⌥Enter starts a follow-up', async () => {
      const onContinue = vi.fn(async () => true);
      show(closed({ status: 'resolved' }), vi.fn(), 'lara', onContinue);
      expect(input().getAttribute('placeholder')).toBe('Write to reopen it…');
      fireEvent.change(input(), { target: { value: 'one more fix' } });
      fireEvent.keyDown(input(), { key: 'Enter' });
      await vi.waitFor(() => expect(onContinue).toHaveBeenCalledWith(expect.objectContaining({ id: 'c' }), 'one more fix', 'reopen', expect.any(Function)));
      await vi.waitFor(() => expect((input() as HTMLTextAreaElement).value).toBe(''));
      fireEvent.change(input(), { target: { value: 'something new' } });
      fireEvent.keyDown(input(), { key: 'Enter', altKey: true });
      await vi.waitFor(() => expect(onContinue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'c' }), 'something new', 'follow_up', expect.any(Function)));
      expect(screen.getByRole('button', { name: /As follow-up/ })).toBeTruthy();
    });

    it('keeps the text when the cockpit refuses, and Shift+Enter is a new line', async () => {
      const onContinue = vi.fn(async () => false);
      show(closed({ status: 'resolved' }), vi.fn(), 'lara', onContinue);
      fireEvent.change(input(), { target: { value: 'keep me' } });
      fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true });
      expect(onContinue).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
      await vi.waitFor(() => expect(onContinue).toHaveBeenCalled());
      await vi.waitFor(() => expect((input() as HTMLTextAreaElement).value).toBe('keep me'));
    });

    it('makes a follow-up the main way after 7 days, and the only one for a replaced task; none for someone else\'s', () => {
      show(closed({ status: 'resolved', closedAt: new Date(NOW - 8 * DAY_MS).toISOString() }));
      expect(screen.getByRole('button', { name: /^Start follow-up/ })).toBeTruthy();
      expect(screen.getByRole('button', { name: /Reopen & send/ })).toBeTruthy();
      cleanup();
      show(closed({ blocked: 'superseded', status: 'superseded' }));
      expect(screen.getByRole('button', { name: /^Start follow-up/ })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Reopen & send|^Send/ })).toBeNull();
      expect(screen.getByText(/can't be reopened: a follow-up starts a new task/)).toBeTruthy();
      cleanup();
      show(closed({ owner: 'dominik' }));
      expect(screen.queryByRole('textbox', { name: /Write to reopen it|What should the follow-up do/ })).toBeNull();
    });

    it('says how it ended and reopens with the reason; no mode buttons', () => {
      const onReopen = show(closed({}));
      // The ending in the panel; the task tree's row says the state word too.
      expect(screen.getByText('Dropped', { selector: 'b' })).toBeTruthy();
      expect(screen.getByText(/Not needed/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Switch to|Run Atlas now/ })).toBeNull();
      fireEvent.change(screen.getByRole('textbox', { name: 'Why reopen (optional)' }), { target: { value: 'found a bug' } });
      fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
      expect(onReopen).toHaveBeenCalledWith(expect.objectContaining({ id: 'c' }), 'found a bug');
    });

    it('offers no Reopen to someone else, nor for a replaced task or one under a closed parent', () => {
      show(closed({ owner: 'dominik' }));
      expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
      expect(screen.getByText(/Only its owner \(dominik\)/)).toBeTruthy();
      cleanup();
      show(closed({ blocked: 'superseded', status: 'superseded' }));
      expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
      expect(screen.getByText(/Another task replaced it/)).toBeTruthy();
      cleanup();
      show(closed({ blocked: 'parent_closed', parentId: 'gone' }));
      expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
      expect(screen.getByText(/reopen the parent first/)).toBeTruthy();
    });

    it('a replaced task links the task that replaced it and sends you there instead of offering a follow-up', () => {
      const onOpenTask = vi.fn();
      render(
        <MemoryRouter><QueryClientProvider client={client}>
          <TaskPanel {...acts} task={closed({ blocked: 'superseded', status: 'superseded', replacedBy: 'parent' })} board={{ ...board(parent), viewer: 'lara', closed: [] }} now={NOW} sessions={[]} spaces={[]}
            onClose={() => {}} onOpenTask={onOpenTask} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
        </QueryClientProvider></MemoryRouter>,
      );
      expect(screen.queryByRole('button', { name: /^Start follow-up/ })).toBeNull();
      expect(screen.getByText(/write there, its sessions go on in it/)).toBeTruthy();
      const links = screen.getAllByRole('button', { name: /claude mcp plugin marketing channel research/i });
      expect(links).toHaveLength(2);
      fireEvent.click(links[0]!);
      expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ id: 'parent' }));
    });

    describe('a replaced task whose replacement is closed, unknown, or named only by its closed entry', () => {
      const closedEntry = (id: string, patch: Record<string, unknown> = {}) => ({ id, spaceId: 'main', spaceName: 'Main', project: 'acme', title: id, status: 'resolved', closedAt: new Date(NOW).toISOString(), parentId: null, originId: null, sessionIds: [], ...patch });
      const showWith = (t: BoardTask, closedList: unknown[], onOpenTask = vi.fn()) => {
        render(
          <MemoryRouter><QueryClientProvider client={client}>
            <TaskPanel {...acts} task={t} board={{ ...board(parent), viewer: 'lara', closed: closedList as never }} now={NOW} sessions={[]} spaces={[]}
              onClose={() => {}} onOpenTask={onOpenTask} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
          </QueryClientProvider></MemoryRouter>,
        );
        return onOpenTask;
      };

      it('links a closed replacement, opens it, and still offers a follow-up', () => {
        const onOpenTask = showWith(closed({ blocked: 'superseded', status: 'superseded', replacedBy: 'next' }), [closedEntry('next', { displayTitle: 'Next step' })]);
        expect(screen.getByRole('button', { name: /^Start follow-up/ })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
        expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ id: 'next', status: 'resolved' }));
      });

      it('says another task replaced it, without a link, when the board does not know the replacement', () => {
        showWith(closed({ blocked: 'superseded', status: 'superseded', replacedBy: 'unknown' }), []);
        expect(screen.getByText('Another task replaced it: go on there.')).toBeTruthy();
        expect(screen.queryByText(/Replaced by/)).toBeNull();
      });

      it('reads the replacement from the closed entry when the task itself does not carry it', () => {
        showWith(closed({ blocked: 'superseded', status: 'superseded' }), [closedEntry('c', { status: 'superseded', blocked: 'superseded', replacedBy: 'parent' })]);
        expect(screen.getByText(/write there, its sessions go on in it/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: /^Start follow-up/ })).toBeNull();
      });
    });

    it('under its session\'s chat: the input for the owner; for someone else\'s task or one being reopened, a note', () => {
      const withSession = (patch: Partial<BoardTask>, viewer = 'lara') => render(
        <MemoryRouter><QueryClientProvider client={client}>
          <TaskPanel {...acts} task={closed({ status: 'resolved', sessionIds: ['s1'], ...patch })} board={{ ...board(parent), viewer, closed: [] }} now={NOW} spaces={[]}
            sessions={[{ id: 's1', spaceId: 'main', __projectId: 'acme', lastActivity: new Date(NOW).toISOString() } as never]}
            onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
        </QueryClientProvider></MemoryRouter>,
      );
      withSession({});
      expect(screen.getByTestId('session-chat').querySelector('textarea')).toBeTruthy();
      cleanup();
      withSession({ owner: 'dominik' });
      expect(screen.getByTestId('session-chat').textContent).toContain('Only its owner (dominik) can go on with this task.');
      cleanup();
      withSession({ pending: { opId: 'op', kind: 'reopen', undoUntil: new Date(NOW + 8000).toISOString() } });
      expect(screen.getByTestId('session-chat').textContent).toContain('Reopening…');
    });

    it('lists, once reopened, what closed with it for the chat', () => {
      show(task({ id: 'r', reopenedWith: [{ id: 'd1', type: 'decision', title: 'use-postgres' }] }));
      expect(screen.getByText('Closed with it, not back yet')).toBeTruthy();
      expect(screen.getByText(/decision · use postgres/i)).toBeTruthy();
    });
  });

  describe('the ⋯ menu', () => {
    const show = (t: BoardTask, inbox: InboxItem[] = []) => {
      const on = { onSwitchMode: vi.fn(), onDrop: vi.fn(), onCloseDone: vi.fn(), onPark: vi.fn(), onRemoveWait: vi.fn() };
      render(
        <MemoryRouter><QueryClientProvider client={client}>
          <TaskPanel {...acts} {...on} task={t} board={{ ...board(t), inbox }} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onReopen={() => {}} onContinue={async () => true} />
        </QueryClientProvider></MemoryRouter>,
      );
      return on;
    };
    const entries = () => { fireEvent.click(screen.getByRole('button', { name: 'More task actions' })); return screen.getAllByRole('menuitem').map((m) => `${m.textContent}${(m as HTMLButtonElement).disabled ? ' (off)' : ''}`); };
    const pick = (name: string) => { fireEvent.click(screen.getByRole('button', { name: 'More task actions' })); fireEvent.click(screen.getByRole('menuitem', { name })); };

    it('has Park ▸, then Close as done and Not needed, and each does what it says (decision 4e85c9b7)', () => {
      const on = show(task({ id: 'o' }));
      expect(entries()).toEqual(['Park', 'Close as done', 'Not needed']);
      expect(document.querySelector('[role="menu"] hr')).toBeTruthy();
      // Park opens the same choices as the activity box's Park ▾.
      fireEvent.click(screen.getByRole('menuitem', { name: 'Park' }));
      const sub = within(screen.getByRole('menu', { name: 'Park' }));
      expect(sub.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([expect.stringMatching(/^Tomorrow/), expect.stringMatching(/^Monday/), 'Pick a date…', 'No date']);
      fireEvent.click(sub.getByRole('menuitem', { name: 'No date' }));
      expect(on.onPark).toHaveBeenCalledWith(expect.objectContaining({ id: 'o' }), 'open');
      pick('Close as done');
      expect(on.onCloseDone).toHaveBeenCalledWith(expect.objectContaining({ id: 'o' }));
      pick('Not needed');
      expect(on.onDrop).toHaveBeenCalledWith(expect.objectContaining({ id: 'o' }));
      // Pick a date… shows the date and time fields in the task column.
      fireEvent.click(screen.getByRole('button', { name: 'More task actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Park' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Pick a date…' }));
      expect(screen.getByRole('group', { name: 'Park until: pick a date' })).toBeTruthy();
      cleanup();
      show(task({ id: 'c', status: 'resolved', turn: null }));
      expect(screen.queryByRole('button', { name: 'More task actions' })).toBeNull();
    });

    it('offers Park only to the owner, while the task asks them nothing, is not parked and its agent is not on it', () => {
      const without = (t: BoardTask, inbox: InboxItem[] = []) => { show(t, inbox); const e = entries(); cleanup(); return e; };
      expect(without(task({ id: 'x', owner: 'kai' }))).toEqual(['Close as done', 'Not needed']);
      expect(without(task({ id: 'x', turn: 'parked' }))).toEqual(['Close as done', 'Not needed']);
      expect(without(task({ id: 'x', turn: 'agent_working', agent: 'atlas', mode: 'autonomous' }))).toEqual(['Close as done', 'Not needed']);
      const question: InboxItem = { key: 'task:x@q', kind: 'question', space: 'main', title: 'task', text: 'Go?', since: new Date(NOW).toISOString(), taskId: 'x', waitId: 'w1' };
      expect(without(task({ id: 'x', group: 'asked', waitingOn: { who: 'lara', kind: 'question', why: 'Go?' } }), [question])).toEqual(['Close as done', 'Not needed']);
    });

    it('leaves out Close as done where the box\'s Close task does the same, and keeps Remove wait beside Park', () => {
      const review: InboxItem = { key: 'task:r@r', kind: 'review', space: 'main', title: 'task', text: 'Review: done', since: new Date(NOW).toISOString(), taskId: 'r', waitId: 'w1' };
      show(task({ id: 'r', turn: 'review', group: undefined, waitingOn: { who: 'lara', kind: 'review', why: 'Review: done' } }), [review]);
      expect(entries()).toEqual(['Not needed']);
      cleanup();
      show(task({ id: 'w', turn: 'waiting_on_others', group: undefined, outsideWaits: [{ id: 'ow1', who: 'outside:Kevin', why: 'Kevin answers' }] }));
      expect(entries()).toEqual(['Park', 'Remove wait: Kevin answers', 'Close as done', 'Not needed']);
    });

    it('closes nothing the host would refuse: open steps, and a routine someone else owns', () => {
      show(task({ id: 'p', turn: 'agent_scheduled', group: 'steps', steps: { covered: true, open: [{ id: 'a', name: 'A', how: 'working', who: 'atlas' }] } }));
      expect(entries()).toEqual(['Park', 'Close as done (off)', 'Not needed (off)']);
      expect(screen.getByText('It has open sub-tasks: close or move them first.')).toBeTruthy();
      cleanup();
      show(task({ id: 'r', owner: 'kai', hasSchedule: true, schedule: { crons: ['0 8 * * *'] } }));
      expect(entries()).toEqual(['Close as done (off)', 'Not needed (off)']);
    });

    it('has no Autonomous…: the mode chip in the Owner · Agent · Mode row opens that dialog', () => {
      const on = show(task({ id: 'a', agent: 'atlas', mode: 'autonomous', turn: 'waiting_on_others', group: undefined }));
      expect(entries()).not.toContain('Autonomous…');
      fireEvent.keyDown(document, { key: 'Escape' });
      const row = within(screen.getByLabelText('Owner, agent and mode'));
      expect(row.getByText('Mode')).toBeTruthy();
      fireEvent.click(row.getByRole('button', { name: /: change$/ }));
      expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Change autonomous settings…', 'Switch to with you']);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Change autonomous settings…' }));
      expect(on.onSwitchMode).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), 'autonomous');
    });

    it('does not say a review held back is waiting on you', () => {
      const steps = { covered: true, open: [{ id: 'a', name: 'A', how: 'working' as const, who: 'atlas' }] };
      const waitingOn = { who: 'lara', kind: 'review', why: 'Review: done' };
      show(task({ id: 'h', agent: 'atlas', mode: 'autonomous', turn: 'agent_scheduled', group: 'steps', steps, waitingOn, heldReview: true }));
      expect(screen.queryByText(/your review/)).toBeNull();
      expect(screen.getByLabelText('Activity').className).not.toContain('status-you');
      cleanup();
      const review = { key: 'r', kind: 'review' as const, space: 'main', title: 'task', text: 'Review: done', since: new Date(NOW).toISOString(), taskId: 'h', waitId: 'w' };
      render(
        <MemoryRouter><QueryClientProvider client={client}>
          <TaskPanel {...acts} task={task({ id: 'h', agent: 'atlas', mode: 'autonomous', turn: 'review', group: undefined, waitingOn })} board={{ ...board(parent), inbox: [review] }} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
        </QueryClientProvider></MemoryRouter>,
      );
      expect(screen.getByText('Waiting for your review')).toBeTruthy();
    });

  });

});

describe('the task panel on the task state model (v0.23)', () => {
  const show = (t: BoardTask, handlers: { onSwitchMode?: () => void } = {}) => render(
    <MemoryRouter><QueryClientProvider client={client}>
      <TaskPanel {...acts} task={t} board={board(t)} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={handlers.onSwitchMode ?? (() => {})} onDrop={() => {}} onSchedule={async () => true} onReopen={() => {}} onContinue={async () => true} />
    </QueryClientProvider></MemoryRouter>,
  );

  it('shows another member\'s session in the session switcher, named by its state and cockpit; several questions are a numbered list', () => {
    const why = 'Which address? · Which tone? · One job or several?';
    const t = task({ group: 'asked', agent: 'atlas', mode: 'autonomous', waitingOn: { who: 'lara', kind: 'question', why }, runs: [
      { id: 'b', member: 'dominik', agent: 'motti', state: 'stale', lastActivityAt: new Date(NOW - 2 * 3_600_000).toISOString(), here: false },
    ] });
    const asked = { key: 'q', kind: 'question' as const, space: 'main', title: 'task', text: why, since: new Date(NOW).toISOString(), taskId: 't', waitId: 'w', sessionId: 'b' };
    render(
      <MemoryRouter><QueryClientProvider client={client}>
        <TaskPanel {...acts} task={t} board={{ ...board(t), inbox: [asked] }} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onSchedule={async () => true} onReopen={() => {}} onContinue={async () => true} />
      </QueryClientProvider></MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sessions on it' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(["Motti · silent · Dominik's cockpit"]);
    expect(screen.getByText('Waiting for your answer')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Questions' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Which address?', 'Which tone?', 'One job or several?']);
    // its session runs on another cockpit: nothing here starts a second one
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('orders its own sessions in the switcher by attention: the one the task waits on first, named needs input', () => {
    const session = (id: string, minutesAgo: number) => ({ id, spaceId: 'main', __projectId: 'bp-acme', state: 'ended', summary: id, createdAt: new Date(NOW - 3_600_000).toISOString(), lastActivity: new Date(NOW - minutesAgo * 60_000).toISOString(), readAt: null, resultAt: null, attention: null }) as never;
    render(
      <MemoryRouter><QueryClientProvider client={client}>
        <TaskPanel {...acts} task={task({ group: 'asked', agent: 'atlas', mode: 'autonomous', sessionIds: ['newer', 'asking'], waitingOn: { who: 'lara', kind: 'question', why: 'Go?', session_id: 'asking' } })}
          board={board(parent)} now={NOW} sessions={[session('newer', 1), session('asking', 30)]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
      </QueryClientProvider></MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sessions on it' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Atlas · needs input', 'Atlas · idle']);
  });

  it('lists the earlier sessions in the switcher: its own reopen their chat, another member\'s is only shown', () => {
    const at = new Date(NOW - DAY_MS).toISOString();
    const put = { id: 'old', spaceId: 'main', __projectId: 'bp-acme', state: 'ended', summary: 'old', createdAt: at, lastActivity: at, readAt: null, resultAt: null, attention: null, archivedAt: at } as never;
    render(
      <MemoryRouter><QueryClientProvider client={client}>
        <TaskPanel {...acts} task={task({ turn: 'agent_scheduled', group: 'routine', agent: 'atlas', mode: 'autonomous', earlierRuns: [
          { id: 'old', member: 'lara', agent: 'atlas', startedAt: at, endedAt: at, endReason: 'finished', result: '4 mails need you', here: true },
          { id: 'theirs', member: 'dominik', agent: 'motti', startedAt: at, endedAt: at, endReason: 'finished', result: null, here: false },
        ] })} board={board(parent)} now={NOW} sessions={[put]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
      </QueryClientProvider></MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sessions on it' }));
    const theirs = screen.getByRole('menuitem', { name: /Motti · .*on Dominik's cockpit/ });
    expect((theirs as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: /Atlas · .* · finished · 4 mails need you/ }));
    expect(screen.getByTestId('session-chat')).toBeTruthy();
  });

  it('keeps its real state and adds one line while a command of its session still runs', () => {
    const since = new Date(NOW - 12 * 60_000).toISOString();
    show(task({ turn: 'waiting_on_others', group: 'mission', agent: 'atlas', mode: 'autonomous', nextRunAt: new Date(NOW + DAY_MS).toISOString(), commands: [{ description: 'Run the tests', since }] }));
    expect(screen.getByText(/^Atlas checks back/)).toBeTruthy();
    expect(screen.getByText('A command is still running (Run the tests, 12 min); the session continues when it finishes.')).toBeTruthy();
    cleanup();
    show(task({ turn: 'waiting_on_others', group: 'mission', agent: 'atlas', mode: 'autonomous', nextRunAt: new Date(NOW + DAY_MS).toISOString() }));
    expect(screen.queryByText(/still running/)).toBeNull();
  });

  it('shows that line on its own when the task has no state box, and not on a closed task', () => {
    const commands = [{ description: 'Run the tests', since: new Date(NOW - 12 * 60_000).toISOString() }];
    const line = 'A command is still running (Run the tests, 12 min); the session continues when it finishes.';
    show(task({ turn: 'review', group: undefined, agent: 'atlas', mode: 'autonomous', waitingOn: { who: 'lara', kind: 'review', why: 'Review: done' }, commands }));
    expect(screen.getByText(line)).toBeTruthy();
    cleanup();
    show(task({ group: 'own', commands }));
    expect(screen.getByText(line)).toBeTruthy();
    cleanup();
    show(task({ status: 'resolved', turn: 'done', group: undefined, commands }));
    expect(screen.queryByText(/still running/)).toBeNull();
  });

  it('says what a check-back a session set waits for, and shows its wake-up first in the Schedule block', () => {
    const onSwitchMode = vi.fn();
    const at = new Date(NOW + DAY_MS).toISOString();
    show(task({ turn: 'waiting_on_others', group: 'mission', agent: 'atlas', mode: 'autonomous', goal: 'Orders sync both ways', nextRunAt: at, hasSchedule: true, schedule: { at, why: 'Check whether the supplier answered.', by_session: 's1' } }), { onSwitchMode });
    // Waiting (decision task-waiting-column-means-waiting): who checks back, and what it checks.
    expect(screen.getByText(/^Atlas checks back/)).toBeTruthy();
    const section = within(screen.getByRole('region', { name: 'Schedule' }));
    expect(section.getByText(/^Wake-up \d{1,2} \w{3}( \d{4})? \d\d:\d\d$/)).toBeTruthy();
    expect(section.getByText('Check whether the supplier answered.')).toBeTruthy();
    expect(section.getByRole('button', { name: 'Check back' })).toBeTruthy();
    // a wake-up alone is no routine: no next run, no times, no Run now
    expect(section.queryByText(/^Next run/)).toBeNull();
    expect(section.queryByRole('list', { name: 'Repeating times' })).toBeNull();
    expect(section.queryByRole('button', { name: 'Run now' })).toBeNull();
    expect(screen.queryByText('Next look')).toBeNull();
    // the goal is in its fold
    expect(screen.getByLabelText('Goal').textContent).toBe('GoalOrders sync both ways');
    expect(screen.getByLabelText('Goal').closest('details')?.textContent).toMatch(/^Goal & description/);
    fireEvent.click(section.getByRole('button', { name: 'Add a time…' }));
    expect(onSwitchMode).toHaveBeenCalledWith(expect.objectContaining({ id: 't' }), 'schedule');
  });
});

describe('the chat column', () => {
  const asked = (sessionId: string) => ({ key: 'q', kind: 'question' as const, space: 'main', title: 'task', text: 'Go?', since: new Date(NOW).toISOString(), taskId: 't', waitId: 'w', sessionId });
  const panel = (t: BoardTask, b: Board) => render(
    <MemoryRouter><QueryClientProvider client={client}>
      <TaskPanel {...acts} task={t} board={b} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
    </QueryClientProvider></MemoryRouter>,
  );

  it('heads the chat with the agent\'s tile and the title in the title size; no ⓘ beside the agent', () => {
    const t = task({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after' });
    panel(t, board(t));
    const chat = within(screen.getByRole('region', { name: 'Session' }));
    expect(chat.getByText('A').closest('[aria-hidden]')).toBeTruthy();
    expect(chat.getByText('Atlas')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'task' }).className).toContain('text-title');
    expect(screen.queryByRole('button', { name: 'What the agent means' })).toBeNull();
  });

  it('says the session has ended when the question\'s session is gone, and that answering starts a new one', () => {
    const t = task({ group: 'asked', agent: 'atlas', mode: 'autonomous', waitingOn: { who: 'lara', kind: 'question', why: 'Go?', session_id: 'gone' } });
    panel(t, { ...board(t), inbox: [asked('gone')] });
    const box = within(screen.getByLabelText('No session'));
    expect(box.getByText('This session has ended')).toBeTruthy();
    expect(box.getByText("Its question is still open. Answer below: Atlas starts a new session with the task's journal and your answer.")).toBeTruthy();
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('keeps alpha\'s words when the task has no session at all', () => {
    const t = task({ agent: 'atlas', mode: 'autonomous' });
    panel(t, board(t));
    const box = within(screen.getByLabelText('No session'));
    expect(box.getByText('No session on this task.')).toBeTruthy();
    expect(box.getByText(/^Write below: Atlas starts with your message/)).toBeTruthy();
    expect(screen.queryByText('This session has ended')).toBeNull();
  });
});

describe('a task in a shared space', () => {
  it('names the home\'s own agent, not the first agent of the space\'s brain, when the task has no agent', () => {
    const t = task({ id: 'shared', title: 'shared-task' });
    const shared: Board = { ...board(t), spaces: [{ id: 'main', name: 'Main', agents: ['atlas', 'motti'], agent: 'motti' }] };
    render(
      <MemoryRouter><QueryClientProvider client={client}>
        <TaskPanel {...acts} task={t} board={shared} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} />
      </QueryClientProvider></MemoryRouter>,
    );
    expect(screen.getByText(/Write below: Motti starts with your message/)).toBeTruthy();
    expect(screen.getByPlaceholderText('Message Motti…')).toBeTruthy();
    expect(screen.queryByText(/Atlas/)).toBeNull();
  });
});

describe('a task without a schedule', () => {
  it('shows the Schedule block with Nothing scheduled; a closed task has none, also one that had a schedule', () => {
    const panel = (t: BoardTask) => render(
      <MemoryRouter><QueryClientProvider client={client}>
        <TaskPanel {...acts} task={t} board={board(t)} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onSchedule={async () => true} onReopen={() => {}} onContinue={async () => true} />
      </QueryClientProvider></MemoryRouter>,
    );
    panel(task({ goal: 'Shipped' }));
    expect(within(screen.getByRole('region', { name: 'Schedule' })).getByText('Nothing scheduled')).toBeTruthy();
    cleanup();
    panel(task({ status: 'resolved', turn: null, group: undefined, schedule: { crons: ['0 8 * * 1-5'] } }));
    expect(screen.queryByRole('region', { name: 'Schedule' })).toBeNull();
  });
});

describe('the task panel on a second surface', () => {
  const noSession = task({ id: 'bare', title: 'bare-task', turn: 'waiting_on_others' });
  const surface = (name: string, setChatOpen: (on: boolean) => void = () => {}): TaskSurface => ({
    titleId: `${name}-title`, chatId: `${name}-chat`, paneId: name, backLabel: 'Search', chatOpen: false, setChatOpen,
  });
  const panel = (t: BoardTask, props: Partial<ComponentProps<typeof TaskPanel>> = {}) => (
    <TaskPanel {...acts} task={t} board={{ ...board(parent), tasks: [t] }} now={NOW} sessions={[]} spaces={[]} onClose={() => {}} onOpenTask={() => {}} onSwitchMode={() => {}} onDrop={() => {}} onReopen={() => {}} onContinue={async () => true} {...props} />
  );
  const show = (node: ReactNode) => render(<MemoryRouter><QueryClientProvider client={client}>{node}</QueryClientProvider></MemoryRouter>);

  it('has ids of its own, and focusReply puts the cursor in the box of the panel it is given', () => {
    const inbox = createRef<HTMLElement>();
    const search = createRef<HTMLElement>();
    show(<>{panel(noSession, { chatRef: inbox })}{panel(noSession, { surface: surface('search-task'), chatRef: search })}</>);
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    focusReply(search);
    expect(document.activeElement?.tagName).toBe('TEXTAREA');
    expect(search.current?.contains(document.activeElement)).toBe(true);
    focusReply(inbox);
    expect(inbox.current?.contains(document.activeElement)).toBe(true);
  });

  it('names where its phone screens go back to, and keeps the chat screen in the surface', () => {
    const setChatOpen = vi.fn();
    show(panel(noSession, { phone: true, surface: surface('search-task', setChatOpen) }));
    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Inbox' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Open the chat with/ }));
    expect(setChatOpen).toHaveBeenCalledWith(true);
  });

  it('offers Start on desk only for an open task without a session, and only where a start is given', () => {
    const start = vi.fn();
    const desk = { ...acts.desk, start };
    const button = () => screen.queryByRole('button', { name: 'Start on desk' });
    show(panel(noSession, { desk }));
    expect(button()!.querySelector('svg')!.classList).toContain('lucide-square-play');
    fireEvent.click(button()!);
    expect(start).toHaveBeenCalledWith(noSession);
    cleanup();

    // Moving a session that is there onto a desk looks different from starting one.
    show(panel(task({ id: 'busy', sessionIds: ['s1'] }), { desk, sessions: [{ id: 's1', spaceId: 'main' }] as never }));
    expect(screen.getByRole('button', { name: 'Open on desk' }).querySelector('svg')!.classList).not.toContain('lucide-square-play');
    cleanup();

    show(panel(task({ id: 'done', status: 'resolved', turn: null, closedAt: new Date(NOW).toISOString() }), { desk }));
    expect(button()).toBeNull();
    cleanup();

    show(panel(task({ id: 'far', runs: [{ id: 'r1', here: false, member: 'dom' }] as BoardTask['runs'] }), { desk }));
    expect(button()).toBeNull();
    cleanup();

    show(panel(noSession));
    expect(button()).toBeNull();
  });
});
