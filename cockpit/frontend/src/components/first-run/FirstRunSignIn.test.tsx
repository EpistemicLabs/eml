// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FirstRunSignIn } from './FirstRun';

// The first run's last step: the card asks the host until it answers, so a host still starting after the setup's
// reload does not leave a new user without it.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('FirstRunSignIn', () => {
  it('asks again after a refused answer and then shows the card', async () => {
    let setupCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/setup') {
        setupCalls += 1;
        return setupCalls === 1
          ? new Response(JSON.stringify({ error: { code: 'STARTING' } }), { status: 503 })
          : new Response(JSON.stringify({ needed: false, account: true, signIn: true }));
      }
      return new Response(JSON.stringify({ providers: [{ id: 'claude', version: null }] }));
    }));
    render(<FirstRunSignIn />);
    expect(await screen.findByRole('heading', { name: 'Connect Claude' }, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText('Step 3 of 3')).toBeTruthy();
    expect(setupCalls).toBe(2);
  });
});
