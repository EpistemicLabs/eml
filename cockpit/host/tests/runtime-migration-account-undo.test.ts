import { describe, it, expect } from 'vitest'
import {
  createRuntimeMigration,
  type JournalLine,
  type MigrationEffects,
  type MigrationRun,
  type MigrationRuns,
  type MigrationSummary,
  type RunFile,
} from '../src/application/runtime-migration.js'
import { newAgentRecord, type AgentRecordV2 } from '../src/domain/agent-runtime.js'
import { type HomeLogin, type HomeSession, type HomeSpace, type MigrationAccount, type MigrationHome } from '../src/domain/runtime-migration.js'
import type { SpaceUse } from '../src/domain/space-use.js'
import type { Subscription } from '../src/domain/subscription.js'
import { planSpaceSubscriptions } from './helpers/alpha1-step-plan.js'

// The undo of alpha.1's step to account folders (application/runtime-migration.ts rehomeAccounts) on a home in memory
// with several agents, its run as alpha.1 planned it (tests/helpers/alpha1-step-plan.ts): every chat goes to the folder its space runs in after the undo, read through
// every rename of the run; a space the run did not touch stays where it is; a choice that names what the run added
// is reset, so the space runs on its agent again.

const H = '/h'
const A = `${H}/agents`
const SINCE = '2026-12-09T00:00:00Z'
const dirsOf = (base: string) => ({ claude: `${base}/claude-config`, codex: `${base}/codex-config`, qwen: `${base}/qwen-config` })
const homeLogin: HomeLogin = { id: 'home', label: 'My login', configDirs: dirsOf(H), signedIn: [] }
const workLogin: HomeLogin = { id: 'work', label: 'Work', configDirs: dirsOf(`${H}/logins/work`), signedIn: ['claude'] }
const NONE: SpaceUse = { claude: null, codex: null, qwen: null }
/** A record as 0.26/0.27 left it, Claude Code only: its main folder under agents/<id>, on its own sign-in. */
const record27 = (id: string, claude = `${A}/${id}/claude-config`): AgentRecordV2 => {
  const record = newAgentRecord({ agentId: id, folder: `${A}/${id}`, skills: 'all', use: { claude: 'own', codex: null, qwen: null } })
  return { ...record, harnesses: { claude: { configDir: claude } } }
}
const space = (id: string, agent: string, extra: Partial<HomeSpace> = {}): HomeSpace => ({ id, name: id.toUpperCase(), main: false, agent, login: null, ...extra })
const chat = (sessionId: string, spaceId: string | null, folder: string, extra: Partial<HomeSession> = {}) =>
  ({ session: { sessionId, spaceId, provider: 'claude' as const, providerSessionId: sessionId, loginId: null, ...extra }, file: `${folder}/projects/p/${sessionId}.jsonl` })

function world(input: {
  logins: HomeLogin[]
  records: AgentRecordV2[]
  spaces: HomeSpace[]
  chats: Array<ReturnType<typeof chat>>
  /** Folders that hold a sign-in: the probe answers for them. */
  signedIn: Record<string, string>
}) {
  const paths = new Set<string>()
  const add = (p: string) => { for (let at = p; at !== '/' && at !== '.'; at = at.slice(0, at.lastIndexOf('/')) || '/') paths.add(at) }
  const under = (dir: string) => [...paths].filter((p) => p === dir || p.startsWith(`${dir}/`))
  const moveTree = (from: string, to: string) => {
    const moving = under(from)
    for (const p of moving) paths.delete(p)
    for (const p of moving) add(to + p.slice(from.length))
  }
  for (const login of input.logins) for (const dir of Object.values(login.configDirs)) add(dir)
  for (const record of input.records) add(record.harnesses.claude!.configDir)
  for (const dir of Object.keys(input.signedIn)) add(`${dir}/.credentials.json`)
  for (const { file } of input.chats) add(file)
  const records = new Map(input.records.map((r) => [r.agentId, JSON.stringify(r)]))
  const uses = new Map<string, SpaceUse | undefined>(input.spaces.map((s) => [s.id, s.use]))
  const spaces = [...input.spaces]
  const ledger = new Map(input.chats.map(({ session }) => [session.sessionId, { ...session }]))
  const subs = new Map<string, Subscription>()

  const effects: MigrationEffects = {
    preflight: () => [],
    exists: (p) => paths.has(p),
    mkdir: (dir) => add(dir),
    rename: (from, to) => moveTree(from, to),
    copyConfig: () => {},
    moveAside: (dir) => moveTree(dir, `/aside${dir}`),
    removeEmpty: () => {},
    transcripts: {
      find: (session, dir) => under(dir).filter((p) => p.endsWith(`/${session.providerSessionId ?? session.sessionId}.jsonl`)),
      move: (file, from, to) => {
        const target = to + file.slice(from.length)
        if (paths.has(target)) return false
        paths.delete(file)
        add(target)
        return true
      },
    },
    setSpaceUse: async (id, use) => { uses.set(id, use) },
    putSubscription: (sub) => { subs.set(sub.id, sub) },
    removeSubscription: async (id) => { subs.delete(id) },
    writeRecord: (record) => { records.set(record.agentId, JSON.stringify(record)) },
    restoreRecord: (id, raw) => { if (raw) records.set(id, raw); else records.delete(id) },
    readRecord: (id) => (records.has(id) ? JSON.parse(records.get(id)!) as AgentRecordV2 : null),
    freshMainFolder: (_provider, dir) => add(dir),
    restoreMainFolder: (_provider, dir) => { if (paths.has(dir)) moveTree(dir, `/aside${dir}`) },
    addLogin: async () => {}, removeLogin: async () => {}, setRuntime: async () => {}, provision: async () => {}, forget: async () => {}, bind: async () => {},
    ledger: {
      sessions: () => [...ledger.values()].map((s) => ({ ...s })),
      setLogin: (id, loginId) => { const s = ledger.get(id); if (s) s.loginId = loginId },
    },
  }

  const stored: MigrationRun[] = []
  const snapshots = new Map<string, { records: Map<string, string>; ledger: Map<string, string | null>; uses: Map<string, SpaceUse | undefined> }>()
  let summary: MigrationSummary | null = null
  const copy = (run: MigrationRun): MigrationRun => ({ ...run, file: JSON.parse(JSON.stringify(run.file)) as RunFile, journal: [...run.journal] })
  const runs: MigrationRuns = {
    list: () => stored.map(copy),
    latest: () => (stored.at(-1) ? copy(stored.at(-1)!) : null),
    create: (file) => {
      const run: MigrationRun = { dir: `/runs/${stored.length}`, file, journal: [] }
      snapshots.set(run.dir, { records: new Map(records), ledger: new Map([...ledger].map(([k, v]) => [k, v.loginId])), uses: new Map(uses) })
      stored.push(run)
      return copy(run)
    },
    write: () => {},
    append: (run, line: JournalLine) => { run.journal.push(line); stored.find((r) => r.dir === run.dir)!.journal.push(line) },
    writeSummary: (next) => { summary = next },
    readSummary: () => summary,
    snapshot: (run) => {
      const snap = snapshots.get(run.dir)!
      return {
        record: (id) => snap.records.get(id) ?? null,
        sessionLogin: (id) => (snap.ledger.has(id) ? snap.ledger.get(id) ?? null : undefined),
        runtime: () => true,
        spaceAgent: () => null,
        spaceUse: (id) => snap.uses.get(id),
      }
    },
  }

  const homeNow = (): MigrationHome => ({
    os: 'linux', agentsDir: A, logins: input.logins, defaultLogin: 'home',
    agents: [...records.values()].map((raw) => {
      const record = JSON.parse(raw) as AgentRecordV2
      return { id: record.agentId, name: record.agentId, runtime: true, record }
    }),
    spaces: spaces.map((s) => ({ ...s, use: uses.get(s.id) })),
    sessions: [...ledger.values()].map((s) => ({ ...s })),
    chrome: false, existing: [...paths], taken: [], held: [],
  })
  const probe = (_cli: 'claude' | 'codex', folder: string): MigrationAccount | null =>
    input.signedIn[folder] && paths.has(`${folder}/.credentials.json`) ? { email: input.signedIn[folder], plan: 'max' } : null
  const service = () => createRuntimeMigration({
    runs, effects, home: async () => homeNow(),
    memory: null, appVersion: '0.28.0', now: () => new Date('2026-12-09T10:00:00.000Z'), running: () => false, log: () => {},
  })
  /** The run alpha.1 wrote before it applied anything: the next start of this version applies it. */
  const step = () => {
    runs.create({ version: 1, stamp: '20261209T090000Z', appVersion: '0.28.0-alpha.1', at: SINCE, mainSpace: spaces.find((s) => s.main)?.id ?? null, plan: planSpaceSubscriptions(homeNow(), [...subs.values()], probe, SINCE), decisions: {}, kind: 'space-subscriptions' })
  }
  return {
    service, step, paths, uses, subs, records: (id: string) => JSON.parse(records.get(id)!) as AgentRecordV2,
    /** A space made since the run, with a chat in `folder`. */
    addSpace: (s: HomeSpace, chatAt?: { id: string; folder: string }) => {
      spaces.push(s)
      uses.set(s.id, s.use)
      if (chatAt) {
        const c = chat(chatAt.id, s.id, chatAt.folder)
        ledger.set(c.session.sessionId, c.session)
        add(c.file)
      }
    },
    addAccount: (agent: string, sub: Subscription, dir: string) => {
      subs.set(sub.id, sub)
      const record = JSON.parse(records.get(agent)!) as AgentRecordV2
      records.set(agent, JSON.stringify({ ...record, accounts: { ...record.accounts, claude: { ...record.accounts?.claude, [sub.id]: { configDir: dir } } } }))
      add(dir)
    },
    has: (file: string) => paths.has(file),
  }
}

const accountOf = (w: ReturnType<typeof world>, agent: string): { sub: string; dir: string } => {
  const [sub, entry] = Object.entries(w.records(agent).accounts?.claude ?? {})[0]
  return { sub, dir: entry.configDir }
}

describe('the undo of the sign-in move', () => {
  it("a folder another agent moved: the chats of the space that ran there go back with it, and that agent's sign-in is restored", async () => {
    const work = workLogin.configDirs.claude
    const w = world({
      logins: [homeLogin, workLogin],
      // A 0.25 home: Ada adopted the home login's folder in place, Bo the work login's.
      records: [record27('ada', homeLogin.configDirs.claude), record27('bo', work)],
      spaces: [space('m', 'ada', { main: true }), space('wk', 'ada', { login: 'work' }), space('b', 'bo')],
      chats: [chat('w1', 'wk', work, { loginId: 'work' }), chat('b1', 'b', work)],
      signedIn: { [work]: 'work@example.com', [homeLogin.configDirs.claude]: 'me@example.com' },
    })
    w.step()
    await w.service().atStart()
    const bo = accountOf(w, 'bo')
    const ada = { dir: Object.values(w.records('ada').accounts?.claude ?? {}).map((e) => e.configDir).find((dir) => dir.includes(bo.sub))! }
    expect(bo.dir).toBe(`${A}/bo/accounts/${bo.sub}/claude-config`)
    // Applied: Ada's chat followed the rename of Bo's folder into her own account folder.
    expect(w.has(`${ada.dir}/projects/p/w1.jsonl`)).toBe(true)
    expect(w.has(`${bo.dir}/projects/p/b1.jsonl`)).toBe(true)

    await w.service().undo()
    expect(w.has(`${work}/.credentials.json`)).toBe(true)
    expect(w.has(`${work}/projects/p/w1.jsonl`)).toBe(true)
    expect(w.has(`${work}/projects/p/b1.jsonl`)).toBe(true)
    expect(w.has(bo.dir)).toBe(false)
    expect(w.has(ada.dir)).toBe(false)
    expect(w.has(`${homeLogin.configDirs.claude}/.credentials.json`)).toBe(true)
    expect(w.records('bo').harnesses.claude?.configDir).toBe(work)
    expect(w.records('ada').harnesses.claude?.configDir).toBe(homeLogin.configDirs.claude)
  })

  it('a run that moved only a held login folder: a space made since on the main folder keeps its chats there', async () => {
    const work = workLogin.configDirs.claude
    const main = homeLogin.configDirs.claude
    const w = world({
      logins: [homeLogin, workLogin],
      records: [record27('ada', main)],
      spaces: [space('m', 'ada', { main: true }), space('wk', 'ada', { login: 'work' })],
      chats: [chat('w1', 'wk', work, { loginId: 'work' }), chat('m1', null, main)],
      signedIn: { [work]: 'work@example.com' },
    })
    w.step()
    await w.service().atStart()
    const ada = accountOf(w, 'ada')
    expect(ada.dir).not.toBe(main)
    w.addSpace(space('n', 'ada'), { id: 'n1', folder: main })

    await w.service().undo()
    expect(w.has(`${main}/projects/p/n1.jsonl`)).toBe(true)
    expect(w.has(`${main}/projects/p/m1.jsonl`)).toBe(true)
    expect(w.has(`${work}/projects/p/w1.jsonl`)).toBe(true)
    expect(w.has(`${work}/projects/p/n1.jsonl`)).toBe(false)
  })

  it('a space made since on a later account B keeps its chats in B', async () => {
    const main = `${A}/ada/claude-config`
    const w = world({
      logins: [homeLogin], records: [record27('ada')], spaces: [space('m', 'ada', { main: true })],
      chats: [chat('m1', null, main)], signedIn: { [main]: 'me@example.com' },
    })
    w.step()
    await w.service().atStart()
    const later: Subscription = { id: 'sub-later000001', cli: 'claude', kind: 'signin', name: 'B', label: null, who: 'b@example.com', since: SINCE }
    const b = `${A}/ada/accounts/${later.id}/claude-config`
    w.addAccount('ada', later, b)
    w.addSpace(space('nb', 'ada', { use: { claude: later.id, codex: null, qwen: null } }), { id: 'b1', folder: b })

    await w.service().undo()
    expect(w.has(`${b}/projects/p/b1.jsonl`)).toBe(true)
    expect(w.has(`${main}/projects/p/b1.jsonl`)).toBe(false)
    expect(w.has(`${main}/projects/p/m1.jsonl`)).toBe(true)
    expect(w.uses.get('nb')).toEqual({ claude: later.id, codex: null, qwen: null })
  })

  it('a space made since on what the run added runs on its agent again: its choice reset, its chats in the restored folder', async () => {
    const main = `${A}/ada/claude-config`
    const w = world({
      logins: [homeLogin], records: [record27('ada')], spaces: [space('m', 'ada', { main: true })],
      chats: [chat('m1', null, main)], signedIn: { [main]: 'me@example.com' },
    })
    w.step()
    await w.service().atStart()
    const ada = accountOf(w, 'ada')
    w.addSpace(space('later', 'ada', { use: { claude: ada.sub, codex: null, qwen: null } }), { id: 'l1', folder: ada.dir })

    await w.service().undo()
    expect(w.uses.get('later')).toBeUndefined()
    expect(w.uses.get('m')).toBeUndefined()
    expect(w.subs.has(ada.sub)).toBe(false)
    expect(w.has(`${main}/projects/p/l1.jsonl`)).toBe(true)
    expect(w.has(`${main}/.credentials.json`)).toBe(true)
  })
})
