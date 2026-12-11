import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { handleRuntimeMigrationApi } from '../src/runtime-migration-api.js'
import type { RuntimeMigration } from '../src/application/runtime-migration.js'
import type { MigrationReport } from '../src/domain/runtime-migration.js'

// The runtime migration over HTTP (runtime-migration-api.ts): the report only. Nothing takes it back: there is no undo.

const report = (state: MigrationReport['state']): MigrationReport => ({ state, agents: [], held: [], accounts: [], subscriptions: [], memoryNotes: 0, unmatched: [], problems: [] })
const migration: Pick<RuntimeMigration, 'status'> = { status: () => report('applied') }

let server: http.Server
let base: string
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const json = (r: http.ServerResponse, status: number, payload: unknown) => { r.writeHead(status, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(payload)) }
    const url = new URL(req.url ?? '/', 'http://x')
    if (!handleRuntimeMigrationApi(res, { migration }, url.pathname, req.method ?? 'GET', json)) json(res, 404, { error: { code: 'NOT_FOUND', message: 'no' } })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) })
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}

describe('the runtime migration routes', () => {
  it('GET reports the state', async () => {
    const res = await call('GET', '/api/runtime-migration')
    expect(res).toEqual({ status: 200, body: { state: 'applied', agents: [], held: [], accounts: [], subscriptions: [], memoryNotes: 0, unmatched: [], problems: [] } })
  })

  it('has no undo, and retires the split and merge endpoint', async () => {
    expect((await call('POST', '/api/runtime-migration/undo')).status).toBe(404)
    expect((await call('POST', '/api/runtime-migration/decision', { space: 'w', choice: 'merge' })).status).toBe(404)
  })

  it('leaves other paths and methods to the next handler', async () => {
    expect((await call('DELETE', '/api/runtime-migration')).status).toBe(404)
    expect((await call('GET', '/api/runtime-migration/other')).status).toBe(404)
  })
})
