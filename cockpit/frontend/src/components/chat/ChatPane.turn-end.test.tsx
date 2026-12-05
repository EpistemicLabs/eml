// @vitest-environment jsdom
// The line where the agent ended its turn: questions to the user are marked "<Agent> asks you" in the green of waits for you.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { TurnEnd } from './ChatPane';
import type { TurnEndCall } from './turn-end-line';

const call = (patch: Partial<TurnEndCall>): TurnEndCall => ({ kind: 'end_turn', result: 'Draft is ready', ask: null, check: null, questions: [], failed: null, savedAt: null, ...patch });
afterEach(cleanup);

describe('the turn end line', () => {
  it('marks a turn that ends on questions to the user as the agent asking, in ink with the waits-for-you icon', () => {
    const { container } = render(<TurnEnd call={call({ questions: ['Create the build task?', 'Who talks to Dominik?'] })} owner="lara" agent="atlas" />);
    const line = screen.getByText('Atlas asks you · 2 questions');
    expect(line.parentElement?.className).toContain('text-you-ink');
    expect(container.querySelector('svg[data-kind="you"]')).toBeTruthy();
  });

  it('names no agent it does not know, and keeps the quiet line for every other end', () => {
    render(<TurnEnd call={call({ questions: ['Go?'] })} owner="lara" agent={null} />);
    expect(screen.getByText('The agent asks you · 1 question')).toBeTruthy();
    cleanup();
    const { container } = render(<TurnEnd call={call({ ask: { who: 'lara', what: 'Look at the draft', kind: 'review', due: null } })} owner="lara" agent="atlas" />);
    expect(container.textContent).toBe('Review · Draft is ready');
    expect(container.querySelector('svg')).toBeNull();
    cleanup();
    expect(render(<TurnEnd call={call({ questions: ['Go?'], failed: 'No access' })} owner="lara" agent="atlas" />).container.textContent).toBe('Failed · No access');
  });
});
