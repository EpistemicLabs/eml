import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The agent temp settings (agent-temp-api.ts, infrastructure/agent-temp-settings.ts): whether new sessions get a
// temp folder of their own, kept in <home>/agent-temp.json and read on every use, and where those folders live.

const home = mkdtempSync(join(tmpdir(), 'cockpit-agent-temp-api-test-'))
process.env.EML_COCKPIT_HOME = home
const ROOT = join(home, 'cache', 'sessions')
const DEFAULTS = { enabled: true, graceHours: 24, trashDays: 7, dataDays: 3, budgetGb: 3, sessionWarnGb: 1, confirmDeletes: true }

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
    void handleAgentTempApi(req, res, { read: readAgentTempSettings, write: writeAgentTempSettings, root: ROOT }, url.pathname, req.method ?? 'GET', json, readJson)
      .then((handled) => { if (!handled) json(res, 404, { error: 'no route' }) })
  })
  base = `http://127.0.0.1:${await listen(host)}`
})

afterAll(async () => {
  await new Promise((r) => host.close(r))
  rmSync(home, { recursive: true, force: true })
})

const patch = (body: unknown) => fetch(`${base}/api/agent-temp`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

describe('agent temp API', () => {
  it('shows the settings, on by default, and where the folders live', async () => {
    const res = await fetch(`${base}/api/agent-temp`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ settings: DEFAULTS, root: ROOT })
    expect(existsSync(join(home, 'agent-temp.json'))).toBe(false)
  })

  it('switches it off, owner-only in agent-temp.json, and reads it back on the next request', async () => {
    const res = await patch({ enabled: false })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ settings: { ...DEFAULTS, enabled: false }, root: ROOT })
    const file = join(home, 'agent-temp.json')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...DEFAULTS, enabled: false })
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(await (await fetch(`${base}/api/agent-temp`)).json()).toEqual({ settings: { ...DEFAULTS, enabled: false }, root: ROOT })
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
    expect(await (await fetch(`${base}/api/agent-temp`)).json()).toEqual({ settings: DEFAULTS, root: ROOT })
  })

  it('answers only its own route', async () => {
    expect((await fetch(`${base}/api/agent-temp/x`)).status).toBe(404)
    expect((await fetch(`${base}/api/agent-temp`, { method: 'POST', body: '{}' })).status).toBe(404)
  })
})
