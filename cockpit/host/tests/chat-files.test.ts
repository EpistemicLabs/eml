import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import './setup-home.js'
import { ChatFileError, ChatFileStore } from '../src/chat-files.js'
import { MAX_FILE_BYTES } from '../src/domain/chat-attachments.js'
import { withRuntime } from './helpers/space-runtime.js'

const posix = process.platform !== 'win32'

describe('the files attached to chat messages', () => {
  let root: string
  let store: ChatFileStore
  let server: http.Server
  let base: string
  // The last upload's outcome on the host, also for a request whose client went away.
  let settled: Promise<unknown> = Promise.resolve()

  beforeAll(async () => {
    root = join(realpathSync(mkdtempSync(join(tmpdir(), 'chat-files-'))), 'chat-files')
    store = new ChatFileStore(root)
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const reply = (status: number, payload: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(payload)) }
      const upload = store.save(decodeURIComponent(url.pathname.slice(1)), url.searchParams.get('name') ?? '', req)
      settled = upload.catch(() => null)
      upload.then((stored) => reply(200, stored), (error: unknown) => {
        if (error instanceof ChatFileError) reply(error.status, { error: { code: error.code, message: error.message } })
        else reply(500, { error: { code: 'INTERNAL', message: String(error) } })
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve))
  })

  const post = (sessionId: string, name: string, body: Buffer | string) =>
    fetch(`${base}/${encodeURIComponent(sessionId)}?name=${encodeURIComponent(name)}`, { method: 'POST', body: typeof body === 'string' ? body : new Uint8Array(body) })
  const uploads = (sessionId: string) => (existsSync(join(root, sessionId)) ? readdirSync(join(root, sessionId)) : [])

  it('saves a file under <session>/<upload id>/<its name>, owner-only', async () => {
    const res = await post('s1', 'Q1 report.xlsx', 'cells')
    expect(res.status).toBe(200)
    const stored = await res.json() as { id: string; name: string; size: number }
    expect(stored).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: 'Q1 report.xlsx', size: 5 })
    const file = join(root, 's1', stored.id, 'Q1 report.xlsx')
    expect(readFileSync(file, 'utf8')).toBe('cells')
    expect(readdirSync(join(root, 's1', stored.id))).toEqual(['Q1 report.xlsx'])
    if (posix) {
      expect(statSync(join(root, 's1')).mode & 0o777).toBe(0o700)
      expect(statSync(join(root, 's1', stored.id)).mode & 0o777).toBe(0o700)
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
  })

  it('keeps a name that tries to leave its folder inside the upload folder', async () => {
    const res = await post('s1', '../../../escape.txt', 'x')
    const stored = await res.json() as { id: string; name: string }
    expect(stored.name).toBe('escape.txt')
    expect(existsSync(join(root, 's1', stored.id, 'escape.txt'))).toBe(true)
    expect(existsSync(join(root, 'escape.txt'))).toBe(false)
  })

  it('refuses a body announced over 50 MB with 413, and keeps nothing', async () => {
    const before = uploads('big')
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(`${base}/big?name=huge.bin`, { method: 'POST', headers: { 'content-length': String(MAX_FILE_BYTES + 1) } }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
        req.destroy()
      })
      req.on('error', reject)
      req.write(Buffer.alloc(1024))
    })
    expect(status).toBe(413)
    await settled
    expect(uploads('big')).toEqual(before)
  })

  it('refuses a streamed body that grows over 50 MB with a clean 413, and removes what it had written', async () => {
    const chunk = Buffer.alloc(1024 * 1024, 1)
    const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(`${base}/chunked?name=huge.bin`, { method: 'POST' }, (res) => {
        let body = ''
        res.on('data', (part: Buffer) => { body += part.toString() })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      })
      req.on('error', reject)
      let sent = 0
      const more = () => {
        while (sent <= MAX_FILE_BYTES) {
          sent += chunk.length
          if (!req.write(chunk)) { req.once('drain', more); return }
        }
        req.end()
      }
      more()
    })
    expect(answer.status).toBe(413)
    expect(JSON.parse(answer.body)).toEqual({ error: { code: 'FILE_TOO_LARGE', message: 'A file can be at most 50 MB.' } })
    expect(uploads('chunked')).toEqual([])
  })

  it('refuses an empty body with 400', async () => {
    const res = await post('empty', 'nothing.txt', '')
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT')
    expect(uploads('empty')).toEqual([])
  })

  it('leaves nothing behind when the client goes away mid-upload', async () => {
    await new Promise<void>((resolve) => {
      const req = http.request(`${base}/gone?name=half.bin`, { method: 'POST' })
      req.on('error', () => resolve())
      req.write(Buffer.alloc(256 * 1024), () => setTimeout(() => { req.destroy(); resolve() }, 50))
    })
    await settled
    expect(uploads('gone')).toEqual([])
  })

  it('finds a stored file by its upload id, only in its own session', async () => {
    const mine = await (await post('s1', 'a.pdf', '%PDF')).json() as { id: string }
    const theirs = await (await post('s2', 'b.pdf', '%PDF')).json() as { id: string }
    expect(store.resolve('s1', mine.id)).toEqual({ name: 'a.pdf', size: 4, path: join(root, 's1', mine.id, 'a.pdf') })
    for (const id of ['7c9e6679-7425-40de-944b-e07fc1f90ae7', '../s2', `${theirs.id}/..`, theirs.id]) {
      expect(() => store.resolve('s1', id)).toThrow('That file is gone. Attach it again.')
    }
  })

  it('describes a file that was deleted as gone: no size', async () => {
    const stored = await (await post('s3', 'c.txt', 'abc')).json() as { id: string }
    const file = join(root, 's3', stored.id, 'c.txt')
    expect(store.describe(file)).toEqual({ name: 'c.txt', size: 3, path: file })
    rmSync(file)
    expect(store.describe(file)).toEqual({ name: 'c.txt', size: null, path: file })
  })

  it('makes a session\'s folder on demand and names it by the session id', () => {
    const dir = store.ensureDir('s:new')
    expect(dir).toBe(join(root, encodeURIComponent('s:new')))
    expect(store.sessionDir('s:new')).toBe(dir)
    if (posix) expect(statSync(dir).mode & 0o777).toBe(0o700)
  })

  it('never takes a session id that would name the folder above', () => {
    expect(() => store.ensureDir('..')).toThrow(ChatFileError)
    store.remove('..')
    store.remove('.')
    expect(existsSync(root)).toBe(true)
  })

  it('removes a session\'s folder with the session', async () => {
    await post('s3', 'c.txt', 'c')
    store.remove('s3')
    expect(existsSync(join(root, 's3'))).toBe(false)
  })

  const age = (folder: string, hours: number) => {
    const then = new Date(Date.now() - hours * 60 * 60 * 1000)
    utimesSync(join(root, folder), then, then)
  }

  const nobody = () => false

  it('keeps at boot the folder of a session that sent its files, however old, also one the ledger does not know', async () => {
    const stored = await (await post('sent', 'a.pdf', 'x')).json() as { id: string }
    store.markSent('sent')
    if (posix) expect(statSync(join(root, 'sent', '.sent')).mode & 0o777).toBe(0o600)
    age('sent', 48)
    store.sweep(nobody)
    expect(existsSync(join(root, 'sent', stored.id, 'a.pdf'))).toBe(true)
  })

  it('keeps at boot the unmarked folder of a session the ledger knows, however old: its files may wait in a message box', async () => {
    await post('known-unsent', 'draft.pdf', 'x')
    age('known-unsent', 48)
    store.sweep((sessionId) => sessionId === 'known-unsent')
    expect(existsSync(join(root, 'known-unsent'))).toBe(true)
  })

  it('keeps at boot the unmarked folder of an unknown chat for a day', async () => {
    await post('unsent-new', 'draft.pdf', 'x')
    age('unsent-new', 23)
    store.sweep(nobody)
    expect(existsSync(join(root, 'unsent-new'))).toBe(true)
  })

  it('removes at boot only an unmarked folder of a chat the ledger does not know, a day old', async () => {
    await post('unsent-old', 'draft.pdf', 'x')
    age('unsent-old', 25)
    store.sweep(nobody)
    expect(existsSync(join(root, 'unsent-old'))).toBe(false)
  })

  it('never takes the mark for a file', async () => {
    await post('marked', 'a.pdf', 'x')
    store.markSent('marked')
    expect(() => store.resolve('marked', '.sent')).toThrow('That file is gone. Attach it again.')
    expect(readdirSync(join(root, 'marked')).filter((entry) => entry !== '.sent')).toHaveLength(1)
  })

  it('sweeps nothing when no file was ever attached', () => {
    expect(() => new ChatFileStore(join(root, 'never')).sweep(() => false)).not.toThrow()
  })
})

describe('POST /api/sessions/<id>/files', () => {
  let root: string
  let server: http.Server
  let base: string
  let ledger: import('../src/session-ledger.js').SessionLedger
  const open = new Set<string>()
  // What an upload does; a test puts a failing one in.
  let save: ChatFileStore['save'] = () => Promise.reject(new Error('not set'))

  beforeAll(async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const { BrainSpaces } = await import('../src/brain-space.js')
    const { TurnTracker } = await import('../src/turn-state.js')
    const { createHostServer } = await import('../src/http.js')
    const { openAccountGate } = await import('./helpers/account-gate.js')
    root = join(realpathSync(mkdtempSync(join(tmpdir(), 'chat-files-api-'))), 'chat-files')
    const chatFiles = new ChatFileStore(root)
    ledger = new SessionLedger()
    // As index.ts wires it: a session's files go with it.
    ledger.onRemoved = (sessionId) => chatFiles.remove(sessionId)
    ledger.recordSpawn('known', null, 'p1', 'claude')
    const space = withRuntime({
      id: 'main-brain', name: 'Main', main: true, agent: null, ledgerKey: null,
      login: { id: 'home', label: 'My login', configDirs: { claude: '/c', codex: '/x', qwen: '/q' } }, loginProblem: null,
      url: 'http://127.0.0.1:1', token: 'eml_testprefix_testsecret',
      registry: { get: (projectId: string) => ({ projectId, path: `/main/${projectId}` }) },
      notes: { subscribe: () => () => {} },
    })
    const deps = {
      accountGate: openAccountGate,
      spaces: new BrainSpaces(space as never),
      turns: new TurnTracker(),
      providers: { forSession: () => ({ deleteTranscript: () => {} }) },
      bridge: { ledger, sessionRef: (sessionId: string) => ({ sessionId }), killSession: () => {} },
      chat: { has: (sessionId: string) => open.has(sessionId), kill: async () => {} },
      chatFiles: { save: (...args: Parameters<ChatFileStore['save']>) => save(...args) },
      // A route that fails outside the space routes' own try.
      agentTemp: { read: () => { throw new Error('settings unreadable') }, write: () => 'unused', root: '/r' },
    }
    save = (...args) => chatFiles.save(...args)
    server = createHostServer(deps as never, ['http://cockpit.test'])
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve))
  })

  const upload = (sessionId: string, name: string | null, body: string | Buffer = 'bytes', headers: Record<string, string> = {}) =>
    fetch(`${base}/api/sessions/${encodeURIComponent(sessionId)}/files${name === null ? '' : `?name=${encodeURIComponent(name)}`}`, {
      method: 'POST', headers: { origin: 'http://cockpit.test', 'content-type': 'application/octet-stream', ...headers }, body: typeof body === 'string' ? body : new Uint8Array(body),
    })
  const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; message: string } }).error

  it('refuses a session neither the ledger nor a chat view knows with 404', async () => {
    const res = await upload('nobody', 'a.txt')
    expect(res.status).toBe(404)
    expect((await errorOf(res)).code).toBe('NOT_FOUND')
    expect(existsSync(join(root, 'nobody'))).toBe(false)
  })

  it('takes a file for a session the ledger knows, and for a new chat a view has open', async () => {
    open.add('new-chat')
    for (const sessionId of ['known', 'new-chat']) {
      const res = await upload(sessionId, 'Budget 2026.xlsx', 'cells')
      expect(res.status).toBe(200)
      const stored = await res.json() as { id: string; name: string; size: number }
      expect(stored).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: 'Budget 2026.xlsx', size: 5 })
      expect(readFileSync(join(root, sessionId, stored.id, 'Budget 2026.xlsx'), 'utf8')).toBe('cells')
    }
  })

  it('refuses an upload without a name with 400', async () => {
    for (const name of [null, '', '  ']) {
      const res = await upload('known', name)
      expect(res.status).toBe(400)
      expect((await errorOf(res)).code).toBe('INVALID_INPUT')
    }
  })

  it('refuses a file over 50 MB with 413 FILE_TOO_LARGE', async () => {
    const res = await upload('known', 'huge.bin', Buffer.alloc(MAX_FILE_BYTES + 1))
    expect(res.status).toBe(413)
    expect(await errorOf(res)).toEqual({ code: 'FILE_TOO_LARGE', message: 'A file can be at most 50 MB.' })
  })

  it('removes the files with the session; an upload for it is refused then', async () => {
    ledger.recordSpawn('deleted', null, 'p1', 'claude')
    expect((await upload('deleted', 'a.txt')).status).toBe(200)
    expect(existsSync(join(root, 'deleted'))).toBe(true)
    const res = await fetch(`${base}/api/sessions/deleted`, { method: 'DELETE', headers: { origin: 'http://cockpit.test' } })
    expect(res.status).toBe(200)
    expect(existsSync(join(root, 'deleted'))).toBe(false)
    expect((await upload('deleted', 'b.txt')).status).toBe(404)
  })

  it('answers a write that fails with 500, after taking the rest of the body, so the connection is not cut', async () => {
    const real = save
    // As a write stream that fails mid-file leaves it: part of the body read, the request held back for the disk.
    save = async (_sessionId, _name, req) => {
      await new Promise((resolve) => req.once('data', resolve))
      req.pause()
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    try {
      const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(`${base}/api/sessions/known/files?name=big.bin`, { method: 'POST', headers: { origin: 'http://cockpit.test' } }, (res) => {
          let body = ''
          res.on('data', (part: Buffer) => { body += part.toString() })
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
        })
        req.on('error', reject)
        const chunk = Buffer.alloc(1024 * 1024)
        let sent = 0
        const more = () => {
          while (sent < 20) {
            sent += 1
            if (!req.write(chunk)) { req.once('drain', more); return }
          }
          req.end()
        }
        more()
      })
      expect(answer.status).toBe(500)
      expect(JSON.parse(answer.body)).toEqual({ error: { code: 'INTERNAL', message: 'no space left on device' } })
    } finally {
      save = real
    }
  })

  /** An upload whose route answers as `answer` does with the response in flight, then throws; what the client got and the log. */
  const failingAfter = async (answer: (res: http.ServerResponse) => void) => {
    const real = save
    let response: http.ServerResponse | null = null
    const take = (_req: http.IncomingMessage, res: http.ServerResponse) => { response = res }
    const lines: string[] = []
    const write = process.stderr.write.bind(process.stderr)
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array, ...rest: unknown[]) => {
      if (String(chunk).startsWith('[api]')) { lines.push(String(chunk)); return true }
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
    })
    server.on('request', take)
    save = async () => {
      if (response) answer(response)
      throw new Error('failed after its answer began')
    }
    try {
      const outcome = await fetch(`${base}/api/sessions/known/files?name=a.txt`, { method: 'POST', headers: { origin: 'http://cockpit.test' }, body: 'x' })
        .then((res) => res.text()).then((text) => text, () => 'cut off')
      // The log line may follow the answer by a tick.
      await new Promise((resolve) => setImmediate(resolve))
      return { outcome, lines }
    } finally {
      save = real
      server.off('request', take)
      vi.restoreAllMocks()
    }
  }

  it('cuts off a response whose headers went out before its route threw, logs why, and the host goes on', async () => {
    const { outcome, lines } = await failingAfter((res) => res.writeHead(200, { 'Content-Type': 'application/json' }))
    expect(outcome).toBe('cut off')
    expect(lines).toEqual(['[api] a request failed after its answer began, so it was cut off: failed after its answer began\n'])
    expect((await upload('known', 'after.txt')).status).toBe(200)
  })

  it('leaves a response that was complete before its route threw, and only logs it', async () => {
    const { outcome, lines } = await failingAfter((res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"done":true}') })
    expect(outcome).toBe('{"done":true}')
    expect(lines).toEqual(['[api] a request failed after its answer was sent: failed after its answer began\n'])
    expect((await upload('known', 'after.txt')).status).toBe(200)
  })

  it('answers a route that throws outside its own handling with 500, and the host goes on', async () => {
    const res = await fetch(`${base}/api/agent-temp`)
    expect(res.status).toBe(500)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INTERNAL')
    expect((await upload('known', 'after.txt')).status).toBe(200)
  })
})
