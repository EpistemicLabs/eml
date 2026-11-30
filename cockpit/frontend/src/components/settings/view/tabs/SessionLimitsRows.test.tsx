// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import SessionLimitsRows from './SessionLimitsRows';

const answer = (line?: object) => ({ limits: { memoryGb: 3, idleHours: 0.5, maxRunning: 5 }, ceilingUnavailable: null, ...(line ? { line } : {}) });
const serve = (body: object) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body))));

describe('the waiting line in Settings', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('lists what waits, in order, with the reason', async () => {
    serve(answer({ reason: 'cap', running: 7, cap: 5, waiting: [
      { key: 'a', name: 'MSCI check', kind: 'run', since: '2026-11-30T08:30:00.000Z' },
      { key: 'b', name: null, kind: 'message', since: '2026-11-30T08:31:00.000Z' },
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
});
