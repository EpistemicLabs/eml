import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import './setup-home.js'
import { verifyCaller, type CallerClaims } from '@engramprotocol/mcp-server'
import { handleSessionFilesApi, type SessionFilesApiDeps } from '../src/session-files-api.js'
import { SeenAssertions } from '../src/plugin-callback.js'
import { ChatFileStore } from '../src/chat-files.js'
import { MAX_FILE_BYTES } from '../src/domain/chat-attachments.js'
import { CallerSigner } from '../src/infrastructure/plugins/caller-assertion.js'
import { PluginKeys } from '../src/infrastructure/plugins/plugin-keys.js'
import { isTokenEndpoint } from '../src/http.js'

// The route a plugin's own process stores a file for the session it serves through (session-files-api.ts): the
// slack plugin calls it with its plugin key and the caller assertion of the tool call; the host alone decides the
// folder, from the assertion, and writes the file. Every id and key is a placeholder.

const posix = process.platform !== 'win32'
let now = Date.now()
const signer = new CallerSigner(() => now)
const keys = new PluginKeys()
const CALLER: CallerClaims = { sessionId: 's-1', space: 'atlas', taskId: null }
const OTHER: CallerClaims = { sessionId: 's-2', space: 'atlas', taskId: 'task-1' }
/** Where the ledger puts each session now. */
let ledger: Record<string, string>

let root: string
let server: http.Server
let base: string
beforeAll(async () => {
  root = join(realpathSync(mkdtempSync(join(tmpdir(), 'session-files-'))), 'chat-files')
  const json = (res: http.ServerResponse, status: number, payload: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)) }
  const deps: SessionFilesApiDeps = {
    files: new ChatFileStore(root),
    pluginOf: (key) => keys.pluginOf(key),
    callerOf: (assertion, pluginId) => verifyCaller(assertion, signer.publicKey, pluginId),
    seen: new SeenAssertions(),
    sessionIn: (sessionId, spaceId) => ledger[sessionId] === spaceId,
  }
  server = http.createServer((req, res) => {
    void handleSessionFilesApi(req, res, deps, new URL(req.url ?? '/', 'http://x'), req.method ?? 'GET', json).then((handled) => { if (!handled) json(res, 404, {}) })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close() })
beforeEach(() => {
  now = Date.now()
  ledger = { 's-1': 'atlas', 's-2': 'atlas' }
})

const as = (caller: CallerClaims = CALLER, over: Record<string, string> = {}) => ({ 'x-eml-plugin-key': keys.keyFor('slack'), 'x-eml-caller': signer.mint(caller, 'slack'), ...over })
const post = async (name: string, body: string | Buffer, headers: Record<string, string>, query = '') => {
  const res = await fetch(`${base}/api/v1/session-files?name=${encodeURIComponent(name)}${query}`, { method: 'POST', headers, body: typeof body === 'string' ? body : new Uint8Array(body) })
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}
const uploads = (sessionId: string) => (existsSync(join(root, sessionId)) ? readdirSync(join(root, sessionId)) : [])
const inside = (path: string, sessionId: string) => {
  const rel = relative(join(root, sessionId), path)
  return !rel.startsWith('..') && rel.split(sep).length === 2
}

describe('who may store a file for a session', () => {
  it('the slack plugin with a caller assertion made for it: the file lands in the caller\'s folder', async () => {
    const { status, body } = await post('plan.pdf', '%PDF-1.7', as())
    expect(status).toBe(200)
    expect(body).toEqual({ path: expect.any(String), name: 'plan.pdf', size: 8 })
    const path = String(body.path)
    expect(inside(path, 's-1')).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe('%PDF-1.7')
    if (posix) {
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(statSync(join(path, '..')).mode & 0o777).toBe(0o700)
      expect(statSync(join(root, 's-1')).mode & 0o777).toBe(0o700)
    }
  })

  it('no one without the key, with the key of a plugin without the grant, or without an assertion', async () => {
    const before = uploads('s-1').length
    const refused: Array<Record<string, string>> = [
      { 'x-eml-caller': signer.mint(CALLER, 'slack') },
      { 'x-eml-plugin-key': keys.keyFor('gmail'), 'x-eml-caller': signer.mint(CALLER, 'gmail') },
      { 'x-eml-plugin-key': keys.keyFor('whatsapp'), 'x-eml-caller': signer.mint(CALLER, 'whatsapp') },
      { 'x-eml-plugin-key': keys.keyFor('slack') },
      { 'x-eml-plugin-key': keys.keyFor('slack'), 'x-eml-caller': signer.mint(CALLER, 'whatsapp') },
      { 'x-eml-plugin-key': keys.keyFor('slack'), 'x-eml-caller': new CallerSigner().mint(CALLER, 'slack') },
    ]
    for (const headers of refused) expect((await post('x.txt', 'x', headers)).status).toBe(403)
    now -= 61_000
    const expired = signer.mint(CALLER, 'slack')
    now += 61_000
    expect((await post('x.txt', 'x', as(CALLER, { 'x-eml-caller': expired }))).status).toBe(403)
    expect(uploads('s-1').length).toBe(before)
  })

  it('takes each assertion once: the same one again is refused', async () => {
    const headers = as()
    expect((await post('a.txt', 'a', headers)).status).toBe(200)
    const replayed = await post('a.txt', 'a', headers)
    expect(replayed.status).toBe(403)
    expect(JSON.stringify(replayed.body)).toContain('used')
  })

  it('refuses a session the ledger no longer has, or has in another space', async () => {
    const before = uploads('s-1').length
    delete ledger['s-1']
    expect((await post('a.txt', 'a', as())).status).toBe(403)
    ledger['s-1'] = 'other-space'
    expect((await post('a.txt', 'a', as())).status).toBe(403)
    expect(uploads('s-1').length).toBe(before)
  })

  it('stores for the assertion\'s session, whatever the request names besides', async () => {
    const before = uploads('s-2').length
    const { body } = await post('a.txt', JSON.stringify({ sessionId: 's-2' }), as(), '&session=s-2&sessionId=s-2')
    expect(inside(String(body.path), 's-1')).toBe(true)
    expect(uploads('s-2').length).toBe(before)
    const { body: theirs } = await post('b.txt', 'b', as(OTHER))
    expect(inside(String(theirs.path), 's-2')).toBe(true)
  })
})

describe('the file it stores', () => {
  it.each([['../../x'], ['..'], ['../..'], ['a\u0000b\u001f.txt'], ['/etc/passwd'], ['..\\..\\win.ini']])('keeps %j inside the session\'s upload folder', async (name) => {
    const { status, body } = await post(name, 'data', as())
    expect(status).toBe(200)
    expect(inside(String(body.path), 's-1')).toBe(true)
    expect(String(body.name)).not.toMatch(/[\\/\u0000-\u001f]/)
  })

  it('gives the same name twice two paths', async () => {
    const one = await post('same.txt', 'one', as())
    const two = await post('same.txt', 'two', as())
    expect(one.body.path).not.toBe(two.body.path)
    expect(readFileSync(String(one.body.path), 'utf8')).toBe('one')
    expect(readFileSync(String(two.body.path), 'utf8')).toBe('two')
  })

  it('refuses an empty body and a missing name, and keeps nothing', async () => {
    const before = uploads('s-1').length
    const empty = await post('empty.txt', '', as())
    expect(empty.status).toBe(400)
    expect((empty.body as { error: { code: string } }).error.code).toBe('EMPTY_FILE')
    const nameless = await post('', 'data', as())
    expect(nameless.status).toBe(400)
    expect((nameless.body as { error: { code: string } }).error.code).toBe('INVALID_INPUT')
    expect(uploads('s-1').length).toBe(before)
  })

  it('refuses a file over 50 MB and keeps nothing of it', async () => {
    const before = uploads('s-1').length
    const res = await post('big.bin', Buffer.alloc(MAX_FILE_BYTES + 1, 1), as())
    expect(res.status).toBe(413)
    expect(uploads('s-1').length).toBe(before)
  })
})

describe('the route', () => {
  it('is one a plugin process reaches without the page, and only POST', async () => {
    expect(isTokenEndpoint('/api/v1/session-files?name=a.txt')).toBe(true)
    expect(isTokenEndpoint('/api/v1/session-files/x')).toBe(false)
    const res = await fetch(`${base}/api/v1/session-files?name=a.txt`, { method: 'GET', headers: as() })
    expect(res.status).toBe(404)
  })
})
