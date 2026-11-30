// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import SessionLimitsRows from './SessionLimitsRows';

const answer = (line?: object) => ({ limits: { memoryGb: 3, idleHours: 0.5, maxRunning: 5 }, ceilingUnavailable: null, ...(line ? { line } : {}) });
const serve = (body: object) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body))));

describe('the waiting line in Settings', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('lists what waits, in order, with the reason', async () => {
    serve(answer({ reason: 'cap', running: 7, cap: 5, waiting: [
      { key: 'a', name: 'MSCI check', kind: 'schedule' },
      { key: 'b', name: null, kind: 'message' },
    ] }));
    render(<SessionLimitsRows />);
    expect(await screen.findByText('Waiting for a free place: 2')).toBeTruthy();
    expect(screen.getByText('Nothing starts now: 7 sessions are running, the limit is 5. Longest waiting first.')).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['MSCI check · scheduled run', 'message for a stopped session']);
  });

  it.each([['nothing waits', answer({ reason: null, running: 1, cap: 5, waiting: [] })], ['an older host', answer()]])('shows no line when %s', async (_name, body) => {
    serve(body);
    render(<SessionLimitsRows />);
    await screen.findByText('Sessions running at once');
    expect(screen.queryByText(/Waiting for a free place/)).toBeNull();
  });

  it('a poll never puts a setting back, and drops the line when the host does not answer', async () => {
    vi.useFakeTimers();
    try {
      const line = { reason: 'cap', running: 5, cap: 5, waiting: [{ key: 'a', name: 'MSCI check', kind: 'schedule' }] };
      let up = true;
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
        if (!up) throw new Error('down');
        return new Response(JSON.stringify(init?.method === 'PATCH' ? { ...answer(line), limits: { memoryGb: 3, idleHours: 0.5, maxRunning: 8 } } : answer(line)));
      }));
      const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      render(<SessionLimitsRows />);
      await pass(1);
      fireEvent.change(screen.getByLabelText('Sessions running at once'), { target: { value: '8' } });
      await pass(10_001);
      expect((screen.getByLabelText('Sessions running at once') as HTMLSelectElement).value).toBe('8');
      expect(screen.getByText('MSCI check · scheduled run')).toBeTruthy();
      up = false;
      await pass(10_000);
      expect(screen.queryByText('MSCI check · scheduled run')).toBeNull();
      expect(screen.getByText('Sessions running at once')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the first ten and how many more', async () => {
    serve(answer({ reason: null, running: 1, cap: 5, waiting: Array.from({ length: 13 }, (_, i) => ({ key: String(i), name: `Task ${i}`, kind: 'start' })) }));
    render(<SessionLimitsRows />);
    expect(await screen.findByText('and 3 more')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
  });
});
