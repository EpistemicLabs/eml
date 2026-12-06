import { afterEach, describe, expect, it, vi } from 'vitest';

import { uploadChatFile } from './hostChannel';

const answer = (ok: boolean, body: unknown) => vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => ({ ok, json: async () => body }) as Response);

afterEach(() => { vi.unstubAllGlobals(); });

describe('uploading a file attached to a chat message', () => {
  const file = new File(['cells'], 'a b?.xlsx', { type: 'application/vnd.ms-excel' });
  const GENERIC = { ok: false, problem: 'The file could not be uploaded.' };

  it('posts the file as it is to the session, its name encoded, and gives back what the host stored', async () => {
    const fetch = answer(true, { id: 'u1', name: 'a b_.xlsx', size: 5 });
    vi.stubGlobal('fetch', fetch);
    expect(await uploadChatFile('s:1/x', file)).toEqual({ ok: true, file: { id: 'u1', name: 'a b_.xlsx', size: 5 } });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/sessions/s%3A1%2Fx/files?name=a%20b%3F.xlsx');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(file);
    expect(init?.headers).toEqual({ 'Content-Type': 'application/octet-stream' });
  });

  it('passes on what the host says when it refuses the file', async () => {
    for (const message of ['A file can be at most 50 MB.', 'The file is empty.', 'The file needs a name.', 'Session not found']) {
      vi.stubGlobal('fetch', answer(false, { error: { code: 'X', message } }));
      expect(await uploadChatFile('s1', file)).toEqual({ ok: false, problem: message });
    }
  });

  it('says it could not upload the file when the host is not reached or its answer cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await uploadChatFile('s1', file)).toEqual(GENERIC);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => { throw new SyntaxError('not json'); } }) as unknown as Response));
    expect(await uploadChatFile('s1', file)).toEqual(GENERIC);
    for (const body of [null, 'ok', { id: 'u1', name: 'x' }, { id: 1, name: 'x', size: 2 }]) {
      vi.stubGlobal('fetch', answer(true, body));
      expect(await uploadChatFile('s1', file)).toEqual(GENERIC);
    }
    vi.stubGlobal('fetch', answer(false, { error: { message: '' } }));
    expect(await uploadChatFile('s1', file)).toEqual(GENERIC);
  });
});
