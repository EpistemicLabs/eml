import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { handleRuntimeMigrationApi } from '../src/runtime-migration-api.js'
import { MigrationError, type RuntimeMigration } from '../src/application/runtime-migration.js'
import type { MigrationReport } from '../src/domain/runtime-migration.js'

// The runtime migration over HTTP (runtime-migration-api.ts): the report, an answer for a held space, the undo, and
// each refusal as { error: { code, message } } with its status.

const report = (state: MigrationReport['state']): MigrationReport => ({ state, agents: [], held: [], memoryNotes: 0, unmatched: [], problems: [] })
const changed: string[] = []
const logged: string[] = []
let reloadFails = false
const migration = {
  status: () => ({ ...report('held'), held: [{ space: 'w', spaceName: 'Work', logins: ['home', 'work'] }] }),
  decide: async (space: unknown, choice: unknown) => {
    if (choice !== 'split' && choice !== 'merge') throw new MigrationError('INVALID_CHOICE', 'choice is split or merge.')
    if (space === 'busy') throw new MigrationError('BUSY', 'The migration is busy with another change; try again in a moment.')
    if (space === 'fails') throw new MigrationError('MIGRATION_FAILED', 'control.db locked')
    if (space === 'boom') throw new Error('disk gone')
    if (space !== 'w') throw new MigrationError('NOT_HELD', 'This space does not wait for an answer.')
    return report('applied')
  },
  undo: async () => {
    if (changed.includes('undone')) throw new MigrationError('NOTHING_TO_UNDO', 'There is no applied migration to undo.')
    return report('undone')
  },
} as unknown as RuntimeMigration

let server: http.Server
let base: string
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const json = (r: http.ServerResponse, status: number, payload: unknown) => { r.writeHead(status, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(payload)) }
    const readJson = async (r: http.IncomingMessage) => {
      let body = ''
      for await (const chunk of r) body += chunk
      return body ? (JSON.parse(body) as Record<string, unknown>) : {}
    }
    const url = new URL(req.url ?? '/', 'http://x')
    const afterChange = async (what: 'decision' | 'undone') => {
      changed.push(what)
      if (reloadFails) throw new Error('reload failed')
    }
    void handleRuntimeMigrationApi(req, res, { migration, afterChange, log: (line) => { logged.push(line) } }, url.pathname, req.method ?? 'GET', json, readJson).then((handled) => {
      if (!handled) json(res, 404, { error: { code: 'NOT_FOUND', message: 'no' } })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) })
  const retryAfter = res.headers.get('retry-after')
  return { status: res.status, ...(retryAfter ? { retryAfter } : {}), body: await res.json() as Record<string, unknown> }
}

describe('the runtime migration routes', () => {
  it('GET reports the state', async () => {
    const res = await call('GET', '/api/runtime-migration')
    expect(res).toEqual({ status: 200, body: { state: 'held', agents: [], held: [{ space: 'w', spaceName: 'Work', logins: ['home', 'work'] }], memoryNotes: 0, unmatched: [], problems: [] } })
  })

  it('POST decision answers for a held space and returns the new state; the live cockpit follows', async () => {
    expect(await call('POST', '/api/runtime-migration/decision', { space: 'w', choice: 'merge' })).toMatchObject({ status: 200, body: { state: 'applied' } })
    expect(changed).toContain('decision')
    expect(await call('POST', '/api/runtime-migration/decision', { space: 'w', choice: 'both' })).toEqual({ status: 400, body: { error: { code: 'INVALID_CHOICE', message: 'choice is split or merge.' } } })
    expect(await call('POST', '/api/runtime-migration/decision', { space: 'm', choice: 'split' })).toMatchObject({ status: 409, body: { error: { code: 'NOT_HELD' } } })
  })

  it('POST undo returns the new state, and a second one is refused', async () => {
    expect(await call('POST', '/api/runtime-migration/undo')).toMatchObject({ status: 200, body: { state: 'undone' } })
    expect(changed).toContain('undone')
    expect(await call('POST', '/api/runtime-migration/undo')).toMatchObject({ status: 409, body: { error: { code: 'NOTHING_TO_UNDO' } } })
  })

  it('the running cockpit follows a change, a failed one too, but not a refusal', async () => {
    changed.length = 0
    for (const space of ['busy', 'm']) expect((await call('POST', '/api/runtime-migration/decision', { space, choice: 'merge' })).status).not.toBe(200)
    expect((await call('POST', '/api/runtime-migration/decision', { space: 'w', choice: 'both' })).status).toBe(400)
    expect(changed).toEqual([])
    expect(await call('POST', '/api/runtime-migration/decision', { space: 'fails', choice: 'split' })).toMatchObject({ status: 409, body: { error: { code: 'MIGRATION_FAILED' } } })
    expect(await call('POST', '/api/runtime-migration/decision', { space: 'boom', choice: 'split' })).toMatchObject({ status: 500, body: { error: { code: 'MIGRATION_ERROR' } } })
    expect(changed).toEqual(['decision', 'decision'])
  })

  it('a reload that fails after the answer is logged, never thrown', async () => {
    reloadFails = true
    expect((await call('POST', '/api/runtime-migration/decision', { space: 'w', choice: 'merge' })).status).toBe(200)
    reloadFails = false
    expect(logged.some((line) => line.includes('reload failed'))).toBe(true)
  })

  it('answers 503 with Retry-After while another answer or undo runs', async () => {
    expect(await call('POST', '/api/runtime-migration/decision', { space: 'busy', choice: 'merge' })).toEqual({
      status: 503, retryAfter: '2', body: { error: { code: 'BUSY', message: 'The migration is busy with another change; try again in a moment.' } },
    })
  })

  it('leaves other paths and methods to the next handler', async () => {
    expect((await call('DELETE', '/api/runtime-migration')).status).toBe(404)
    expect((await call('GET', '/api/runtime-migration/other')).status).toBe(404)
  })
})
