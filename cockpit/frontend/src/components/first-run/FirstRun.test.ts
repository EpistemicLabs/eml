import { describe, expect, it } from 'vitest';

import { stepLabel } from './FirstRun';

// The first run counts its steps honestly: the account step only where the cockpit needs an account.
describe('stepLabel', () => {
  it('counts three steps in an installed cockpit: account, names, connect', () => {
    expect(['account', 'names', 'connect'].map((s) => stepLabel(s as 'account', true))).toEqual(['Step 1 of 3', 'Step 2 of 3', 'Step 3 of 3']);
  });

  it('counts two without the account step', () => {
    expect(stepLabel('names', false)).toBe('Step 1 of 2');
    expect(stepLabel('connect', false)).toBe('Step 2 of 2');
  });
});
