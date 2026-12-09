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
import type { ProviderId } from '../src/domain/agent-provider.js'
import { newAgentRecord, type AgentRecordV2 } from '../src/domain/agent-runtime.js'
import { planSubscriptionFolders, type HomeSession, type HomeSpace, type MigrationAccount, type MigrationHome } from '../src/domain/runtime-migration.js'
import type { SpaceUse } from '../src/domain/space-use.js'
import type { Subscription } from '../src/domain/subscription.js'
import { planSpaceSubscriptions } from './helpers/alpha1-step-plan.js'

// The layout run as a use case (application/runtime-migration.ts) on a home in memory: applied op by op and journaled,
// resumed after a cut to the same end, taken back alone when an op fails (the old folders as they were); its undo links
// the chats started since back into the folder each space ran in before, comes before the undo of alpha.1's step, and
// stays undone after the user's undo until it is applied by hand.

const H = '/h'
const A = `${H}/agents`
const SINCE = '2026-12-09T00:00:00Z'
const MAIN = `${A}/ada/claude-config`

class Crash extends Error {}

const space = (id: string, extra: Partial<HomeSpace> = {}): HomeSpace => ({ id, name: id.toUpperCase(), main: false, agent: 'ada', login: null, ...extra })
const chat = (sessionId: string, spaceId: string | null): HomeSession => ({ sessionId, spaceId, provider: 'claude', providerSessionId: sessionId, loginId: null })

/** A 0.27 home in memory: ada on her own Claude Code sign-in in her main folder, with one chat, in the main space. */
function world(options: { failConfig?: boolean } = {}) {
  const paths = new Set<string>([`${MAIN}/.credentials.json`, `${MAIN}/projects/p/c1.jsonl`, `${MAIN}/settings.json`])
  const record: AgentRecordV2 = newAgentRecord({ agentId: 'ada', folder: `${A}/ada`, skills: 'all', use: { claude: 'own', codex: null, qwen: null } })
  const records = new Map([['ada', JSON.stringify({ ...record, harnesses: { claude: record.harnesses.claude } })]])
  const spaces: HomeSpace[] = [space('m', { main: true })]
  const uses = new Map<string, SpaceUse | undefined>()
  const ledger = new Map<string, HomeSession>([['c1', chat('c1', null)]])
  const subs = new Map<string, Subscription>()
  const marks: string[] = []
  const under = (dir: string) => [...paths].filter((p) => p === dir || p.startsWith(`${dir}/`))
  const moveTree = (from: string, to: string) => {
    const moving = under(from)
    for (const p of moving) paths.delete(p)
    for (const p of moving) paths.add(to + p.slice(from.length))
  }

  const effects: MigrationEffects = {
    preflight: () => [],
    exists: (p) => paths.has(p) || under(p).length > 0,
    mkdir: (dir) => { paths.add(dir) },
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
        paths.add(target)
        return true
      },
    },
    setSpaceUse: async (id, use) => { uses.set(id, use) },
    putSubscription: (sub) => { subs.set(sub.id, sub) },
    removeSubscription: async (id) => { subs.delete(id) },
    writeRecord: (next) => { records.set(next.agentId, JSON.stringify(next)) },
    restoreRecord: (id, raw) => { if (raw) records.set(id, raw); else records.delete(id) },
    readRecord: (id) => (records.has(id) ? JSON.parse(records.get(id)!) as AgentRecordV2 : null),
    freshMainFolder: (_provider, dir) => { paths.add(dir) },
    restoreMainFolder: (_provider, dir) => { moveTree(dir, `/aside${dir}`) },
    ensureSubscriptionFolder: (_provider, dir) => { paths.add(dir) },
    carrySignIn: (_provider, from, to) => { if (paths.has(`${from}/.credentials.json`)) paths.add(`${to}/.credentials.json`) },
    carryConfig: (_provider, sources, to) => {
      if (options.failConfig) throw new Error('disk full')
      for (const source of sources) if (paths.has(`${source}/settings.json`)) paths.add(`${to}/settings.json`)
      return []
    },
    shareChats: (provider, from) => { for (const p of under(from)) if (p.endsWith('.jsonl')) paths.add(`${H}/chats/${provider}${p.slice(from.length)}`) },
    chatsDir: (provider: ProviderId) => `${H}/chats/${provider}`,
    linkChat: (file, from, to) => { paths.add(to + file.slice(from.length)) },
    subscriptionKind: (id) => subs.get(id)?.kind,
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
  const copy = (run: MigrationRun): MigrationRun => ({ ...run, file: JSON.parse(JSON.stringify(run.file)) as RunFile, journal: [...run.journal] })
  const runs: MigrationRuns = {
    list: () => stored.map(copy),
    latest: () => (stored.at(-1) ? copy(stored.at(-1)!) : null),
    create: (file) => {
      const run: MigrationRun = { dir: `/runs/${stored.length}`, file, journal: [] }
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
    readSummary: () => summary,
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
      for (let at = p; at !== '/' && at !== '.'; at = at.slice(0, at.lastIndexOf('/')) || '/') out.push(at)
      return out
    }))].filter((p) => !p.endsWith('.jsonl') && !p.endsWith('.json')),
    taken: [], held: [],
  })
  const probe = (_cli: 'claude' | 'codex', folder: string): MigrationAccount | null => (paths.has(`${folder}/.credentials.json`) ? { email: 'ada@example.com', plan: 'max' } : null)
  const service = () => createRuntimeMigration({
    runs, effects, home: async () => homeNow(),
    subscriptionFolders: async (input) => planSubscriptionFolders({ ...homeNow(), ...input }, [...subs.values()], probe,
      (_cli, folder) => (paths.has(`${folder}/.credentials.json`) ? { refreshedAt: null, mtime: 1 } : null), SINCE),
    memory: null, appVersion: '0.28.0', now: () => new Date('2026-12-09T10:00:00.000Z'), running: () => false, log: () => {},
  })
  return {
    service, paths, uses, subs, stored, marks, ledger,
    crashAfterOp: (op: number) => { crashAt = op },
    /** The run alpha.1 wrote for its step to account folders, before it applied anything: the next start applies it. */
    alpha1: () => {
      runs.create({ version: 1, stamp: '20261209T090000Z', appVersion: '0.28.0-alpha.1', at: SINCE, mainSpace: 'm', plan: planSpaceSubscriptions(homeNow(), [...subs.values()], probe, SINCE), decisions: {}, kind: 'space-subscriptions' })
    },
    record: () => JSON.parse(records.get('ada')!) as AgentRecordV2,
    /** A space of ada made since, on `use`. */
    addSpace: (id: string, use: SpaceUse | undefined) => { spaces.push(space(id)); uses.set(id, use) },
    state: () => ({ paths: [...paths].sort(), uses: Object.fromEntries(uses), subs: [...subs.keys()].sort() }),
    oldFolder: () => under(`${A}/ada`).sort(),
  }
}

const subOf = (w: ReturnType<typeof world>) => [...w.subs.keys()][0]

describe('the layout run', () => {
  it('is applied op by op and journaled: the folder with the sign-in and config, the chats shared, the space on it', async () => {
    const w = world()
    const before = w.oldFolder()
    const report = await w.service().atStart()
    expect(report.state).toBe('applied')
    const run = w.stored[0]
    expect(run.file.kind).toBe('subscription-folders')
    expect(run.journal.filter((line) => 'step' in line).map((line) => (line as { step: number }).step)).toEqual(run.file.plan.ops.map((_op, i) => i))
    const sub = subOf(w)
    const dir = `${H}/subscriptions/${sub}/claude-config`
    expect(w.paths.has(`${dir}/.credentials.json`)).toBe(true)
    expect(w.paths.has(`${dir}/settings.json`)).toBe(true)
    expect(w.paths.has(`${H}/chats/claude/projects/p/c1.jsonl`)).toBe(true)
    expect(w.uses.get('m')).toEqual({ claude: sub, codex: null, qwen: null })
    expect(report.subscriptions).toEqual([{ subscription: sub, name: expect.any(String), cli: 'claude', dir, agent: 'ada', signInNeeded: false }])
    expect(w.oldFolder()).toEqual(before)
    // A second start plans nothing more.
    await w.service().atStart()
    expect(w.stored).toHaveLength(1)
  })

  it('reports the subscription folders of every run in force: a later run without one keeps them in the report', async () => {
    const w = world()
    await w.service().atStart()
    w.addSpace('later', undefined)
    const report = await w.service().atStart()
    expect(w.stored).toHaveLength(2)
    expect(w.stored[1].file.plan.subscriptions ?? []).toEqual([])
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
      expect(w.stored).toHaveLength(1)
    }
  })

  it('an op that fails takes the run back alone: the old folders as they were, no choice, no subscription', async () => {
    const w = world({ failConfig: true })
    const before = w.oldFolder()
    await w.service().atStart()
    const marks = w.stored[0].journal.filter((line): line is Extract<JournalLine, { mark: string }> => 'mark' in line)
    expect(marks.at(-1)).toMatchObject({ mark: 'failed', why: expect.stringMatching(/^making the folder of subscription sub-[a-z0-9]+: disk full$/) })
    expect(w.oldFolder()).toEqual(before)
    expect(w.uses.get('m')).toBeUndefined()
    expect(w.subs.size).toBe(0)
  })
})

describe('a layout run that did not carry', () => {
  it('failed once: the next start carries the sign-in into the folder the boot made meanwhile', async () => {
    const failing = world({ failConfig: true })
    await failing.service().atStart()
    const sub = [...failing.subs.keys()][0] ?? null
    expect(sub).toBeNull()
    // The boot made every subscription's folder empty (index.ts); here: the folder of the subscription the next plan names.
    const w = world()
    await w.service().atStart()
    const id = subOf(w)
    const dir = `${H}/subscriptions/${id}/claude-config`
    expect(w.paths.has(`${dir}/.credentials.json`)).toBe(true)
    // Undone, the folder stays; applied again, it is carried into again.
    await w.service().undo({ forRollback: true })
    w.paths.delete(`${dir}/.credentials.json`)
    await w.service().atStart()
    expect(w.paths.has(`${dir}/.credentials.json`)).toBe(true)
  })
})

describe('the undo of the layout run', () => {
  it('links the chats started since into the folder each space ran in before; the ones there already stay', async () => {
    const w = world()
    await w.service().atStart()
    // n1 started since in the subscription folder: its file is in the shared chats only.
    w.ledger.set('n1', chat('n1', null))
    w.paths.add(`${H}/chats/claude/projects/p/n1.jsonl`)
    const report = await w.service().undo()
    expect(report.problems).toEqual(['Chats started since the migration are kept: n1.'])
    expect(w.paths.has(`${MAIN}/projects/p/n1.jsonl`)).toBe(true)
    expect(w.paths.has(`${MAIN}/projects/p/c1.jsonl`)).toBe(true)
    expect(w.uses.get('m')).toBeUndefined()
    expect(w.subs.size).toBe(0)
    expect(w.marks.at(-1)).toBe('subscription-folders undone')
  })

  it('a chat of a space whose sign-in has no account folder of alpha.1 goes where alpha.1 signs it in: its account folder', async () => {
    const w = world()
    await w.service().atStart()
    const later: Subscription = { id: 'sub-later00000001', cli: 'claude', kind: 'signin', name: 'Later', label: null, who: 'later@example.com', since: SINCE }
    w.subs.set(later.id, later)
    w.addSpace('later', { claude: later.id, codex: null, qwen: null })
    w.ledger.set('n2', chat('n2', 'later'))
    w.paths.add(`${H}/chats/claude/projects/p/n2.jsonl`)
    await w.service().undo({ forRollback: true, only: 'subscription-folders' })
    expect(w.paths.has(`${A}/ada/accounts/${later.id}/claude-config/projects/p/n2.jsonl`)).toBe(true)
    expect(w.paths.has(`${MAIN}/projects/p/n2.jsonl`)).toBe(false)
  })

  it("on an alpha.1 home it comes first, then alpha.1's step: a chat started since ends in the folder of before alpha.1", async () => {
    const w = world()
    w.alpha1()
    await w.service().atStart()
    expect(w.stored.map((run) => run.file.kind)).toEqual(['space-subscriptions', 'subscription-folders'])
    const account = Object.values(w.record().accounts?.claude ?? {})[0].configDir
    w.ledger.set('n1', chat('n1', null))
    w.paths.add(`${H}/chats/claude/projects/p/n1.jsonl`)
    await w.service().undo()
    expect(w.marks.filter((mark) => mark.endsWith('undone'))).toEqual(['subscription-folders undone', 'space-subscriptions undone'])
    expect(w.paths.has(`${MAIN}/projects/p/n1.jsonl`)).toBe(true)
    expect(w.paths.has(`${MAIN}/.credentials.json`)).toBe(true)
    expect(w.paths.has(account)).toBe(false)
    expect(w.record().accounts).toBeUndefined()
  })

  it('for going back to alpha.1 only the layout run is undone; the chats started since go into the account folders', async () => {
    const w = world()
    w.alpha1()
    await w.service().atStart()
    const account = Object.values(w.record().accounts?.claude ?? {})[0].configDir
    w.ledger.set('n1', chat('n1', null))
    w.paths.add(`${H}/chats/claude/projects/p/n1.jsonl`)
    await w.service().undo({ forRollback: true, only: 'subscription-folders' })
    expect(w.marks.filter((mark) => mark.endsWith('undone'))).toEqual(['subscription-folders undone'])
    expect(w.paths.has(`${account}/projects/p/n1.jsonl`)).toBe(true)
    expect(w.service().hasSubscriptionFolders?.()).toBe(false)
    expect(w.service().hasSpaceSubscriptions?.()).toBe(true)
  })

  it("a user's undo stays undone at the next start; apply runs it again", async () => {
    const w = world()
    await w.service().atStart()
    await w.service().undo()
    await w.service().atStart()
    expect(w.stored).toHaveLength(1)
    expect(w.uses.get('m')).toBeUndefined()
    await w.service().apply()
    expect(w.stored).toHaveLength(2)
    expect(w.uses.get('m')).toEqual({ claude: subOf(w), codex: null, qwen: null })
  })
})
