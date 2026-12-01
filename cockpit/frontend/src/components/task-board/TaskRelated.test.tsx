// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { BoardTask } from '@/lib/task-board';

import { setTimeZoneForTest } from '@/lib/time-zone';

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

  it('shows the whole tree, marks the open task and counts all of it', () => {
    render(<TaskRelated task={self} board={{ tasks }} onOpen={() => {}} />);
    expect(screen.getAllByRole('treeitem').map((r) => r.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/^Widget ab test/), expect.stringMatching(/^Preview skews readout, Done/), expect.stringMatching(/^This task, Builder dock/),
      expect.stringMatching(/^Emulator test, Parked, spun off$/), expect.stringMatching(/^Release widget, Done/),
    ]);
    expect(row(/^This task/).getAttribute('aria-selected')).toBe('true');
    expect(row(/^Emulator test/).className).toContain('before:border-dashed');
    expect(screen.getByText('2 of 5 done')).toBeTruthy();
  });

  it('folds the done branches of a tree of 15 tasks and more, and a click opens them', () => {
    const many = (n: number) => [top, ...Array.from({ length: n }, (_, i) => t({ id: `d${i}`, title: `done-${i}`, parentId: 'top', status: 'resolved' })), t({ id: 'live', title: 'live-one', parentId: 'top' })];
    const { unmount } = render(<TaskRelated task={top} board={{ tasks: many(12) }} onOpen={() => {}} />);
    expect(screen.getByText('Done 11')).toBeTruthy();
    unmount();
    render(<TaskRelated task={top} board={{ tasks: many(13) }} onOpen={() => {}} />);
    expect(screen.queryByText('Done 11')).toBeNull();
    expect(screen.getByText('Live one')).toBeTruthy();
    expect(screen.getByText('13 of 15 done')).toBeTruthy();
    fireEvent.click(row(/^13 done, show$/).querySelector('[data-tree-row]')!);
    expect(screen.getByText('Done 11')).toBeTruthy();
    fireEvent.click(row(/^13 done, hide$/).querySelector('[data-tree-row]')!);
    expect(screen.queryByText('Done 11')).toBeNull();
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

  it('shows an open step\'s latest result under it, not a closed one\'s, the root\'s or a spun-off task\'s', () => {
    setTimeZoneForTest('Asia/Bangkok');
    const now = Date.parse('2026-12-01T07:00:00Z');
    const latest = (text: string, at = '2026-12-01T05:52:00Z') => ({ latest: { text, at } });
    const step = (id: string, patch: Partial<BoardTask>) => t({ id, title: id, parentId: 'root', ...patch });
    const root = t({ id: 'root', title: 'root', ...latest('of the root') });
    render(<TaskRelated task={root} now={now} onOpen={() => {}} board={{ tasks: [root,
      step('today', latest('The change is ready')), step('earlier', latest('The script is ready', '2026-11-30T05:55:00Z')),
      step('closed', { status: 'resolved', ...latest('of a closed one') }), step('spun', { parentId: null, originId: 'root', ...latest('of a spun-off one') }), step('none', {}),
    ] }} />);
    expect(screen.getByTitle('The change is ready').textContent).toBe('12:52 · The change is ready');
    expect(screen.getByTitle('The change is ready').className).toContain('truncate');
    expect(screen.getByTitle('The script is ready').textContent).toBe('yesterday 12:55 · The script is ready');
    expect(screen.queryByTitle(/of a|of the root/)).toBeNull();
    expect(row(/^Today|^today/).getAttribute('aria-label')).toMatch(/12:52 · The change is ready$/);
    // The caption stays once, beside the title.
    expect(row(/^Today|^today/).textContent!.match(/sub-task/g)).toHaveLength(1);
    setTimeZoneForTest(null);
  });

  it('says so in one line when there is nothing related', () => {
    render(<TaskRelated task={top} board={{ tasks: [top] }} onOpen={() => {}} />);
    expect(screen.getByText(/No parent, sub-tasks or spun-off tasks/)).toBeTruthy();
    expect(screen.queryByRole('tree')).toBeNull();
  });
});
