import { describe, expect, it } from 'vitest';

import { attachmentKind } from './attachments';

const MB = 1024 * 1024;
const file = (type: string, size: number) => ({ type, size });

describe('what an attached file is sent as', () => {
  it('a small image of a type the model takes goes as an image', () => {
    expect(attachmentKind(file('image/png', 1 * MB))).toEqual({ kind: 'image' });
  });

  it('an image over 5 MB goes as a file', () => {
    expect(attachmentKind(file('image/png', 6 * MB))).toEqual({ kind: 'file' });
  });

  it('any other type goes as a file: a spreadsheet, one without a type, an SVG', () => {
    for (const type of ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '', 'image/svg+xml', 'image/heic']) {
      expect(attachmentKind(file(type, 1 * MB))).toEqual({ kind: 'file' });
    }
  });

  it('a file over 50 MB is refused', () => {
    expect(attachmentKind(file('application/pdf', 51 * MB))).toEqual({ kind: 'refused', problem: 'A file can be at most 50 MB.' });
    expect(attachmentKind(file('application/pdf', 50 * MB))).toEqual({ kind: 'file' });
  });

  it('an empty file is refused', () => {
    expect(attachmentKind(file('text/plain', 0))).toEqual({ kind: 'refused', problem: 'An empty file cannot be attached.' });
    expect(attachmentKind(file('image/png', 0))).toEqual({ kind: 'refused', problem: 'An empty file cannot be attached.' });
  });
});
