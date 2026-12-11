import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import { mkdtempSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { initControlDatabase, provisionUser, CommandError, type EML, type ProvisionResult, type EngramInput } from '@engramprotocol/core'
import { validDecision, validNote, validTask } from '../../core/tests/fixtures'
import { request, waitForReady, flat } from './http-helpers'
import { resolveId, resolveCommandIds } from '../src/id-prefix'

// Short ids: every id the API takes may be the first 8+ characters of an
// engram's id; the server resolves it before the command is logged.

/** An EML whose store knows only `ids` (resolveId reads exists and idsWithPrefix). */
function brainWith(ids: string[]): EML {
  return {
    engrams: {
      exists: (id: string) => ids.includes(id),
      idsWithPrefix: (prefix: string, limit: number) => ids.filter(id => id.startsWith(prefix)).slice(0, limit),
    },
  } as unknown as EML
}

describe('resolveId', () => {
  const a = '4c569cc3-c6f3-5b28-9fbf-59b4b3e5d13b'
  const b = '4c569cc3-0000-5b28-9fbf-59b4b3e5d13b'
  const c = '12345678-aaaa-5b28-9fbf-59b4b3e5d13b'

  it('a unique prefix of 8+ characters becomes the full id; case does not matter', () => {
    expect(resolveId(brainWith([a, c]), '4c569cc3')).toBe(a)
    expect(resolveId(brainWith([a, c]), '4C569CC3-c6')).toBe(a)
  })

  it('a full id, a shorter prefix, a non-hex text or an unknown prefix stays as given', () => {
    const brain = brainWith([a, c])
    expect(resolveId(brain, a)).toBe(a)
    expect(resolveId(brain, '4c569cc')).toBe('4c569cc')
    expect(resolveId(brain, 'session-2026')).toBe('session-2026')
    expect(resolveId(brain, 'ffffffff')).toBe('ffffffff')
  })

  it('a prefix that fits two engrams is refused with both ids', () => {
    let err: unknown
    try { resolveId(brainWith([a, b]), '4c569cc3') } catch (e) { err = e }
    expect(err).toBeInstanceOf(CommandError)
    expect((err as CommandError).code).toBe('INVALID')
    expect((err as Error).message).toContain(a)
    expect((err as Error).message).toContain(b)
  })

  it('resolves the nested ids of a command and leaves the caller\'s input as it was', () => {
    const brain = brainWith([a, c])
    const input = { id: '4c569cc3', keep: ['12345678'], depends_on: ['12345678'], text: 'x' }
    const out = resolveCommandIds(brain, { name: 'task.track', input })
    expect(out.input).toEqual({ id: a, keep: [c], depends_on: [c], text: 'x' })
    expect(input.id).toBe('4c569cc3')
    // an end in another brain is not looked up here
    const rel = resolveCommandIds(brain, { name: 'relation.create', input: { source_id: '4c569cc3', target_id: '12345678', target_brain: 'other', relation: 'related_to' } as never })
    expect(rel.input).toMatchObject({ source_id: a, target_id: '12345678' })
  })
})

describe('short ids over REST', () => {
  let serverProc: ChildProcess
  let tmpDir: string
  let prov: ProvisionResult
  const port = 31880 + Math.floor(Math.random() * 100)
  const baseUrl = `http://127.0.0.1:${port}`
  const auth = () => ({ Authorization: `Bearer ${prov.tokenPlaintext}` })
  const post = (path: string, body: unknown) => request('POST', `${baseUrl}${path}`, auth(), JSON.stringify(body))
  const get = (path: string) => request('GET', `${baseUrl}${path}`, auth())
  const create = (input: EngramInput) => {
    const { type, body } = flat(input)
    return post(`/engram/${type}`, body)
  }
  const short = (id: string) => id.slice(0, 8)

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'eml-short-ids-'))
    mkdirSync(join(tmpDir, 'brains'), { recursive: true })
    const control = initControlDatabase(join(tmpDir, 'control.db'))
    prov = provisionUser({ email: 'short@example.com', agentId: 'default', userId: 'default', control, dataDir: tmpDir })
    control.close()
    serverProc = spawn('node', [join(__dirname, '..', 'dist', 'server.js')], {
      env: { ...process.env, EML_PORT: String(port), EML_HOST: '127.0.0.1', EML_DATA_DIR: tmpDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitForReady(port)
  }, 10000)

  afterAll(async () => {
    if (serverProc && serverProc.exitCode === null) await new Promise((resolve) => { serverProc.once('exit', resolve); serverProc.kill('SIGTERM') })
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('tracks, reads, lists and closes a task by its short id; the journal and the bound items name full ids', async () => {
    const task = (await create(validTask({ title: 'short-id-hub' }))).body
    const sub = (await create(validTask({ title: 'short-id-sub', parent_id: short(task.id) } as never))).body
    const d = (await create(validDecision({ title: 'short-id-decision', task_id: short(task.id), properties: { binding: 'task' } }))).body
    await create(validNote({ title: 'short-id-note', task_id: short(task.id), properties: { binding: 'task' } }))

    const tracked = await post(`/task/${short(task.id)}/track`, { text: 'progress by short id' })
    expect(tracked.status).toBe(200)
    expect(tracked.body.id).toBe(task.id)

    const read = await get(`/engram/${short(task.id)}`)
    expect(read.status).toBe(200)
    expect(read.body.id).toBe(task.id)

    const bound = await get(`/list?task_id=${short(task.id)}`)
    expect(bound.status).toBe(200)
    expect(bound.body.engrams.map((e: { id: string }) => e.id)).toContain(d.id)

    const subRelations = await get(`/relations?engram=${short(sub.id)}`)
    expect(subRelations.body.relations.some((r: { target_id: string, relation: string }) => r.relation === 'part_of' && r.target_id === task.id)).toBe(true)

    expect((await post(`/task/${short(sub.id)}/track`, { status: 'resolved', outcome: 'done', text: 'sub done' })).status).toBe(200)
    const closed = await post(`/task/${short(task.id)}/track`, { status: 'resolved', outcome: 'done', text: 'closed by short id', keep: [short(d.id)] })
    expect(closed.status).toBe(200)
    expect(closed.body.kept.map((k: { id: string }) => k.id)).toEqual([d.id])
  })

  it('updates and relates by short ids', async () => {
    const n1 = (await create(validNote({ title: 'short-id-n1' }))).body
    const n2 = (await create(validNote({ title: 'short-id-n2' }))).body
    const updated = await post('/update', { id: short(n1.id), patch: { content: 'changed by short id' } })
    expect(updated.status).toBe(200)
    expect(updated.body.content).toBe('changed by short id')
    const related = await post('/relate', { source_id: short(n1.id), target_id: short(n2.id), relation: 'related_to', detection_method: 'manual' })
    expect(related.status).toBeLessThan(300)
    const rels = await get(`/relations?engram=${n1.id}`)
    expect(rels.body.relations.some((r: { source_id: string, target_id: string }) => r.source_id === n1.id && r.target_id === n2.id)).toBe(true)
  })

  it('an unknown short id answers 404 and says what to give', async () => {
    const r = await post('/task/ffffffff/track', { text: 'nobody' })
    expect(r.status).toBe(404)
    expect(r.body.error).toContain('first 8 characters')
    const g = await get('/engram/ffffffff')
    expect(g.status).toBe(404)
    expect(g.body.error).toContain('first 8 characters')
  })
})
