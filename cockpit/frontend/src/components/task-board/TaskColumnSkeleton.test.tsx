// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { TaskColumnSkeleton } from './TaskColumnSkeleton';

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom has no stylesheet: the token's value is set here.
  document.documentElement.style.setProperty('--duration-loading-slow', '10000ms');
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the task column\'s loading skeleton', () => {
  it('says it loads, after the slow duration that it still does with Try again, and Try again waits anew', () => {
    const onRetry = vi.fn();
    render(<TaskColumnSkeleton onRetry={onRetry} />);
    expect(screen.getByRole('status').textContent).toBe('Loading the task…');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    act(() => { vi.advanceTimersByTime(9_999); });
    expect(screen.getByRole('status').textContent).toBe('Loading the task…');
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByRole('status').textContent).toBe('Still loading.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toBe('Loading the task…');
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
