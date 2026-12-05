// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { InboxItem } from '@/lib/task-board';
import { setTimeZoneForTest } from '@/lib/time-zone';

import { InboxRow, Sign } from './InboxRow';

const NOW = Date.parse('2026-11-19T10:35:00Z');
const item = (patch: Partial<InboxItem> = {}): InboxItem => ({
  key: 'task:offer@x', kind: 'review', space: 'main', title: 'acme-offer', text: 'Review: the offer', since: '2026-11-18T09:00:00Z', taskId: 'offer', sessionId: 's1', waitId: 's1', ...patch,
});

beforeEach(() => setTimeZoneForTest('UTC'));
afterEach(cleanup);

describe('Sign', () => {
  it('shows its glyph, hidden from a screen reader, in its tone', () => {
    const { container } = render(<Sign glyph="!" tone="stopped" />);
    const sign = container.firstElementChild!;
    expect(sign.textContent).toBe('!');
    expect(sign.getAttribute('aria-hidden')).toBe('true');
    expect(sign.getAttribute('data-tone')).toBe('stopped');
    expect(sign.className).toContain('text-stopped-ink');
  });

  it('draws the neutral sign with the strong hairline', () => {
    const { container } = render(<Sign glyph="✓" tone="neutral" />);
    expect(container.firstElementChild!.className).toContain('border-border-strong');
  });
});

describe('InboxRow', () => {
  it('shows the task, the day and what is needed, marks a fresh and the open row, and opens on click', () => {
    const onOpen = vi.fn();
    render(<InboxRow item={item()} now={NOW} current fresh onOpen={onOpen} />);
    const row = screen.getByRole('button', { name: /Acme offer/ });
    expect(screen.getByText('18 Nov').tagName).toBe('TIME');
    expect(screen.getByText('Check the result and close it')).toBeTruthy();
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(row.getAttribute('data-new')).toBe('true');
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ key: 'task:offer@x' }));
  });
});
