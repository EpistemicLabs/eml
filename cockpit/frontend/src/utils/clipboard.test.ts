// @vitest-environment jsdom
// Copying text: through the Clipboard API, else through a hidden textarea, which must give the page back its
// selection and focus, so a copy on selecting leaves the selection to act on.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { copyTextToClipboard } from './clipboard';

afterEach(() => {
  vi.unstubAllGlobals();
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = '';
  Reflect.deleteProperty(document, 'execCommand');
});

/** A page with "The runner starts" selected and a button holding the focus. */
function page() {
  document.body.innerHTML = '<p>The runner starts a step.</p><button type="button">Keep</button>';
  document.querySelector('button')!.focus();
  const text = document.querySelector('p')!.firstChild!;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, 17);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

const refuseClipboardApi = () => vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('not allowed')) } });

describe('copyTextToClipboard', () => {
  it('copies through the Clipboard API when it is allowed', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await copyTextToClipboard('The runner starts')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('The runner starts');
  });

  it('copies through a hidden textarea when the Clipboard API is refused', async () => {
    refuseClipboardApi();
    let copied = '';
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => { copied = (document.activeElement as HTMLTextAreaElement).value; return true; }) });
    expect(await copyTextToClipboard('The runner starts')).toBe(true);
    expect(copied).toBe('The runner starts');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('gives the page back its selection and focus after the textarea copied', async () => {
    page();
    refuseClipboardApi();
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => true });
    await copyTextToClipboard('The runner starts');
    expect(window.getSelection()!.toString()).toBe('The runner starts');
    expect(document.activeElement).toBe(document.querySelector('button'));
  });
});
