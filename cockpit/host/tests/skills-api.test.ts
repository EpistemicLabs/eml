import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SkillSources } from '../src/application/space-skills.js'

// The skills API (skills-api.ts): the catalogue, a skill on or off in a space, whether new spaces get it, and Check
// again. A refusal carries its code: BAD_REQUEST, SPACE_UNKNOWN, SKILL_UNKNOWN, LOCKED.

const home = mkdtempSync(join(tmpdir(), 'cockpit-skills-api-test-'))
process.env.EML_COCKPIT_HOME = home

let host: http.Server
let base: string
let checked = 0

const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

beforeAll(async () => {
  const { handleSkillsApi } = await import('../src/skills-api.js')
  const { SpaceSkillService } = await import('../src/application/space-skills.js')
  const { SkillStore } = await import('../src/infrastructure/plugins/skill-store.js')
  const sources: SkillSources = {
    spaces: () => [
      { id: 'a', name: 'A', claudeFolder: '/subs/one', projects: [{ projectId: 'shop', name: 'Shop', path: '/work/shop' }] },
      { id: 'b', name: 'B', claudeFolder: '/subs/one', projects: [] },
    ],
    library: () => [{ id: 'eml:consolidate', name: 'consolidate', description: null }, { id: 'lib:review', name: 'review', description: null }],
    claudeFolder: () => ({ synced: ['anthropic-skills:pdf'], plugins: [{ id: 'stripe@market', skills: ['refunds'], enabled: true, projects: [] }] }),
    projectSkills: (project) => [{ projectId: project.projectId, projectName: project.name, name: 'lint', skillName: 'lint', description: null }],
  }
  const service = new SpaceSkillService(new SkillStore(join(home, 'plugins', 'skills.json')), () => [], sources)
  const checkAgain = service.checkAgain.bind(service)
  service.checkAgain = async () => { checked += 1; await checkAgain() }
  host = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const json = (r: http.ServerResponse, status: number, payload: unknown) => { r.writeHead(status, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(payload)) }
    const readJson = async (r: http.IncomingMessage) => {
      let raw = ''
      for await (const c of r) raw += c
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    }
    void handleSkillsApi(req, res, { skills: service }, url, req.method ?? 'GET', json, readJson)
      .then((handled) => { if (!handled) json(res, 404, { error: 'no route' }) })
  })
  base = `http://127.0.0.1:${await listen(host)}`
})

afterAll(async () => {
  await new Promise((r) => host.close(r))
  rmSync(home, { recursive: true, force: true })
})

const send = (method: string, path: string, body?: unknown) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const errorOf = async (res: Response) => [res.status, ((await res.json()) as { error: { code: string } }).error.code]
type Answer = { spaces: Array<{ id: string; name: string }>; checkedAt: string; checking: boolean; entries: Array<{ id: string; newSpaces: boolean; spaces: Record<string, string> }> }
const entry = (answer: Answer, id: string) => answer.entries.find((one) => one.id === id)

describe('the skill catalogue', () => {
  it('lists every skill with its state per space', async () => {
    const res = await send('GET', '/api/v1/skills/catalogue')
    expect(res.status).toBe(200)
    const answer = (await res.json()) as Answer
    expect(answer.spaces).toEqual([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }])
    expect(answer.checking).toBe(false)
    expect(Number.isNaN(Date.parse(answer.checkedAt))).toBe(false)
    expect(answer.entries.map((one) => one.id)).toEqual([
      'eml:consolidate', 'lib:review', 'synced:anthropic-skills:pdf', 'ccplugin:stripe@market', 'ccplugin:stripe@market:refunds', 'project:shop:lint',
    ])
  })

  it('switches a skill in one space and answers with the catalogue', async () => {
    const res = await send('PATCH', '/api/v1/skills/catalogue', { space: 'a', skill: 'lib:review', enabled: false })
    expect(res.status).toBe(200)
    expect(entry((await res.json()) as Answer, 'lib:review')?.spaces).toEqual({ a: 'off', b: 'on' })
    const project = (await (await send('PATCH', '/api/v1/skills/catalogue', { space: 'a', skill: 'project:shop:lint', enabled: false })).json()) as Answer
    expect(entry(project, 'project:shop:lint')?.spaces).toEqual({ a: 'off' })
  })

  it('switches a Claude Code plugin in one space, its skills with it', async () => {
    const off = (await (await send('PATCH', '/api/v1/skills/catalogue', { space: 'b', skill: 'ccplugin:stripe@market', enabled: false })).json()) as Answer
    expect(entry(off, 'ccplugin:stripe@market')?.spaces).toEqual({ a: 'on', b: 'off' })
    expect(entry(off, 'ccplugin:stripe@market:refunds')?.spaces).toEqual({ a: 'with-plugin', b: 'plugin-off' })
    const newSpaces = (await (await send('PATCH', '/api/v1/skills/new-spaces', { skill: 'ccplugin:stripe@market', enabled: false })).json()) as Answer
    expect(entry(newSpaces, 'ccplugin:stripe@market')?.newSpaces).toBe(false)
    expect(entry(newSpaces, 'ccplugin:stripe@market:refunds')?.newSpaces).toBe(false)
    const on = (await (await send('PATCH', '/api/v1/skills/catalogue', { space: 'b', skill: 'ccplugin:stripe@market', enabled: true })).json()) as Answer
    expect(entry(on, 'ccplugin:stripe@market')?.spaces).toEqual({ a: 'on', b: 'on' })
  })

  it('switches whether new spaces get a skill', async () => {
    const res = await send('PATCH', '/api/v1/skills/new-spaces', { skill: 'synced:anthropic-skills:pdf', enabled: false })
    expect(res.status).toBe(200)
    expect(entry((await res.json()) as Answer, 'synced:anthropic-skills:pdf')?.newSpaces).toBe(false)
  })

  it('refuses what is not a switch with its code', async () => {
    expect(await errorOf(await send('PATCH', '/api/v1/skills/catalogue', { space: 'a', skill: 'lib:review' }))).toEqual([400, 'BAD_REQUEST'])
    expect(await errorOf(await send('PATCH', '/api/v1/skills/catalogue', { space: 'gone', skill: 'lib:review', enabled: true }))).toEqual([404, 'SPACE_UNKNOWN'])
    expect(await errorOf(await send('PATCH', '/api/v1/skills/catalogue', { space: 'a', skill: 'lib:nothing', enabled: true }))).toEqual([404, 'SKILL_UNKNOWN'])
    expect(await errorOf(await send('PATCH', '/api/v1/skills/catalogue', { space: 'b', skill: 'project:shop:lint', enabled: true }))).toEqual([404, 'SKILL_UNKNOWN'])
    expect(await errorOf(await send('PATCH', '/api/v1/skills/catalogue', { space: 'a', skill: 'eml:consolidate', enabled: false }))).toEqual([409, 'LOCKED'])
    expect(await errorOf(await send('PATCH', '/api/v1/skills/catalogue', { space: 'a', skill: 'ccplugin:stripe@market:refunds', enabled: false }))).toEqual([409, 'LOCKED'])
    expect(await errorOf(await send('PATCH', '/api/v1/skills/new-spaces', { skill: 'lib:review', enabled: 'no' }))).toEqual([400, 'BAD_REQUEST'])
    expect(await errorOf(await send('PATCH', '/api/v1/skills/new-spaces', { skill: 'lib:nothing', enabled: false }))).toEqual([404, 'SKILL_UNKNOWN'])
    expect(await errorOf(await send('PATCH', '/api/v1/skills/new-spaces', { skill: 'eml:consolidate', enabled: false }))).toEqual([409, 'LOCKED'])
    expect(await errorOf(await send('PATCH', '/api/v1/skills/new-spaces', { skill: 'ccplugin:stripe@market:refunds', enabled: false }))).toEqual([409, 'LOCKED'])
  })

  it('checks again in the background', async () => {
    const res = await send('POST', '/api/v1/skills/check')
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ checking: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(checked).toBe(1)
  })
})
