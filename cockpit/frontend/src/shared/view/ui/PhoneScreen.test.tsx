// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { PhoneBack, PhoneHeader, PhoneLayer, PhoneScreen } from './PhoneScreen';

afterEach(cleanup);

describe('the phone screen', () => {
  it('draws the header\'s divider only once content scrolls under it', () => {
    render(
      <PhoneScreen label="Inbox list" header={<PhoneHeader leading={<PhoneBack label="Back" onClick={() => {}} />}><h1>Inbox</h1></PhoneHeader>}>
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>rows</div>
      </PhoneScreen>,
    );
    const header = screen.getByRole('banner');
    expect(header.className).toContain('border-transparent');
    const scroller = screen.getByTestId('scroller');
    scroller.scrollTop = 40;
    fireEvent.scroll(scroller);
    expect(header.className).toContain('border-border');
    expect(header.dataset.scrolled).toBe('true');
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    expect(header.className).toContain('border-transparent');
  });

  it('names ‹ back by where it goes, or by its label when it is an icon', () => {
    const onClick = vi.fn();
    render(<><PhoneBack label="Inbox" onClick={onClick} /><PhoneBack ariaLabel="Back to the task" onClick={onClick} /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to the task' }));
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('keeps a layer behind mounted but out of reach', () => {
    render(<><PhoneLayer shown={false}><button type="button">behind</button></PhoneLayer><PhoneLayer shown><button type="button">front</button></PhoneLayer></>);
    expect(screen.queryByRole('button', { name: 'behind' })).toBeNull();
    expect(screen.getByText('behind').closest('[inert]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'front' })).toBeTruthy();
  });
});
