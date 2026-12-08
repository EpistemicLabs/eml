// @vitest-environment jsdom
// The sidebar's markers with the task column's state icons (decision 6112ec0e).
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import { BadgeMarker, RowMarker, SessionMarker } from './Marker';

afterEach(cleanup);

const kindOf = (el: Element) => el.querySelector('svg[data-kind]')?.getAttribute('data-kind') ?? null;

describe('the sidebar markers', () => {
  it('shows a desk session by its state icon: asks → you, working, stopped; nothing to show keeps the small ring', () => {
    for (const [marker, kind] of [[{ kind: 'asks', count: 1 }, 'you'], [{ kind: 'working' }, 'working'], [{ kind: 'stopped' }, 'stopped'], [{ kind: 'none' }, null]] as const) {
      expect(kindOf(render(<SessionMarker marker={marker} label="x" />).container)).toBe(kind);
      cleanup();
    }
  });

  it('keeps the grey dot for something new, and says the session state as its label', () => {
    const { container } = render(<SessionMarker marker={{ kind: 'new' }} label="Finished, not looked at yet" />);
    expect(kindOf(container)).toBeNull();
    expect(container.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Finished, not looked at yet');
  });

  it('turns the red "!" on nav rows and desk badges into the red icon; the green count stays', () => {
    expect(kindOf(render(<RowMarker marker={{ kind: 'stopped' }} label="Stopped" />).container)).toBe('stopped');
    cleanup();
    const badge = render(<BadgeMarker marker={{ kind: 'stopped' }} label="A session stopped with an error" />).container;
    expect(kindOf(badge)).toBe('stopped');
    expect(badge.textContent).not.toContain('!');
    cleanup();
    const count = render(<RowMarker marker={{ kind: 'asks', count: 3 }} label="3 ask you" showCount />).container;
    expect(count.textContent).toBe('3');
    expect(kindOf(count)).toBeNull();
  });
});
