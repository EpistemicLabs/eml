// Rewinding a chat (host domain/rewind.ts): the points the host lists, what a restore answers, and how the menu
// words them. Pure: no React, no socket.
import { count } from '@/lib/count';
import { clock } from '@/lib/time-zone';

import type { SentFile } from './attachments';
import type { ChatItem } from './chat-state';

/** What restoring the files to before a message changes (host FileRestore). `files`: absolute paths. */
export interface FileRestore {
  state: 'changes' | 'none' | 'unavailable';
  files: string[];
  insertions: number;
  deletions: number;
}

/** A message to rewind to: `time` ISO, null when the host does not know it; `code` null: the files were not looked at (the session sleeps). */
export interface RewindPoint {
  id: string;
  text: string;
  time: string | null;
  code: FileRestore | null;
}

/** What goes back into the message box: the text, the files by upload id, and how many images to paste again. */
export interface Restored {
  text: string;
  files: SentFile[];
  images: number;
}

export type RewindReason = 'unsupported' | 'busy' | 'unknown_message' | 'answered' | 'refused' | 'no_checkpoint' | 'code_failed' | 'start_failed' | 'already_taken' | 'still_running' | 'withdraw_failed' | 'stopped' | 'failed'
  /** The view's own: the ask never went out, or its answer was lost with the connection. */
  | 'not_sent' | 'connection_lost';

export type RewindResult =
  | { ok: true; restored: Restored; code?: FileRestore }
  /** `restored`: messages taken back all the same, for the box. */
  | { ok: false; reason: RewindReason; retryable: boolean; message: string; codeRestored?: FileRestore; restored?: Restored };

/** What goes back: the files and the conversation, the conversation, or the files. */
export type RestoreChoice = 'both' | 'conversation' | 'code';

/** The ask never went out: the view is not connected to the session. */
export const NOT_SENT: Extract<RewindResult, { ok: false }> = { ok: false, reason: 'not_sent', retryable: true, message: 'Not connected to the session, so nothing was sent. Try again once it is back.' };
/**
 * The host's answer can't be had (the session went elsewhere, or the host forgot the ask): what the view took back
 * itself goes into the box, and the user checks the chat, which shows whether the rewind went through.
 */
export function heldBack(restored: Restored): Extract<RewindResult, { ok: false }> {
  const any = restoresAnything(restored);
  return {
    ok: false, reason: 'connection_lost', retryable: false,
    message: any ? 'The answer was lost with the connection. Your message is back in the box: check the chat before you send it again.' : 'The answer was lost with the connection. Look at the chat before you try again.',
    ...(any ? { restored } : {}),
  };
}

const UPLOAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * What a rewind or a take-back gives back, as the view has it when it asks: the message with its files, and with
 * `queued` the user's queued messages behind it. Kept for when the host's answer can't be had.
 */
export function localRestore(items: ChatItem[], messageId: string, queued: boolean): Restored {
  const index = items.findIndex((item) => item.type === 'user' && item.id === messageId);
  if (index < 0) return { text: '', files: [], images: 0 };
  const messages = [items[index], ...(queued ? items.slice(index + 1).filter((item) => item.type === 'user' && !item.origin && item.queued) : [])]
    .flatMap((item) => (item.type === 'user' ? [item] : []));
  return {
    text: messages.map((message) => message.text).filter((text) => text.trim()).join('\n\n'),
    files: messages.flatMap((message) => (message.files ?? []).flatMap((file): SentFile[] => {
      const id = file.path?.split(/[\\/]/).at(-2) ?? '';
      return UPLOAD.test(id) && file.size !== null ? [{ id, name: file.name, size: file.size }] : [];
    })),
    images: messages.reduce((sum, message) => sum + message.images.length, 0),
  };
}
/** An answer the view can't read. */
export const UNREADABLE: Extract<RewindResult, { ok: false }> = { ok: false, reason: 'failed', retryable: false, message: 'Something went wrong during the rewind. Check the chat before you try again.' };

const REASONS: readonly RewindReason[] = ['unsupported', 'busy', 'unknown_message', 'answered', 'refused', 'no_checkpoint', 'code_failed', 'start_failed', 'already_taken', 'still_running', 'withdraw_failed', 'stopped', 'failed'];

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null);

function fileRestoreOf(value: unknown): FileRestore | null {
  const code = record(value);
  if (!code || (code.state !== 'changes' && code.state !== 'none' && code.state !== 'unavailable')) return null;
  const files = Array.isArray(code.files) ? code.files.filter((file): file is string => typeof file === 'string') : [];
  return { state: code.state, files, insertions: typeof code.insertions === 'number' ? code.insertions : 0, deletions: typeof code.deletions === 'number' ? code.deletions : 0 };
}

const UNAVAILABLE: FileRestore = { state: 'unavailable', files: [], insertions: 0, deletions: 0 };

/** A rewind_points frame as the menu lists it; null when it is none. */
export function pointsOf(frame: unknown): { points: RewindPoint[]; more: boolean } | null {
  const body = record(frame);
  if (!body || !Array.isArray(body.points)) return null;
  const points = body.points.flatMap((value): RewindPoint[] => {
    const point = record(value);
    if (!point || typeof point.id !== 'string' || typeof point.text !== 'string') return [];
    return [{ id: point.id, text: point.text, time: typeof point.time === 'string' ? point.time : null, code: point.code === null ? null : fileRestoreOf(point.code) ?? UNAVAILABLE }];
  });
  return { points, more: body.more === true };
}

function restoredOf(value: unknown): Restored | null {
  const restored = record(value);
  if (!restored) return null;
  const files = Array.isArray(restored.files) ? restored.files.flatMap((item): SentFile[] => {
    const file = record(item);
    return file && typeof file.id === 'string' && typeof file.name === 'string' && typeof file.size === 'number' ? [{ id: file.id, name: file.name, size: file.size }] : [];
  }) : [];
  return { text: typeof restored.text === 'string' ? restored.text : '', files, images: typeof restored.images === 'number' ? restored.images : 0 };
}

/** A rewind_result frame; a frame that is none reads as a failure to try again. */
export function rewindResultOf(frame: unknown): RewindResult {
  const body = record(frame);
  if (body?.ok === true) {
    const code = fileRestoreOf(body.code);
    return { ok: true, restored: restoredOf(body.restored) ?? { text: '', files: [], images: 0 }, ...(code ? { code } : {}) };
  }
  const reason = REASONS.find((known) => known === body?.reason);
  if (!body || !reason || typeof body.message !== 'string') return UNREADABLE;
  const codeRestored = fileRestoreOf(body.codeRestored);
  const restored = restoredOf(body.restored);
  return { ok: false, reason, retryable: body.retryable === true, message: body.message, ...(codeRestored ? { codeRestored } : {}), ...(restored ? { restored } : {}) };
}

/** "08:21": when a message was sent, in the user's time zone; null when not known. */
export function clockTime(iso: string | null): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : clock(at);
}

/** A row's second line: what restoring the files to before it would do; null while nobody looked. */
export function pointDetail(code: FileRestore | null): string | null {
  if (!code) return null;
  if (code.state === 'unavailable') return 'Conversation only';
  if (code.state === 'none') return 'No file changes since';
  return `${count(code.files.length, 'file')} to restore`;
}

/** What can be restored to before a point, the usual one first: the files only when they changed. */
export function restoreChoices(code: FileRestore | null): RestoreChoice[] {
  return code?.state === 'changes' ? ['both', 'conversation', 'code'] : ['conversation'];
}

/** Whether something of a restore goes back into the box. */
export const restoresAnything = (restored: Restored): boolean => !!restored.text || restored.files.length > 0 || restored.images > 0;

/** The line under the box when the message had images: they can't be put back, only pasted again. */
export function imagesLine(images: number): string | null {
  if (images === 0) return null;
  return images === 1 ? 'The message had an image. Paste it again.' : `The message had ${images} images. Paste them again.`;
}
