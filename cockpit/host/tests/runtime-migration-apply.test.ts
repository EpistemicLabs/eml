import { describe, it, expect } from 'vitest'
import {
  createRuntimeMigration,
  MigrationError,
  type JournalLine,
  type MemoryPorts,
  type MigrationEffects,
  type MigrationRun,
  type MigrationRuns,
  type MigrationSummary,
  type RunFile,
} from '../src/application/runtime-migration.js'
import { DEFAULT_CHOICES, DEFAULT_CODEX, type AgentRecordV1 } from '../src/domain/agent-runtime.js'
import type { HomeAgent, HomeLogin, HomeSession, HomeSpace, MigrationHome, MigrationPlan, MemoryNote } from '../src/domain/runtime-migration.js'
import type { SpaceUse } from '../src/domain/space-use.js'

// The runtime migration as use cases (application/runtime-migration.ts) on an in-memory home: the order it applies
// in, a restart after any journal line, the undo, the answers for a held space, the memory notes.

const H = '/h'
const dirsOf = (base: string) => ({ claude: `${base}/claude-config`, codex: `${base}/codex-config`, qwen: `${base}/qwen-config` })
const homeLogin: HomeLogin = { id: 'home', label: 'My login', configDirs: dirsOf(H), signedIn: ['claude'] }
const workLogin: HomeLogin = { id: 'work', label: 'Work', configDirs: dirsOf(`${H}/logins/work`), signedIn: ['claude'] }
const v1 = (id: string): AgentRecordV1 => ({ version: 1, ...DEFAULT_CHOICES, codex: DEFAULT_CODEX, agentId: id, login: null, mcpServers: ['gmail'], skills: ['x'], chrome: true, tempDir: `${H}/agents/${id}/tmp`, harnesses: { claude: { configDir: `${H}/agents/${id}/claude-config` } } })

class Crash extends Error {}

/** A home in memory: folders and the files in them, records, the config's marks and logins, the ledger. */
/** Per read of the home: whether it was asked to carry the settings of before over. */
const carries: boolean[] = []

function world(shape: { agents: HomeAgent[]; spaces: HomeSpace[]; sessions: Array<HomeSession & { file?: string }>; logins?: HomeLogin[] }) {
  const paths = new Set<string>()
  const logins = shape.logins ?? [homeLogin]
  for (const login of logins) for (const dir of Object.values(login.configDirs)) paths.add(dir)
  for (const login of logins) paths.add(`${login.configDirs.claude}/.credentials.json`)
  for (const a of shape.agents) if (a.record) paths.add(a.record.harnesses.claude!.configDir)
  const records = new Map<string, string | null>(shape.agents.map((a) => [a.id, a.record ? JSON.stringify(a.record) : null]))
  const runtime = new Map(shape.agents.map((a) => [a.id, a.runtime]))
  const bound = new Map(shape.spaces.map((s) => [s.id, s.agent]))
  const book = new Set(logins.map((l) => l.id))
  const ledger = new Map(shape.sessions.map((s) => [s.sessionId, { ...s }]))
  for (const s of shape.sessions) if (s.file) paths.add(s.file)
  const calls: string[] = []
  const provisioned: string[] = []
  let crossDevice = false
  let failProvision = false
  let failForget = false
  let failRenameOf: string | null = null

  const under = (dir: string) => [...paths].filter((p) => p === dir || p.startsWith(`${dir}/`))
  const moveTree = (from: string, to: string) => {
    for (const p of under(from)) { paths.delete(p); paths.add(to + p.slice(from.length)) }
  }
  const spaceUses = new Map<string, SpaceUse | undefined>()
  const effects: MigrationEffects = {
    setSpaceUse: async (space, use) => { spaceUses.set(space, use) },
    putSubscription: () => {},
    preflight: (ops) => (crossDevice ? ops.filter((o) => o.op === 'rename').map((o) => `${(o as { from: string }).from} is on another disk than ${H}/agents.`) : []),
    exists: (p) => paths.has(p),
    mkdir: (dir) => { calls.push(`mkdir ${dir}`); paths.add(dir) },
    rename: (from, to) => {
      if (failRenameOf === from) throw new Error('EBUSY')
      calls.push(`rename ${from} -> ${to}`)
      moveTree(from, to)
    },
    copyConfig: (provider, from, to) => { calls.push(`copy ${provider} ${from} -> ${to}`) },
    removeEmpty: () => {},
    moveAside: (dir) => { calls.push(`aside ${dir}`); moveTree(dir, `/backup${dir}`) },
    transcripts: {
      find: (session, configDir) => under(configDir).filter((p) => p.endsWith(`/${session.providerSessionId ?? session.sessionId}.jsonl`)),
      move: (file, fromDir, toDir) => {
        const target = toDir + file.slice(fromDir.length)
        if (paths.has(target)) return false
        calls.push(`move ${file} -> ${target}`)
        paths.delete(file)
        paths.add(target)
        return true
      },
    },
    writeRecord: (record) => { calls.push(`record ${record.agentId}`); records.set(record.agentId, JSON.stringify(record)) },
    restoreRecord: (id, raw) => { records.set(id, raw) },
    addLogin: async (id) => { calls.push(`login ${id}`); book.add(id); paths.add(`${H}/logins/${id}`) },
    removeLogin: async (id) => { book.delete(id); moveTree(`${H}/logins/${id}`, `/backup/logins/${id}`) },
    setRuntime: async (id, on) => { calls.push(`runtime ${id} ${on}`); runtime.set(id, on) },
    provision: async (agent) => {
      if (provisionGate) await provisionGate
      if (failProvision) throw new Error('control.db locked')
      if (!runtime.has(agent.id)) { provisioned.push(agent.id); runtime.set(agent.id, true) }
    },
    forget: async (id) => {
      if (failForget) throw new Error('config unwritable')
      runtime.delete(id)
    },
    bind: async (space, agent) => { calls.push(`bind ${space} ${agent}`); bound.set(space, agent) },
    ledger: {
      sessions: () => [...ledger.values()],
      setLogin: (id, loginId) => { const s = ledger.get(id); if (s) s.loginId = loginId },
    },
  }

  // The run folders: plan, journal and the snapshot, in memory; `crashAfter` dies right after that many lines.
  const stored: MigrationRun[] = []
  let crashAfter = Infinity
  let lines = 0
  let crashWhen: ((run: MigrationRun, line: JournalLine) => boolean) | null = null
  let summary: MigrationSummary | null = null
  const runs: MigrationRuns = {
    list: () => stored.map((run) => ({ ...run, file: JSON.parse(JSON.stringify(run.file)) as RunFile, journal: [...run.journal] })),
    latest: () => {
      const run = stored.at(-1)
      return run ? { ...run, file: JSON.parse(JSON.stringify(run.file)) as RunFile, journal: [...run.journal] } : null
    },
    create: (file) => {
      const snapshot = { records: new Map(records), runtime: new Map(runtime), bound: new Map(bound), ledger: new Map([...ledger].map(([k, v]) => [k, v.loginId])) }
      const run: MigrationRun = { dir: `/runs/${file.stamp}-${String(stored.length).padStart(3, '0')}`, file, journal: [] }
      snapshots.set(run.dir, snapshot)
      stored.push(run)
      return { ...run, journal: [] }
    },
    write: (run) => { stored[stored.findIndex((r) => r.dir === run.dir)].file = JSON.parse(JSON.stringify(run.file)) as RunFile },
    append: (run, line: JournalLine) => {
      run.journal.push(line)
      stored.find((r) => r.dir === run.dir)!.journal.push(line)
      lines += 1
      if (lines >= crashAfter) { crashAfter = Infinity; throw new Crash('the host died') }
      if (crashWhen?.(run, line)) { crashWhen = null; throw new Crash('the host died') }
    },
    writeSummary: (next) => { summary = next },
    readSummary: () => summary,
    snapshot: (run) => {
      const snap = snapshots.get(run.dir)!
      return {
        record: (id) => snap.records.get(id) ?? null,
        sessionLogin: (id) => (snap.ledger.has(id) ? snap.ledger.get(id) ?? null : undefined),
        runtime: (id) => snap.runtime.get(id) === true,
        spaceAgent: (id) => snap.bound.get(id) ?? null,
      }
    },
  }
  const snapshots = new Map<string, { records: Map<string, string | null>; runtime: Map<string, boolean>; bound: Map<string, string | null>; ledger: Map<string, string | null> }>()

  const notes = new Map<string, MemoryNote>()
  const failNotes = new Set<string>()
  const written: string[] = []
  let noteGate: Promise<void> | null = null
  let provisionGate: Promise<void> | null = null
  const gate = (): [Promise<void>, () => void] => { let open = () => {}; const p = new Promise<void>((resolve) => { open = resolve }); return [p, open] }
  const memoryFiles = new Set<string>()
  const memory: MemoryPorts = {
    projects: (dir) => {
      const files = [...memoryFiles].filter((f) => f.startsWith(`${dir}/projects/`))
      const names = [...new Set(files.map((f) => f.slice(`${dir}/projects/`.length).split('/')[0]))]
      return names.map((name) => ({ name, files: files.filter((f) => f.startsWith(`${dir}/projects/${name}/`)), transcripts: [] }))
    },
    folders: async () => [{ space: 'm', folder: '/work/eml', scope: 'project.p1' }],
    write: async (note) => {
      written.push(note.title)
      if (noteGate) await noteGate
      if (failNotes.has(note.title)) throw new Error('brain timed out')
      if ([...notes.values()].some((n) => n.space === note.space && n.title === note.title)) return false
      notes.set(`${note.space}:${note.title}`, note)
      return true
    },
  }

  const home = async (options?: { carry: boolean }): Promise<MigrationHome> => {
    carries.push(options?.carry === true)
    return homeNow()
  }
  const homeNow = (): MigrationHome => ({
    os: 'linux',
    agentsDir: `${H}/agents`,
    logins: logins.filter((l) => book.has(l.id)),
    defaultLogin: 'home',
    agents: shape.agents.filter((a) => runtime.has(a.id)).map((a) => {
      const raw = records.get(a.id)
      return { ...a, runtime: runtime.get(a.id) === true, record: raw ? JSON.parse(raw) : null }
    }),
    spaces: shape.spaces.map((s) => ({ ...s, agent: bound.get(s.id) ?? null })),
    sessions: [...ledger.values()],
    chrome: true,
    existing: [...paths].filter((p) => !p.includes('.jsonl') && !p.endsWith('.json')),
    taken: [],
    held: [],
    decisions: {},
  })
  let sessionsRunning = false
  let subscriptionsPlan: MigrationPlan | null = null
  let runningAsked = false
  let settled = 0
  const runningIn = new Set<string>()
  const service = () => createRuntimeMigration({
    runs, effects, home, memory, appVersion: '0.27.0', now: () => new Date('2026-12-06T10:00:00.000Z'), running: (spaceId) => { runningAsked = true; return sessionsRunning || (spaceId !== undefined && runningIn.has(spaceId)) }, log: () => {},
    settleChoices: async () => { settled += 1 },
    ...(subscriptionsPlan ? { spaceSubscriptions: async () => subscriptionsPlan! } : {}),
  })
  const state = () => ({
    paths: [...paths].filter((p) => !p.startsWith('/backup')).sort(),
    records: Object.fromEntries(records),
    runtime: Object.fromEntries(runtime),
    bound: Object.fromEntries(bound),
    book: [...book].sort(),
    ledger: Object.fromEntries([...ledger].map(([k, v]) => [k, v.loginId])),
  })
  return {
    service, state, calls, paths, ledger, memoryFiles, notes, failNotes, provisioned, runs, stored,
    crossDevice: () => { crossDevice = true },
    failRename: (from: string) => { failRenameOf = from },
    crashAfter: (n: number) => { crashAfter = n; lines = 0 },
    running: (on: boolean) => { sessionsRunning = on },
    planSubscriptions: (plan: MigrationPlan) => { subscriptionsPlan = plan },
    runningAsked: () => runningAsked,
    settled: () => settled,
    spaceUses,
    runningIn: (spaceId: string) => { runningIn.add(spaceId) },
    failProvision: () => { failProvision = true },
    failForget: (on = true) => { failForget = on },
    written,
    holdNotes: () => { const [p, open] = gate(); noteGate = p; return () => { noteGate = null; open() } },
    holdProvision: () => { const [p, open] = gate(); provisionGate = p; return () => { provisionGate = null; open() } },
    crashWhen: (when: (run: MigrationRun, line: JournalLine) => boolean) => { crashWhen = when },
    summary: () => summary,
    setSummary: (next: MigrationSummary) => { summary = next },
    bind: (spaceId: string, agentId: string | null) => { bound.set(spaceId, agentId) },
  }
}

const agent = (id: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ id, name: id[0].toUpperCase() + id.slice(1), runtime: false, record: null, ...extra })
const space = (id: string, agentId: string | null, extra: Partial<HomeSpace> = {}): HomeSpace => ({ id, name: id.toUpperCase(), main: false, agent: agentId, login: null, ...extra })
const chat = (sessionId: string, spaceId: string | null, file?: string, extra: Partial<HomeSession> = {}): HomeSession & { file?: string } =>
  ({ sessionId, spaceId, provider: 'claude', providerSessionId: sessionId, loginId: null, ...(file ? { file } : {}), ...extra })

/** A, B and C at once: ada and juno share the home login, bo has a v1 record. */
const mixed = () => world({
  agents: [agent('ada'), agent('juno'), agent('bo', { runtime: true, record: v1('bo') })],
  spaces: [space('m', 'ada', { main: true }), space('life', 'juno'), space('s', 'bo')],
  sessions: [chat('a1', null, `${H}/claude-config/projects/-x/a1.jsonl`), chat('j1', 'life', `${H}/claude-config/projects/-y/j1.jsonl`, { loginId: 'home' })],
})

describe('applying the runtime migration', () => {
  it('applies in order: renames, folders and copies, chats moved, records, logins, config marks', async () => {
    const w = mixed()
    const report = await w.service().atStart()
    expect(report.state).toBe('applied')
    expect(report.agents.map((a) => [a.id, a.kind, a.signInNeeded])).toEqual([['ada', 'B', []], ['juno', 'B', ['claude']], ['bo', 'C', []]])
    const first = (prefix: string) => w.calls.findIndex((c) => c.startsWith(prefix))
    const last = (prefix: string) => w.calls.map((c) => c.startsWith(prefix)).lastIndexOf(true)
    expect(last('rename')).toBeLessThan(first('mkdir /h/agents/juno'))
    expect(last('mkdir /h/agents/juno')).toBeLessThan(first('move'))
    expect(last('move')).toBeLessThan(first('record'))
    expect(last('record')).toBeLessThan(first('runtime'))
    // ada took the login's folders; juno's chat moved from there into its own; ada's chat went with the rename.
    expect(w.paths.has(`${H}/agents/juno/claude-config/projects/-y/j1.jsonl`)).toBe(true)
    expect(w.paths.has(`${H}/agents/ada/claude-config/projects/-x/a1.jsonl`)).toBe(true)
    // The sign-in went with the rename, and only there; the login has fresh, empty folders.
    expect(w.paths.has(`${H}/agents/ada/claude-config/.credentials.json`)).toBe(true)
    expect(w.paths.has(`${H}/agents/juno/claude-config/.credentials.json`)).toBe(false)
    expect(w.paths.has(`${H}/claude-config`)).toBe(true)
    expect(w.state().runtime).toEqual({ ada: true, juno: true, bo: true })
    expect(w.state().ledger).toEqual({ a1: null, j1: null })
    expect(w.state().book).toEqual(['bo', 'home'])
    expect(JSON.parse(w.state().records.bo!)).toMatchObject({ version: 2, login: 'bo' })
  })

  it('a restart after any journal line resumes without repeating a rename', async () => {
    // every line up to `applied` (the memory line after it is written again at the next start)
    const total = await (async () => { const w = mixed(); await w.service().atStart(); return w.stored[0].journal.findIndex((l) => 'mark' in l && l.mark === 'applied') + 1 })()
    expect(total).toBeGreaterThan(10)
    for (let n = 1; n <= total; n++) {
      const w = mixed()
      w.crashAfter(n)
      await expect(w.service().atStart(), `crash after line ${n}`).rejects.toBeInstanceOf(Crash)
      const report = await w.service().atStart()
      expect(report.state).toBe('applied')
      const renames = w.calls.filter((c) => c.startsWith('rename'))
      expect(new Set(renames).size).toBe(renames.length)
      expect(w.stored).toHaveLength(1)
    }
  })

  it('a rename done before the restart cut off its journal line is not done again', async () => {
    const w = mixed()
    // the first op is a rename: it runs, then the host dies before its journal line is written
    w.crashAfter(2)
    await expect(w.service().atStart()).rejects.toBeInstanceOf(Crash)
    const run = w.stored[0]
    const op = run.file.plan.ops[0] as { op: string; from: string; to: string }
    expect(op.op).toBe('rename')
    run.journal = run.journal.filter((line) => !('step' in line))
    w.calls.splice(0)
    const again = await w.service().atStart()
    expect(again.problems).toEqual([])
    expect(again.state).toBe('applied')
    expect(w.calls.filter((c) => c.startsWith(`rename ${op.from} `))).toEqual([])
  })

  it('a cross-device rename fails the preflight before any change', async () => {
    const w = mixed()
    const before = w.state()
    w.crossDevice()
    const report = await w.service().atStart()
    expect(report.state).toBe('failed')
    expect(report.problems[0]).toContain('another disk')
    expect(w.calls).toEqual([])
    expect(w.state()).toEqual(before)
    expect(w.stored).toEqual([])
  })

  it('an op that fails takes the run back', async () => {
    const w = mixed()
    const before = w.state()
    w.failRename(`${H}/codex-config`)
    const report = await w.service().atStart()
    expect(report.state).toBe('failed')
    expect(report.problems[0]).toContain('EBUSY')
    expect(w.state()).toEqual(before)
  })

  it('a fresh home plans nothing and writes no run', async () => {
    const fresh = { version: 2 as const, ...DEFAULT_CHOICES, codex: DEFAULT_CODEX, agentId: 'ada', login: 'home', skills: 'all' as const, chrome: true, tempDir: `${H}/agents/ada/tmp`, harnesses: { claude: { configDir: `${H}/agents/ada/claude-config` } } }
    const w = world({ agents: [agent('ada', { runtime: true, record: fresh })], spaces: [space('m', 'ada', { main: true })], sessions: [] })
    expect((await w.service().atStart()).state).toBe('none')
    expect(w.stored).toEqual([])
    expect(w.calls).toEqual([])
  })
})

describe('undoing the runtime migration', () => {
  for (const [name, make] of [
    ['A', () => world({ agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })], sessions: [chat('a1', null, `${H}/claude-config/projects/-x/a1.jsonl`, { loginId: 'home' })] })],
    ['B', mixed],
    ['C', () => world({ agents: [agent('bo', { runtime: true, record: v1('bo') })], spaces: [space('m', 'bo', { main: true })], sessions: [] })],
  ] as const) {
    it(`puts a kind ${name} home back exactly as it was`, async () => {
      const w = make()
      const before = w.state()
      await w.service().atStart()
      expect(w.state()).not.toEqual(before)
      const report = await w.service().undo()
      expect(report.state).toBe('undone')
      expect(w.state()).toEqual(before)
      // and an undone home stays as it is at the next start
      expect((await w.service().atStart()).state).toBe('undone')
      expect(w.state()).toEqual(before)
    })
  }

  it('keeps the chats started after the migration and lists them', async () => {
    const w = mixed()
    await w.service().atStart()
    // juno started a chat in its own folder, ada one in its renamed folder
    w.ledger.set('j2', { ...chat('j2', 'life'), loginId: null })
    w.paths.add(`${H}/agents/juno/claude-config/projects/-y/j2.jsonl`)
    w.ledger.set('a2', { ...chat('a2', null), loginId: null })
    w.paths.add(`${H}/agents/ada/claude-config/projects/-x/a2.jsonl`)
    const report = await w.service().undo()
    expect(report.problems.join(' ')).toContain('a2')
    expect(report.problems.join(' ')).toContain('j2')
    expect(w.paths.has(`${H}/claude-config/projects/-y/j2.jsonl`)).toBe(true)
    expect(w.paths.has(`${H}/claude-config/projects/-x/a2.jsonl`)).toBe(true)
    expect(w.ledger.get('j2')?.loginId).toBe('home')
  })

  it('gives back the chats of spaces the plan never knew, and of a login\'s fresh folder, to where their login\'s folders will be', async () => {
    const w = mixed()
    await w.service().atStart()
    // a space bound to juno after the migration, and a chat on the home login's fresh folder
    w.ledger.set('j3', { ...chat('j3', 'later-space'), loginId: null })
    w.paths.add(`${H}/agents/juno/claude-config/projects/-z/j3.jsonl`)
    w.ledger.set('f1', { ...chat('f1', 'other'), loginId: 'home' })
    w.paths.add(`${H}/claude-config/projects/-f/f1.jsonl`)
    const report = await w.service().undo()
    expect(w.paths.has(`${H}/claude-config/projects/-z/j3.jsonl`)).toBe(true)
    expect(w.paths.has(`${H}/claude-config/projects/-f/f1.jsonl`)).toBe(true)
    expect([...w.paths].some((p) => p.startsWith('/backup') && p.endsWith('.jsonl'))).toBe(false)
    expect(w.ledger.get('j3')?.loginId).toBe('home')
    expect(report.problems.join(' ')).toContain('j3')
  })

  it('an undo for going back to an older version is applied again at the next start; one by the user is not', async () => {
    const w = mixed()
    const service = w.service()
    expect(service.rollbackState()).toBe('clean')
    await service.atStart()
    expect(service.rollbackState()).toBe('applied')
    await service.undo({ forRollback: true })
    expect(service.rollbackState()).toBe('clean')
    expect((await w.service().atStart()).state).toBe('applied')
    await w.service().undo()
    expect((await w.service().atStart()).state).toBe('undone')
  })

  it('applies again by hand after an undo by the user', async () => {
    const w = mixed()
    await w.service().atStart()
    await w.service().undo()
    expect((await w.service().atStart()).state).toBe('undone')
    const again = await w.service().apply()
    expect(again.state).toBe('applied')
    expect(w.state().runtime).toEqual({ ada: true, juno: true, bo: true })
    expect(w.stored).toHaveLength(2)
  })

  it('a run cut off is unfinished for the way back', async () => {
    const w = mixed()
    w.crashAfter(2)
    await expect(w.service().atStart()).rejects.toBeInstanceOf(Crash)
    expect(w.service().rollbackState()).toBe('unfinished')
  })

  it('is refused while sessions run, and when nothing was applied', async () => {
    const w = mixed()
    await expect(w.service().undo()).rejects.toMatchObject({ code: 'NOTHING_TO_UNDO' })
    await w.service().atStart()
    w.running(true)
    await expect(w.service().undo()).rejects.toBeInstanceOf(MigrationError)
    await expect(w.service().undo()).rejects.toMatchObject({ code: 'SESSIONS_RUNNING' })
  })
})

describe('a space held for an answer', () => {
  const heldHome = () => world({
    logins: [homeLogin, workLogin],
    agents: [agent('ada')],
    spaces: [space('m', 'ada', { main: true }), space('w', 'ada', { login: 'work', name: 'Work' })],
    sessions: [chat('w1', 'w', `${H}/logins/work/claude-config/projects/-z/w1.jsonl`, { loginId: 'work' })],
  })

  it('waits, then merge moves its chats into the agent', async () => {
    const w = heldHome()
    const report = await w.service().atStart()
    expect(report.state).toBe('held')
    expect(report.held).toEqual([{ space: 'w', spaceName: 'Work', logins: ['home', 'work'] }])
    expect(w.paths.has(`${H}/logins/work/claude-config/projects/-z/w1.jsonl`)).toBe(true)
    const merged = await w.service().decide('w', 'merge')
    expect(merged.state).toBe('applied')
    expect(w.paths.has(`${H}/agents/ada/claude-config/projects/-z/w1.jsonl`)).toBe(true)
    expect(w.ledger.get('w1')?.loginId).toBeNull()
  })

  it('split gives the space an agent of its own that takes the login\'s folders', async () => {
    const w = heldHome()
    await w.service().atStart()
    const split = await w.service().decide('w', 'split')
    expect(split.state).toBe('applied')
    expect(w.provisioned).toEqual(['ada-work'])
    expect(w.state().bound.w).toBe('ada-work')
    expect(w.paths.has(`${H}/agents/ada-work/claude-config/.credentials.json`)).toBe(true)
    // undo takes all of it back, the split too
    await w.service().undo()
    expect(w.state().bound.w).toBe('ada')
    expect(w.paths.has(`${H}/logins/work/claude-config/.credentials.json`)).toBe(true)
  })

  it('an answer that fails takes back only itself: the migration before it stays, the space still waits', async () => {
    const w = heldHome()
    await w.service().atStart()
    w.failProvision()
    await expect(w.service().decide('w', 'split')).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    const report = w.service().status()
    expect(report.state).toBe('held')
    expect(report.held.map((h) => h.space)).toEqual(['w'])
    expect(report.problems.join(' ')).toContain('control.db locked')
    // ada keeps the home login's folders; the work login's are as they were
    expect(w.paths.has(`${H}/agents/ada/claude-config/.credentials.json`)).toBe(true)
    expect(w.paths.has(`${H}/logins/work/claude-config/.credentials.json`)).toBe(true)
    expect(w.state().bound.w).toBe('ada')
    // and the answer can be given again
    expect(w.stored.length).toBe(2)
  })

  it('refuses an answer it cannot apply, and claims nothing', async () => {
    const w = heldHome()
    await w.service().atStart()
    // a space without an agent makes the plan wait
    w.bind('m', null)
    await expect(w.service().decide('w', 'merge')).rejects.toMatchObject({ code: 'MIGRATION_REFUSED' })
    expect(w.service().status().state).toBe('held')
    expect(w.stored.length).toBe(1)
  })

  it('refuses an answer while a session runs in any space whose folders it touches', async () => {
    const w = world({
      logins: [homeLogin, workLogin],
      agents: [agent('ada'), agent('kira')],
      spaces: [space('m', 'ada', { main: true }), space('w', 'ada', { login: 'work', name: 'Work' }), space('k', 'kira', { login: 'work' })],
      sessions: [],
    })
    await w.service().atStart()
    // kira waits with the held space on the work login; a merge lets kira take the work login's folders
    w.runningIn('k')
    await expect(w.service().decide('w', 'merge')).rejects.toMatchObject({ code: 'SESSIONS_RUNNING' })
  })

  it('takes one change at a time: an undo while an answer runs is busy', async () => {
    const w = heldHome()
    const service = w.service()
    await service.atStart()
    const answering = service.decide('w', 'merge')
    await expect(service.undo()).rejects.toMatchObject({ code: 'BUSY' })
    await answering
    expect((await service.undo()).state).toBe('undone')
  })

  it('refuses an answer for a space that does not wait, and a choice that is none', async () => {
    const w = heldHome()
    await w.service().atStart()
    await expect(w.service().decide('m', 'merge')).rejects.toMatchObject({ code: 'NOT_HELD' })
    await expect(w.service().decide('w', 'both')).rejects.toMatchObject({ code: 'INVALID_CHOICE' })
  })
})

describe('the Claude memory files', () => {
  it('become notes after the start, once by title, and stay on disk', async () => {
    const w = world({ agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })], sessions: [] })
    w.memoryFiles.add(`${H}/agents/ada/claude-config/projects/-work-eml/memory/MEMORY.md`)
    w.memoryFiles.add(`${H}/agents/ada/claude-config/projects/-elsewhere/memory/x.md`)
    const service = w.service()
    await service.atStart()
    // the start itself writes none: the import runs after it
    expect(w.notes.size).toBe(0)
    await service.importMemory()
    const report = service.status()
    expect(report.memoryNotes).toBe(1)
    expect(report.unmatched).toEqual([`${H}/agents/ada/claude-config/projects/-elsewhere/memory/x.md`])
    expect([...w.notes.values()].map((n) => n.title)).toEqual(['Claude memory: -work-eml/MEMORY.md'])
    // a second import (its journal lines lost) writes nothing new and removes nothing
    w.stored[0].journal = w.stored[0].journal.filter((l) => !('memory' in l) && !('note' in l))
    await w.service().importMemory()
    expect(w.notes.size).toBe(1)
    expect(w.memoryFiles.size).toBe(2)
  })

  it('carries the settings of before over (writing subscriptions) only when it applies, never for a look', async () => {
    const w = world({ agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })], sessions: [] })
    carries.length = 0
    await w.service().dryRun()
    w.service().status()
    expect(carries.length).toBeGreaterThan(0)
    expect(carries.every((c) => c === false)).toBe(true)
    carries.length = 0
    await w.service().atStart()
    expect(carries).toContain(true)
  })

  it('a dry run counts them where they are before the migration, and writes none', async () => {
    const w = world({ agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })], sessions: [] })
    w.memoryFiles.add(`${H}/claude-config/projects/-work-eml/memory/MEMORY.md`)
    w.memoryFiles.add(`${H}/claude-config/projects/-elsewhere/memory/x.md`)
    const report = await w.service().dryRun()
    expect(report).toMatchObject({ state: 'planned', memoryNotes: 1, unmatched: [`${H}/claude-config/projects/-elsewhere/memory/x.md`] })
    expect(w.notes.size).toBe(0)
    expect(w.stored).toEqual([])
  })

  it('a note that fails stops no other, and is tried again at the next import', async () => {
    const w = world({ agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })], sessions: [] })
    w.memoryFiles.add(`${H}/agents/ada/claude-config/projects/-work-eml/memory/a.md`)
    w.memoryFiles.add(`${H}/agents/ada/claude-config/projects/-work-eml/memory/b.md`)
    w.failNotes.add('Claude memory: -work-eml/a.md')
    await w.service().atStart()
    await w.service().importMemory()
    expect([...w.notes.values()].map((n) => n.title)).toEqual(['Claude memory: -work-eml/b.md'])
    w.failNotes.clear()
    await w.service().importMemory()
    expect([...w.notes.values()].map((n) => n.title).sort()).toEqual(['Claude memory: -work-eml/a.md', 'Claude memory: -work-eml/b.md'])
    expect(w.service().status().memoryNotes).toBe(2)
  })

  it("imports the memory of an agent a later run added", async () => {
    const w = world({
      logins: [homeLogin, workLogin],
      agents: [agent('ada')],
      spaces: [space('m', 'ada', { main: true }), space('w', 'ada', { login: 'work', name: 'Work' })],
      sessions: [],
    })
    await w.service().atStart()
    await w.service().decide('w', 'split')
    w.memoryFiles.add(`${H}/agents/ada-work/claude-config/projects/-work-eml/memory/W.md`)
    await w.service().importMemory()
    expect([...w.notes.values()].map((n) => n.title)).toEqual(['Claude memory: -work-eml/W.md'])
  })
})

describe('an interrupted or failed run', () => {
  const heldHome = () => world({
    logins: [homeLogin, workLogin],
    agents: [agent('ada')],
    spaces: [space('m', 'ada', { main: true }), space('w', 'ada', { login: 'work', name: 'Work' })],
    sessions: [chat('w1', 'w', `${H}/logins/work/claude-config/projects/-z/w1.jsonl`, { loginId: 'work' })],
  })
  const isUndoOf = (run: MigrationRun, line: JournalLine, dirIndex: number, stored: MigrationRun[]) => run.dir === stored[dirIndex].dir && 'undo' in line

  it('an undo cut off part-way is unfinished, and the next start finishes it run by run', async () => {
    const w = heldHome()
    const before = w.state()
    await w.service().atStart()
    await w.service().decide('w', 'merge')
    expect(w.stored).toHaveLength(2)
    // the host dies while it takes back the older run
    w.crashWhen((run, line) => isUndoOf(run, line, 0, w.stored))
    await expect(w.service().undo()).rejects.toBeInstanceOf(Crash)
    expect(w.service().rollbackState()).toBe('unfinished')
    expect(w.summary()).toMatchObject({ inProgress: true })
    expect((await w.service().atStart()).state).toBe('undone')
    expect(w.state()).toEqual(before)
    expect(w.summary()).toEqual({ state: 'undone', inProgress: false, userUndone: true })
    expect(w.service().rollbackState()).toBe('clean')
    await expect(w.service().undo()).rejects.toMatchObject({ code: 'NOTHING_TO_UNDO' })
  })

  it('an undo by the user after a failed answer stays undone at the next start', async () => {
    const w = heldHome()
    await w.service().atStart()
    w.failProvision()
    await expect(w.service().decide('w', 'split')).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect((await w.service().undo()).state).toBe('undone')
    const next = await w.service().atStart()
    expect(next.state).toBe('undone')
    expect(w.stored).toHaveLength(2)
    expect(w.state().runtime.ada).toBe(false)
  })

  it('a take-back of a failed answer cut off is finished alone: the migration before it stays in force', async () => {
    const w = heldHome()
    await w.service().atStart()
    w.failProvision()
    w.crashWhen((run, line) => isUndoOf(run, line, 1, w.stored))
    await expect(w.service().decide('w', 'split')).rejects.toThrow('the host died')
    expect(w.service().rollbackState()).toBe('unfinished')
    const next = await w.service().atStart()
    expect(next.state).toBe('held')
    expect(w.state().runtime.ada).toBe(true)
    expect(w.state().bound.w).toBe('ada')
    expect(w.paths.has(`${H}/agents/ada/claude-config/.credentials.json`)).toBe(true)
    expect((await w.service().atStart()).state).toBe('held')
    expect(w.service().rollbackState()).toBe('applied')
  })

  it('an answer whose take-back fails too answers MIGRATION_FAILED, and the next start finishes it', async () => {
    const w = heldHome()
    await w.service().atStart()
    w.failProvision()
    w.failForget()
    await expect(w.service().decide('w', 'split')).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(w.service().rollbackState()).toBe('unfinished')
  })

  it('a run with lines but no marks is unknown: no start applies anything, and the report says what to do', async () => {
    const w = mixed()
    await w.service().atStart()
    const run = w.stored[0]
    run.journal = run.journal.filter((line) => !('mark' in line))
    const report = await w.service().atStart()
    expect(report.problems.join(' ')).toContain('eml-cockpit migrate-runtimes --undo')
    expect(w.stored).toHaveLength(1)
    expect(w.summary()).toMatchObject({ inProgress: true })
    expect(w.service().rollbackState()).toBe('unfinished')
    // the undo takes it back by its journaled ops
    expect((await w.service().undo()).state).toBe('undone')
    expect(w.state().runtime).toEqual({ ada: false, juno: false, bo: true })
  })

  it('a crash after an undo was marked done, before the summary, keeps the user\'s undo', async () => {
    const w = heldHome()
    await w.service().atStart()
    w.crashWhen((_run, line) => 'mark' in line && line.mark === 'undone')
    await expect(w.service().undo()).rejects.toBeInstanceOf(Crash)
    expect((await w.service().atStart()).state).toBe('undone')
    expect((await w.service().atStart()).state).toBe('undone')
    expect(w.summary()).toEqual({ state: 'undone', inProgress: false, userUndone: true })
    expect(w.stored).toHaveLength(1)
  })

  it('a crash after a run was marked applied, before the summary, is not in progress after the next start', async () => {
    const w = heldHome()
    w.crashWhen((_run, line) => 'mark' in line && line.mark === 'applied')
    await expect(w.service().atStart()).rejects.toBeInstanceOf(Crash)
    // A real crash writes nothing after the mark: the summary is as the mark before left it.
    w.setSummary({ state: 'none', inProgress: true, userUndone: false })
    await w.service().atStart()
    expect(w.summary()).toEqual({ state: 'held', inProgress: false, userUndone: false })
    expect(w.service().rollbackState()).toBe('applied')
  })

  it('an undo first finishes the take-back of an answer that failed, its partial op included', async () => {
    const w = heldHome()
    await w.service().atStart()
    w.failProvision()
    w.failForget()
    await expect(w.service().decide('w', 'split')).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(w.service().rollbackState()).toBe('unfinished')
    w.failForget(false)
    expect((await w.service().undo()).state).toBe('undone')
    expect(w.state().runtime['ada-work']).toBeUndefined()
    expect(w.state().bound.w).toBe('ada')
    expect(w.paths.has(`${H}/logins/work/claude-config/projects/-z/w1.jsonl`)).toBe(true)
    expect(w.paths.has(`${H}/logins/work/claude-config/.credentials.json`)).toBe(true)
    expect(w.service().rollbackState()).toBe('clean')
    // the answer's run is finished as its own take-back, the op that failed included
    const answer = w.stored[1]
    const failing = answer.journal.find((line) => 'mark' in line && line.mark === 'failing') as { op: number }
    expect(answer.journal.some((line) => 'undo' in line && line.undo === failing.op)).toBe(true)
    expect(answer.journal.filter((line) => 'mark' in line).at(-1)).toMatchObject({ mark: 'failed' })
  })

  it('the memory import holds no lock across its writes: an undo goes on, and the import stops', async () => {
    const w = world({ agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })], sessions: [] })
    w.memoryFiles.add(`${H}/agents/ada/claude-config/projects/-work-eml/memory/a.md`)
    w.memoryFiles.add(`${H}/agents/ada/claude-config/projects/-work-eml/memory/b.md`)
    const service = w.service()
    await service.atStart()
    const open = w.holdNotes()
    const importing = service.importMemory()
    while (w.written.length === 0) await new Promise((resolve) => setTimeout(resolve, 1))
    expect((await service.undo()).state).toBe('undone')
    open()
    await importing
    expect(w.written).toEqual(['Claude memory: -work-eml/a.md'])
  })

  it('an undo for going back waits for a change in flight instead of failing busy', async () => {
    const w = heldHome()
    const service = w.service()
    await service.atStart()
    const open = w.holdProvision()
    const answering = service.decide('w', 'split')
    const undoing = service.undo({ forRollback: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    open()
    await answering
    expect((await undoing).state).toBe('undone')
  })

  it("sets the spaces' subscriptions at the start without asking whether sessions run: none can, they end with the host", async () => {
    const w = mixed()
    await w.service().atStart()
    const use: SpaceUse = { claude: 'sub-aaaaaaaaaaaa', codex: null, qwen: null }
    w.planSubscriptions({ agents: [], held: [], ops: [{ op: 'space-use', space: 'life', use }], orphans: [], problems: [], waits: [], notes: [] })
    w.running(true)
    await w.service().atStart()
    expect(w.spaceUses.get('life')).toEqual(use)
    expect(w.runningAsked()).toBe(false)
  })

  it("applies the spaces' subscriptions from Settings only while no session runs", async () => {
    const w = mixed()
    await w.service().atStart()
    w.planSubscriptions({ agents: [], held: [], ops: [{ op: 'space-use', space: 'life', use: { claude: 'sub-aaaaaaaaaaaa', codex: null, qwen: null } }], orphans: [], problems: [], waits: [], notes: [] })
    w.running(true)
    await w.service().apply()
    expect(w.spaceUses.has('life')).toBe(false)
    w.running(false)
    await w.service().apply()
    expect(w.spaceUses.has('life')).toBe(true)
  })

  it("settles the records' choices from before at every start, before any early return of the step", async () => {
    const w = mixed()
    // No step to plan on this home.
    await w.service().atStart()
    expect(w.settled()).toBe(1)
    // A step with nothing to do.
    w.planSubscriptions({ agents: [], held: [], ops: [], orphans: [], problems: [], waits: [], notes: [] })
    await w.service().atStart()
    expect(w.settled()).toBe(2)
    // A step the user undid: it stays undone, and the choices are settled all the same.
    w.planSubscriptions({ agents: [], held: [], ops: [{ op: 'space-use', space: 'life', use: { claude: null, codex: null, qwen: null } }], orphans: [], problems: [], waits: [], notes: [] })
    await w.service().atStart()
    expect(w.spaceUses.has('life')).toBe(true)
    await w.service().undo()
    const settledBefore = w.settled()
    await w.service().atStart()
    expect(w.settled()).toBe(settledBefore + 1)
    expect(w.spaceUses.get('life')).toBeUndefined()
  })

  it('keeps a summary of the state for the way back and the installer', async () => {
    const w = mixed()
    expect(w.service().rollbackState()).toBe('clean')
    await w.service().atStart()
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: false })
    await w.service().undo({ forRollback: true })
    expect(w.summary()).toEqual({ state: 'undone', inProgress: false, userUndone: false })
  })

  it("gives back a chat in a folder a renaming agent got new, and keeps one of a v1 agent's new folders with its record", async () => {
    const w = mixed()
    // the home login had no Codex folder: ada gets a new one
    w.paths.delete(`${H}/codex-config`)
    await w.service().atStart()
    w.ledger.set('c1', { ...chat('c1', null), provider: 'codex', loginId: null })
    w.paths.add(`${H}/agents/ada/codex-config/sessions/c1.jsonl`)
    w.ledger.set('b1', { ...chat('b1', 's'), provider: 'codex', loginId: null })
    w.paths.add(`${H}/agents/bo/codex-config/sessions/b1.jsonl`)
    const report = await w.service().undo()
    expect(w.paths.has(`${H}/codex-config/sessions/c1.jsonl`)).toBe(true)
    expect(w.ledger.get('c1')?.loginId).toBe('home')
    expect(w.paths.has(`${H}/agents/bo/codex-config/sessions/b1.jsonl`)).toBe(true)
    expect(JSON.parse(w.state().records.bo!)).toMatchObject({ harnesses: { codex: { configDir: `${H}/agents/bo/codex-config` } } })
    expect(report.problems.join(' ')).toContain('c1')
    expect(report.problems.join(' ')).toContain('b1')
  })
})
