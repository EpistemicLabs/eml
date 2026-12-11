import { describe, it, expect } from 'vitest'
import { dirname, normalize, sep } from 'node:path'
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
import { planSubscriptionFolders, type HomeSession, type HomeSpace, type MigrationAccount, type MigrationHome } from '../src/domain/runtime-migration.js'
import type { SpaceUse } from '../src/domain/space-use.js'
import type { Subscription } from '../src/domain/subscription.js'
import { planSpaceSubscriptions } from './helpers/alpha1-step-plan.js'

// The layout run as a use case (application/runtime-migration.ts) on a home in memory: the spaces' subscriptions and
// their folders in one run, the old folders' chats shared in a run after it; each applied op by op and journaled,
// resumed after a cut to the same end, taken back alone when an op fails. Sharing that is refused or fails leaves the
// spaces on their subscriptions, says why in the report, and is tried again at the next start.

const H = '/h'
const A = normalize(`${H}/agents`)
const SINCE = '2026-12-09T00:00:00Z'
const MAIN = normalize(`${A}/ada/claude-config`)

class Crash extends Error {}

const space = (id: string, extra: Partial<HomeSpace> = {}): HomeSpace => ({ id, name: id.toUpperCase(), main: false, agent: 'ada', login: null, ...extra })
const chat = (sessionId: string, spaceId: string | null): HomeSession => ({ sessionId, spaceId, provider: 'claude', providerSessionId: sessionId, loginId: null })

/** A 0.27 home in memory: ada on her own Claude Code sign-in in her main folder, with one chat, in the main space. */
function world(options: { failShare?: boolean; refuseShare?: boolean } = {}) {
  const paths = new Set<string>([normalize(`${MAIN}/.credentials.json`), normalize(`${MAIN}/projects/p/c1.jsonl`), normalize(`${MAIN}/settings.json`)])
  const record: AgentRecordV2 = newAgentRecord({ agentId: 'ada', folder: normalize(`${A}/ada`), skills: 'all', use: { claude: 'own', codex: null, qwen: null } })
  const records = new Map([['ada', JSON.stringify({ ...record, harnesses: { claude: record.harnesses.claude } })]])
  const spaces: HomeSpace[] = [space('m', { main: true })]
  const uses = new Map<string, SpaceUse | undefined>()
  const ledger = new Map<string, HomeSession>([['c1', chat('c1', null)]])
  const subs = new Map<string, Subscription>()
  const marks: string[] = []
  const under = (dir: string) => [...paths].filter((p) => p === dir || p.startsWith(`${dir}${sep}`))
  const moveTree = (from: string, to: string) => {
    const moving = under(from)
    for (const p of moving) paths.delete(p)
    for (const p of moving) paths.add(to + p.slice(from.length))
  }

  const effects: MigrationEffects = {
    preflight: (ops) => (options.refuseShare && ops.some((op) => op.op === 'share-chats') ? ['The move to one folder per subscription copies 9 bytes, and /h has 1 free.'] : []),
    exists: (p) => paths.has(p) || under(p).length > 0,
    mkdir: (dir) => { paths.add(dir) },
    rename: (from, to) => moveTree(from, to),
    copyConfig: () => {},
    moveAside: (dir) => moveTree(dir, `/aside${dir}`),
    removeEmpty: () => {},
    transcripts: {
      find: (session, dir) => under(dir).filter((p) => p.endsWith(`${sep}${session.providerSessionId ?? session.sessionId}.jsonl`)),
      move: (file, from, to) => {
        const target = to + file.slice(from.length)
        if (paths.has(target)) return false
        paths.delete(file)
        paths.add(target)
        return true
      },
    },
    setSpaceUse: async (id, use) => { uses.set(id, use) },
    putSubscription: (sub) => { subs.set(sub.id, sub) },
    removeSubscription: async (id) => { subs.delete(id) },
    writeRecord: (next) => { records.set(next.agentId, JSON.stringify(next)) },
    restoreRecord: (id, raw) => { if (raw) records.set(id, raw); else records.delete(id) },
    freshMainFolder: (_provider, dir) => { paths.add(dir) },
    restoreMainFolder: (_provider, dir) => { moveTree(dir, `/aside${dir}`) },
    ensureSubscriptionFolder: (_provider, dir) => { paths.add(dir) },
    shareChats: (provider, from) => {
      if (options.failShare) throw new Error('disk full')
      for (const p of under(from)) if (p.endsWith('.jsonl')) paths.add(normalize(`${H}/chats/${provider}${p.slice(from.length)}`))
    },
    addLogin: async () => {}, removeLogin: async () => {}, setRuntime: async () => {}, provision: async () => {}, forget: async () => {}, bind: async () => {},
    ledger: {
      sessions: () => [...ledger.values()].map((s) => ({ ...s })),
      setLogin: (id, loginId) => { const s = ledger.get(id); if (s) s.loginId = loginId },
    },
  }

  const stored: MigrationRun[] = []
  const snapshots = new Map<string, { records: Map<string, string>; uses: Map<string, SpaceUse | undefined> }>()
  let summary: MigrationSummary | null = null
  let crashAt: number | null = null
  let made = 0
  const copy = (run: MigrationRun): MigrationRun => ({ ...run, file: JSON.parse(JSON.stringify(run.file)) as RunFile, journal: [...run.journal] })
  const runs: MigrationRuns = {
    list: () => stored.map(copy),
    latest: () => (stored.at(-1) ? copy(stored.at(-1)!) : null),
    create: (file) => {
      const run: MigrationRun = { dir: `/runs/${made++}`, file, journal: [] }
      snapshots.set(run.dir, { records: new Map(records), uses: new Map(uses) })
      stored.push(run)
      return copy(run)
    },
    write: () => {},
    append: (run, line: JournalLine) => {
      // The host dies right after op `crashAt` ran, before its journal line.
      if (crashAt !== null && 'step' in line && line.step === crashAt) { crashAt = null; throw new Crash('the host died') }
      if ('mark' in line) marks.push(`${run.file.kind} ${line.mark}`)
      run.journal.push(line)
      stored.find((r) => r.dir === run.dir)!.journal.push(line)
    },
    writeSummary: (next) => { summary = next },
    remove: (run) => { stored.splice(stored.findIndex((item) => item.dir === run.dir), 1) },
    snapshot: (run) => {
      const snap = snapshots.get(run.dir)!
      return {
        record: (id) => snap.records.get(id) ?? null,
        sessionLogin: (id) => (ledger.has(id) ? null : undefined),
        runtime: () => true,
        spaceAgent: () => 'ada',
        spaceUse: (id) => snap.uses.get(id),
      }
    },
  }

  const homeNow = (): MigrationHome => ({
    os: 'linux', agentsDir: A, logins: [], defaultLogin: 'home',
    agents: [...records.values()].map((raw) => { const r = JSON.parse(raw) as AgentRecordV2; return { id: r.agentId, name: 'Ada', runtime: true, record: r } }),
    spaces: spaces.map((s) => ({ ...s, use: uses.get(s.id) })),
    sessions: [...ledger.values()],
    chrome: false,
    existing: [...new Set([...paths].flatMap((p) => {
      const out: string[] = []
      for (let at = p; dirname(at) !== at; at = dirname(at)) out.push(at)
      return out
    }))].filter((p) => !p.endsWith('.jsonl') && !p.endsWith('.json')),
    taken: [], held: [],
  })
  const probe = (_cli: 'claude' | 'codex', folder: string): MigrationAccount | null => (paths.has(normalize(`${folder}/.credentials.json`)) ? { email: 'ada@example.com', plan: 'max' } : null)
  const service = () => createRuntimeMigration({
    runs, effects, home: async () => homeNow(),
    subscriptionFolders: async (input) => planSubscriptionFolders({ ...homeNow(), ...input }, [...subs.values()], probe, SINCE),
    memory: null, appVersion: '0.28.0', now: () => new Date('2026-12-09T10:00:00.000Z'), running: () => false, log: () => {},
  })
  return {
    service, paths, uses, subs, stored, marks, ledger,
    crashAfterOp: (op: number) => { crashAt = op },
    /** Sharing goes through from now on. */
    allowShare: () => { options.failShare = false; options.refuseShare = false },
    /** The run alpha.1 wrote for its step to account folders, before it applied anything: the next start applies it. */
    alpha1: () => {
      runs.create({ version: 1, stamp: '20261209T090000Z', appVersion: '0.28.0-alpha.1', at: SINCE, mainSpace: 'm', plan: planSpaceSubscriptions(homeNow(), [...subs.values()], probe, SINCE), decisions: {}, kind: 'space-subscriptions' })
    },
    record: () => JSON.parse(records.get('ada')!) as AgentRecordV2,
    /** A space of ada made since, on `use`. */
    addSpace: (id: string, use: SpaceUse | undefined) => { spaces.push(space(id)); uses.set(id, use) },
    state: () => ({ paths: [...paths].sort(), uses: Object.fromEntries(uses), subs: [...subs.keys()].sort() }),
    oldFolder: () => under(normalize(`${A}/ada`)).sort(),
  }
}

const subOf = (w: ReturnType<typeof world>) => [...w.subs.keys()][0]

describe('the layout run', () => {
  it('is applied op by op and journaled: the folder (no sign-in, no config carried), the chats shared, the space on it', async () => {
    const w = world()
    const before = w.oldFolder()
    const report = await w.service().atStart()
    expect(report.state).toBe('applied')
    expect(report.problems).toEqual([])
    // The choices and the folders first, the chats shared in a run of their own after it.
    expect(w.stored.map((run) => run.file.kind)).toEqual(['subscription-folders', 'subscription-folders'])
    expect(w.stored[0].file.plan.ops.some((op) => op.op === 'share-chats')).toBe(false)
    expect(w.stored[1].file.plan.ops.map((op) => op.op)).toEqual(['share-chats'])
    for (const run of w.stored) expect(run.journal.filter((line) => 'step' in line).map((line) => (line as { step: number }).step)).toEqual(run.file.plan.ops.map((_op, i) => i))
    const sub = subOf(w)
    const dir = normalize(`${H}/subscriptions/${sub}/claude-config`)
    expect(w.paths.has(dir)).toBe(true)
    expect(w.paths.has(normalize(`${dir}/.credentials.json`))).toBe(false)
    expect(w.paths.has(normalize(`${dir}/settings.json`))).toBe(false)
    expect(w.paths.has(normalize(`${H}/chats/claude/projects/p/c1.jsonl`))).toBe(true)
    expect(w.uses.get('m')).toEqual({ claude: sub, codex: null, qwen: null })
    expect(report.subscriptions).toEqual([{ subscription: sub, name: expect.any(String), cli: 'claude', dir, agent: 'ada', signInNeeded: true }])
    expect(w.oldFolder()).toEqual(before)
    // A second start plans nothing more.
    await w.service().atStart()
    expect(w.stored).toHaveLength(2)
  })

  it('reports the subscription folders of every run in force: a later run without one keeps them in the report', async () => {
    const w = world()
    await w.service().atStart()
    w.addSpace('later', undefined)
    const report = await w.service().atStart()
    expect(w.stored).toHaveLength(3)
    expect(w.stored[2].file.plan.subscriptions ?? []).toEqual([])
    expect(report.subscriptions.map((s) => s.subscription)).toEqual([subOf(w)])
  })

  it('cut after any op, then started again: the same end as a run without a cut', async () => {
    const whole = world()
    await whole.service().atStart()
    const count = whole.stored[0].file.plan.ops.length
    expect(count).toBeGreaterThan(2)
    for (let op = 0; op < count; op++) {
      const w = world()
      w.crashAfterOp(op)
      await expect(w.service().atStart(), `cut after op ${op}`).rejects.toBeInstanceOf(Crash)
      await w.service().atStart()
      expect(w.state(), `cut after op ${op}`).toEqual(whole.state())
      expect(w.stored).toHaveLength(2)
    }
  })

  it('sharing that fails is taken back alone: the space keeps its subscription and folder, the report says why, the next start shares again', async () => {
    const w = world({ failShare: true })
    const before = w.oldFolder()
    const report = await w.service().atStart()
    const marks = w.stored[1].journal.filter((line): line is Extract<JournalLine, { mark: string }> => 'mark' in line)
    expect(marks.at(-1)).toMatchObject({ mark: 'failed', why: expect.stringMatching(/^sharing the chats of .*: disk full$/) })
    expect(w.oldFolder()).toEqual(before)
    const sub = subOf(w)
    expect(w.uses.get('m')).toEqual({ claude: sub, codex: null, qwen: null })
    expect(w.paths.has(normalize(`${H}/subscriptions/${sub}/claude-config`))).toBe(true)
    expect(report.state).toBe('applied')
    expect(report.problems.join(' ')).toMatch(/disk full/)
    // Failing again at the next start: the failed sharing of before is dropped, so the runs don't pile up.
    const failedFirst = w.stored[1].dir
    expect((await w.service().atStart()).problems.join(' ')).toMatch(/disk full/)
    expect(w.stored.map((run) => run.dir)).not.toContain(failedFirst)
    expect(w.stored).toHaveLength(2)
    w.allowShare()
    const again = await w.service().atStart()
    expect(w.paths.has(normalize(`${H}/chats/claude/projects/p/c1.jsonl`))).toBe(true)
    expect(again.problems).toEqual([])
  })

  it('sharing the preflight refuses: the space runs on its subscription all the same, the report says why, the next start shares', async () => {
    const w = world({ refuseShare: true })
    const report = await w.service().atStart()
    expect(w.stored).toHaveLength(1)
    expect(w.uses.get('m')).toEqual({ claude: subOf(w), codex: null, qwen: null })
    expect(report.state).toBe('applied')
    expect(report.problems.join(' ')).toContain('copies 9 bytes')
    w.allowShare()
    const again = await w.service().atStart()
    expect(w.stored).toHaveLength(2)
    expect(w.paths.has(normalize(`${H}/chats/claude/projects/p/c1.jsonl`))).toBe(true)
    expect(again.problems).toEqual([])
  })
})
