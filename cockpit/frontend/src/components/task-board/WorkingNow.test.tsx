// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { WorkingRow } from '@/lib/working-now';

import { Running } from './WorkingNow';

const row = (patch: Partial<WorkingRow> = {}): WorkingRow => ({
  key: 'w', sessionId: 'w', task: undefined, letter: 'A', agent: 'Atlas', name: 'Grade the batches', where: 'Main · UI',
  kind: 'worker', since: '2026-02-01T11:00:00.000Z', step: 'Grading the batches', waiting: null, command: null, ...patch,
});
const now = Date.parse('2026-02-01T11:05:00.000Z');
const noop = () => {};
const show = (rows: WorkingRow[], patch: Partial<Parameters<typeof Running>[0]> = {}) =>
  render(<Running rows={rows} now={now} current={null} open onToggle={noop} onOpen={noop} {...patch} />);

afterEach(cleanup);

describe('Running', () => {
  it('is headed Running with its count, no dot, and can be hidden and shown', () => {
    const onToggle = vi.fn();
    show([row()], { onToggle });
    expect(screen.getByRole('heading', { name: 'Running' })).toBeTruthy();
    expect(screen.queryByText('Working now')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hide running' }));
    expect(onToggle).toHaveBeenCalled();
    cleanup();
    show([row()], { open: false });
    expect(screen.getByRole('button', { name: 'Show running' })).toBeTruthy();
    expect(screen.queryByText('Grade the batches')).toBeNull();
  });

  it('lays a row out as an Inbox row: the kind\'s sign, the task, how long and the status line; agent, where and kind in its tooltip', () => {
    show([row()]);
    expect(screen.getByTitle('Worker')).toBeTruthy();
    expect(screen.getByText('Grade the batches')).toBeTruthy();
    expect(screen.getByTitle('Atlas · Main · UI · worker')).toBeTruthy();
    expect(screen.getByText('5 min')).toBeTruthy();
    expect(screen.getByText('Grading the batches')).toBeTruthy();
  });

  it('shows what a row waits for in place of its status line', () => {
    show([row({ waiting: 'Waiting for 2 subagents' })]);
    expect(screen.getByText('Waiting for 2 subagents')).toBeTruthy();
    expect(screen.queryByText('Grading the batches')).toBeNull();
  });

  const command = { label: 'Waiting for a command', description: 'Run the tests', since: '2026-02-01T10:53:00.000Z' };

  it('shows a row waiting for a command with how long it runs, and the header says only how many', () => {
    show([row({ key: 'a' }), row({ key: 'b' }), row({ key: 'c', command })]);
    expect(screen.getByText('Waiting for a command · Run the tests · 12 min')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Running' }).nextElementSibling?.textContent).toBe('3');
  });

  it('says that no agent works, without next runs', () => {
    show([]);
    expect(screen.getByText('No agent is working')).toBeTruthy();
    expect(screen.queryByText(/Next run/)).toBeNull();
  });

  it('opens a row and marks the open one', () => {
    const onOpen = vi.fn();
    show([row({ key: 'a', name: 'First' }), row({ key: 'b', name: 'Second' })], { onOpen, current: 'b' });
    expect(screen.getByText('Second').closest('button')!.getAttribute('aria-current')).toBe('true');
    expect(screen.getByText('First').closest('button')!.getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByText('First'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ key: 'a' }));
  });
  it('says in a chip when a row runs on another member\'s cockpit', () => {
    show([row({ key: 'm', kind: 'member', member: 'lasse' }), row({ key: 'd' })]);
    expect(screen.getAllByText("Lasse's cockpit")).toHaveLength(1);
  });
});
