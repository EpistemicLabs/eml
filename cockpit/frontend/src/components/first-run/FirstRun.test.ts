import { describe, expect, it } from 'vitest';

import { STEP_LABEL } from './FirstRun';

// The new user's journey is one count across the website and the cockpit: sign in, install, name the agent, connect Claude.
describe('STEP_LABEL', () => {
  it('numbers the cockpit\'s two steps after the website\'s sign-in and install', () => {
    expect(STEP_LABEL).toEqual({ names: 'Step 3 of 4', connect: 'Step 4 of 4' });
  });
});
