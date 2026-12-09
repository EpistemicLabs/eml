import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import {
  createRuntimeMigration,
  unboundReasonOf,
  MigrationError,
  type JournalLine,
  type MemoryPorts,
  type MigrationEffects,
  type MigrationRun,
  type MigrationRuns,
  type MigrationSummary,
  type RunFile,
} from '../src/application/runtime-migration.js'
import { DEFAULT_CHOICES, DEFAULT_CODEX, newAgentRecord, type AgentRecordV1, type AgentRecordV2 } from '../src/domain/agent-runtime.js'
import {
  planSubscriptionFolders,
  type HomeAgent,
  type HomeLogin,
  type HomeSession,
  type HomeSpace,
  type MigrationHome,
  type MigrationOp,
  type MigrationPlan,
  type MemoryNote,
} from '../src/domain/runtime-migration.js'
import type { SpaceUse } from '../src/domain/space-use.js'
import type { ProviderId } from '../src/domain/agent-provider.js'
import type { Subscription } from '../src/domain/subscription.js'
import { planSpaceSubscriptions } from './helpers/alpha1-step-plan.js'

// The runtime migration as use cases (application/runtime-migration.ts) on an in-memory home: the base run in the order
// it applies, a restart after any journal line, a failing op; runs of 0.26/0.27 (cut off, undone, left undoing) that a
// start finishes before the home migrates again; the layout run (one folder per subscription) and the undo, which takes
// back the steps only (the layout run, and alpha.1's step to account folders); the memory notes.

const H = '/h'
const dirsOf = (base: string) => ({ claude: `${base}/claude-config`, codex: `${base}/codex-config`, qwen: `${base}/qwen-config` })
const homeLogin: HomeLogin = { id: 'home', label: 'My login', configDirs: dirsOf(H), signedIn: ['claude'] }
const workLogin: HomeLogin = { id: 'work', label: 'Work', configDirs: dirsOf(`${H}/logins/work`), signedIn: ['claude'] }
const v1 = (id: string): AgentRecordV1 => ({ version: 1, ...DEFAULT_CHOICES, codex: DEFAULT_CODEX, agentId: id, login: null, mcpServers: ['gmail'], skills: ['x'], chrome: true, tempDir: `${H}/agents/${id}/tmp`, harnesses: { claude: { configDir: `${H}/agents/${id}/claude-config` } } })
/** A record's harnesses on the folders under `base`. */
const harnessesOf = (base: string) => {
  const dirs = dirsOf(base)
  return { claude: { configDir: dirs.claude }, codex: { configDir: dirs.codex }, qwen: { configDir: dirs.qwen } }
}
/** ada's Claude Code subscription (its id is the email's hash), its alpha.1 account folder, and its folder now. */
const SUB = 'sub-' + createHash('sha256').update('claude:ada@example.com').digest('hex').slice(0, 12)
const ACCOUNT = `${H}/agents/ada/accounts/${SUB}/claude-config`
const SUBDIR = `${H}/subscriptions/${SUB}/claude-config`
/** Where the layout run keeps the chats and the subscriptions' folders: left in place by its undo, unread by older versions. */
const LAYOUT = [`${H}/subscriptions`, `${H}/chats`]
const inLayout = (p: string) => LAYOUT.some((dir) => p === dir || p.startsWith(`${dir}/`))

class Crash extends Error {}

/** Per read of the home: whether it was asked to carry the settings of before over. */
const carries: boolean[] = []

/** A home in memory: folders and the files in them, records, the config's marks and logins, the ledger, the spaces' choices. */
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
  const subscriptions = new Map<string, Subscription>()
  let crossDevice = false
  let failRuntimeOf: string | null = null
  let failSpaceUse = 0
  let settled = 0

  const under = (dir: string) => [...paths].filter((p) => p === dir || p.startsWith(`${dir}/`))
  const moveTree = (from: string, to: string) => {
    for (const p of under(from)) { paths.delete(p); paths.add(to + p.slice(from.length)) }
  }
  const moveAside = (dir: string) => { calls.push(`aside ${dir}`); moveTree(dir, `/backup${dir}`) }
  const spaceUses = new Map<string, SpaceUse | undefined>()
  const effects: MigrationEffects = {
    setSpaceUse: async (space, use) => {
      if (failSpaceUse > 0) { failSpaceUse -= 1; throw new Error('config unwritable') }
      calls.push(`use ${space}`)
      spaceUses.set(space, use)
    },
    putSubscription: (subscription) => { subscriptions.set(subscription.id, subscription) },
    removeSubscription: async (id) => { subscriptions.delete(id) },
    preflight: (ops) => (crossDevice ? ops.flatMap((o) => (o.op === 'move-session' || o.op === 'rename' || o.op === 'account-folder' ? [`${o.from} is on another disk than ${H}/agents.`] : o.op === 'mkdir' ? [`${o.dir} is on another disk than ${H}/agents.`] : [])) : []),
    exists: (p) => paths.has(p),
    mkdir: (dir) => { calls.push(`mkdir ${dir}`); paths.add(dir) },
    rename: (from, to) => { calls.push(`rename ${from} -> ${to}`); moveTree(from, to) },
    copyConfig: (provider, from, to) => { calls.push(`copy ${provider} ${from} -> ${to}`) },
    removeEmpty: () => {},
    moveAside,
    freshMainFolder: (_provider, dir) => { calls.push(`main ${dir}`); paths.add(dir) },
    restoreMainFolder: (_provider, dir) => { moveAside(dir) },
    ensureSubscriptionFolder: (_provider, dir) => { calls.push(`folder ${dir}`); paths.add(dir) },
    carrySignIn: (_provider, from, to) => { if (paths.has(`${from}/.credentials.json`)) paths.add(`${to}/.credentials.json`) },
    carryConfig: (provider, sources, to) => { calls.push(`config ${provider} ${sources.join(',')} -> ${to}`); return [] },
    shareChats: (provider, from) => {
      calls.push(`share ${provider} ${from}`)
      for (const p of under(from)) if (p.endsWith('.jsonl')) paths.add(`${H}/chats/${provider}${p.slice(from.length)}`)
    },
    chatsDir: (provider: ProviderId) => `${H}/chats/${provider}`,
    linkChat: (file, fromDir, toDir) => { calls.push(`link ${file} -> ${toDir}`); paths.add(toDir + file.slice(fromDir.length)) },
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
    setRuntime: async (id, on) => {
      if (runtimeGate) await runtimeGate
      if (on && failRuntimeOf === id) throw new Error('config locked')
      calls.push(`runtime ${id} ${on}`)
      runtime.set(id, on)
    },
    provision: async (agent) => { if (!runtime.has(agent.id)) runtime.set(agent.id, true) },
    forget: async (id) => { runtime.delete(id) },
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
      const snapshot = { records: new Map(records), runtime: new Map(runtime), bound: new Map(bound), ledger: new Map([...ledger].map(([k, v]) => [k, v.loginId])), uses: new Map(spaceUses) }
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
        spaceUse: (id) => snap.uses.get(id),
      }
    },
  }
  const snapshots = new Map<string, { records: Map<string, string | null>; runtime: Map<string, boolean>; bound: Map<string, string | null>; ledger: Map<string, string | null>; uses: Map<string, SpaceUse | undefined> }>()

  const notes = new Map<string, MemoryNote>()
  const failNotes = new Set<string>()
  const written: string[] = []
  let noteGate: Promise<void> | null = null
  let runtimeGate: Promise<void> | null = null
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
      return { ...a, runtime: runtime.get(a.id) === true, record: raw ? JSON.parse(raw) as HomeAgent['record'] : null }
    }),
    spaces: shape.spaces.map((s) => {
      const use = spaceUses.get(s.id)
      return { ...s, agent: bound.get(s.id) ?? null, ...(use ? { use } : {}) }
    }),
    sessions: [...ledger.values()],
    chrome: true,
    // The folders there: every one a path is in, and those made.
    existing: [...new Set([...paths].flatMap((p) => {
      const out: string[] = []
      for (let at = p; at !== '/' && at !== '.'; at = at.slice(0, at.lastIndexOf('/')) || '/') out.push(at)
      return out
    }))].filter((p) => !p.includes('.jsonl') && !p.endsWith('.json')),
    taken: [],
    held: [],
  })
  let sessionsRunning = false
  type LayoutInput = Pick<MigrationHome, 'held' | 'stepped' | 'fromLogin' | 'shared'>
  let stepPlan: ((input: LayoutInput) => MigrationPlan) | null = null
  let runningAsked = false
  const service = () => createRuntimeMigration({
    runs, effects, home, memory, appVersion: '0.28.0', now: () => new Date('2026-12-06T10:00:00.000Z'), running: () => { runningAsked = true; return sessionsRunning }, log: () => {},
    settleChoices: async () => { settled += 1 },
    ...(stepPlan ? { subscriptionFolders: async (input: LayoutInput) => stepPlan!(input) } : {}),
  })
  const state = () => ({
    paths: [...paths].filter((p) => !p.startsWith('/backup') && !inLayout(p)).sort(),
    records: Object.fromEntries(records),
    runtime: Object.fromEntries(runtime),
    bound: Object.fromEntries(bound),
    book: [...book].sort(),
    ledger: Object.fromEntries([...ledger].map(([k, v]) => [k, v.loginId])),
    uses: Object.fromEntries([...spaceUses].filter(([, use]) => use !== undefined)),
    subscriptions: [...subscriptions.keys()].sort(),
  })
  return {
    service, state, calls, paths, ledger, memoryFiles, notes, failNotes, runs, stored, spaceUses, written,
    crossDevice: () => { crossDevice = true },
    failRuntime: (id: string) => { failRuntimeOf = id },
    /** The next `times` writes of a space's choice fail. */
    failSpaceUse: (times: number) => { failSpaceUse = times },
    crashAfter: (n: number) => { crashAfter = n; lines = 0 },
    crashWhen: (when: (run: MigrationRun, line: JournalLine) => boolean) => { crashWhen = when },
    running: (on: boolean) => { sessionsRunning = on },
    runningAsked: () => runningAsked,
    /** A fixed plan for the layout run. */
    planSubscriptions: (plan: MigrationPlan) => { stepPlan = () => plan },
    /** The layout run planned from the home as it is (planSubscriptionFolders); the CLI names ada@example.com for a Claude folder. */
    step: () => {
      stepPlan = (input) => planSubscriptionFolders({ ...homeNow(), ...input }, [...subscriptions.values()], (cli) => (cli === 'claude' ? { email: 'ada@example.com', plan: null } : null),
        (_cli, folder) => (paths.has(`${folder}/.credentials.json`) ? { refreshedAt: null, mtime: 1 } : null), '2026-12-06T10:00:00.000Z')
    },
    /** The run alpha.1 wrote for its step to account folders, before it applied anything: the next start applies it. */
    alpha1: () => {
      const plan = planSpaceSubscriptions(homeNow(), [...subscriptions.values()], (cli) => (cli === 'claude' ? { email: 'ada@example.com', plan: null } : null), '2026-12-06T09:00:00.000Z')
      runs.create({ version: 1, stamp: '20261206T090000Z', appVersion: '0.28.0-alpha.1', at: '2026-12-06T09:00:00.000Z', mainSpace: 'm', plan, decisions: {}, kind: 'space-subscriptions' })
    },
    /** Every path of the layout run's folders. */
    layout: () => [...paths].filter(inLayout).sort(),
    holdNotes: () => { const [p, open] = gate(); noteGate = p; return () => { noteGate = null; open() } },
    holdRuntime: () => { const [p, open] = gate(); runtimeGate = p; return () => { runtimeGate = null; open() } },
    summary: () => summary,
    setSummary: (next: MigrationSummary) => { summary = next },
    settled: () => settled,
    bind: (spaceId: string, agentId: string | null) => { bound.set(spaceId, agentId) },
    /** A run an older version left: written with the snapshot of the home as it is now, with these journal lines. */
    seed: (file: RunFile, journal: JournalLine[]) => {
      const run = runs.create(file)
      stored.find((r) => r.dir === run.dir)!.journal.push(...journal)
    },
    /** What an older version's ops did to the home, without a journal line or a call. */
    renameOnDisk: moveTree,
    setRecord: (id: string, record: AgentRecordV2 | null) => { records.set(id, record ? JSON.stringify(record) : null) },
    setRuntime: (id: string, on: boolean) => { runtime.set(id, on) },
    addToBook: (id: string) => { book.add(id) },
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

/** One agent on the home login, signed in to Claude Code there, with one chat in Main. */
const single = () => world({ agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })], sessions: [chat('a1', null, `${H}/claude-config/projects/-x/a1.jsonl`)] })

/** A home with the base run applied at one start and the layout run at the next: the state after each. */
async function stepped() {
  const w = single()
  await w.service().atStart()
  const base = w.state()
  w.step()
  await w.service().atStart()
  const step = w.state()
  return { w, base, step }
}

/** A home with the base run applied at one start and alpha.1's step at the next: the state after each. */
async function alpha1Stepped() {
  const w = single()
  await w.service().atStart()
  const base = w.state()
  w.alpha1()
  await w.service().atStart()
  const step = w.state()
  return { w, base, step }
}

const lastMark = (run: MigrationRun) => run.journal.filter((line) => 'mark' in line).at(-1)

// --- runs of 0.26/0.27, written by hand ---------------------------------------------------------------------------

const OLD_AT = '2026-12-01T10:00:00.000Z'
const oldRun = (ops: MigrationOp[]): RunFile => ({
  version: 1, stamp: '20261201T100000Z', appVersion: '0.27.0', at: OLD_AT, mainSpace: 'm',
  plan: { agents: [], held: [], ops, orphans: [], problems: [], waits: [], notes: [] }, decisions: {}, kind: 'migration',
})
const stepLines = (indexes: number[]): JournalLine[] => indexes.map((i) => ({ step: i, at: OLD_AT }))
const undoLines = (indexes: number[]): JournalLine[] => indexes.map((i) => ({ undo: i, at: OLD_AT }))
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
/** The record 0.27 gave an agent that took a login's folders by rename: its folders under agents/<id>. */
const renamedRecord = (id: string, login = 'home'): AgentRecordV2 => ({ ...newAgentRecord({ agentId: id, folder: `${H}/agents/${id}`, skills: 'all' }), login })
/** A kind A run of 0.27 for ada: the home login's folders renamed into agents/ada, the login given fresh ones. */
const renameRun = (): RunFile => oldRun([
  ...(['claude', 'codex', 'qwen'] as const).map((p): MigrationOp => ({ op: 'rename', agent: 'ada', login: 'home', from: homeLogin.configDirs[p], to: `${H}/agents/ada/${p}-config` })),
  ...(['claude', 'codex', 'qwen'] as const).map((p): MigrationOp => ({ op: 'fresh-folder', login: 'home', dir: homeLogin.configDirs[p] })),
  { op: 'record', record: renamedRecord('ada') },
  { op: 'runtime', agent: 'ada' },
  { op: 'ledger', sessionId: 'a1', loginId: null },
])

describe('applying the runtime migration', () => {
  it("applies in order: new folders, records, config marks; nothing copied or moved; the adopting agent's folders stay where they are", async () => {
    const w = mixed()
    const report = await w.service().atStart()
    expect(report.state).toBe('applied')
    expect(report.agents.map((a) => [a.id, a.kind, a.signInNeeded])).toEqual([['ada', 'B', []], ['juno', 'B', []], ['bo', 'C', []]])
    const first = (prefix: string) => w.calls.findIndex((c) => c.startsWith(prefix))
    const last = (prefix: string) => w.calls.map((c) => c.startsWith(prefix)).lastIndexOf(true)
    expect(w.calls.filter((c) => c.startsWith('rename') || c.startsWith('copy') || c.startsWith('move'))).toEqual([])
    expect(last('mkdir')).toBeLessThan(first('record'))
    expect(last('record')).toBeLessThan(first('runtime'))
    // ada adopted the login's folders: its chat and the sign-in stay there; so does juno's chat, for the layout run.
    expect(w.paths.has(`${H}/claude-config/projects/-x/a1.jsonl`)).toBe(true)
    expect(w.paths.has(`${H}/claude-config/.credentials.json`)).toBe(true)
    expect(w.paths.has(`${H}/claude-config/projects/-y/j1.jsonl`)).toBe(true)
    expect(w.paths.has(`${H}/agents/juno/claude-config/.credentials.json`)).toBe(false)
    expect(w.state().runtime).toEqual({ ada: true, juno: true, bo: true })
    expect(w.state().ledger).toEqual({ a1: null, j1: null })
    expect(w.state().book).toEqual(['home'])
    expect(JSON.parse(w.state().records.ada!)).toMatchObject({ version: 2, login: 'home', harnesses: harnessesOf(H) })
    expect(JSON.parse(w.state().records.juno!)).toMatchObject({ version: 2, login: 'home', harnesses: harnessesOf(`${H}/agents/juno`) })
    expect(JSON.parse(w.state().records.bo!)).toMatchObject({ version: 2, login: 'home' })
  })

  it('a restart after any journal line ends in the state of a run without one', async () => {
    const clean = mixed()
    await clean.service().atStart()
    // every line up to `applied`: the mark before the first op, one per op (5 folders, 3 records, 2 config marks,
    // 1 ledger line), the mark after the last
    const total = clean.stored[0].journal.findIndex((l) => 'mark' in l && l.mark === 'applied') + 1
    expect(total).toBe(13)
    for (let n = 1; n <= total; n++) {
      const w = mixed()
      w.crashAfter(n)
      await expect(w.service().atStart(), `crash after line ${n}`).rejects.toBeInstanceOf(Crash)
      const report = await w.service().atStart()
      expect(report.state).toBe('applied')
      expect(w.state(), `crash after line ${n}`).toEqual(clean.state())
      expect(w.stored).toHaveLength(1)
    }
  })

  it('finishes a run of 0.26/0.27 cut off after a rename whose journal line was lost, without renaming again', async () => {
    const w = single()
    w.ledger.get('a1')!.loginId = 'home'
    w.seed(renameRun(), [{ mark: 'applying', at: OLD_AT }, ...stepLines([0])])
    // the first two renames ran; the host died before the second one's journal line
    w.renameOnDisk(`${H}/claude-config`, `${H}/agents/ada/claude-config`)
    w.renameOnDisk(`${H}/codex-config`, `${H}/agents/ada/codex-config`)
    const report = await w.service().atStart()
    expect(report.problems).toEqual([])
    expect(report.state).toBe('applied')
    expect(w.calls.filter((c) => c.startsWith('rename'))).toEqual([`rename ${H}/qwen-config -> ${H}/agents/ada/qwen-config`])
    expect(w.paths.has(`${H}/agents/ada/claude-config/.credentials.json`)).toBe(true)
    expect(w.paths.has(`${H}/agents/ada/claude-config/projects/-x/a1.jsonl`)).toBe(true)
    expect(w.paths.has(`${H}/claude-config`)).toBe(true)
    expect(w.state().ledger).toEqual({ a1: null })
    expect(w.state().runtime).toEqual({ ada: true })
    // That run is in force: the home is migrated, no new run is planned.
    expect(w.stored).toHaveLength(1)
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: false })
  })

  it('a preflight refusal (another disk) fails before any change', async () => {
    const w = mixed()
    const before = w.state()
    w.crossDevice()
    const report = await w.service().atStart()
    expect(report.state).toBe('failed')
    expect(report.problems[0]).toBe(`${H}/agents/juno/claude-config is on another disk than ${H}/agents.`)
    expect(w.calls).toEqual([])
    expect(w.state()).toEqual(before)
    expect(w.stored).toEqual([])
  })

  it('an op that fails takes the run back', async () => {
    const w = mixed()
    const before = w.state()
    w.failRuntime('juno')
    const report = await w.service().atStart()
    expect(report.state).toBe('failed')
    expect(report.problems[0]).toBe('marking juno: config locked')
    expect(w.state()).toEqual(before)
  })

  it('a failed base run leaves the snapshot state, and its spaces unbound with the reason', async () => {
    const w = mixed()
    const before = w.state()
    w.failRuntime('juno')
    const report = await w.service().atStart()
    expect(w.state()).toEqual(before)
    // What every space that opens without an agent of its own runtime says, in place of "bind an agent".
    expect(unboundReasonOf(report)).toBe('The move of this agent to a runtime of its own failed and was taken back: marking juno: config locked. Restart the cockpit to try again.')
    expect(unboundReasonOf({ state: 'applied', problems: [] })).toBeUndefined()
  })

  it('a fresh home plans nothing and writes no run', async () => {
    const fresh = { version: 2 as const, ...DEFAULT_CHOICES, codex: DEFAULT_CODEX, agentId: 'ada', login: 'home', skills: 'all' as const, chrome: true, tempDir: `${H}/agents/ada/tmp`, harnesses: { claude: { configDir: `${H}/agents/ada/claude-config` } } }
    const w = world({ agents: [agent('ada', { runtime: true, record: fresh })], spaces: [space('m', 'ada', { main: true })], sessions: [] })
    expect((await w.service().atStart()).state).toBe('none')
    expect(w.stored).toEqual([])
    expect(w.calls).toEqual([])
  })
})

describe('a base run of 0.26/0.27', () => {
  it('a home whose base run the user undid on 0.26/0.27 migrates again at the next start', async () => {
    const w = single()
    const all = range(0, renameRun().plan.ops.length - 1)
    w.seed(renameRun(), [
      { mark: 'applying', at: OLD_AT }, ...stepLines(all), { mark: 'applied', at: OLD_AT },
      { mark: 'undoing', at: OLD_AT, for: 'user' }, ...undoLines([...all].reverse()), { mark: 'undone', at: OLD_AT, for: 'user' },
    ])
    const report = await w.service().atStart()
    expect(report.state).toBe('applied')
    expect(report.agents.map((a) => [a.id, a.kind])).toEqual([['ada', 'A']])
    expect(w.stored).toHaveLength(2)
    expect(w.stored[1].file.kind).toBe('migration')
    // This version adopts the login's folders in place: nothing is renamed.
    expect(w.calls.filter((c) => c.startsWith('rename'))).toEqual([])
    expect(JSON.parse(w.state().records.ada!)).toMatchObject({ version: 2, login: 'home', harnesses: harnessesOf(H) })
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: false })
  })

  it('refuses to take back an op this version does not know, saying which, and leaves the run undoing', async () => {
    const w = single()
    const unknown = { op: 'teleport', agent: 'ada' } as unknown as MigrationOp
    w.seed(oldRun([unknown]), [{ mark: 'applying', at: OLD_AT }, ...stepLines([0]), { mark: 'undoing', at: OLD_AT, for: 'user' }])
    await expect(w.service().atStart()).rejects.toThrow('A run holds an op this version does not know ("teleport"); it is not taken back.')
    expect(lastMark(w.stored[0])).toMatchObject({ mark: 'undoing' })
  })

  it('a run an older version left undoing is finished first, then the home migrates', async () => {
    const w = world({
      agents: [agent('ada'), agent('bo', { runtime: true, record: v1('bo') })],
      spaces: [space('m', 'ada', { main: true }), space('s', 'bo')],
      sessions: [chat('a1', null, `${H}/claude-config/projects/-x/a1.jsonl`, { loginId: 'home' })],
    })
    // the home login had no Codex folder: 0.27 gave ada a new one, to give back to the login at an undo
    w.paths.delete(`${H}/codex-config`)
    const boRecord: AgentRecordV2 = { ...renamedRecord('bo', 'bo'), skills: ['x'] }
    const ops: MigrationOp[] = [
      { op: 'rename', agent: 'ada', login: 'home', from: `${H}/claude-config`, to: `${H}/agents/ada/claude-config` },
      { op: 'rename', agent: 'ada', login: 'home', from: `${H}/qwen-config`, to: `${H}/agents/ada/qwen-config` },
      { op: 'mkdir', agent: 'ada', provider: 'codex', dir: `${H}/agents/ada/codex-config`, giveBackTo: `${H}/codex-config`, login: 'home' },
      { op: 'fresh-folder', login: 'home', dir: `${H}/claude-config` },
      { op: 'fresh-folder', login: 'home', dir: `${H}/qwen-config` },
      { op: 'mkdir', agent: 'bo', provider: 'codex', dir: `${H}/agents/bo/codex-config` },
      { op: 'mkdir', agent: 'bo', provider: 'qwen', dir: `${H}/agents/bo/qwen-config` },
      { op: 'record', record: renamedRecord('ada') },
      { op: 'record', record: boRecord },
      { op: 'login', id: 'bo', label: 'Bo' },
      { op: 'runtime', agent: 'ada' },
      { op: 'ledger', sessionId: 'a1', loginId: null },
    ]
    w.seed(oldRun(ops), [
      { mark: 'applying', at: OLD_AT }, ...stepLines(range(0, 11)), { mark: 'applied', at: OLD_AT },
      { mark: 'undoing', at: OLD_AT, for: 'user' }, ...undoLines([11]),
    ])
    // what the run did; its undo went as far as the ledger's line (a1 is on the home login again)
    w.renameOnDisk(`${H}/claude-config`, `${H}/agents/ada/claude-config`)
    w.renameOnDisk(`${H}/qwen-config`, `${H}/agents/ada/qwen-config`)
    for (const dir of [`${H}/agents/ada/codex-config`, `${H}/claude-config`, `${H}/qwen-config`, `${H}/agents/bo/codex-config`, `${H}/agents/bo/qwen-config`]) w.paths.add(dir)
    w.setRecord('ada', renamedRecord('ada'))
    w.setRecord('bo', boRecord)
    w.addToBook('bo')
    w.setRuntime('ada', true)
    // chats started since: one in ada's new Codex folder, one in bo's
    w.ledger.set('c1', { ...chat('c1', null), provider: 'codex' })
    w.paths.add(`${H}/agents/ada/codex-config/sessions/c1.jsonl`)
    w.ledger.set('b1', { ...chat('b1', 's'), provider: 'codex' })
    w.paths.add(`${H}/agents/bo/codex-config/sessions/b1.jsonl`)

    const report = await w.service().atStart()
    expect(report.state).toBe('applied')
    // The old run is taken back as 0.27 would have: the renames back, the chat in ada's new folder given to the
    // login's, bo's new folder kept with its chat and named in its record.
    const old = w.stored[0]
    expect(lastMark(old)).toMatchObject({ mark: 'undone', for: 'user' })
    expect(old.journal.find((l) => 'kept' in l)).toMatchObject({ kept: ['b1'] })
    expect(w.calls.filter((c) => c.startsWith('rename'))).toEqual([
      `rename ${H}/agents/ada/qwen-config -> ${H}/qwen-config`,
      `rename ${H}/agents/ada/claude-config -> ${H}/claude-config`,
    ])
    expect(w.paths.has(`${H}/codex-config/sessions/c1.jsonl`)).toBe(true)
    expect(w.paths.has(`${H}/agents/bo/codex-config/sessions/b1.jsonl`)).toBe(true)
    // Then the home migrates: ada adopts the home login's folders where they are, bo's v1 record becomes v2.
    expect(w.stored).toHaveLength(2)
    expect(w.stored[1].file.kind).toBe('migration')
    expect(lastMark(w.stored[1])).toMatchObject({ mark: 'applied' })
    expect(w.paths.has(`${H}/claude-config/.credentials.json`)).toBe(true)
    expect(w.paths.has(`${H}/claude-config/projects/-x/a1.jsonl`)).toBe(true)
    expect(w.state().paths.filter((p) => p.startsWith(`${H}/agents/ada/`))).toEqual([])
    expect(JSON.parse(w.state().records.ada!)).toMatchObject({ version: 2, login: 'home', harnesses: harnessesOf(H) })
    expect(JSON.parse(w.state().records.bo!)).toMatchObject({ version: 2, login: 'home', harnesses: { codex: { configDir: `${H}/agents/bo/codex-config` } } })
    expect(w.state().book).toEqual(['home'])
    expect(w.state().runtime).toEqual({ ada: true, bo: true })
    expect(w.state().ledger).toEqual({ a1: null, c1: null, b1: null })
  })
})

describe('the layout run and its undo', () => {
  it('makes the subscription folder with the sign-in and shares the chats at the start after the base run; the old folders stay', async () => {
    const { w, base, step } = await stepped()
    expect(step).not.toEqual(base)
    expect(step.paths).toEqual(base.paths)
    expect(w.stored.map((r) => r.file.kind)).toEqual(['migration', 'subscription-folders'])
    expect(w.paths.has(`${SUBDIR}/.credentials.json`)).toBe(true)
    expect(w.paths.has(`${H}/chats/claude/projects/-x/a1.jsonl`)).toBe(true)
    expect(w.paths.has(`${H}/claude-config/projects/-x/a1.jsonl`)).toBe(true)
    expect(step.uses).toEqual({ m: { claude: SUB, codex: null, qwen: null } })
    expect(step.subscriptions).toEqual([SUB])
  })

  it('undo takes back the step only; the base stays in force', async () => {
    const { w, base } = await stepped()
    const report = await w.service().undo()
    expect(report.state).toBe('applied')
    expect(report.problems).toEqual([])
    expect(w.state()).toEqual(base)
    expect(lastMark(w.stored[0])).toMatchObject({ mark: 'applied' })
    expect(lastMark(w.stored[1])).toMatchObject({ mark: 'undone', for: 'user' })
    expect(w.service().migrated().map((a) => a.id)).toEqual(['ada'])
  })

  it("alpha.1's step: an undo after the boot made the old folder again sets that folder aside and renames the account back", async () => {
    const { w, base } = await alpha1Stepped()
    // A version that wrote its own files into the home's folder made it again after the step.
    w.paths.add(`${H}/claude-config`)
    w.paths.add(`${H}/claude-config/turn-hook.json`)
    await w.service().undo({ forRollback: true })
    // The sign-in and the chats are back where the record names them; the stray folder is kept aside, never deleted.
    expect(w.state()).toEqual(base)
    expect([...w.paths].filter((p) => p.endsWith('/claude-config/turn-hook.json') && p.startsWith('/backup'))).toHaveLength(1)
  })

  it('with no step in force, undo is NOTHING_TO_UNDO', async () => {
    const w = single()
    await expect(w.service().undo()).rejects.toMatchObject({ code: 'NOTHING_TO_UNDO' })
    // the base run alone is never undone
    await w.service().atStart()
    await expect(w.service().undo()).rejects.toMatchObject({ code: 'NOTHING_TO_UNDO' })
    expect(w.stored).toHaveLength(1)
    // nor is a step undone already
    w.step()
    await w.service().atStart()
    await w.service().undo()
    await expect(w.service().undo()).rejects.toMatchObject({ code: 'NOTHING_TO_UNDO' })
  })

  it('a step the user undid stays undone at start; apply runs it again', async () => {
    const { w, base, step } = await stepped()
    await w.service().undo()
    expect((await w.service().atStart()).state).toBe('applied')
    expect(w.state()).toEqual(base)
    expect(w.stored).toHaveLength(2)
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: true })
    expect((await w.service().apply()).state).toBe('applied')
    expect(w.stored).toHaveLength(3)
    expect(w.state()).toEqual(step)
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: false, spaceSubscriptions: true })
  })

  it('a step undone for going back is applied again at the next start', async () => {
    const { w, base, step } = await stepped()
    const service = w.service()
    expect(service.hasSpaceSubscriptions?.()).toBe(true)
    await service.undo({ forRollback: true })
    expect(w.state()).toEqual(base)
    expect(service.hasSpaceSubscriptions?.()).toBe(false)
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: false })
    expect((await w.service().atStart()).state).toBe('applied')
    expect(w.stored).toHaveLength(3)
    expect(w.state()).toEqual(step)
  })

  it("alpha.1's step: gives back a chat started since in the fresh main folder and lists it; one in the account folder goes back with it", async () => {
    const { w } = await alpha1Stepped()
    // a2 started in the account folder; a3 in the fresh main folder (its space ran on a setup-token for a while)
    w.ledger.set('a2', chat('a2', 'm'))
    w.paths.add(`${ACCOUNT}/projects/-x/a2.jsonl`)
    w.ledger.set('a3', chat('a3', 'm'))
    w.paths.add(`${H}/agents/ada/claude-config/projects/-x/a3.jsonl`)
    const report = await w.service().undo()
    expect(report.problems).toEqual(['Chats started since the migration are kept: a3.'])
    expect(w.paths.has(`${H}/claude-config/projects/-x/a2.jsonl`)).toBe(true)
    expect(w.paths.has(`${H}/claude-config/projects/-x/a3.jsonl`)).toBe(true)
    expect([...w.paths].some((p) => p.startsWith('/backup') && p.endsWith('.jsonl'))).toBe(false)
  })

  it('a run cut off is unfinished for the way back', async () => {
    const w = mixed()
    w.crashAfter(2)
    await expect(w.service().atStart()).rejects.toBeInstanceOf(Crash)
    expect(w.service().rollbackState()).toBe('unfinished')
  })

  it('is refused while sessions run', async () => {
    const { w, step } = await stepped()
    w.running(true)
    await expect(w.service().undo()).rejects.toBeInstanceOf(MigrationError)
    await expect(w.service().undo()).rejects.toMatchObject({ code: 'SESSIONS_RUNNING' })
    expect(w.state()).toEqual(step)
  })

  it('takes one change at a time: an undo while a start applies is busy', async () => {
    const w = single()
    w.step()
    const service = w.service()
    const open = w.holdRuntime()
    const starting = service.atStart()
    await expect(service.undo()).rejects.toMatchObject({ code: 'BUSY' })
    open()
    await starting
    expect((await service.undo()).state).toBe('applied')
    expect(lastMark(w.stored[1])).toMatchObject({ mark: 'undone', for: 'user' })
  })
})

describe('the Claude memory files', () => {
  it('become notes after the start, once by title, and stay on disk', async () => {
    const w = world({ agents: [agent('ada')], spaces: [space('m', 'ada', { main: true })], sessions: [] })
    w.memoryFiles.add(`${H}/claude-config/projects/-work-eml/memory/MEMORY.md`)
    w.memoryFiles.add(`${H}/claude-config/projects/-elsewhere/memory/x.md`)
    const service = w.service()
    await service.atStart()
    // the start itself writes none: the import runs after it
    expect(w.notes.size).toBe(0)
    await service.importMemory()
    const report = service.status()
    expect(report.memoryNotes).toBe(1)
    expect(report.unmatched).toEqual([`${H}/claude-config/projects/-elsewhere/memory/x.md`])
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
    w.memoryFiles.add(`${H}/claude-config/projects/-work-eml/memory/a.md`)
    w.memoryFiles.add(`${H}/claude-config/projects/-work-eml/memory/b.md`)
    w.failNotes.add('Claude memory: -work-eml/a.md')
    await w.service().atStart()
    await w.service().importMemory()
    expect([...w.notes.values()].map((n) => n.title)).toEqual(['Claude memory: -work-eml/b.md'])
    w.failNotes.clear()
    await w.service().importMemory()
    expect([...w.notes.values()].map((n) => n.title).sort()).toEqual(['Claude memory: -work-eml/a.md', 'Claude memory: -work-eml/b.md'])
    expect(w.service().status().memoryNotes).toBe(2)
  })

  it('imports the memory of an agent a later run added', async () => {
    const w = world({
      logins: [homeLogin, workLogin],
      agents: [agent('ada'), agent('kira')],
      spaces: [space('m', 'ada', { main: true }), space('k', null, { login: 'work' })],
      sessions: [],
    })
    await w.service().atStart()
    // kira is bound since: the next start adds a run in which it adopts the work login's folders
    w.bind('k', 'kira')
    await w.service().atStart()
    expect(w.stored.map((r) => r.file.kind)).toEqual(['migration', 'extension'])
    w.memoryFiles.add(`${workLogin.configDirs.claude}/projects/-work-eml/memory/W.md`)
    await w.service().importMemory()
    expect([...w.notes.values()].map((n) => n.title)).toEqual(['Claude memory: -work-eml/W.md'])
  })
})

describe('an interrupted or failed run', () => {
  const isUndoOf = (run: MigrationRun, line: JournalLine, index: number, stored: MigrationRun[]) => run.dir === stored[index].dir && 'undo' in line

  it('an undo of the step cut off part-way is unfinished, and the next start finishes it', async () => {
    const { w, base } = await stepped()
    w.crashWhen((run, line) => isUndoOf(run, line, 1, w.stored))
    await expect(w.service().undo()).rejects.toBeInstanceOf(Crash)
    expect(w.service().rollbackState()).toBe('unfinished')
    expect(w.summary()).toMatchObject({ inProgress: true })
    expect((await w.service().atStart()).state).toBe('applied')
    expect(w.state()).toEqual(base)
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: true })
    expect(w.service().rollbackState()).toBe('applied')
    await expect(w.service().undo()).rejects.toMatchObject({ code: 'NOTHING_TO_UNDO' })
  })

  it('a take-back of a failed step cut off is finished alone at the next start; the base stays in force', async () => {
    const w = single()
    await w.service().atStart()
    w.step()
    w.failSpaceUse(1)
    w.crashWhen((run, line) => isUndoOf(run, line, 1, w.stored))
    await expect(w.service().atStart()).rejects.toThrow('the host died')
    expect(w.service().rollbackState()).toBe('unfinished')
    expect((await w.service().atStart()).state).toBe('applied')
    const failed = w.stored[1]
    const failing = failed.journal.find((line) => 'mark' in line && line.mark === 'failing')
    expect(failing).toMatchObject({ why: 'setting subscriptions of space m: config unwritable' })
    expect(lastMark(failed)).toMatchObject({ mark: 'failed' })
    // The base stayed in force all along; the user did not undo the step, so the start ran it again.
    expect(lastMark(w.stored[0])).toMatchObject({ mark: 'applied' })
    expect(w.stored).toHaveLength(3)
    expect(lastMark(w.stored[2])).toMatchObject({ mark: 'applied' })
    expect(w.paths.has(`${SUBDIR}/.credentials.json`)).toBe(true)
    expect(w.service().rollbackState()).toBe('applied')
  })

  it('an undo first finishes the take-back of a step that failed, its partial op included', async () => {
    const w = single()
    await w.service().atStart()
    const base = w.state()
    w.step()
    // the op fails, and so does its take-back
    w.failSpaceUse(2)
    await expect(w.service().atStart()).rejects.toThrow('config unwritable')
    expect(w.service().rollbackState()).toBe('unfinished')
    const report = await w.service().undo()
    expect(report.state).toBe('applied')
    expect(w.state()).toEqual(base)
    expect(w.service().rollbackState()).toBe('applied')
    // the step's run is finished as its own take-back, the op that failed included
    const step = w.stored[1]
    const failing = step.journal.find((line): line is Extract<JournalLine, { mark: string }> => 'mark' in line && line.mark === 'failing')
    expect(failing?.op).toEqual(expect.any(Number))
    expect(step.journal.some((line) => 'undo' in line && line.undo === failing?.op)).toBe(true)
    expect(lastMark(step)).toMatchObject({ mark: 'failed' })
  })

  it('a step with lines but no marks is unknown: no start applies anything, and the undo takes it back', async () => {
    const { w, base } = await stepped()
    const run = w.stored[1]
    run.journal = run.journal.filter((line) => !('mark' in line))
    w.calls.splice(0)
    await w.service().atStart()
    expect(w.calls).toEqual([])
    expect(w.stored).toHaveLength(2)
    expect(w.summary()).toMatchObject({ inProgress: true })
    expect(w.service().rollbackState()).toBe('unfinished')
    // the undo takes it back by its journaled ops
    expect((await w.service().undo()).state).toBe('applied')
    expect(w.state()).toEqual(base)
  })

  it("settles the records' choices before any early return; the report of an unknown run says what to do", async () => {
    const w = mixed()
    await w.service().atStart()
    expect(w.settled()).toBe(1)
    // a run this version can't read: the start returns before it resumes or plans anything
    w.stored[0].journal = w.stored[0].journal.filter((line) => !('mark' in line))
    w.calls.splice(0)
    const report = await w.service().atStart()
    expect(report.problems.join(' ')).toContain('eml-cockpit migrate-runtimes --undo')
    expect(w.calls).toEqual([])
    expect(w.settled()).toBe(2)
  })

  it("a crash after an undo was marked done, before the summary, keeps the user's undo", async () => {
    const { w, base } = await stepped()
    w.crashWhen((_run, line) => 'mark' in line && line.mark === 'undone')
    await expect(w.service().undo()).rejects.toBeInstanceOf(Crash)
    expect((await w.service().atStart()).state).toBe('applied')
    expect((await w.service().atStart()).state).toBe('applied')
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: true })
    expect(w.stored).toHaveLength(2)
    expect(w.state()).toEqual(base)
  })

  it('a crash after a run was marked applied, before the summary, is not in progress after the next start', async () => {
    const w = mixed()
    w.crashWhen((_run, line) => 'mark' in line && line.mark === 'applied')
    await expect(w.service().atStart()).rejects.toBeInstanceOf(Crash)
    // A real crash writes nothing after the mark: the summary is as the mark before left it.
    w.setSummary({ state: 'none', inProgress: true, userUndone: false })
    await w.service().atStart()
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: false })
    expect(w.service().rollbackState()).toBe('applied')
  })

  it('the memory import holds no lock across its writes: an undo goes on meanwhile', async () => {
    const w = single()
    w.memoryFiles.add(`${H}/claude-config/projects/-work-eml/memory/a.md`)
    w.memoryFiles.add(`${H}/claude-config/projects/-work-eml/memory/b.md`)
    w.step()
    const service = w.service()
    await service.atStart()
    const open = w.holdNotes()
    const importing = service.importMemory()
    while (w.written.length === 0) await new Promise((resolve) => setTimeout(resolve, 1))
    expect((await service.undo()).state).toBe('applied')
    open()
    await importing
    // the base run stays in force, so its import goes on after the undo
    expect(w.written).toEqual(['Claude memory: -work-eml/a.md', 'Claude memory: -work-eml/b.md'])
  })

  it('an undo for going back waits for a change in flight instead of failing busy', async () => {
    const w = single()
    w.step()
    const service = w.service()
    const open = w.holdRuntime()
    const starting = service.atStart()
    const undoing = service.undo({ forRollback: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    open()
    await starting
    expect((await undoing).state).toBe('applied')
    expect(lastMark(w.stored[1])).toMatchObject({ mark: 'undone', for: 'rollback' })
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
    const w = single()
    w.step()
    expect(w.service().rollbackState()).toBe('clean')
    await w.service().atStart()
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: false, spaceSubscriptions: true })
    await w.service().undo({ forRollback: true })
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: false })
    await w.service().atStart()
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: false, spaceSubscriptions: true })
    await w.service().undo()
    expect(w.summary()).toEqual({ state: 'applied', inProgress: false, userUndone: true })
  })
})
