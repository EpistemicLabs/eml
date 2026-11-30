// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { EMPTY_CHAT, groupItems, keysToReveal, latestUserMessageId, reduceChat, sentMessages, type ChatEvent } from './chat-state';
import { SystemLines, systemLabel } from './SystemLines';

afterEach(cleanup);
const at = Date.parse('2026-11-30T14:11:00Z');
const message = (id: string, kind?: string): ChatEvent => ({ kind: 'user_message', id, text: `[From the cockpit] 3 new answers ${id}`, queued: false, ...(kind ? { origin: { kind, at } } : {}) });
const chat = (...events: ChatEvent[]) => events.reduce((state, event, i) => reduceChat(state, event, i + 1), EMPTY_CHAT);

describe('what the cockpit wrote into a chat', () => {
  it('is a line of its own kind; the same words from the user stay theirs', () => {
    const { items } = chat(message('u'), message('c', 'slack'));
    expect(groupItems(items).map((g) => g.kind)).toEqual(['item', 'system']);
    expect(sentMessages(items)).toHaveLength(1);
    expect(latestUserMessageId(items)).toBe('u');
    expect(keysToReveal(items, 'c')).toEqual(['group:c', 'system:c']);
  });

  it('says what it is, and shows the text on a click', () => {
    const onToggle = vi.fn();
    const lines = [{ id: 'c', text: 'x 3 new answers y', queued: false, origin: { kind: 'slack', at } }];
    const { rerender } = render(<SystemLines lines={lines} opened={new Set()} onToggle={onToggle} />);
    const button = screen.getByRole('button', { name: /^Slack · 3 new answers in a thread · / });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledWith('system:c');
    rerender(<SystemLines lines={lines} opened={new Set(['system:c'])} onToggle={onToggle} />);
    expect(screen.getByText('x 3 new answers y')).toBeTruthy();
    expect(systemLabel({ origin: { kind: 'later-kind', at }, text: '' })).toBe('Message from the cockpit');
  });

  it('folds three in a row, opens them again, and for a search hit', () => {
    const { items } = chat(message('a', 'notice'), message('b', 'schedule'), message('c', 'reminder'));
    const [group] = groupItems(items);
    if (group.kind !== 'system') throw new Error('one group expected');
    const onToggle = vi.fn();
    const { rerender } = render(<SystemLines lines={group.lines} opened={new Set()} onToggle={onToggle} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button'));
    expect(onToggle).toHaveBeenCalledWith('group:a');
    rerender(<SystemLines lines={group.lines} opened={new Set(['group:a'])} onToggle={onToggle} />);
    expect(screen.getAllByRole('button')).toHaveLength(4);
    // Closed by its header while a line inside is open.
    rerender(<SystemLines lines={group.lines} opened={new Set(['system:a'])} onToggle={onToggle} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    // A search hit then opens group and line in one go.
    rerender(<SystemLines lines={group.lines} opened={new Set(['system:a', ...keysToReveal(items, 'b')])} onToggle={onToggle} />);
    expect(screen.getByText(/new answers b/)).toBeTruthy();
  });

  it('a message the host gave another id is the one already shown', () => {
    const { items } = chat(message('mine'), { ...message('new-id'), replaces: 'mine' } as ChatEvent);
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('new-id');
  });
});
