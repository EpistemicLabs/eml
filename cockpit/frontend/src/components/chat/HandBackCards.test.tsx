// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { HandBackCards, ridingNote, type HandBackCard } from './HandBackCards';

const card = (over: Partial<HandBackCard> = {}): HandBackCard => ({
  id: 'h1', stepId: 's1', stepName: 'Repair dead chat links', trigger: 'update', urgency: 'normal', text: 'The 5 old links work again.', more: 0, createdAt: new Date().toISOString(), blocks: false, ...over,
});
afterEach(cleanup);

describe('the quiet cards of a step\'s hand-back', () => {
  it('shows nothing without any, and takes no focus when one comes', () => {
    const { rerender, container } = render(<HandBackCards cards={[]} onAct={() => {}} />);
    expect(container.textContent).toBe('');
    rerender(<HandBackCards cards={[card()]} onAct={() => {}} />);
    expect(screen.getByText(/From step · Repair dead chat links/)).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it('brings in, puts off and dismisses the card it is on', () => {
    const acted: unknown[] = [];
    render(<HandBackCards cards={[card()]} onAct={(action, ids) => acted.push([action, ids])} />);
    for (const name of ['Bring it in', 'Later', 'Dismiss']) fireEvent.click(screen.getByRole('button', { name }));
    expect(acted).toEqual([['bring_in', ['h1']], ['later', ['h1']], ['dismiss', ['h1']]]);
  });

  it('a question the step waits on cannot be dismissed, and says so in words', () => {
    render(<HandBackCards cards={[card({ blocks: true, urgency: 'blocking' })]} onAct={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    expect(screen.getByText(/waits on this task/)).toBeTruthy();
  });

  it('folds what is more than two into a count that brings all in', () => {
    const acted: unknown[] = [];
    render(<HandBackCards cards={['a', 'b', 'c'].map((id) => card({ id }))} onAct={(action, ids) => acted.push([action, ids])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Bring all in' }));
    expect(acted).toEqual([['bring_in', ['a', 'b', 'c']]]);
  });

  it('says how many go with the next message', () => {
    expect([ridingNote([]), ridingNote([card()]), ridingNote([card(), card()])]).toEqual([null, '1 update goes with your next message', '2 updates go with your next message']);
  });
});
