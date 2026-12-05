/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// docs/uiux/principles.md, section 2: times have five forms, and they are written by the helpers in
// lib/time.ts, lib/time-zone.ts and lib/task-board.ts. A component that formats a date on its own
// brings a sixth form back, so date formatting APIs are only allowed in the helper and the files below.

const SRC = import.meta.dirname;
const HELPER = 'lib/time-zone.ts';
/** Files that may format a date themselves, and why. */
const EXCEPTIONS: Record<string, string> = {
  'components/time-plugin/TimePane.tsx': 'a week chart labels its bars with the short weekday, an axis label and not a time',
};
const FORMATTING = /\btoLocale(?:Date|Time)?String\s*\(|\bnew\s+Intl\.(?:DateTimeFormat|RelativeTimeFormat)\b/;

function sourceFiles(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e): string[] => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe('time formats (docs/uiux/principles.md, section 2)', () => {
  it('formats dates only in the time helpers', () => {
    const offenders = sourceFiles()
      .map((p) => relative(SRC, p).split(sep).join('/'))
      .filter((f) => f !== HELPER && !(f in EXCEPTIONS))
      .filter((f) => FORMATTING.test(readFileSync(join(SRC, f), 'utf8')));
    expect(offenders, 'format times with the helpers in lib/time.ts, lib/time-zone.ts or lib/task-board.ts').toEqual([]);
  });
});
