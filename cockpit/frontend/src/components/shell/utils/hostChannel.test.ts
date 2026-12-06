import { afterEach, describe, expect, it, vi } from 'vitest';

import { uploadChatFile } from './hostChannel';

/** The browser's request as the upload drives it: what it was asked to do, and the host's side to play. */
class Request {
  static last: Request;
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown = null;
  aborted = false;
  status = 0;
  responseText = '';
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() { Request.last = this; }
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send(body: unknown) { this.body = body; }
  abort() { this.aborted = true; this.onabort?.(); }
  answer(status: number, body: unknown) { this.status = status; this.responseText = typeof body === 'string' ? body : JSON.stringify(body); this.onload?.(); }
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('uploading a file attached to a chat message', () => {
  const file = new File(['cells'], 'a b?.xlsx', { type: 'application/vnd.ms-excel' });
  const GENERIC = { ok: false, problem: 'The file could not be uploaded.' };
  const start = (onProgress?: (fraction: number) => void) => {
    vi.stubGlobal('XMLHttpRequest', Request);
    const upload = uploadChatFile('s:1/x', file, onProgress);
    return { upload, request: Request.last };
  };

  it('posts the file as it is to the session, its name encoded, and gives back what the host stored', async () => {
    const { upload, request } = start();
    expect([request.method, request.url]).toEqual(['POST', '/api/sessions/s%3A1%2Fx/files?name=a%20b%3F.xlsx']);
    expect(request.headers).toEqual({ 'Content-Type': 'application/octet-stream' });
    expect(request.body).toBe(file);
    request.answer(200, { id: 'u1', name: 'a b_.xlsx', size: 5 });
    expect(await upload.done).toEqual({ ok: true, file: { id: 'u1', name: 'a b_.xlsx', size: 5 } });
  });

  it('tells how far it is as the bytes go out', () => {
    const seen: number[] = [];
    const { request } = start((fraction) => seen.push(fraction));
    request.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 });
    request.upload.onprogress?.({ lengthComputable: false, loaded: 2, total: 0 });
    request.upload.onprogress?.({ lengthComputable: true, loaded: 4, total: 4 });
    expect(seen).toEqual([0.25, 1]);
  });

  it('passes on what the host says when it refuses the file', async () => {
    for (const message of ['A file can be at most 50 MB.', 'The file is empty.', 'The file needs a name.', 'Session not found']) {
      const { upload, request } = start();
      request.answer(400, { error: { code: 'X', message } });
      expect(await upload.done).toEqual({ ok: false, problem: message });
    }
  });

  it('says it could not upload the file when the host is not reached or its answer cannot be read', async () => {
    const failed = start();
    failed.request.onerror?.();
    expect(await failed.upload.done).toEqual(GENERIC);
    for (const [status, body] of [[502, 'Bad gateway'], [200, 'null'], [200, { id: 'u1', name: 'x' }], [200, { id: 1, name: 'x', size: 2 }], [400, { error: { message: '' } }]] as const) {
      const { upload, request } = start();
      request.answer(status, body);
      expect(await upload.done).toEqual(GENERIC);
    }
  });

  it('stops when it is called off, and ends with nothing', async () => {
    const { upload, request } = start();
    upload.abort();
    expect(request.aborted).toBe(true);
    expect(await upload.done).toBeNull();
  });
});
