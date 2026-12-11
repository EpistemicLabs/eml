// @vitest-environment jsdom
// A sent reply in the chat's history: each answer under its quoted passage, which leads back to the passage; any other
// message shows as a plain bubble with its text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { SentReply } from './SentReply';
import { formatReply } from './reply-format';

afterEach(cleanup);

const REPLY = formatReply(
  [
    { question: 1, quote: 'Should I deploy to staging?', kind: 'yes', text: '' },
    { question: 2, quote: 'Keep the old flag?', kind: 'decide', text: '' },
    { question: 4, quote: 'Which layout?', kind: 'option', text: 'Cards' },
    { question: null, quote: 'the nightly build', kind: 'comment', text: 'Run it twice.\nThen merge.' },
  ],
  [{ n: 3, text: 'Rename the module?' }],
  'Thanks, carry on.',
);

describe('SentReply', () => {
  it('shows a plain message as the plain bubble', () => {
    const { container } = render(<SentReply text={'Hello\nthere'} onJump={() => {}} />);
    const bubble = container.firstElementChild as HTMLElement;
    expect(bubble.textContent).toBe('Hello\nthere');
    expect(bubble.className).toContain('whitespace-pre-wrap');
    expect(bubble.getAttribute('data-reply-block')).toBe('0');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows each answer under its quote, then the free text', () => {
    render(<SentReply text={REPLY} onJump={() => {}} />);
    // Each quote is named by its own words; what it does is its description.
    const quotes = screen.getAllByRole('button', { description: 'Show in the message' });
    expect(quotes.map((quote) => quote.textContent)).toEqual(['Should I deploy to staging?', 'Keep the old flag?', 'Which layout?', 'the nightly build']);
    expect(screen.getByRole('button', { name: 'Keep the old flag?' })).toBe(quotes[1]);
    expect(screen.getByText('Yes')).toBeTruthy();
    expect(screen.getByText('You decide')).toBeTruthy();
    // A picked option shows its label.
    expect(screen.getByText('Cards')).toBeTruthy();
    expect(screen.getByText(/Run it twice\.\s+Then merge\./)).toBeTruthy();
    expect(screen.getByText('Thanks, carry on.')).toBeTruthy();
    expect(screen.queryByText(/Replying to your message/)).toBeNull();
    expect(screen.queryByText(/Not answered yet/)).toBeNull();
  });

  it('a quote leads back to its passage', () => {
    const onJump = vi.fn();
    render(<SentReply text={REPLY} onJump={onJump} />);
    fireEvent.click(screen.getByRole('button', { name: 'the nightly build' }));
    expect(onJump).toHaveBeenCalledWith({ quote: 'the nightly build', question: null });
    fireEvent.click(screen.getByRole('button', { name: 'Should I deploy to staging?' }));
    expect(onJump).toHaveBeenLastCalledWith({ quote: 'Should I deploy to staging?', question: 1 });
  });

  it('shows a sent Explain as its quote with the word Explain', () => {
    render(<SentReply text={formatReply([{ question: null, quote: 'the nightly build', kind: 'explain', text: '' }], [], '')} onJump={() => {}} />);
    expect(screen.getByRole('button', { name: 'the nightly build' })).toBeTruthy();
    expect(screen.getByText('Explain')).toBeTruthy();
    expect(screen.queryByText('Explain this.')).toBeNull();
  });
});
