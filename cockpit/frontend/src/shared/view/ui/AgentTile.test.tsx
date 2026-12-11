// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { AgentTile, agentLetter } from '@/shared/view/ui';

afterEach(cleanup);

describe('AgentTile', () => {
  it('shows the agent\'s first letter, upper case, and "?" for no name', () => {
    expect(agentLetter('atlas')).toBe('A');
    expect(agentLetter('  ')).toBe('?');
    const { container } = render(<AgentTile name="Motti" />);
    expect(container.textContent).toBe('M');
  });

  it('is decoration beside the name unless it gets a label', () => {
    const { container } = render(<AgentTile name="Atlas" />);
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
    cleanup();
    render(<AgentTile name="Atlas" working label="Atlas, working" />);
    expect(screen.getByRole('img', { name: 'Atlas, working' })).toBeTruthy();
  });

  it('carries a pulsing dot only while the agent works', () => {
    const { container, rerender } = render(<AgentTile name="Atlas" />);
    const tile = container.firstElementChild!;
    expect(tile.querySelector('.animate-\\(--animate-v2-pulse\\)')).toBeNull();
    rerender(<AgentTile name="Atlas" working />);
    expect(tile.getAttribute('data-working')).toBe('true');
    expect(tile.querySelector('.animate-\\(--animate-v2-pulse\\)')).not.toBeNull();
  });
});
