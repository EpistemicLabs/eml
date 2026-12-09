import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fingerprint, inviteLink, inviteNotice, joinAccept, newDeviceKeys, newInvite, openJoin, ready, type Invite } from '@engramprotocol/protocol'
import { CURRENT_BRAIN_SCHEMA_VERSION, EML, initControlDatabase, initDatabase, issueToken, provisionUser } from '@engramprotocol/core'
import { Sync } from '../src/sync/sync'
import { joinTeamBrain } from '../src/sync/join'
import { validNote, validTask } from '../../core/tests/fixtures'
import { teamFilePath, writeTeamFile } from '../src/sync/team-file'
import { FakeRelay, GRANT } from './fake-relay'
import { request, waitForReady, flat } from './http-helpers'
import { BRAIN, OTHER, Team, cert } from './team'

// v0.21 end to end: the spawned server founds a team brain in an empty brain
// (POST /team/create) or joins one with an invite link (POST /team/join, the
// inviter played here with the protocol package), syncs it with its relay,
// and an HTTP write to it is a confirmed write through the relay. A brain
// whose team file cannot be used is shared and read-only, with a fixed reason.

const BROKEN = '1c9e6679-7425-40de-944b-e07fc1f90a01'  // its team file is cut off in the middle of a seed
const RETRY = '2c9e6679-7425-40de-944b-e07fc1f90a02'   // created with a stale grant first
const EMPTY = '4c9e6679-7425-40de-944b-e07fc1f90a04'   // provisioned for a creation that never happens; discarded
const LOCAL = '5c9e6679-7425-40de-944b-e07fc1f90a05'   // a private brain the host deletes
const JOINED = '3c9e6679-7425-40de-944b-e07fc1f90a03'  // juno's team brain at another relay, which lara's server joins
const NOW = '2026-11-03T08:00:00.000Z'

describe('a shared brain through the server', () => {
  let serverProc: ChildProcess
  let tmpDir: string
  let relay: FakeRelay
  let retryRelay: FakeRelay
  let joinRelay: FakeRelay
  let juno: Team
  let invite: Invite
  let stderr = ''
  let seed: string
  const tokens: Record<string, string> = {}
  const port = 31680 + Math.floor(Math.random() * 100)
  const baseUrl = `http://127.0.0.1:${port}`
  const post = (brain: string, path: string, body: unknown) => request('POST', `${baseUrl}${path}`, { Authorization: `Bearer ${tokens[brain]}` }, JSON.stringify(body))
  const get = (brain: string, path: string) => request('GET', `${baseUrl}${path}`, { Authorization: `Bearer ${tokens[brain]}` })
  const del = (brain: string, path: string) => request('DELETE', `${baseUrl}${path}`, { Authorization: `Bearer ${tokens[brain]}` })

  beforeAll(async () => {
    await ready()
    tmpDir = mkdtempSync(join(tmpdir(), 'eml-shared-sync-'))
    mkdirSync(join(tmpDir, 'brains'), { recursive: true })
    const control = initControlDatabase(join(tmpDir, 'control.db'))
    control.prepare(`INSERT INTO users (id, email) VALUES ('u1', 'juno@example.com')`).run()
    // empty brains as the host provisions them for a creation: the schema, no rows, no log
    for (const id of [BRAIN, BROKEN, RETRY, EMPTY, LOCAL, JOINED]) {
      const brainFile = `brains/${id}.db`
      initDatabase(join(tmpDir, brainFile), undefined, id, { log: false }).close()
      control.prepare('INSERT INTO brains (id, name, owner_id, brain_file, schema_version) VALUES (?, ?, ?, ?, ?)').run(id, 'team', 'u1', brainFile, CURRENT_BRAIN_SCHEMA_VERSION)
      tokens[id] = issueToken(control, { userId: 'u1', brainId: id, name: 'juno' }).plaintext
    }
    // a private brain, provisioned as usual
    const own = provisionUser({ email: 'juno@example.com', agentId: 'pilot', userId: 'juno', control, dataDir: tmpDir, tokenName: 'juno' })
    tokens[OTHER] = own.tokenPlaintext
    control.close()

    // BROKEN's team file: a good one, cut off inside the device's signing seed
    const device = newDeviceKeys()
    writeTeamFile(tmpDir, { v: 1, brain: BROKEN, relay: 'wss://relay.test', device })
    const text = readFileSync(teamFilePath(tmpDir, BROKEN), 'utf-8')
    seed = Buffer.from(device.sign.seed).toString('base64url')
    writeFileSync(teamFilePath(tmpDir, BROKEN), text.slice(0, text.indexOf(seed) + 20))

    relay = await FakeRelay.start(BRAIN)
    retryRelay = await FakeRelay.start(RETRY)
    // juno's brain JOINED at its relay, with an open invite for lara
    juno = new Team(JOINED)
    joinRelay = await FakeRelay.start(JOINED, juno.genesis())
    juno.deliver(joinRelay.log[0].record, 1, joinRelay.log[0].at)
    joinRelay.putKey(juno.owner.device.sign.publicKey, juno.wrapped(0))
    invite = newInvite(joinRelay.host, JOINED, NOW)
    joinRelay.openInvite(inviteNotice(invite, juno.owner.device.sign))
    serverProc = spawn('node', [join(__dirname, '..', 'dist', 'server.js')], {
      env: { ...process.env, EML_PORT: String(port), EML_HOST: '127.0.0.1', EML_DATA_DIR: tmpDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    serverProc.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    await waitForReady(port)
  }, 10000)

  afterAll(async () => {
    if (serverProc && serverProc.exitCode === null) await new Promise((resolve) => { serverProc.once('exit', resolve); serverProc.kill('SIGTERM') })
    await relay?.stop()
    await retryRelay?.stop()
    await joinRelay?.stop()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('refuses a creation with a relay that is no origin, a handle that is none, or without a grant', async () => {
    expect(await post(BRAIN, '/team/create', { relay: 'https://relay.test', grant: GRANT, handle: 'juno' })).toMatchObject({ status: 400, body: { code: 'INVALID_RELAY', error: 'The relay is a wss:// origin (scheme and host, no path).' } })
    expect(await post(BRAIN, '/team/create', { relay: 'ws://relay.test', grant: GRANT, handle: 'juno' })).toMatchObject({ status: 400, body: { code: 'INVALID_RELAY' } })
    expect(await post(BRAIN, '/team/create', { relay: relay.origin, grant: GRANT, handle: 'Juno!' })).toMatchObject({ status: 400, body: { code: 'INVALID_HANDLE', error: 'A handle is 1–63 characters of a–z, 0–9, _ and -.' } })
    expect(await post(BRAIN, '/team/create', { relay: relay.origin, handle: 'juno' })).toMatchObject({ status: 400, body: { error: 'grant required' } })
    expect(relay.creates).toEqual([])
  })

  it('refuses a creation into a brain that has a log already', async () => {
    const r = await post(OTHER, '/team/create', { relay: relay.origin, grant: GRANT, handle: 'juno' })
    expect(r).toMatchObject({ status: 409, body: { code: 'TEAM_BRAIN_NOT_EMPTY', error: 'This brain already has a log; a team brain is created or joined only into a new, empty brain.' } })
  })

  it('an empty brain takes no write before its creation', async () => {
    const note = flat(validNote({ title: 't-before-creation' }))
    const r = await post(BRAIN, `/engram/${note.type}`, note.body)
    expect(r).toMatchObject({ status: 503, body: { code: 'SHARED_BRAIN_READ_ONLY' } })
    expect(r.body.error).toBe('This shared brain is read-only right now: it is not created yet. Reads still work; try the write again once it is back.')
  })

  it('founds the team brain once for two requests that arrive together: 201 for both with the same member, again when asked again, and its team file holds no pending creation', async () => {
    const [r, twin] = await Promise.all([
      post(BRAIN, '/team/create', { relay: relay.origin, grant: GRANT, handle: 'juno' }),
      post(BRAIN, '/team/create', { relay: relay.origin, grant: GRANT, handle: 'juno' }),
    ])
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ brain: BRAIN, handle: 'juno' })
    expect(r.body.member).toMatch(/^([0-9a-f]{5} ){7}[0-9a-f]{5}$/)
    expect(twin).toMatchObject({ status: 201, body: r.body })
    expect(relay.log).toHaveLength(1)
    const again = await post(BRAIN, '/team/create', { relay: relay.origin, grant: GRANT, handle: 'juno' })
    expect(again).toMatchObject({ status: 201, body: r.body })
    expect(relay.creates).toEqual([GRANT])
    for (let i = 0; i < 50 && relay.keyPuts.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 20))
    const file = JSON.parse(readFileSync(teamFilePath(tmpDir, BRAIN), 'utf-8'))
    expect(file.create).toBeUndefined()
    expect(file.key).toBeUndefined()
    expect(file.identity).toBeDefined()
  })

  it('writes through the relay: 201 with the engram, in the relay\'s log and readable, as the member', async () => {
    const note = flat(validNote({ title: 't-through-the-relay' }))
    const r = await post(BRAIN, `/engram/${note.type}`, note.body)
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ title: 't-through-the-relay', ingested_by: 'juno' })
    expect(relay.log).toHaveLength(2)
    const list = await get(BRAIN, '/list?search=through')
    expect(list.body.engrams.map((e: { title: string }) => e.title)).toContain('t-through-the-relay')
  })

  it('rescopes through the relay: 200 with the count, in the relay\'s log, the engram in its new scope', async () => {
    const id = (await get(BRAIN, '/list?search=through')).body.engrams[0].id
    expect((await post(BRAIN, '/object/mission', { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', id: 'moved-here', name: 'Moved here' })).status).toBe(201)
    const r = await post(BRAIN, '/rescope', { ids: [id], scope: 'mission.moved-here' })
    expect(r).toMatchObject({ status: 200, body: { moved: 1, unchanged: 0 } })
    expect(relay.log).toHaveLength(4)
    expect((await get(BRAIN, `/engram/${id}`)).body.scope).toBe('mission.moved-here')
  })

  it('GET /team: a private brain is not shared; the team brain shows its state, no read-only text, its member and the member set', async () => {
    expect(await get(OTHER, '/team')).toEqual({ status: 200, body: { shared: false } })
    const r = await get(BRAIN, '/team')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ shared: true, brain: BRAIN, relay: relay.origin, mode: 'create', state: { kind: 'live' }, read_only: null, invites: [] })
    expect(r.body.members).toHaveLength(1)
    expect(r.body.member).toMatchObject({ handle: 'juno', role: 'owner', devices: 1, self: true })
    expect(r.body.member.fingerprint).toMatch(/^[0-9a-f]{5}( [0-9a-f]{5}){7}$/)
    expect(r.body.members[0]).toEqual(r.body.member)
  })

  it('DELETE /team discards an empty brain — its file and its control rows — and refuses a brain with a log', async () => {
    expect(await get(EMPTY, '/team')).toEqual({ status: 200, body: { shared: false } })
    expect(await del(OTHER, '/team')).toMatchObject({ status: 409, body: { code: 'TEAM_BRAIN_HAS_LOG', error: 'A shared brain with a log is not discarded here.' } })
    expect(await del(BRAIN, '/team')).toMatchObject({ status: 409, body: { code: 'TEAM_BRAIN_HAS_LOG' } })
    expect((await del(EMPTY, '/team')).status).toBe(204)
    expect(existsSync(join(tmpDir, 'brains', `${EMPTY}.db`))).toBe(false)
    expect((await get(EMPTY, '/list')).status).toBe(401)  // its token is gone with the brain
    const control = initControlDatabase(join(tmpDir, 'control.db'))
    try {
      expect(control.prepare('SELECT COUNT(*) AS n FROM brains WHERE id = ?').get(EMPTY)).toEqual({ n: 0 })
      expect(control.prepare('SELECT COUNT(*) AS n FROM tokens WHERE brain_id = ?').get(EMPTY)).toEqual({ n: 0 })
      expect(control.prepare('SELECT COUNT(*) AS n FROM brain_members WHERE brain_id = ?').get(EMPTY)).toEqual({ n: 0 })
    } finally {
      control.close()
    }
  })

  it('DELETE /brain discards a private brain with its file and refuses a shared one', async () => {
    expect(await del(BRAIN, '/brain')).toMatchObject({ status: 409, body: { code: 'NOT_LOCAL' } })
    expect((await del(LOCAL, '/brain')).status).toBe(204)
    expect(existsSync(join(tmpDir, 'brains', `${LOCAL}.db`))).toBe(false)
    expect((await get(LOCAL, '/list')).status).toBe(401)  // its token is gone with the brain
  })

  it('a creation the relay refuses leaves the brain new and empty: 403 GRANT_INVALID, then created with a good grant', async () => {
    const r = await post(RETRY, '/team/create', { relay: retryRelay.origin, grant: 'stale', handle: 'juno' })
    expect(r).toMatchObject({ status: 403, body: { code: 'GRANT_INVALID', error: 'The relay did not accept the creation grant: the grant is not good for this brain. Try again.' } })
    expect(existsSync(teamFilePath(tmpDir, RETRY))).toBe(false)
    const ok = await post(RETRY, '/team/create', { relay: retryRelay.origin, grant: GRANT, handle: 'juno' })
    expect(ok.status).toBe(201)
    expect(retryRelay.creates).toEqual(['stale', GRANT])
    expect(retryRelay.log).toHaveLength(1)
  })

  it('a brain whose team file cannot be used is read-only with a fixed reason, and nothing of the file is in the text or the log', async () => {
    const note = flat(validNote({ title: 't-broken' }))
    const r = await post(BROKEN, `/engram/${note.type}`, note.body)
    expect(r).toMatchObject({ status: 503, body: { code: 'SHARED_BRAIN_READ_ONLY' } })
    expect(r.body.error).toBe('This shared brain is read-only right now: it stopped: its team file cannot be used (it is not valid JSON). Reads still work; this needs the user — tell them.')
    const create = await post(BROKEN, '/team/create', { relay: relay.origin, grant: GRANT, handle: 'juno' })
    expect(create).toMatchObject({ status: 503, body: { code: 'SHARED_BRAIN_READ_ONLY', error: r.body.error } })
    expect(stderr).toContain(`[sync] ${BROKEN}: its team file cannot be used (it is not valid JSON)`)
    for (let i = 0; i + 8 <= seed.length; i++) {
      expect(r.body.error).not.toContain(seed.slice(i, i + 8))
      expect(stderr).not.toContain(seed.slice(i, i + 8))
    }
    expect((await get(BROKEN, '/list')).status).toBe(200)
    const team = await get(BROKEN, '/team')
    expect(team.status).toBe(200)
    expect(team.body).toEqual({ shared: true, brain: BROKEN, relay: null, mode: null, state: { kind: 'stopped', why: 'its team file cannot be used (it is not valid JSON)' }, read_only: r.body.error, member: null, members: [], invites: [] })
  })

  it('DELETE /team discards a shared brain that never came to life, its unusable team file with it', async () => {
    expect((await del(BROKEN, '/team')).status).toBe(204)
    expect(existsSync(teamFilePath(tmpDir, BROKEN))).toBe(false)
    expect(existsSync(join(tmpDir, 'brains', `${BROKEN}.db`))).toBe(false)
    expect((await get(BROKEN, '/team')).status).toBe(401)
  })

  it('refuses a join with a link that is no invite link for this brain, or a handle that is none', async () => {
    const link = inviteLink(invite)
    expect(await post(JOINED, '/team/join', { link: 'https://relay.test/i/1/x', handle: 'lara' })).toMatchObject({ status: 400, body: { code: 'INVALID_INVITE', error: 'This is not an invite link for this brain.' } })
    expect(await post(JOINED, '/team/join', { link: inviteLink(newInvite(joinRelay.host, BRAIN, NOW)), handle: 'lara' })).toMatchObject({ status: 400, body: { code: 'INVALID_INVITE' } })
    expect(await post(JOINED, '/team/join', { link, handle: 'Lara!' })).toMatchObject({ status: 400, body: { code: 'INVALID_HANDLE' } })
    // a host that is no relay origin: credentials, a path before the invite path
    expect(await post(JOINED, '/team/join', { link: link.replace('https://', 'https://user@'), handle: 'lara' })).toMatchObject({ status: 400, body: { code: 'INVALID_INVITE' } })
    expect(await post(JOINED, '/team/join', { link: link.replace('/i/1/', '/path/i/1/'), handle: 'lara' })).toMatchObject({ status: 400, body: { code: 'INVALID_INVITE' } })
    expect(joinRelay.joins).toEqual([])
    expect(existsSync(teamFilePath(tmpDir, JOINED))).toBe(false)
  })

  it('a join of an invite the relay does not have: 410 INVITE_CLOSED, and the brain stays new and empty', async () => {
    const r = await post(JOINED, '/team/join', { link: inviteLink(newInvite(joinRelay.host, JOINED, NOW)), handle: 'lara' })
    expect(r).toMatchObject({ status: 410, body: { code: 'INVITE_CLOSED', error: 'This invite is closed (unknown); ask the owner for a new link.' } })
    expect(joinRelay.joins).toHaveLength(1)
    expect(existsSync(teamFilePath(tmpDir, JOINED))).toBe(false)
  })

  it('joins the team brain: 202 while the owner has not accepted, read-only meanwhile, 201 once the member is added and holds the key, then writes as the member', async () => {
    const link = inviteLink(invite)
    const r = await post(JOINED, '/team/join', { link, handle: 'lara' })
    expect(r).toMatchObject({ status: 202, body: { code: 'TEAM_JOIN_PENDING', message: 'The join is with the relay; the brain is live once the owner has accepted it and this device holds the key.', brain: JOINED, handle: 'lara' } })
    expect(r.body.member).toMatch(/^([0-9a-f]{5} ){7}[0-9a-f]{5}$/)
    const note = flat(validNote({ title: 't-while-joining' }))
    const early = await post(JOINED, `/engram/${note.type}`, note.body)
    expect(early).toMatchObject({ status: 503, body: { code: 'SHARED_BRAIN_READ_ONLY' } })
    expect(early.body.error).toBe('This shared brain is read-only right now: it is still joining its team brain. Reads still work; try the write again once it is back.')
    expect((await get(JOINED, '/list')).status).toBe(200)
    // the inviter: opens the join, accepts it, adds the member, wraps the key for lara's device
    const join = openJoin(invite, joinRelay.joinOf(invite.invite_id), NOW)
    expect(join.handle).toBe('lara')
    joinRelay.acceptJoin(joinAccept(invite, join.join_hash, cert(juno.owner, JOINED), juno.anchor()))
    joinRelay.inject(juno.addJoiner(join))
    joinRelay.putKey(join.device_cert.device_sign, juno.wrappedFor(0, join.device_cert.device_sign))
    let again = await post(JOINED, '/team/join', { link, handle: 'lara' })
    for (let i = 0; i < 60 && again.status !== 201; i++) {
      await new Promise(resolve => setTimeout(resolve, 250))
      again = await post(JOINED, '/team/join', { link, handle: 'lara' })
    }
    expect(again).toMatchObject({ status: 201, body: { brain: JOINED, member: r.body.member, handle: 'lara' } })
    const file = JSON.parse(readFileSync(teamFilePath(tmpDir, JOINED), 'utf-8'))
    expect(file.join).toBeUndefined()
    expect(file.accept).toBeUndefined()
    expect(file.identity).toBeDefined()
    const written = await post(JOINED, `/engram/${note.type}`, note.body)
    expect(written).toMatchObject({ status: 201, body: { title: 't-while-joining', ingested_by: 'lara' } })
    expect(joinRelay.log).toHaveLength(3)
    expect(joinRelay.joins).toHaveLength(2)
  }, 30000)

  it('invites and confirms through the server: the link from the owner, the join from another brain, the pending join in GET /team, the accept, both live', async () => {
    expect(await post(OTHER, '/team/invites', {})).toMatchObject({ status: 409, body: { code: 'NOT_SHARED', error: 'This brain is not a shared brain.' } })
    const invited = await post(BRAIN, '/team/invites', {})
    expect(invited.status).toBe(201)
    expect(invited.body.link).toMatch(new RegExp(`^https://${relay.host}/i/1/${BRAIN}/${invited.body.invite_id}#[A-Za-z0-9_-]{43}$`))
    expect((await get(BRAIN, '/team')).body.invites).toEqual([{ invite_id: invited.body.invite_id, expires_at: invited.body.expires_at, role: 'member', pending: null }])
    expect(JSON.stringify((await get(BRAIN, '/team')).body)).not.toContain(invited.body.link.split('#')[1])
    // lara joins from another cockpit: an empty brain with the team brain's id, its Sync in join mode (here in-process), through the same relay
    const lasseDb = initDatabase(':memory:', undefined, BRAIN, { log: false })
    const lasseFile = joinTeamBrain({ brain: BRAIN, link: invited.body.link, handle: 'lara', now: NOW })
    const lara = new Sync(lasseDb, lasseFile, { deadlineMs: 3000, backoffMs: [20, 100] })
    lara.start()
    try {
      expect(await lara.whenLive()).toEqual({ kind: 'joining', waiting: 'accept' })
      const lasseFingerprint = fingerprint(lasseFile.identity!.publicKey)
      let team = await get(BRAIN, '/team')
      for (let i = 0; i < 40 && !team.body.invites[0]?.pending; i++) {
        await new Promise(resolve => setTimeout(resolve, 100))
        team = await get(BRAIN, '/team')
      }
      expect(team.body.invites[0].pending).toMatchObject({ handle: 'lara', fingerprint: lasseFingerprint })
      expect(await post(BRAIN, '/team/invites', { role: 'admin' })).toMatchObject({ status: 400, body: { code: 'INVALID_ROLE' } })
      expect(await post(BRAIN, '/team/invites/AAAAAAAAAAAAAAAAAAAAAA/accept', {})).toMatchObject({ status: 404, body: { code: 'NO_PENDING_JOIN', error: 'This invite has no join to confirm.' } })
      const confirmed = await post(BRAIN, `/team/invites/${invited.body.invite_id}/accept`, {})
      expect(confirmed).toMatchObject({ status: 200, body: { member: { handle: 'lara', role: 'member', devices: 1, self: false, fingerprint: lasseFingerprint } } })
      expect((await get(BRAIN, '/team')).body.invites).toEqual([])
      for (let i = 0; i < 100 && lara.state.kind !== 'live'; i++) await new Promise(resolve => setTimeout(resolve, 50))
      expect(lara.state).toEqual({ kind: 'live' })
      expect(lara.ownHandle()).toBe('lara')
      const lasseEml = EML.fromConnection(lasseDb, 'test')
      const written = await lara.write({ name: 'engram.create', input: validNote({ title: 't-by-lara' }) }, lasseEml.env({ handle: 'x', ingestion_method: 'mcp' }))
      expect(written).toMatchObject({ title: 't-by-lara', ingested_by: 'lara' })
      let owner = await get(BRAIN, '/team')
      for (let i = 0; i < 40 && owner.body.members.length < 2; i++) {
        await new Promise(resolve => setTimeout(resolve, 100))
        owner = await get(BRAIN, '/team')
      }
      expect(owner.body.members.map((m: { handle: string, role: string, self: boolean }) => [m.handle, m.role, m.self])).toEqual([['juno', 'owner', true], ['lara', 'member', false]])
      expect(lara.snapshot().member).toMatchObject({ handle: 'lara', role: 'member', self: true })
      expect((await get(BRAIN, '/list')).body.engrams ?? (await get(BRAIN, '/list')).body).toBeTruthy()
    } finally {
      lara.close()
    }
  }, 30000)

  it('who works in the shared brain: its members as users, the agents that wrote in it, both in the boot; assignee_ids names only them', async () => {
    const asPilot = { Authorization: `Bearer ${tokens[BRAIN]}`, 'x-eml-agent': 'pilot' }
    expect((await post(BRAIN, '/object/mission', { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', id: 'shared-work', name: 'Shared work' })).status).toBe(201)
    const task = (assignee_ids: string[]) => request('POST', `${baseUrl}/engram/task`, asPilot, JSON.stringify(flat(validTask({ title: `t-for-${assignee_ids.join('-')}`, scope: 'mission.shared-work', properties: { assignee_ids } })).body))
    expect(await task(['lara'])).toMatchObject({ status: 201, body: { properties: { assignee_ids: ['lara'] }, ingested_by: 'juno' } })
    // a member is a person: an agent's task may name any member as its owner, never only an agent
    expect((await task(['pilot'])).body.error).toBe('Invalid engram: assignee_ids names the agent "pilot" — assignee_ids is the task\'s owner, a person; the agent working on it is the task\'s agent (agent).')
    const typo = await task(['lase', 'juno'])
    expect(typo).toMatchObject({ status: 400 })
    expect(typo.body.error).toBe('Invalid engram: assignee_ids names "lase", who does not work in this brain. Known handles: juno, lara, pilot (eml_read_object object=user · agent).')
    // no owner given: the member this device writes as, never the agent
    const unowned = await task([])
    expect(unowned).toMatchObject({ status: 201, body: { properties: { assignee_ids: ['juno'] }, owner_set: { assignee_ids: ['juno'], from: 'writer' } } })

    expect((await get(BRAIN, '/object/user')).body).toEqual({ count: 2, objects: [{ id: 'juno', name: 'juno', self: true }, { id: 'lara', name: 'lara' }] })
    expect((await get(BRAIN, '/object/user/lara')).body).toEqual({ object: { id: 'lara', name: 'lara' } })
    expect((await get(BRAIN, '/object/agent')).body).toEqual({ count: 1, objects: [{ id: 'pilot', name: 'pilot', works_for: ['juno'] }] })
    expect(await post(BRAIN, '/object/user', { name: 'sam' })).toMatchObject({ status: 409, body: { code: 'SHARED_BRAIN_MEMBERS' } })
    expect((await request('PUT', `${baseUrl}/object/agent/pilot`, { Authorization: `Bearer ${tokens[BRAIN]}` }, JSON.stringify({ name: 'P' }))).status).toBe(409)

    const boot = await post(BRAIN, '/boot', { part: 'system', agent: 'pilot' })
    expect(boot.body.markdown).toContain([
      '## Shared space',
      'This space is shared: every member reads and writes the same brain, and what you write here they see.',
      'Members:',
      '- juno · agents: pilot (you)',
      '- lara',
      "A task's owner (assignee_ids) is a member; its agent (one of the owner's agents) works on it, autonomous or with them. eml_read_object object=user · agent lists them.",
    ].join('\n'))
    expect((await post(OTHER, '/boot', { part: 'system' })).body.markdown).not.toContain('## Shared space')
  })

  it('a task\'s agent is one of its owner\'s agents, and only the owner (or their agent) sets it autonomous', async () => {
    const asPilot = { Authorization: `Bearer ${tokens[BRAIN]}`, 'x-eml-agent': 'pilot' }
    expect((await post(BRAIN, '/object/mission', { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', id: 'agent-mode', name: 'Agent and mode' })).status).toBe(201)
    const create = (title: string, properties: Record<string, unknown>) => request('POST', `${baseUrl}/engram/task`, asPilot,
      JSON.stringify(flat(validTask({ title, scope: 'mission.agent-mode', properties })).body))
    // the writer owns it: its own agent is filled in, and it may be autonomous
    const own = await create('mine', { assignee_ids: ['juno'], mode: 'autonomous', goal: 'it is done' })
    expect(own).toMatchObject({ status: 201, body: { properties: { agent: 'pilot', mode: 'autonomous', checkpoint: 'after' } } })
    // another member's task: no agent works for lara yet, so none is filled in; it works with her
    const hers = await create('hers', { assignee_ids: ['lara'] })
    expect(hers).toMatchObject({ status: 201, body: { properties: { mode: 'with_you' } } })
    expect(hers.body.properties.agent).toBeUndefined()
    expect((await create('hers-autonomous', { assignee_ids: ['lara'], mode: 'autonomous', goal: 'it is done' })).body.error)
      .toBe('Invalid engram: only the task\'s owner (lara) or their agent sets it autonomous — their agent then works on it on its own. Leave it with_you; lara switches it when they want.')
    expect((await create('hers-by-pilot', { assignee_ids: ['lara'], agent: 'pilot' })).body.error)
      .toBe('Invalid engram: agent "pilot" does not work for the task\'s owner lara — a task\'s agent is one of its owner\'s agents (none yet). To have another member\'s agent do it, make that member the owner.')
    const start = await request('POST', `${baseUrl}/task/${hers.body.id}/track`, asPilot, JSON.stringify({ start: true }))
    expect(start.body.error).toContain('only the task\'s owner (lara)')
    // handing her own task to lara: the mode goes back to with_you
    const moved = await request('POST', `${baseUrl}/task/${own.body.id}/track`, asPilot, JSON.stringify({ assignee_ids: ['lara'] }))
    expect(moved).toMatchObject({ status: 200, body: { properties: { assignee_ids: ['lara'], mode: 'with_you' } } })
  })

  it('who works in a private brain: its user and agent objects; assignee_ids names only them, the writer or its agent', async () => {
    expect((await get(OTHER, '/object/user')).body.objects.map((u: { id: string }) => u.id)).toEqual(['juno'])
    expect((await get(OTHER, '/object/agent')).body.objects.map((a: { id: string, works_for: string[] }) => [a.id, a.works_for])).toEqual([['pilot', []]])
    const task = (assignee_ids: string[], agent?: string) => request('POST', `${baseUrl}/engram/task`,
      { Authorization: `Bearer ${tokens[OTHER]}`, ...(agent ? { 'x-eml-agent': agent } : {}) },
      JSON.stringify(flat(validTask({ title: `p-for-${assignee_ids.join('-')}`, scope: 'mission.private-work', properties: { assignee_ids } })).body))
    expect((await post(OTHER, '/object/mission', { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', id: 'private-work', name: 'Private work' })).status).toBe(201)
    expect((await task(['juno', 'pilot'])).status).toBe(201)
    // the writer's agent is no owner; the person it writes for is
    expect((await task(['scout'], 'scout')).status).toBe(400)
    expect((await task(['juno'], 'scout')).status).toBe(201)
    expect((await get(OTHER, '/object/agent')).body.objects.map((a: { id: string, works_for: string[] }) => [a.id, a.works_for])).toEqual([['pilot', []], ['scout', ['juno']]])
    const unknown = await task(['lara'])
    expect(unknown.status).toBe(400)
    expect(unknown.body.error).toBe('Invalid engram: assignee_ids names "lara", who does not work in this brain. Known handles: juno, pilot, scout (eml_read_object object=user · agent).')
    const id = (await task(['juno'])).body.id
    expect((await post(OTHER, `/task/${id}/track`, { assignee_ids: ['nobody'] })).status).toBe(400)
    expect((await post(OTHER, `/task/${id}/track`, { assignee_ids: ['pilot', 'pilot'] })).body.properties.assignee_ids).toEqual(['pilot'])
    expect((await post(OTHER, `/task/${id}/track`, { assignee_ids: [] })).body.properties.assignee_ids).toBeUndefined()
  })

  it('cancels an invite: gone from GET /team, a second cancel is 404', async () => {
    const invited = await post(BRAIN, '/team/invites', {})
    expect(invited.status).toBe(201)
    expect((await get(BRAIN, '/team')).body.invites.map((i: { invite_id: string }) => i.invite_id)).toEqual([invited.body.invite_id])
    expect(await post(BRAIN, `/team/invites/${invited.body.invite_id}/cancel`, {})).toMatchObject({ status: 200, body: { invite_id: invited.body.invite_id, cancelled: true } })
    expect((await get(BRAIN, '/team')).body.invites).toEqual([])
    expect(await post(BRAIN, `/team/invites/${invited.body.invite_id}/cancel`, {})).toMatchObject({ status: 404, body: { code: 'NO_SUCH_INVITE' } })
    const file = JSON.parse(readFileSync(teamFilePath(tmpDir, BRAIN), 'utf-8'))
    expect(file.invites).toBeUndefined()
  })

  it('is read-only while the relay is away', async () => {
    await relay.stop()
    await new Promise(resolve => setTimeout(resolve, 200))  // the server sees the connection drop
    const note = flat(validNote({ title: 't-while-away' }))
    const r = await post(BRAIN, `/engram/${note.type}`, note.body)
    expect(r.status).toBe(503)
    expect(r.body.code).toBe('SHARED_BRAIN_READ_ONLY')
  })
})
