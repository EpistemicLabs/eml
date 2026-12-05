// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { BoardTask } from '@/lib/task-board';


import { TaskRelated } from './TaskRelated';

const t = (patch: Partial<BoardTask>): BoardTask => ({
  id: 't', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'task', status: 'active', parentId: null, updatedAt: null,
  turn: null, coverage: { ok: false, group: 'mine' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, ...patch,
});
afterEach(cleanup);
const row = (name: RegExp) => screen.getAllByRole('treeitem').find((el) => name.test(el.getAttribute('aria-label') ?? ''))!;

describe('TaskRelated', () => {
  const top = t({ id: 'top', title: 'widget-ab-test' });
  const mid = t({ id: 'mid', title: 'preview-skews-readout', parentId: 'top', status: 'resolved' });
  const self = t({ id: 'self', title: 'builder-dock', originId: 'mid' });
  const tasks = [top, mid, self,
    t({ id: 'k1', title: 'emulator-test', originId: 'self', status: 'planned' }),
    t({ id: 'k2', title: 'release-widget', parentId: 'self', status: 'resolved' }),
  ];

  it('shows the whole tree with spun-off tasks, marks the open task and counts all of it; done branches wait for Show done', () => {
    render(<TaskRelated task={self} board={{ tasks }} onOpen={() => {}} />);
    expect(screen.getByRole('heading', { name: 'Task tree' })).toBeTruthy();
    // A done task that has open ones below it stays; a done branch hides until Show done.
    expect(screen.getAllByRole('treeitem').map((r) => r.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/^Widget ab test/), expect.stringMatching(/^Preview skews readout, Done/), expect.stringMatching(/^This task, Builder dock/),
      expect.stringMatching(/^Emulator test, Parked, spun off$/),
    ]);
    expect(row(/^This task/).getAttribute('aria-selected')).toBe('true');
    expect(row(/^Emulator test/).className).toContain('before:border-dashed');
    expect(screen.getByText('2 of 5 done')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show done' }));
    expect(row(/^Release widget, Done, sub-task$/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide done' }));
    expect(screen.queryByText('Release widget')).toBeNull();
  });

  it('draws every row on one line: no latest result under a step', () => {
    const root = t({ id: 'root', title: 'root' });
    render(<TaskRelated task={root} onOpen={() => {}} board={{ tasks: [root,
      t({ id: 'step', title: 'step', parentId: 'root', latest: { text: 'The change is ready', at: '2026-12-01T05:52:00Z' } }),
    ] }} />);
    expect(screen.queryByText(/The change is ready/)).toBeNull();
    expect(row(/^step/i).getAttribute('aria-label')).not.toMatch(/The change is ready/);
    expect(row(/^step/i).getAttribute('aria-label')).toMatch(/sub-task/);
  });

  it('says rows by icon, title and state word: no relation word, no legend', () => {
    const root = t({ id: 'root', title: 'root' });
    render(<TaskRelated task={root} onOpen={() => {}} board={{ tasks: [root,
      t({ id: 'step', title: 'step', parentId: 'root', latest: { text: 'The change is ready', at: '2026-12-01T05:52:00Z' } }),
      t({ id: 'spun', title: 'spun', originId: 'root', turn: 'agent_working' }),
      t({ id: 'parked', title: 'parked', parentId: 'root', turn: 'parked' }),
    ] }} />);
    expect(row(/^step/i).textContent).not.toMatch(/sub-task/);
    expect(row(/^spun/i).textContent).toMatch(/^spunAgent working$/i);
    expect(row(/^parked/i).textContent).toMatch(/^parkedParked$/i);
    // The relation stays a screen reader's: no relation word or legend on the rows.
    expect(screen.queryByText(/sub-task|spun off/)).toBeNull();
    expect(row(/^spun/i).querySelector('svg')?.getAttribute('class')).toContain('animate-');
  });

  it('adds a step by its name, and keeps the text when the host refuses', async () => {
    const onAddStep = vi.fn(async () => false);
    render(<TaskRelated task={self} board={{ tasks }} onOpen={() => {}} onAddStep={onAddStep} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add step' }));
    const input = screen.getByRole('textbox', { name: 'Name of the step' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: ' Get the signature ' } });
    fireEvent.submit(input.closest('form')!);
    await vi.waitFor(() => expect(onAddStep).toHaveBeenCalledWith('Get the signature', expect.any(String)));
    expect(input.value).toBe(' Get the signature ');
    input.focus();
    onAddStep.mockResolvedValue(true);
    const first = (onAddStep.mock.calls[0] as unknown[])[1];
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.submit(input.closest('form')!);
    // the same click again is the same operation: the host adds one step
    await vi.waitFor(() => expect((onAddStep.mock.calls[1] as unknown[])[1]).toBe(first));
    const again = await screen.findByRole('button', { name: '+ Add step' });
    expect(document.activeElement).toBe(again);
  });

  it('opens the clicked task, and has no fold arrows', () => {
    const onOpen = vi.fn();
    render(<TaskRelated task={self} board={{ tasks }} onOpen={onOpen} />);
    fireEvent.click(row(/^Emulator test/).querySelector('[data-tree-row]')!);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'k1' }));
    expect(document.querySelector('[data-tree-toggle]')).toBeNull();
  });

  it('shows no tree for a task alone: no parent, no origin, no sub-tasks', () => {
    const { container } = render(<TaskRelated task={top} board={{ tasks: [top] }} onOpen={() => {}} />);
    expect(container.innerHTML).toBe('');
    cleanup();
    // Adding a step still has its place.
    render(<TaskRelated task={top} board={{ tasks: [top] }} onOpen={() => {}} onAddStep={async () => true} />);
    expect(screen.queryByRole('tree')).toBeNull();
    expect(screen.getByRole('button', { name: '+ Add step' })).toBeTruthy();
  });

  it('says a step whose agent stopped "Stopped", in red, not "Needs you"', () => {
    const root = t({ id: 'root', title: 'root' });
    render(<TaskRelated task={root} onOpen={() => {}} board={{ tasks: [root,
      t({ id: 'sync', title: 'sync', parentId: 'root', turn: 'needs_you', group: 'failed', waitingOn: { who: 'dominik', kind: 'stopped' } }),
    ] }} />);
    expect(row(/^sync/i).textContent).toMatch(/^syncStopped$/i);
    expect(row(/^sync/i).getAttribute('aria-label')).toMatch(/^sync, Stopped/i);
    expect(row(/^sync/i).querySelector('svg')?.getAttribute('data-kind')).toBe('stopped');
  });
});
