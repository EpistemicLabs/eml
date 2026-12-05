/**
 * Copy `text` to the system clipboard. Tries the async Clipboard API first
 * and falls back to a hidden textarea + `document.execCommand('copy')` when
 * the API is missing, not permitted, or fails. Resolves to whether the copy
 * (as far as the browser reports) succeeded; never rejects.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;

  if (await writeViaClipboardApi(text)) return true;
  return writeViaExecCommand(text);
}

async function writeViaClipboardApi(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined') return false;
  const writeText = navigator.clipboard?.writeText;
  if (typeof writeText !== 'function') return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Permission denied, insecure context, or unsupported — fall through.
    return false;
  }
}

function writeViaExecCommand(text: string): boolean {
  if (typeof document === 'undefined') return false;

  const scratch = document.createElement('textarea');
  scratch.value = text;
  scratch.readOnly = true;
  scratch.setAttribute('aria-hidden', 'true');
  // Keep it out of layout and out of sight without scrolling the page.
  Object.assign(scratch.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    width: '1px',
    height: '1px',
    padding: '0',
    border: '0',
    opacity: '0',
    pointerEvents: 'none',
  } satisfies Partial<CSSStyleDeclaration>);

  // The textarea takes the page's selection and focus to copy; both go back after, so what was selected stays
  // selected (a copy on selecting must leave the selection to act on).
  const selection = document.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : [];
  const focused = document.activeElement;

  document.body.appendChild(scratch);
  try {
    scratch.focus();
    scratch.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    scratch.remove();
    if (focused instanceof HTMLElement && focused !== document.body) focused.focus({ preventScroll: true });
    if (selection && ranges.length > 0) {
      selection.removeAllRanges();
      ranges.forEach((range) => selection.addRange(range));
    }
  }
}
