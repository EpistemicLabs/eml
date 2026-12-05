import { describe, expect, it } from 'vitest';

import { EXPLAIN_MAX, buttonPosition, explainMessage } from './explain-selection';

describe('explainMessage', () => {
  it('quotes the selection after "Explain this:"', () => {
    expect(explainMessage('depends_on')).toBe('Explain this: "depends_on"');
  });

  it('trims the ends and keeps line breaks inside', () => {
    expect(explainMessage('  first line\nsecond line \n')).toBe('Explain this: "first line\nsecond line"');
  });

  it('cuts a long selection and marks the cut', () => {
    const message = explainMessage('a'.repeat(EXPLAIN_MAX + 10));
    expect(message).toBe(`Explain this: "${'a'.repeat(EXPLAIN_MAX)}…"`);
  });

  it('keeps a selection of exactly the limit whole', () => {
    expect(explainMessage('b'.repeat(EXPLAIN_MAX))).toBe(`Explain this: "${'b'.repeat(EXPLAIN_MAX)}"`);
  });
});

describe('buttonPosition', () => {
  const pane = { left: 100, top: 50, right: 700, bottom: 650 };
  const button = { width: 100, height: 30 };
  const rect = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

  it('centres the button above the first line of the selection', () => {
    const line = rect(300, 300, 400, 320);
    expect(buttonPosition({ first: line, last: line, pane, button, below: false })).toEqual({ left: 200, top: 212 });
  });

  it('goes below the last line when there is no room above', () => {
    const first = rect(300, 60, 400, 80);
    const last = rect(120, 80, 200, 100);
    expect(buttonPosition({ first, last, pane, button, below: false })).toEqual({ left: 200, top: 58 });
  });

  it('goes below the last line on touch, where the phone menu sits above', () => {
    const line = rect(300, 300, 400, 320);
    expect(buttonPosition({ first: line, last: line, pane, button, below: true })).toEqual({ left: 200, top: 278 });
  });

  it('stays inside the pane at both sides', () => {
    expect(buttonPosition({ first: rect(100, 300, 110, 320), last: rect(100, 300, 110, 320), pane, button, below: false }).left).toBe(8);
    expect(buttonPosition({ first: rect(690, 300, 700, 320), last: rect(690, 300, 700, 320), pane, button, below: false }).left).toBe(492);
  });
});
