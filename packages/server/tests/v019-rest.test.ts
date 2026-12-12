import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import { mkdtempSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { initControlDatabase, provisionUser, type ProvisionResult, type EngramInput } from '@engramprotocol/core'
import {
  validDecision, validTask, validNote, validRule, validEvent, validReference, validProfile, validStatus,
} from '../../core/tests/fixtures'
import { request, waitForReady, flat } from './http-helpers'

// v0.19 REST surface: typed create routes, task tracking, learnings, the flat
// /update, confirm-review with text, objects, removed routes, provenance
// headers and the new list filters. Spawns the built server, one provisioned user.

describe('v0.19 REST', () => {
  let serverProc: ChildProcess
  let tmpDir: string
  let prov: ProvisionResult
  const port = 31480 + Math.floor(Math.random() * 100)
  const baseUrl = `http://127.0.0.1:${port}`
  const auth = (extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${prov.tokenPlaintext}`, ...extra })
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    request('POST', `${baseUrl}${path}`, auth(headers), JSON.stringify(body))
  const put = (path: string, body: unknown) => request('PUT', `${baseUrl}${path}`, auth(), JSON.stringify(body))
  const get = (path: string) => request('GET', `${baseUrl}${path}`, auth())
  const create = (input: EngramInput, headers: Record<string, string> = {}) => {
    const { type, body } = flat(input)
    return post(`/engram/${type}`, body, headers)
  }
  const MCP = { 'X-EML-Session': 'sess-1', 'X-EML-Model': 'claude-test-1', 'X-EML-Harness': 'claude-code', 'X-EML-Ingestion': 'mcp' }

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'eml-v019-rest-'))
    mkdirSync(join(tmpDir, 'brains'), { recursive: true })
    const control = initControlDatabase(join(tmpDir, 'control.db'))
    // agentId/userId 'default' so validProfile (scope user.default) has its scope
    prov = provisionUser({ email: 'rest@example.com', agentId: 'default', userId: 'default', control, dataDir: tmpDir })
    control.close()
    serverProc = spawn('node', [join(__dirname, '..', 'dist', 'server.js')], {
      env: { ...process.env, EML_PORT: String(port), EML_HOST: '127.0.0.1', EML_DATA_DIR: tmpDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitForReady(port)
  }, 10000)

  afterAll(async () => {
    // Wait for the server to exit before removing its brain: Windows keeps an open file locked (EBUSY).
    if (serverProc && serverProc.exitCode === null) await new Promise((resolve) => { serverProc.once('exit', resolve); serverProc.kill('SIGTERM') })
    rmSync(tmpDir, { recursive: true, force: true })
  })

  describe('the journal\'s writer (schema 29)', () => {
    it('is stamped from the channel: MCP an agent, the page proxy a person, any other caller the cockpit', async () => {
      const t = await create(validTask({ scope: 'global' }))
      expect(t.status).toBe(201)
      const id = t.body.id
      expect((await post(`/task/${id}/track`, { text: 'from MCP', kind: 'progress', how: 'observed' }, MCP)).status).toBe(200)
      expect((await post(`/task/${id}/track`, { text: 'from MCP without how', kind: 'progress' }, MCP)).status).toBe(400)
      expect((await post(`/task/${id}/track`, { text: 'from the page' }, { 'X-EML-Ingestion': 'person' })).status).toBe(200)
      expect((await post(`/task/${id}/track`, { text: 'from the host', kind: 'parked', data: { until: '2026-12-12' } })).status).toBe(200)
      const notes = ((await get(`/engram/${id}`)).body.entries as Array<{ kind: string, writer: string, note_kind: string | null, how: string | null }>).filter(e => e.kind === 'note')
      expect(notes.map(n => [n.writer, n.note_kind, n.how])).toEqual([['agent', 'progress', 'observed'], ['person', 'note', null], ['cockpit', 'parked', null]])
    })

    it('a mission\'s journal takes a note through POST /object/mission/:id/journal and comes with the mission', async () => {
      expect((await post('/object/mission', { id: 'jm', name: 'JM', goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows' })).status).toBe(201)
      const line = await post('/object/mission/jm/journal', { text: 'Result: done for today', kind: 'handoff', how: 'observed' }, MCP)
      expect(line.status).toBe(201)
      expect(line.body).toMatchObject({ object_kind: 'mission', object_id: 'jm', writer: 'agent', note_kind: 'handoff' })
      expect(typeof line.body.op_seq).toBe('number')
      expect((await post('/object/mission/jm/journal', { text: 'no how', kind: 'progress' }, MCP)).status).toBe(400)
      const mission = (await get('/object/mission/jm')).body.object
      expect(mission.journal.map((e: { field: string | null, note_kind: string | null }) => e.field ?? e.note_kind)).toEqual(['created', 'handoff'])
    })
  })

  describe('GET /head', () => {
    it('answers the newest seq, and holds ?after=&wait= until a write moves it', async () => {
      const now = await get('/head')
      expect(now.status).toBe(200)
      expect(typeof now.body.seq).toBe('number')
      const started = Date.now()
      const waiting = get(`/head?after=${now.body.seq}&wait=2500`)
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect((await create(validTask({ title: 'head-watch' }))).status).toBe(201)
      const moved = await waiting
      expect(moved.status).toBe(200)
      expect(moved.body.seq).toBeGreaterThan(now.body.seq)
      expect(Date.now() - started).toBeLessThan(1500)
    })

    it('lets a caller leave a waiting request; the server keeps answering', async () => {
      const { body } = await get('/head')
      const left = new AbortController()
      const waiting = fetch(`${baseUrl}/head?after=${body.seq}&wait=5000`, { headers: auth(), signal: left.signal }).catch((err: Error) => err.name)
      await new Promise((resolve) => setTimeout(resolve, 200))
      left.abort()
      expect(await waiting).toBe('AbortError')
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect((await get('/head')).status).toBe(200)
      expect((await get('/health')).status).toBe(200)
    })

    it('answers the same seq when nothing was written in time, and refuses a bad query', async () => {
      const { body } = await get('/head')
      const quiet = await get(`/head?after=${body.seq}&wait=300`)
      expect(quiet.body.seq).toBe(body.seq)
      expect((await get('/head?after=x')).status).toBe(400)
    })
  })

  describe('POST /engram/:type', () => {
    it('creates every type except learning with its fields flat in the body', async () => {
      const inputs: EngramInput[] = [
        validDecision(), validTask(), validNote(), validRule({ scope: 'agent.default' }), validEvent(), validReference(),
        validProfile(), validStatus(),
      ]
      for (const input of inputs) {
        const r = await create(input)
        expect(r.status, input.type).toBe(201)
        expect(r.body.type).toBe(input.type)
        for (const [k, v] of Object.entries(input.properties ?? {})) expect(r.body.properties[k], `${input.type}.${k}`).toEqual(v)
      }
      // v0.29: a log is no type any more — a session's recap is a handoff in a journal
      expect((await post('/engram/log', { scope: 'global', title: 'x', content: 'x' })).status).toBe(404)
      const learning = await post('/engram/learning', { scope: 'global', title: 'x', content: 'x', source: 'self', happened: 'x' })
      expect(learning.status).toBe(400)
      expect(learning.body.error).toMatch(/eml_learning/)
    })

    it('an unknown field is a 400 naming the allowed ones', async () => {
      const { body } = flat(validDecision())
      const r = await post('/engram/decision', { ...body, significance: 'high' })
      expect(r.status).toBe(400)
      expect(r.body.error).toMatch(/unknown field significance for a decision\. Allowed: content, scope, title/)
      const plain = await post('/engram/decision', { ...body, flavour: 'x' })
      expect(plain.status).toBe(400)
      expect(plain.body.error).not.toMatch(/upgrade/)
    })

    it('an unknown type is a 404', async () => {
      expect((await post('/engram/feedback', { scope: 'global', content: 'x' })).status).toBe(404)
    })
  })

  describe('provenance', () => {
    it('the MCP headers are stamped on the engram; without them a write is direct', async () => {
      const mcp = await create(validNote({ content: 'via mcp' }), MCP)
      expect(mcp.status).toBe(201)
      expect(mcp.body).toMatchObject({ session_id: 'sess-1', model: 'claude-test-1', harness: 'claude-code', ingestion_method: 'mcp' })
      const direct = await create(validNote({ content: 'via the cockpit' }))
      expect(direct.body).toMatchObject({ session_id: null, model: null, harness: null, ingestion_method: 'direct' })
    })


    it('GET /list?session_id= and ?origin= filter', async () => {
      const l = await get('/list?session_id=sess-1')
      expect(l.status).toBe(200)
      expect(l.body.engrams.map((e: { content: string }) => e.content)).toEqual(['via mcp'])
      const pane = await create(validNote({ content: 'pane note', title: undefined, origin: 'cockpit-notes', app: { user_content_hash: 'h' } }))
      expect(pane.status).toBe(201)
      expect(pane.body.origin).toBe('cockpit-notes')
      const o = await get('/list?origin=cockpit-notes')
      expect(o.body.engrams.map((e: { id: string }) => e.id)).toEqual([pane.body.id])
    })
  })

  describe('POST /task/:id/track', () => {
    it('closing with bound items: keep missing → 400 listing them; keep=[id] → standing, the rest closed; reopen', async () => {
      const task = await create(validTask({ title: 'rest-hub' }))
      const d = await create(validDecision({ title: 'rest-keep', task_id: task.body.id, properties: { binding: 'task' } }))
      const n = await create(validNote({ title: 'rest-plan', task_id: task.body.id, properties: { binding: 'task' } }))

      const noKeep = await post(`/task/${task.body.id}/track`, { status: 'resolved', outcome: 'shipped', text: 'done' })
      expect(noKeep.status).toBe(400)
      expect(noKeep.body.error).toContain(d.body.id)
      expect(noKeep.body.error).toContain(n.body.id)

      const closed = await post(`/task/${task.body.id}/track`, { status: 'resolved', outcome: 'shipped', text: 'done', keep: [d.body.id] })
      expect(closed.status).toBe(200)
      expect(closed.body.status).toBe('resolved')
      expect(closed.body.kept.map((k: { id: string }) => k.id)).toEqual([d.body.id])
      expect(closed.body.closed_with_task.map((k: { id: string, status: string }) => [k.id, k.status])).toEqual([[n.body.id, 'invalidated']])
      expect((await get(`/engram/${d.body.id}`)).body.properties.binding).toBe('standing')

      const reopened = await post(`/task/${task.body.id}/track`, { status: 'active', text: 'one more thing' })
      expect(reopened.status).toBe(200)
      expect(reopened.body.properties.outcome).toBeUndefined()
      expect(reopened.body.reopen_candidates.map((k: { id: string }) => k.id)).toEqual([n.body.id])
    })

    it('a task an agent writes has a project and a person as owner; a person\'s own writes are free', async () => {
      const asAgent = { 'X-EML-Agent': 'default' }
      expect((await post('/object/mission', { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', id: 'agent-work', name: 'Agent work' })).status).toBe(201)
      // no owner given: the person the agent works for, said in the reply and the journal
      const noOwner = await create(validTask({ title: 'agent-no-owner', scope: 'mission.agent-work' }), asAgent)
      expect(noOwner.status).toBe(201)
      expect(noOwner.body.properties.assignee_ids).toEqual(['bootstrap'])
      expect(noOwner.body.owner_set).toEqual({ assignee_ids: ['bootstrap'], from: 'writer' })
      const stored = (await get(`/engram/${noOwner.body.id}`)).body
      const journal = stored.entries.map((e: { text: string }) => e.text)
      // the note moved the rev: the answer carries the current one, so a base_rev from it does not conflict
      expect(noOwner.body.rev).toBe(stored.rev)
      expect(journal).toContain('Owner set to bootstrap (the person the agent works for): the task was created without assignee_ids.')
      // an empty list counts as none
      expect((await create(validTask({ title: 'agent-empty-owner', scope: 'mission.agent-work', properties: { assignee_ids: [] } }), asAgent)).body.owner_set).toEqual({ assignee_ids: ['bootstrap'], from: 'writer' })
      // a malformed owner is refused as sent, never replaced
      expect((await create(validTask({ title: 'agent-bad-owner', scope: 'mission.agent-work', properties: { assignee_ids: 'bootstrap' } }), asAgent)).status).toBe(400)
      // a sub-task takes its parent's owners
      expect((await post('/object/user', { id: 'mara', name: 'Mara' })).status).toBe(201)
      const parent = await create(validTask({ title: 'agent-parent', scope: 'mission.agent-work', properties: { assignee_ids: ['mara'] } }), asAgent)
      const sub = await create(validTask({ title: 'agent-sub', scope: 'mission.agent-work', parent_id: parent.body.id }), asAgent)
      expect(sub.status).toBe(201)
      expect(sub.body.properties.assignee_ids).toEqual(['mara'])
      expect(sub.body.owner_set).toEqual({ assignee_ids: ['mara'], from: 'parent' })
      // a named owner stays and nothing is said; a person's own task gets no owner made up
      const named = await create(validTask({ title: 'agent-named', scope: 'mission.agent-work', properties: { assignee_ids: ['mara'] } }), asAgent)
      expect(named.body.owner_set).toBeUndefined()
      const own = await create(validTask({ title: 'person-no-owner', scope: 'mission.agent-work' }))
      expect(own.body.owner_set).toBeUndefined()
      expect(own.body.properties.assignee_ids).toBeUndefined()
      // a task of the space: scope global (decision space-level-tasks-allowed); any other scope is refused
      const inGlobal = await create(validTask({ title: 'agent-global', properties: { assignee_ids: ['bootstrap'] } }), asAgent)
      expect(inGlobal.body.error ?? null).toBe(null)
      const inEntity = await create(validTask({ title: 'agent-entity', scope: 'user.mara', properties: { assignee_ids: ['bootstrap'] } }), asAgent)
      expect(inEntity.status).toBe(400)
      expect(inEntity.body.error).toBe('Invalid engram: a task an agent creates belongs to a mission — scope mission.<id> — or, when it serves no mission, to the space — scope global; not user.mara. Take the mission the work is for (the parent task\'s mission for a sub-task).')
      const ok = await create(validTask({ title: 'agent-owned', scope: 'mission.agent-work', properties: { assignee_ids: ['bootstrap'] } }), asAgent)
      expect(ok.status).toBe(201)
      // a track keeps both: no clearing the owner, no move to a person; a move to the space and other changes pass
      expect((await post(`/task/${ok.body.id}/track`, { assignee_ids: [] }, asAgent)).status).toBe(400)
      expect((await post(`/task/${ok.body.id}/track`, { assignee_ids: ['default'] }, asAgent)).body.error).toContain('assignee_ids names the agent "default"')
      expect((await post(`/task/${ok.body.id}/track`, { scope: 'user.mara', text: 'moved' }, asAgent)).status).toBe(400)
      expect((await post(`/task/${ok.body.id}/track`, { scope: 'global', text: 'moved' }, asAgent)).status).toBe(200)
      expect((await post(`/task/${ok.body.id}/track`, { priority: 'high' }, asAgent)).status).toBe(200)
      // the person writes without an agent: neither is required
      expect((await create(validTask({ title: 'person-global' }))).status).toBe(201)
    })

    it('task system: agent names an agent of the brain; anyone else is refused with the known agents; delegate is gone', async () => {
      const task = await create(validTask({ title: 'rest-agent' }))
      const ok = await post(`/task/${task.body.id}/track`, { agent: 'default', text: 'its agent' })
      expect(ok.status).toBe(200)
      expect(ok.body.properties).toMatchObject({ agent: 'default', mode: 'with_you' })
      const typo = await post(`/task/${task.body.id}/track`, { agent: 'atlass', text: 'typo' })
      expect(typo.status).toBe(400)
      expect(typo.body.error).toBe('Invalid engram: agent names "atlass", who is not an agent of this brain. Agents: default (eml_read_object object=agent).')
      expect((await create(validTask({ title: 'rest-agent-create', properties: { agent: 'atlass' } }))).status).toBe(400)
      expect((await post(`/task/${task.body.id}/track`, { delegate: 'default' })).status).toBe(400)
      // (every task this agent wrote got it as its agent)
      const listed = (await get('/list?type=task&agent=default')).body.engrams as Array<{ id: string, properties: { agent?: string } }>
      expect(listed.map(e => e.id)).toContain(task.body.id)
      expect(listed.every(e => e.properties.agent === 'default')).toBe(true)
      expect((await get('/list?type=task&agent=nobody')).body.engrams).toEqual([])
    })
  })

  describe('POST /learning', () => {
    it('create → 201 with ripeness; the same topic → 200 written:false with the match; evidence by id', async () => {
      const first = await post('/learning', {
        scope: 'agent.default', title: 'ask-before-push', content: 'Ask before pushing.',
        source: 'user', happened: 'pushed without asking', quote: 'frag erst',
      }, MCP)
      expect(first.status).toBe(201)
      expect(first.body.written).toBe(true)
      expect(first.body.learning.state).toBe('collecting')

      const again = await post('/learning', {
        scope: 'agent.default', title: 'ask-before-pushing', content: 'Ask before pushing code.', source: 'self', happened: 'again',
      })
      expect(again.status).toBe(200)
      expect(again.body.written).toBe(false)
      expect(again.body.matches[0].id).toBe(first.body.engram.id)

      const evidence = await post('/learning', { id: first.body.engram.id, source: 'observed', happened: 'user frowned' },
        { ...MCP, 'X-EML-Session': 'sess-2' })
      expect(evidence.status).toBe(201)
      expect(evidence.body.learning.state).toBe('ripe')

      const userWithoutQuote = await post('/learning', { id: first.body.engram.id, source: 'user', happened: 'x' })
      expect(userWithoutQuote.status).toBe(400)
      expect(userWithoutQuote.body.error).toMatch(/needs quote/)

      // v0.20: evidence for an unknown id is a 404
      const ghost = await post('/learning', { id: 'ghost', source: 'self', happened: 'x' })
      expect(ghost.status).toBe(404)
      expect(ghost.body.error).toBe('learning not found')
    })
  })

  describe('POST /update (flat patch)', () => {
    it('v0.20: rev on the engram; base_rev is a precondition — 409 with current_rev, nothing written', async () => {
      const n = await create(validNote({ title: 'rev-note', content: 'v1' }))
      expect(n.body.rev).toBe(1)
      const ok = await post('/update', { id: n.body.id, patch: { content: 'v2' }, base_rev: 1 })
      expect(ok.status).toBe(200)
      expect(ok.body.rev).toBe(2)
      const stale = await post('/update', { id: n.body.id, patch: { content: 'v3' }, base_rev: 1 })
      expect(stale.status).toBe(409)
      expect(stale.body).toMatchObject({ current_rev: 2 })
      expect((await get(`/engram/${n.body.id}`)).body).toMatchObject({ content: 'v2', rev: 2 })
      const task = await create(validTask({ title: 'rev-task' }))
      expect((await post(`/task/${task.body.id}/track`, { text: 'x', base_rev: 5 })).status).toBe(409)
    })

    it('typed fields flat, null clears, the diff comes back; a field of another type is a 400', async () => {
      const ref = await create(validReference({ properties: { source: 'https://a.example', source_name: 'A' } }))
      const r = await post('/update', { id: ref.body.id, patch: { source: 'https://b.example', source_name: null, checked_at: '2026-10-19' } })
      expect(r.status).toBe(200)
      expect(r.body.properties).toMatchObject({ source: 'https://b.example', checked_at: '2026-10-19' })
      expect(r.body.properties.source_name).toBeUndefined()
      expect(r.body.diff.source).toEqual(['https://a.example', 'https://b.example'])
      const wrong = await post('/update', { id: ref.body.id, patch: { rationale: 'x' } })
      expect(wrong.status).toBe(400)
      expect(wrong.body.error).toMatch(/unknown field rationale for a reference/)
      // an older client's nested properties object is rejected, on update and on create
      const legacy = await post('/update', { id: ref.body.id, patch: { properties: { source: 'x' } } })
      expect(legacy.status).toBe(400)
      expect(legacy.body.error).toMatch(/unknown field properties for a reference/)
      const legacyCreate = await post('/engram/reference', { ...flat(validReference()).body, properties: { source: 'x' } })
      expect(legacyCreate.status).toBe(400)
      expect(legacyCreate.body.error).toMatch(/unknown field properties/)
    })

    it('supersedes after the fact, across types; a type change and superseded status are 400s', async () => {
      const ref = await create(validReference({ content: 'a synthesis, really' }))
      const note = await create(validNote({ content: 'a synthesis, as a note' }))
      const r = await post('/update', { id: note.body.id, patch: { supersedes: [ref.body.id] } })
      expect(r.status).toBe(200)
      expect(r.body.superseded).toEqual([ref.body.id])
      expect((await get(`/engram/${ref.body.id}`)).body.status).toBe('superseded')

      const typeChange = await post('/update', { id: note.body.id, patch: { type: 'reference' } })
      expect(typeChange.status).toBe(400)
      expect(typeChange.body.error).toMatch(/type of an engram does not change/)
      const sup = await post('/update', { id: note.body.id, patch: { status: 'superseded' } })
      expect(sup.status).toBe(400)
    })

    it('unknown id → 404', async () => {
      expect((await post('/update', { id: 'nope', patch: { content: 'x' } })).status).toBe(404)
    })
  })

  describe('POST /retag', () => {
    it('swaps tags, keeps the dates and answers refusals with a clear status', async () => {
      await post('/object/tag', { name: 'retag-old' })
      await post('/object/tag', { name: 'retag-new' })
      const a = (await create(validDecision({ tags: ['retag-old'] }))).body
      const r = await post('/retag', { ids: [a.id], add: ['retag-new'], remove: ['retag-old'] })
      expect(r.status).toBe(200)
      expect(r.body).toEqual({ changed: 1, unchanged: 0 })
      const after = (await get(`/engram/${a.id}`)).body
      expect(after.tags).toEqual(['retag-new'])
      expect(after.updated_at).toBe(a.updated_at)
      expect((await post('/retag', { ids: ['ghost'], add: ['retag-new'] })).status).toBe(404)
      expect((await post('/retag', { ids: [a.id], add: ['nope'] })).status).toBe(400)
      expect((await post('/retag', { ids: [a.id] })).status).toBe(400)
    })
  })

  describe('POST /rescope', () => {
    it('moves engrams, keeps their dates and answers refusals with a clear status', async () => {
      await post('/object/mission', { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', name: 'Rescope Target' })
      const a = (await create(validDecision())).body
      const b = (await create(validNote())).body
      const moved = await post('/rescope', { ids: [a.id, b.id], scope: 'mission.rescope-target' })
      expect(moved.status).toBe(200)
      expect(moved.body).toEqual({ moved: 2, unchanged: 0 })
      const after = (await get(`/engram/${a.id}`)).body
      expect(after.scope).toBe('mission.rescope-target')
      expect(after.updated_at).toBe(a.updated_at)
      expect((await post('/rescope', { ids: [a.id], scope: 'mission.rescope-target' })).body).toEqual({ moved: 0, unchanged: 1 })
      expect((await post('/rescope', { ids: ['ghost'], scope: 'mission.rescope-target' })).status).toBe(404)
      expect((await post('/rescope', { ids: [a.id], scope: 'mission.ghost' })).status).toBe(400)
      expect((await post('/rescope', { ids: [], scope: 'mission.rescope-target' })).status).toBe(400)
    })
  })

  describe('POST /engram/:id/confirm-review', () => {
    it('a decision needs text and gets a review entry; unknown id → 404', async () => {
      const d = await create(validDecision())
      const noText = await post(`/engram/${d.body.id}/confirm-review`, {})
      expect(noText.status).toBe(400)
      expect(noText.body.error).toMatch(/needs text/)
      const ok = await post(`/engram/${d.body.id}/confirm-review`, { text: 'still holds' }, MCP)
      expect(ok.status).toBe(200)
      const got = await get(`/engram/${d.body.id}`)
      expect(got.body.entries).toEqual([expect.objectContaining({ kind: 'review', text: 'still holds', session_id: 'sess-1', model: 'claude-test-1' })])
      expect((await post('/engram/nope/confirm-review', { text: 'x' })).status).toBe(404)
    })
  })

  describe('/object/:object', () => {
    it('v0.23: latest=true lists the newest run of each task; for other objects it is refused', async () => {
      const task = await create(validTask({ title: 'rest-latest-run' }))
      const run = (id: string, started_at: string) => post('/object/run', { id, task_id: task.body.id, member: 'bootstrap', origin: 'user', driver: 'human', started_at, state: 'ended' })
      expect((await run('rest-run-old', '2026-11-24T08:00:00.000Z')).status).toBe(201)
      expect((await run('rest-run-new', '2026-11-24T09:00:00.000Z')).status).toBe(201)
      const latest = await get('/object/run?latest=true')
      expect(latest.status).toBe(200)
      expect(latest.body.objects.filter((r: { task_id: string }) => r.task_id === task.body.id).map((r: { id: string }) => r.id)).toEqual(['rest-run-new'])
      // a number: the newest n runs of each task, newest first; anything else is refused
      const two = await get('/object/run?latest=2')
      expect(two.body.objects.filter((r: { task_id: string }) => r.task_id === task.body.id).map((r: { id: string }) => r.id)).toEqual(['rest-run-new', 'rest-run-old'])
      for (const bad of ['0', 'abc', '51']) {
        const r = await get(`/object/run?latest=${bad}`)
        expect(r.status, bad).toBe(400)
        expect(r.body.error).toContain('whole number from 1 to 50')
      }
      const refused = await get('/object/mission?latest=true')
      expect(refused.status).toBe(400)
      expect(refused.body.error).toContain('for runs only')
    })

    it('project: create, read one and the list, update with diff, archive sets ended_at; 404s; unknown field', async () => {
      const c = await post('/object/mission', { kpi: { due: '2027-06-30' }, mode: 'grows', name: 'Rest Project', goal: 'test', metadata: { repo: 'x/y' } })
      expect(c.status).toBe(201)
      expect(c.body.object).toMatchObject({ id: 'rest-project', name: 'Rest Project', metadata: { repo: 'x/y' } })

      const one = await get('/object/mission?id=rest-project')
      expect(one.status).toBe(200)
      expect(one.body.object).toMatchObject({ id: 'rest-project', engram_count: 0 })
      expect((await get('/object/mission?id=ghost')).status).toBe(404)
      expect((await get('/object/mission/rest-project')).body.object).toMatchObject({ id: 'rest-project' })
      expect((await get('/object/mission/ghost')).status).toBe(404)
      const list = await get('/object/mission')
      expect(list.body.objects.map((p: { id: string }) => p.id)).toContain('rest-project')

      const u = await put('/object/mission/rest-project', { status_tracks: 'released version', status: 'archived' })
      expect(u.status).toBe(200)
      expect(u.body.diff.status_tracks).toEqual([null, 'released version'])
      expect(u.body.object.ended_at).toBeTruthy()
      expect((await get('/object/mission')).body.objects.map((p: { id: string }) => p.id)).not.toContain('rest-project')
      expect((await get('/object/mission?status=archived')).body.objects.map((p: { id: string }) => p.id)).toContain('rest-project')

      expect((await put('/object/mission/ghost', { goal: 'x' })).status).toBe(404)
      const bad = await post('/object/mission', { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', name: 'Tagged', tags: ['a'] })
      expect(bad.status).toBe(400)
      expect(bad.body.error).toMatch(/^Invalid object: unknown field tags for a mission/)
      const meta = await post('/object/mission', { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', name: 'Nested', metadata: { a: { b: 1 } } })
      expect(meta.status).toBe(400)
      expect(meta.body.error).toMatch(/flat map of text values/)
      expect((await post('/object/planet', { name: 'x' })).status).toBe(400)
    })

    it('entity: kind required, status and status_tracks; set_status in its scope asks for status_tracks until set', async () => {
      expect((await post('/object/entity', { name: 'Acme' })).status).toBe(400)
      const e = await post('/object/entity', { name: 'Acme', kind: 'org' })
      expect(e.status).toBe(201)
      expect(e.body.object).toMatchObject({ id: 'acme', status: 'active', status_tracks: null })
      const s1 = await create(validStatus({ scope: 'entity.acme', properties: { state: 'prospect' } }))
      expect(s1.body).toMatchObject({ previous_state: null, status_tracks: null, status_tracks_missing: true })
      await put('/object/entity/acme', { status_tracks: 'deal stage' })
      const s2 = await create(validStatus({ scope: 'entity.acme', properties: { state: 'signed' } }))
      expect(s2.body).toMatchObject({ previous_state: 'prospect', status_tracks: 'deal stage' })
      expect(s2.body.status_tracks_missing).toBeUndefined()
    })

    it('tag: an archived tag stays on its engrams but is not assigned anew', async () => {
      expect((await post('/object/tag', { name: 'Deploy' })).status).toBe(201)
      const tagged = await create(validNote({ tags: ['deploy'] }))
      expect(tagged.status).toBe(201)
      const a = await put('/object/tag/deploy', { status: 'archived' })
      expect(a.status).toBe(200)
      expect(a.body.object).toMatchObject({ status: 'archived', engram_count: 1 })
      const fresh = await create(validNote({ tags: ['deploy'] }))
      expect(fresh.status).toBe(400)
      expect(fresh.body.error).toMatch(/is archived/)
      const keep = await post('/update', { id: tagged.body.id, patch: { tags: ['deploy'] } })
      expect(keep.status).toBe(200)
    })
  })

  describe('removed routes', () => {
    it('every old write route is gone', async () => {
      const routes: Array<[string, string]> = [
        ['POST', '/store'], ['POST', '/context'], ['POST', '/task/x/entry'],
        ['POST', '/project'], ['PUT', '/mission/x'], ['POST', '/tag'], ['POST', '/subject'], ['PUT', '/subject/x'],
        ['POST', '/entity'], ['PUT', '/entity/x'],
      ]
      for (const [method, path] of routes) {
        const r = await request(method, `${baseUrl}${path}`, auth(), JSON.stringify({}))
        expect(r.status, `${method} ${path}`).toBe(404)
      }
    })

    it('v0.20: the user and agent writes are gone; objects are written at /object, their reads stay', async () => {
      for (const [method, path] of [['POST', '/user'], ['PUT', '/user/default'], ['POST', '/agent'], ['PUT', '/agent/default']]) {
        const r = await request(method, `${baseUrl}${path}`, auth(), JSON.stringify({ id: 'x', name: 'X' }))
        expect(r.status, `${method} ${path}`).toBe(404)
      }
      const created = await post('/object/agent', { id: 'scout', name: 'Scout', domains: ['btc'] })
      expect(created.status).toBe(201)
      expect(created.body).toMatchObject({ created: true, object: { id: 'scout', domains: ['btc'] } })
      expect((await put('/object/user/default', { email: 'd@example.com' })).body.object.email).toBe('d@example.com')
      expect((await get('/agent/scout')).body.agent.id).toBe('scout')
      expect((await get('/users')).status).toBe(200)
    })

    it('the read routes the cockpit uses stay', async () => {
      for (const path of ['/missions', '/tags', '/subjects', '/entities', '/users', '/agents']) expect((await get(path)).status, path).toBe(200)
    })
  })

  describe('GET /list filters', () => {
    it('binding and task_id', async () => {
      const task = await create(validTask({ title: 'filter-hub' }))
      const bound = await create(validDecision({ title: 'bound-one', task_id: task.body.id, properties: { binding: 'task' } }))
      const standing = await create(validNote({ title: 'standing-one', task_id: task.body.id, properties: { binding: 'standing' } }))
      const ids = async (q: string) => (await get(`/list?${q}`)).body.engrams.map((e: { id: string }) => e.id).sort()
      expect(await ids(`task_id=${task.body.id}`)).toEqual([bound.body.id, standing.body.id].sort())
      expect(await ids(`task_id=${task.body.id}&binding=task`)).toEqual([bound.body.id])
      expect(await ids(`task_id=${task.body.id}&binding=standing`)).toEqual([standing.body.id])
      expect((await get('/list?significance=high')).status).toBe(400)
      expect((await get('/list?flavour=x')).status).toBe(400)
    })

    it('an unknown type or binding is a 400 naming the allowed values, not an empty list', async () => {
      const type = await get('/list?type=planet')
      expect(type.status).toBe(400)
      expect(type.body.error).toMatch(/^type is one of .*decision.*task/)
      const binding = await get('/list?binding=loose')
      expect(binding.status).toBe(400)
      expect(binding.body.error).toBe('binding is one of task, standing')
      expect((await get('/list?type=task&binding=task')).status).toBe(200)
    })

    it('v0.22: with_parent names each task\'s parent, and only when asked', async () => {
      const parent = (await create(validTask({ title: 'plan-parent' }))).body as { id: string }
      const child = (await post('/engram/task', { ...flat(validTask({ title: 'plan-child' })).body, parent_id: parent.id })).body as { id: string }
      const rows = ((await get('/list?type=task&with_parent=true&limit=500')).body as { engrams: Array<{ id: string; parent_id?: string | null }> }).engrams
      expect(rows.find((r) => r.id === child.id)?.parent_id).toBe(parent.id)
      expect(rows.find((r) => r.id === parent.id)?.parent_id).toBeNull()
      const plain = ((await get('/list?type=task&limit=500')).body as { engrams: Array<{ id: string; parent_id?: unknown }> }).engrams
      expect(plain.find((r) => r.id === child.id)).not.toHaveProperty('parent_id')
    })

    it('with_origin names the task a task was spun off from (derived_from), and only when asked', async () => {
      const origin = (await create(validTask({ title: 'origin-task' }))).body as { id: string }
      const spun = (await create(validTask({ title: 'spun-off-task' }))).body as { id: string }
      const note = (await create(validNote({ title: 'origin-note' }))).body as { id: string }
      const fromNote = (await create(validTask({ title: 'derived-from-a-note' }))).body as { id: string }
      expect((await post('/relate', { source_id: spun.id, target_id: origin.id, relation: 'derived_from', detection_method: 'manual' })).status).toBeLessThan(300)
      expect((await post('/relate', { source_id: fromNote.id, target_id: note.id, relation: 'derived_from', detection_method: 'manual' })).status).toBeLessThan(300)
      const rows = ((await get('/list?type=task&with_origin=true&limit=500')).body as { engrams: Array<{ id: string; origin_task_id?: string | null }> }).engrams
      expect(rows.find((r) => r.id === spun.id)?.origin_task_id).toBe(origin.id)
      expect(rows.find((r) => r.id === origin.id)?.origin_task_id).toBeNull()
      expect(rows.find((r) => r.id === fromNote.id)?.origin_task_id).toBeNull()
      const both = ((await get('/list?type=task&with_parent=true&with_origin=true&limit=500')).body as { engrams: Array<{ id: string; parent_id?: unknown; origin_task_id?: unknown }> }).engrams
      expect(both.find((r) => r.id === spun.id)).toMatchObject({ parent_id: null, origin_task_id: origin.id })
      const plain = ((await get('/list?type=task&limit=500')).body as { engrams: Array<{ id: string; origin_task_id?: unknown }> }).engrams
      expect(plain.find((r) => r.id === spun.id)).not.toHaveProperty('origin_task_id')
    })

    it('v0.22: with_latest_note carries each task\'s newest journal note, and only when asked', async () => {
      const task = (await create(validTask({ title: 'status-line-task' }))).body as { id: string }
      const quiet = (await create(validTask({ title: 'quiet-task' }))).body as { id: string }
      expect((await post(`/task/${task.id}/track`, { text: 'first note' })).status).toBeLessThan(300)
      expect((await post(`/task/${task.id}/track`, { text: '### Handoff\nResult: the newest one.' })).status).toBeLessThan(300)
      const rows = ((await get('/list?type=task&with_latest_note=true&limit=500')).body as { engrams: Array<{ id: string; latest_note?: { text: string; at: string } | null }> }).engrams
      expect(rows.find((r) => r.id === task.id)?.latest_note).toMatchObject({ text: '### Handoff\nResult: the newest one.' })
      expect(rows.find((r) => r.id === quiet.id)?.latest_note).toBeNull()
      const plain = ((await get('/list?type=task&limit=500')).body as { engrams: Array<{ id: string; latest_note?: unknown }> }).engrams
      expect(plain.find((r) => r.id === task.id)).not.toHaveProperty('latest_note')
    })

    it('with_latest_result carries the newest handoff with a result, also when a note came after it', async () => {
      const task = (await create(validTask({ title: 'result-task' }))).body as { id: string }
      const quiet = (await create(validTask({ title: 'no-result-task' }))).body as { id: string }
      const handoff = '### Handoff\nResult: The links work.'
      for (const text of ['first', '### Handoff\nResult: Older.', handoff, '### Handoff\nChecked: nothing', 'a note on the way']) expect((await post(`/task/${task.id}/track`, { text })).status).toBeLessThan(300)
      const rows = ((await get('/list?type=task&with_latest_result=true&limit=500')).body as { engrams: Array<{ id: string; latest_result?: { text: string; at: string } | null }> }).engrams
      expect(rows.find((r) => r.id === task.id)?.latest_result).toMatchObject({ text: handoff, at: expect.any(String) })
      expect(rows.find((r) => r.id === quiet.id)?.latest_result).toBeNull()
      const failed = '### Handoff\nFailed: No access.'
      expect((await post(`/task/${task.id}/track`, { text: failed })).status).toBeLessThan(300)
      await post(`/task/${task.id}/track`, { text: `# Handoff${' '.repeat(50_000)}x` })
      await post(`/task/${quiet.id}/track`, { status: 'resolved', outcome: 'Done.', text: 'done', keep: [] })
      await post(`/task/${quiet.id}/track`, { priority: 'high' })
      const started = Date.now()
      const later = ((await get('/list?type=task&with_latest_result=true&limit=500')).body as { engrams: Array<{ id: string; updated_at: string; closed_at: string | null; latest_result?: { text: string } | null }> }).engrams
      expect(Date.now() - started).toBeLessThan(1000)
      expect(later.find((r) => r.id === task.id)).toMatchObject({ latest_result: { text: failed }, closed_at: null })
      const closed = later.find((r) => r.id === quiet.id)!
      expect(closed.closed_at).not.toBeNull()
      expect(closed.closed_at! <= closed.updated_at).toBe(true)
      const plain = ((await get('/list?type=task&limit=500')).body as { engrams: Array<{ id: string }> }).engrams
      expect(plain.find((r) => r.id === task.id)).not.toHaveProperty('latest_result')
    })

    type Result = { id: string; closed_at: string | null; latest_result: { text: string } | null }
    const results = async (): Promise<Result[]> => ((await get('/list?type=task&with_latest_result=true&limit=500')).body as { engrams: Result[] }).engrams
    const newTask = async (title: string) => ((await create(validTask({ title }))).body as { id: string }).id

    it.each([
      ['bold', '## **Handoff**\nResult: x', false], ['a bold label', '### Handoff\n**Result:** x', true], ['in a list', '### Handoff\n- Result: x', true], ['a colon', '  #  handoff:  \n\n  result : x', true],
      ['failed alone', '### Handoff\nFailed: x', true], ['an empty result', '### Handoff\nResult:', false], ['before the heading', 'Result: x\n### Handoff', false], ['no heading', 'Result: x', false], ['in a sentence', '### Handoff\nThe Result: x', false],
    ])('a note is a result or not: %s', async (what, text, is) => {
      const id = await newTask(`result-form ${what}`)
      await post(`/task/${id}/track`, { text })
      expect((await results()).find((r) => r.id === id)!.latest_result?.text ?? null).toBe(is ? text : null)
    })

    it('closed_at is when a task closed, dropped or was replaced, newest close last, whatever was edited since', async () => {
      const close = { status: 'resolved', outcome: 'Done.', text: 'done', keep: [] }
      const closedAt = async (id: string) => (await results()).find((r) => r.id === id)!.closed_at
      const pause = () => new Promise((resolve) => setTimeout(resolve, 10))
      const id = await newTask('closes-twice')
      await post(`/task/${id}/track`, close)
      const first = (await closedAt(id))!
      await pause()
      await post(`/task/${id}/track`, { priority: 'high' })
      expect(await closedAt(id)).toBe(first)
      await post(`/task/${id}/track`, { status: 'active', text: 'again' })
      expect(await closedAt(id)).toBeNull()
      await pause()
      await post(`/task/${id}/track`, close)
      expect((await closedAt(id))! > first).toBe(true)
      const dropped = await newTask('dropped')
      await post(`/task/${dropped}/track`, { ...close, status: 'invalidated' })
      expect(await closedAt(dropped)).toEqual(expect.any(String))
      const replaced = await newTask('replaced')
      expect((await create(validTask({ title: 'replacing', supersedes: [replaced] }))).status).toBeLessThan(300)
      expect(await closedAt(replaced)).toEqual(expect.any(String))
      const plain = ((await get('/list?type=task&with_parent=true&limit=500')).body as { engrams: Array<{ id: string }> }).engrams
      expect(plain.find((r) => r.id === id)).not.toHaveProperty('closed_at')
    })

    it('v0.20: review_due on every row, filtered both ways; label is gone', async () => {
      const stale = await create(validDecision({ title: 'rest-stale', properties: { review_due_at: '2020-01-01T00:00:00.000Z' } }))
      const fresh = await create(validDecision({ title: 'rest-fresh' }))
      const due = (await get('/list?review_due=true&limit=200')).body.engrams
      expect(due.map((e: { id: string }) => e.id)).toContain(stale.body.id)
      expect(due.every((e: { review_due: boolean }) => e.review_due === true)).toBe(true)
      const notDue = (await get('/list?review_due=false&limit=200')).body.engrams.map((e: { id: string }) => e.id)
      expect(notDue).toContain(fresh.body.id)
      expect(notDue).not.toContain(stale.body.id)
      expect((await get(`/engram/${stale.body.id}`)).body.review_due).toBe(true)
      expect((await get('/list?review_due=yes')).body.error).toBe('review_due is true or false')
      const label = await get('/list?label=review')
      expect(label.status).toBe(400)
      expect(label.body.unknown).toEqual(['label'])
      expect(label.body.allowed).toContain('review_due')
    })
  })

  describe('request body', () => {
    it('an unparseable JSON body is a 400, not a 500', async () => {
      const r = await request('POST', `${baseUrl}/engram/note`, auth(), '{"scope": "global",')
      expect(r.status).toBe(400)
      expect(r.body.error).toBe('Invalid JSON')
    })
  })

  // v0.21 (decision cockpit-identity-agent-brain): the cockpit host names the
  // agent that writes for the handle, and composes a session's boot in parts.
  describe('x-eml-agent and POST /boot part', () => {
    it('x-eml-agent is stamped as the agent next to the handle; a malformed one is a 400', async () => {
      const r = await create(validNote({ title: 'via-agent' }), { ...MCP, 'X-EML-Agent': 'motti' })
      expect(r.status).toBe(201)
      expect(r.body).toMatchObject({ ingested_by: 'bootstrap', agent: 'motti' })
      const own = await create(validNote({ title: 'own' }), MCP)
      expect(own.body).toMatchObject({ ingested_by: 'bootstrap', agent: null })
      const bad = await create(validNote({ title: 'bad' }), { ...MCP, 'X-EML-Agent': 'Motti Bot' })
      expect(bad.status).toBe(400)
      expect(bad.body.error).toBe('x-eml-agent is 1–63 characters of a-z, 0-9, _ and -')
    })

    it('part=identity carries the header without system rules, part=system only the system rules; an unknown part is a 400', async () => {
      const all = await post('/boot', { agent: 'default' })
      const identity = await post('/boot', { agent: 'default', part: 'identity' })
      const system = await post('/boot', { agent: 'default', part: 'system' })
      expect([all.status, identity.status, system.status]).toEqual([200, 200, 200])
      expect(identity.body.markdown.startsWith('# EML Boot — default')).toBe(true)
      expect(identity.body.markdown).not.toContain('## EML System Rules')
      expect(system.body.markdown.startsWith('## EML System Rules (managed by engramprotocol v')).toBe(true)
      expect(system.body.markdown).not.toContain('# EML Boot')
      expect(all.body.markdown.endsWith(system.body.markdown)).toBe(true)
      const bad = await post('/boot', { agent: 'default', part: 'rules' })
      expect(bad.status).toBe(400)
      expect(bad.body.error).toBe('part must be one of all, identity, system')
    })

    it('a relation with an end in another brain goes through POST /relate and comes back with eml_get', async () => {
      const note = (await create(validNote({ title: 'local-end' }))).body
      const remote = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
      const brain = '0f8fad5b-d9cb-469f-a165-70867728950e'
      const r = await post('/relate', { source_id: note.id, target_id: remote, relation: 'refines', detection_method: 'manual', target_brain: brain })
      expect(r.status).toBe(201)
      expect(r.body).toEqual({ ok: true, created: true })
      const g = await get(`/engram/${note.id}?with_relations=true`)
      expect(g.body.relations).toHaveLength(1)
      expect(g.body.relations[0]).toMatchObject({ target_id: remote, source_brain: null, target_brain: brain })
      const both = await post('/relate', { source_id: note.id, target_id: remote, relation: 'supports', detection_method: 'manual', source_brain: brain, target_brain: brain })
      expect(both.status).toBe(400)
      // The remote engram's own host asks this brain for the links that point at it.
      const links = await get(`/relations?engram=${remote}`)
      expect(links.status).toBe(200)
      expect(links.body.count).toBe(1)
      expect(links.body.relations[0]).toMatchObject({ source_id: note.id, target_id: remote, relation: 'refines', target_brain: brain })
      expect((await get('/relations')).status).toBe(400)
      expect((await get('/relations?engram=x&y=1')).status).toBe(400)
    })
  })
})
