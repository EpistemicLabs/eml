import { SPACE_HEADER } from '@/lib/space-header';
import { getActiveSpaceId } from '@/stores/usePaneStore';
import { OUTPUT_FRAME_TYPE } from '../constants';

export interface InitFrame {
  type: 'init';
  paneId: string | null;
  projectId: string;
  sessionId: string;
  cols: number;
  rows: number;
  initialCommand: string | null;
  /** Settings › Preferences › Sessions; the host greets only a plain new session. */
  greet: boolean;
  taskId: string | null;
  provider: 'claude' | 'codex' | 'qwen' | null;
  spaceId: string | null;
  isDarkMode: boolean;
}

/** The Shell plugin's terminal: the user's shell on the host, no agent session (host pty-bridge.ts). */
export interface ShellInitFrame {
  type: 'init';
  kind: 'shell';
  paneId: string | null;
  /** The pane's shell id. */
  sessionId: string;
  cols: number;
  rows: number;
  isDarkMode: boolean;
}

export type ClientFrame =
  | InitFrame
  | ShellInitFrame
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number };

export type HostMessage =
  | { kind: 'output'; data: string }
  | { kind: 'error'; message: string; code?: string }
  | { kind: 'ignored' };

/** Sends a frame if the socket is open; otherwise drops it. Returns whether it went out. */
export function sendFrame(socket: WebSocket | null, frame: ClientFrame): boolean {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(frame));
  return true;
}

export type NonceResult = { ok: true; nonce: string } | { ok: false };

/** Asks the host for a single-use shell nonce. */
export async function requestShellNonce(): Promise<NonceResult> {
  try {
    const res = await fetch('/api/pty', { method: 'POST' });
    if (!res.ok) {
      console.error('[Shell] Could not mint a shell nonce:', res.status);
      return { ok: false };
    }
    const body: unknown = await res.json().catch(() => null);
    const nonce = body && typeof body === 'object' ? (body as { nonce?: unknown }).nonce : undefined;
    if (typeof nonce !== 'string' || !nonce) return { ok: false };
    return { ok: true, nonce };
  } catch (error) {
    console.error('[Shell] Could not mint a shell nonce:', error);
    return { ok: false };
  }
}

export function shellSocketUrl(nonce: string): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/ws/shell?nonce=${encodeURIComponent(nonce)}`;
}

const decoder = new TextDecoder();

/** Decodes a binary output frame; null for empty or unknown frame types. */
export function decodeBinaryFrame(buffer: ArrayBuffer): string | null {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0 || bytes[0] !== OUTPUT_FRAME_TYPE) return null;
  return decoder.decode(bytes.subarray(1));
}

/** Parses a JSON text frame. Throws on malformed JSON. */
export function parseTextFrame(raw: string): HostMessage {
  const msg: unknown = JSON.parse(raw);
  if (!msg || typeof msg !== 'object') return { kind: 'ignored' };
  const { type, data, message, code } = msg as { type?: unknown; data?: unknown; message?: unknown; code?: unknown };
  if (type === 'output') return { kind: 'output', data: typeof data === 'string' ? data : '' };
  if (type === 'error') {
    return {
      kind: 'error',
      message: typeof message === 'string' && message ? message : 'Shell error',
      ...(typeof code === 'string' && code ? { code } : {}),
    };
  }
  return { kind: 'ignored' };
}

/** A file uploaded for a chat message: its upload id, stored name and size; or why it was not, in the host's words where it said. */
export type ChatFileUpload =
  | { ok: true; file: { id: string; name: string; size: number } }
  | { ok: false; problem: string };

const UPLOAD_FAILED: ChatFileUpload = { ok: false, problem: 'The file could not be uploaded.' };

// The refusals the host words for the user (chat-files.ts, http.ts); any other failure keeps to the generic text, so no
// raw error of the host (a system error, a path in the home) reaches the page.
const SAID_REFUSALS = ['FILE_TOO_LARGE', 'INVALID_INPUT', 'NOT_FOUND'];

/** What the host answered to an upload: the stored file, its refusal, or the generic failure for anything else. */
function uploadAnswer(status: number, text: string): ChatFileUpload {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return UPLOAD_FAILED;
  }
  if (!body || typeof body !== 'object') return UPLOAD_FAILED;
  if (status < 200 || status >= 300) {
    const { code, message } = (body as { error?: { code?: unknown; message?: unknown } }).error ?? {};
    const said = status >= 400 && status < 500 && typeof code === 'string' && SAID_REFUSALS.includes(code);
    return said && typeof message === 'string' && message ? { ok: false, problem: message } : UPLOAD_FAILED;
  }
  const { id, name, size } = body as { id?: unknown; name?: unknown; size?: unknown };
  return typeof id === 'string' && typeof name === 'string' && typeof size === 'number' ? { ok: true, file: { id, name, size } } : UPLOAD_FAILED;
}

/** An upload under way: what comes of it (null: it was called off), and the way to call it off. */
export interface ChatFileUploading {
  done: Promise<ChatFileUpload | null>;
  abort: () => void;
}

/**
 * Uploads a file attached to a chat message to the session's folder. A request of the browser's own, not fetch: only
 * it tells how far the bytes have gone (`onProgress`, 0 to 1). `done` never rejects: a network failure is a refusal too.
 */
export function uploadChatFile(sessionId: string, file: File, onProgress?: (fraction: number) => void): ChatFileUploading {
  const request = new XMLHttpRequest();
  const done = new Promise<ChatFileUpload | null>((resolve) => {
    request.upload.onprogress = (event) => { if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total); };
    request.onload = () => resolve(uploadAnswer(request.status, request.responseText));
    request.onerror = () => resolve(UPLOAD_FAILED);
    request.onabort = () => resolve(null);
  });
  request.open('POST', `/api/sessions/${encodeURIComponent(sessionId)}/files?name=${encodeURIComponent(file.name)}`);
  request.setRequestHeader('Content-Type', 'application/octet-stream');
  // As every fetch to the host carries it (lib/space-fetch.ts): this request is not a fetch.
  const space = getActiveSpaceId();
  if (space) request.setRequestHeader(SPACE_HEADER, space);
  request.send(file);
  return { done, abort: () => request.abort() };
}

/** Uploads a pasted image; resolves to its path on the host or null on failure. */
export async function uploadPastedImage(blob: Blob, mimeType: string): Promise<string | null> {
  const res = await fetch('/api/paste-image', {
    method: 'POST',
    headers: { 'Content-Type': mimeType },
    body: blob,
  });
  if (!res.ok) return null;
  const body: unknown = await res.json();
  const path = body && typeof body === 'object' ? (body as { path?: unknown }).path : undefined;
  return typeof path === 'string' && path ? path : null;
}
