// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { Menu } from './Menu';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('Menu', () => {
  const show = (rect: Partial<DOMRect> = {}, size = { width: 200, height: 100 }) => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(size.width);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(size.height);
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 130, top: 50, bottom: 80, width: 30, height: 30, x: 100, y: 50, toJSON: () => {}, ...rect } as DOMRect);
    const onSelect = vi.fn();
    render(<><Menu label="More" align="start" items={[{ label: 'One', onSelect }]} /><p>beside</p></>);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    return { style: screen.getByRole('menu').style, onSelect };
  };

  it('floats at the body, over the content', () => {
    const { style } = show();
    expect(style.position).toBe('fixed');
    expect(screen.getByRole('menu').parentElement).toBe(document.body);
  });

  it('moves in at the window\'s edge, opens up where there is no room below, and never grows past the window', () => {
    expect(show({ left: window.innerWidth - 20, right: window.innerWidth }).style.left).toBe(`${window.innerWidth - 208}px`);
    cleanup();
    expect(show({ left: -30, right: 0 }).style.left).toBe('8px');
    cleanup();
    const low = show({ top: window.innerHeight - 40, bottom: window.innerHeight - 10 }).style;
    expect(low.bottom).toBe('40px');
    cleanup();
    expect(show({}, { width: 200, height: 5000 }).style.maxHeight).toBe(`${window.innerHeight - 88}px`);
  });

  it('closes on Esc wherever the focus is, and on a click beside it', () => {
    for (const leave of [() => fireEvent.keyDown(document.body, { key: 'Escape' }), () => fireEvent.pointerDown(screen.getByText('beside'))]) {
      show();
      leave();
      expect(screen.queryByRole('menu')).toBeNull();
      cleanup();
    }
  });

  it('follows its button when the page scrolls, and its first entry has the focus', () => {
    const { style } = show();
    expect(document.activeElement?.textContent).toBe('One');
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 130, top: 20, bottom: 50 } as DOMRect);
    fireEvent.scroll(document);
    expect(style.top).toBe('50px');
  });

  it('opens a submenu beside its entry by click or arrow, goes back with the left arrow or Esc, and a pick closes both', () => {
    const tomorrow = vi.fn(), done = vi.fn();
    render(<Menu label="More" items={[{ label: 'Park', items: [{ label: 'Tomorrow', onSelect: tomorrow }, { label: 'No date', onSelect: () => {} }] }, { label: 'Done', divider: true, onSelect: done }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const park = screen.getByRole('menuitem', { name: 'Park' });
    expect(park.getAttribute('aria-haspopup')).toBe('menu');
    expect(screen.getByRole('menu', { name: 'More' }).querySelector('hr')).toBeTruthy();
    // The right arrow opens it with the focus on its first entry; the left arrow goes back to Park.
    fireEvent.keyDown(park, { key: 'ArrowRight' });
    const sub = screen.getByRole('menu', { name: 'Park' });
    expect(park.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement?.textContent).toBe('Tomorrow');
    fireEvent.keyDown(sub, { key: 'ArrowLeft' });
    expect(screen.queryByRole('menu', { name: 'Park' })).toBeNull();
    expect(document.activeElement).toBe(park);
    // Esc in the submenu closes only it.
    fireEvent.keyDown(park, { key: 'ArrowRight' });
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Park' })).toBeNull();
    expect(screen.getByRole('menu', { name: 'More' })).toBeTruthy();
    // A click opens it; a pick there runs it and closes both menus.
    fireEvent.click(park);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tomorrow' }));
    expect(tomorrow).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
