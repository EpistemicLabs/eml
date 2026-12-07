import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MoveAnyway, TempCleanup, TempReport } from '../src/application/temp-cleanup.js'
import type { TrashItem } from '../src/domain/temp-cleanup.js'

// The agent temp settings (agent-temp-api.ts, infrastructure/agent-temp-settings.ts): whether new sessions get a
// temp folder of their own, kept in <home>/agent-temp.json and read on every use, and where those folders live; and
// the temp cleanup's report and the user's actions on its trash (application/temp-cleanup.ts, here a fake).

const home = mkdtempSync(join(tmpdir(), 'cockpit-agent-temp-api-test-'))
process.env.EML_COCKPIT_HOME = home
const ROOT = join(home, 'cache', 'sessions')
const DEFAULTS = { enabled: true, graceHours: 24, trashDays: 7, dataDays: 3, budgetGb: 3, sessionWarnGb: 1, confirmDeletes: true }

const REPORT: TempReport = {
  usage: { sessionsBytes: 2048, trashBytes: 1024, budgetBytes: 3 * 1024 ** 3, freeBytes: 10 * 1024 ** 3, measuredAt: '2026-12-06T12:00:00.000Z' },
  kept: [{ sessionId: 's1', folder: null, title: 'CI fix', taskId: 't1', bytes: 2048, reason: 'unsaved', detail: '2 changes not uploaded' }],
  trash: [],
  cleanup: { moves: true, why: null },
}
const ITEM: TrashItem = { id: 'abc-1', sessionId: 's2', folder: 'abc', movedAt: 1, bytes: 1024, looksLikeData: false, kept: false, reason: 'no_task' }
const calls: unknown[][] = []
const cleanup: TempCleanup = {
  tick: async () => {},
  watch: async () => {},
  report: async () => REPORT,
  restore: async (id) => { calls.push(['restore', id]); return id === 'abc-1' ? 'restored' : id === 'abc-2' ? 'target_exists' : id === 'abc-4' ? 'broken' : 'not_found' },
  setKept: async (id, kept) => { calls.push(['keep', id, kept]); return id === 'abc-1' ? { ...ITEM, kept } : null },
  approve: async (ids) => {
    calls.push(['approve', ids])
    return ids.includes('mac-1') ? 'unsupported' : Object.fromEntries(ids.map((id) => [id, id === 'abc-1' ? 'deleted' : id === 'abc-3' ? 'failed' : 'not_found']))
  },
  moveAnyway: async (sessionId) => { calls.push(['move', sessionId]); return sessionId === 's1' ? { moved: ITEM } : sessionId === 's3' ? { refused: 'in_use' } : sessionId === 's4' ? { refused: 'other_volume' } : sessionId === 's5' ? { refused: 'not_a_folder' } : { refused: 'not_found' } },
  restoreAtStart: () => {},
  moveFolderAnyway: async (folder) => {
    calls.push(['moveFolder', folder])
    const answers: Record<string, MoveAnyway> = {
      '0123456789ab': { moved: { ...ITEM, sessionId: null, folder: '0123456789ab', reason: 'orphan' } },
      '0123456789ac': { refused: 'owned' },
      '0123456789ad': { refused: 'in_use' },
      '0123456789ae': { refused: 'other_volume' },
    }
    return answers[folder] ?? { refused: 'not_found' }
  },
}

let host: http.Server
let base: string

const listen = (server: http.Server) =>
  new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

beforeAll(async () => {
  const { handleAgentTempApi } = await import('../src/agent-temp-api.js')
  const { readAgentTempSettings, writeAgentTempSettings } = await import('../src/infrastructure/agent-temp-settings.js')
  host = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const json = (r: http.ServerResponse, status: number, payload: unknown) => { r.writeHead(status, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(payload)) }
    const readJson = async (r: http.IncomingMessage) => {
      let raw = ''
      for await (const c of r) raw += c
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    }
    void handleAgentTempApi(req, res, { read: readAgentTempSettings, write: writeAgentTempSettings, root: ROOT, cleanup }, url.pathname, req.method ?? 'GET', json, readJson)
      .then((handled) => { if (!handled) json(res, 404, { error: 'no route' }) })
  })
  base = `http://127.0.0.1:${await listen(host)}`
})

afterAll(async () => {
  await new Promise((r) => host.close(r))
  rmSync(home, { recursive: true, force: true })
})

const post = (route: string, body: unknown = {}) => fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const patch = (body: unknown) => fetch(`${base}/api/agent-temp`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

describe('agent temp API', () => {
  it('shows the settings, on by default, where the folders live, and the cleanup\'s report', async () => {
    const res = await fetch(`${base}/api/agent-temp`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ settings: DEFAULTS, root: ROOT, ...REPORT })
    expect(existsSync(join(home, 'agent-temp.json'))).toBe(false)
  })

  it('switches it off, owner-only in agent-temp.json, and reads it back on the next request', async () => {
    const res = await patch({ enabled: false })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ settings: { ...DEFAULTS, enabled: false }, root: ROOT })
    const file = join(home, 'agent-temp.json')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...DEFAULTS, enabled: false })
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(await (await fetch(`${base}/api/agent-temp`)).json()).toMatchObject({ settings: { ...DEFAULTS, enabled: false }, root: ROOT })
  })

  it('refuses an unknown key, a wrong type or no object with INVALID_INPUT, and changes nothing', async () => {
    for (const [body, message] of [
      [{ enabled: 'yes' }, 'enabled must be true or false'],
      [{ budget: 4 }, 'unknown setting budget'],
      [{ dataDays: 9 }, 'dataDays must not be above trashDays'],
      [[true], 'expected an object'],
    ] as const) {
      const res = await patch(body)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: { code: 'INVALID_INPUT', message } })
    }
    expect(JSON.parse(readFileSync(join(home, 'agent-temp.json'), 'utf8'))).toEqual({ ...DEFAULTS, enabled: false })
  })

  it('reads a damaged file as the default', async () => {
    writeFileSync(join(home, 'agent-temp.json'), '{ not json')
    expect(await (await fetch(`${base}/api/agent-temp`)).json()).toMatchObject({ settings: DEFAULTS, root: ROOT })
  })

  it('restores a trash item, and says when it is gone or its folder is back', async () => {
    expect(await (await post('/api/agent-temp/trash/abc-1/restore')).json()).toEqual({ outcome: 'restored' })
    const exists = await post('/api/agent-temp/trash/abc-2/restore')
    expect(exists.status).toBe(409)
    expect(await exists.json()).toEqual({ error: { code: 'TARGET_EXISTS', message: 'the session has a folder again: restoring would overwrite it' } })
    expect((await post('/api/agent-temp/trash/abc-9/restore')).status).toBe(404)
  })

  it('keeps a trash item and stops keeping it', async () => {
    expect(await (await post('/api/agent-temp/trash/abc-1/keep', { kept: true })).json()).toEqual({ item: { ...ITEM, kept: true } })
    expect((await post('/api/agent-temp/trash/abc-9/keep', { kept: false })).status).toBe(404)
    expect((await post('/api/agent-temp/trash/abc-1/keep', { kept: 'yes' })).status).toBe(400)
  })

  it('deletes exactly the items named, each with its outcome', async () => {
    expect(await (await post('/api/agent-temp/purge', { ids: ['abc-1', 'abc-9', 'abc-3'] })).json()).toEqual({ results: { 'abc-1': 'deleted', 'abc-9': 'not_found', 'abc-3': 'failed' } })
    const unsupported = await post('/api/agent-temp/purge', { ids: ['mac-1'] })
    expect(unsupported.status).toBe(409)
    expect(await unsupported.json()).toEqual({ error: { code: 'CLEANUP_UNSUPPORTED', message: 'this system cleans its temp space itself: the cockpit deletes nothing here' } })
    for (const body of [{ ids: 'abc-1' }, { ids: [1] }, {}, { ids: ['../x'] }]) expect((await post('/api/agent-temp/purge', body)).status).toBe(400)
  })

  it('moves a folder kept for unsaved work to the trash, and refuses one kept for another reason', async () => {
    expect(await (await post('/api/agent-temp/sessions/s1/trash')).json()).toEqual({ item: ITEM })
    const refused = await post('/api/agent-temp/sessions/s3/trash')
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: { code: 'NOT_UNSAVED', message: 'only a folder kept for unsaved work can be moved to the trash by hand', reason: 'in_use' } })
    expect((await post('/api/agent-temp/sessions/s9/trash')).status).toBe(404)
  })

  it('answers a permanent obstacle with its own code, never as an internal error', async () => {
    const broken = await post('/api/agent-temp/trash/abc-4/restore')
    expect(broken.status).toBe(404)
    expect(await broken.json()).toEqual({ error: { code: 'ITEM_BROKEN', message: 'this trash item has no folder left to restore' } })
    const volume = await post('/api/agent-temp/sessions/s4/trash')
    expect(volume.status).toBe(409)
    expect(await volume.json()).toEqual({ error: { code: 'OTHER_VOLUME', message: 'the trash is on another disk than the folder: nothing was moved' } })
    const notFolder = await post('/api/agent-temp/sessions/s5/trash')
    expect(notFolder.status).toBe(422)
    expect(await notFolder.json()).toEqual({ error: { code: 'NOT_A_FOLDER', message: 'the session\'s temp folder is not a real folder: nothing was moved' } })
  })

  it('moves a folder no session owns that is kept for unsaved work, by its name, with the session route\'s answers', async () => {
    expect(await (await post('/api/agent-temp/folders/0123456789ab/trash')).json()).toEqual({ item: { ...ITEM, sessionId: null, folder: '0123456789ab', reason: 'orphan' } })
    const owned = await post('/api/agent-temp/folders/0123456789ac/trash')
    expect(owned.status).toBe(409)
    expect(await owned.json()).toEqual({ error: { code: 'FOLDER_OWNED', message: 'a session owns this folder: move it through its session' } })
    const kept = await post('/api/agent-temp/folders/0123456789ad/trash')
    expect(kept.status).toBe(409)
    expect(await kept.json()).toEqual({ error: { code: 'NOT_UNSAVED', message: 'only a folder kept for unsaved work can be moved to the trash by hand', reason: 'in_use' } })
    expect((await post('/api/agent-temp/folders/0123456789ae/trash')).status).toBe(409)
    expect((await post('/api/agent-temp/folders/0123456789ff/trash')).status).toBe(404)
  })

  it('refuses a folder name that is not one, and touches nothing', async () => {
    calls.length = 0
    for (const route of ['/api/agent-temp/folders/..%2Fs/trash', '/api/agent-temp/folders/0123456789AB/trash', '/api/agent-temp/folders/abc/trash']) {
      expect((await post(route)).status, route).toBe(400)
    }
    expect(calls).toEqual([])
  })

  it('refuses an id that is not one safe path segment, and touches nothing', async () => {
    calls.length = 0
    for (const route of ['/api/agent-temp/trash/..%2F..%2Fx/restore', '/api/agent-temp/trash/a%00b/restore', '/api/agent-temp/trash/%E0%A4%A/restore', '/api/agent-temp/trash/a%20b/keep', '/api/agent-temp/sessions/a%2Fb/trash']) {
      expect((await post(route, { kept: true })).status, route).toBe(400)
    }
    expect(calls).toEqual([])
  })

  it('answers only its own routes', async () => {
    expect((await fetch(`${base}/api/agent-temp/x`)).status).toBe(404)
    expect((await fetch(`${base}/api/agent-temp`, { method: 'POST', body: '{}' })).status).toBe(404)
    expect((await fetch(`${base}/api/agent-temp/trash/abc-1/restore`)).status).toBe(404)
  })
})
