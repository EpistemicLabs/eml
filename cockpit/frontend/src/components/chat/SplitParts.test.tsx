// @vitest-environment jsdom
// The chat's split parts: Split from here on a message, the marker where a topic left, the agent's offer, a created task.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { CreatedMarker, MessageActions, OfferCard, SplitMarker } from './SplitParts';
import { createdTaskName, createdTaskOfTool, groupItems, isPaneCommand, keepItHereMessage, matchCommands, offerOfTool, SORT_LATER_MESSAGE, withPaneCommands } from './chat-state';

afterEach(() => { cleanup(); });

describe('the chat\'s split parts', () => {
  it('offers Split from here on a message, reachable by keyboard, shown only for the hovered message', () => {
    const onSplit = vi.fn();
    const { container } = render(<MessageActions onSplit={onSplit} />);
    const box = container.firstElementChild!;
    expect(box.className).toContain('group-hover/msg:opacity-100');
    expect(box.className).not.toMatch(/(^|\s)group-hover:/);
    expect(box.className).toContain('h-(--target-min)');
    fireEvent.click(screen.getByRole('button', { name: 'Split from here' }));
    expect(onSplit).toHaveBeenCalled();
  });

  it('marks where a topic left, with the way to it and Undo while it may', () => {
    const onUndo = vi.fn();
    const mark = { opId: 'op', title: 'Media viewer', afterItemId: 'u2', sessionId: 's-new', parked: false, undoUntil: '2026-11-22T10:05:00Z' };
    const { rerender } = render(<SplitMarker mark={mark} now={Date.parse('2026-11-22T10:00:00Z')} onOpen={() => {}} onUndo={onUndo} />);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Media viewer' })).toBeTruthy();
    rerender(<SplitMarker mark={mark} now={Date.parse('2026-11-22T10:06:00Z')} onOpen={() => {}} onUndo={onUndo} />);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('shows the agent\'s offer with the choice until it is made', () => {
    const onSplit = vi.fn();
    const onKeep = vi.fn();
    const { rerender } = render(<OfferCard title="Media viewer" reason="not part of the sidebar task" decided={null} onSplit={onSplit} onKeep={onKeep} />);
    fireEvent.click(screen.getByRole('button', { name: 'Split off…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep it here' }));
    expect([onSplit.mock.calls.length, onKeep.mock.calls.length]).toEqual([1, 1]);
    rerender(<OfferCard title="Media viewer" reason="" decided="kept" onSplit={onSplit} onKeep={onKeep} />);
    expect(screen.queryByRole('button', { name: 'Keep it here' })).toBeNull();
    expect(screen.getByText('Kept here.')).toBeTruthy();
  });

  it('reads an offer_split call as an offer, not a folded tool row', () => {
    const tool = { type: 'tool', id: 't1', name: 'mcp__cockpit__offer_split', input: { title: 'Media viewer', relation: 'sideways', brief: 'Goal.', reason: 'new' } } as never;
    expect(offerOfTool(tool)).toEqual({ title: 'Media viewer', relation: 'spun', project: null, task: null, brief: 'Goal.', reason: 'new' });
    expect(groupItems([tool])).toEqual([{ kind: 'offer', id: 't1', offer: expect.objectContaining({ title: 'Media viewer' }) }]);
  });

  it('tells the agent what the user chose, in words it acts on', () => {
    expect(keepItHereMessage('Media viewer')).toBe('Keep it here: we stay on "Media viewer" in this chat.');
    expect(SORT_LATER_MESSAGE).toBe('Later: no sort now.');
    expect(isPaneCommand(' /split ', 'split')).toBe(true);
    expect(isPaneCommand('/split the board', 'split')).toBe(false);
  });

  it('shows a task the agent created as a bar, once the brain answered with its id', () => {
    const id = '0871844f-1111-4222-8333-944455556666';
    const tool = { type: 'tool', id: 'c1', name: 'mcp__eml_brain__eml_create_task', status: 'completed', input: { title: 'new-mail-jobs' }, output: `{\n  "id": "${id}",\n  "type": "task"\n}` } as never;
    expect(createdTaskOfTool(tool)).toEqual({ taskId: id, title: 'new-mail-jobs' });
    expect(groupItems([tool])).toEqual([{ kind: 'created', id: 'c1', taskId: id, title: 'new-mail-jobs' }]);
    expect(createdTaskOfTool({ ...(tool as object), status: 'running', output: '' } as never)).toBeNull();
  });

  it('names a created task by its name on the board, else its display title, never the kebab anchor', () => {
    const id = '0871844f-1111-4222-8333-944455556666';
    const tool = { type: 'tool', id: 'c1', name: 'mcp__eml_brain__eml_create_task', status: 'completed', input: { title: 'new-mail-jobs', display_title: 'Run the mail jobs every morning' }, output: `{"id": "${id}"}` } as never;
    const created = createdTaskOfTool(tool)!;
    expect(created).toEqual({ taskId: id, title: 'new-mail-jobs', displayTitle: 'Run the mail jobs every morning' });
    expect(createdTaskName(created, undefined)).toBe('Run the mail jobs every morning');
    expect(createdTaskName(created, { title: 'new-mail-jobs', displayTitle: 'Renamed on the board' })).toBe('Renamed on the board');
    expect(createdTaskName({ title: 'new-mail-jobs' }, undefined)).toBe('New mail jobs');
  });

  it('offers Undo on a created task while it is open, and says when it is dropped', () => {
    const onUndo = vi.fn();
    const { rerender } = render(<CreatedMarker title="New mail jobs" state="open" onUndo={onUndo} />);
    expect(screen.getByText('New mail jobs')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalled();
    rerender(<CreatedMarker title="New mail jobs" state="undone" onUndo={onUndo} />);
    expect(screen.getByText('Task New mail jobs dropped')).toBeTruthy();
    rerender(<CreatedMarker title="New mail jobs" state={{ error: 'This task still has open steps.' }} onUndo={onUndo} />);
    expect(screen.getByRole('alert').textContent).toBe('This task still has open steps.');
  });

  it('lists /split before the agent\'s commands', () => {
    const merged = withPaneCommands([{ name: 'review', description: '', argumentHint: '', aliases: [] }], false);
    expect(merged.map((c) => c.name)).toEqual(['split', 'review']);
    expect(matchCommands(merged, '/sp').map((c) => c.name)).toEqual(['split']);
  });
});
