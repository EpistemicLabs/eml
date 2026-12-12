import { describe, it, expect, beforeEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRuntimeMigration, type MigrationEffects } from '../src/application/runtime-migration.js'
import type { HomeSession, MigrationHome, MigrationOp } from '../src/domain/runtime-migration.js'
import { diskMigrationFiles, diskMigrationRuns } from '../src/infrastructure/runtime-migration-files.js'

// The runtime migration on real folders (application/runtime-migration.ts over infrastructure/runtime-migration-files.ts):
// an agent that adopts one login's folders in place while a chat of it sits in another login's (it stays there: the
// layout run shares it), a run taken back after a failure, which leaves nothing in the way of the next start, and a
// chat move of a 0.26/0.27 run that fails half-way, taken back with the folders it made.

let H: string
const dirs = (base: string) => ({ claude: `${base}/claude`, codex: `${base}/codex`, qwen: `${base}/qwen` })
const write = (file: string, text = '{}') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const tree = (root: string): string[] => fs.readdirSync(root, { withFileTypes: true })
  .flatMap((e) => (e.name === 'backups' ? [] : e.isDirectory() ? [`${e.name}/`, ...tree(path.join(root, e.name)).map((p) => `${e.name}/${p}`)] : [e.name])).sort()

beforeEach(() => {
  H = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-migration-disk-'))
  write(`${H}/work/claude/.credentials.json`, 'WORK')
  write(`${H}/work/claude/projects/-x/w1.jsonl`)
  write(`${H}/home/claude/.credentials.json`, 'HOME')
  write(`${H}/home/claude/projects/-x/p1.jsonl`)
  fs.mkdirSync(`${H}/agents/ada/tmp`, { recursive: true })
})

function migration(options: { failRecord?: boolean; failMoveOf?: string; oldRun?: MigrationOp[] } = {}) {
  const ledger: HomeSession[] = [{ sessionId: 's1', spaceId: null, provider: 'claude', providerSessionId: 'p1', loginId: null }]
  const files = diskMigrationFiles()
  const effects: MigrationEffects = {
    ...files,
    writeRecord: (record) => {
      if (options.failRecord) throw new Error('disk full')
      files.writeRecord(record)
    },
    transcripts: {
      find: files.transcripts.find,
      move: (file, from, to) => {
        if (options.failMoveOf && path.basename(file) === options.failMoveOf) throw new Error('EIO')
        return files.transcripts.move(file, from, to)
      },
    },
    // The config's part is not what this test is about.
    preflight: (ops) => files.preflight(ops.filter((o) => o.op !== 'runtime')),
    async addLogin() {}, async removeLogin() {}, async setRuntime() {}, async provision() {}, async forget() {}, async bind() {},
    ledger: { sessions: () => ledger, setLogin: (id, loginId) => { const s = ledger.find((x) => x.sessionId === id); if (s) s.loginId = loginId } },
  }
  const existing = () => [`${H}/home/claude`, `${H}/work/claude`, ...fs.readdirSync(`${H}/agents/ada`).map((n) => `${H}/agents/ada/${n}`)].filter((p) => fs.existsSync(p))
  const home = async (): Promise<MigrationHome> => ({
    os: 'linux', agentsDir: `${H}/agents`,
    logins: [{ id: 'home', label: 'Home', configDirs: dirs(`${H}/home`), signedIn: ['claude'] }, { id: 'work', label: 'Work', configDirs: dirs(`${H}/work`), signedIn: ['claude'] }],
    defaultLogin: 'home', agents: [{ id: 'ada', name: 'Ada', runtime: false, record: null }],
    spaces: [{ id: 'm', name: 'Main', main: true, agent: 'ada', login: 'work' }], sessions: ledger, chrome: true, existing: existing(), taken: [], held: [],
  })
  const runs = diskMigrationRuns({ root: `${H}/backups`, home: H, files: () => [], configFile: `${H}/config`, ledgerFile: `${H}/sessions.json`, spaceIdOf: () => null })
  // A run 0.26/0.27 wrote before it applied anything: the start applies it first.
  if (options.oldRun) {
    runs.create({ version: 1, stamp: '20261201T100000Z', appVersion: '0.27.0', at: '2026-12-01T10:00:00.000Z', mainSpace: 'm', decisions: {}, kind: 'migration',
      plan: { agents: [], held: [], ops: options.oldRun, orphans: [], problems: [], waits: [], notes: [] } })
  }
  return createRuntimeMigration({
    runs,
    effects, home, memory: null, appVersion: '0', now: () => new Date('2026-12-06T10:00:00.000Z'), running: () => false, log: () => {},
  })
}

describe('the runtime migration on real folders', () => {
  it("adopts one login's folders in place; a chat of another login stays where it is", async () => {
    const report = await migration().atStart()
    expect(report.problems).toEqual([])
    expect(report.state).toBe('applied')
    // The work login's folder stays where it is, with its sign-in and its chat; its missing CLI folders are made there.
    expect(fs.readFileSync(`${H}/work/claude/.credentials.json`, 'utf8')).toBe('WORK')
    expect(fs.existsSync(`${H}/work/claude/projects/-x/w1.jsonl`)).toBe(true)
    expect(fs.statSync(`${H}/work/codex`).isDirectory()).toBe(true)
    expect(fs.statSync(`${H}/work/qwen`).isDirectory()).toBe(true)
    // The chat that started on the home login stays there, with the home login's sign-in: the layout run shares it.
    expect(fs.existsSync(`${H}/work/claude/projects/-x/p1.jsonl`)).toBe(false)
    expect(fs.existsSync(`${H}/home/claude/projects/-x/p1.jsonl`)).toBe(true)
    expect(fs.readFileSync(`${H}/home/claude/.credentials.json`, 'utf8')).toBe('HOME')
    expect(fs.existsSync(`${H}/agents/ada/claude-config`)).toBe(false)
  })

  it('a run taken back after a failure leaves the folders as they were, and the next start applies', async () => {
    const before = tree(H)
    const failed = await migration({ failRecord: true }).atStart()
    expect(failed.state).toBe('failed')
    expect(tree(H)).toEqual(before)
    expect((await migration().atStart()).state).toBe('applied')
  })

  it("a 0.26/0.27 run's chat move that fails half-way is taken back too, with the folders it made", async () => {
    // the chat has a transcript and a folder of its own, in a project folder the target does not have
    fs.renameSync(`${H}/home/claude/projects/-x`, `${H}/home/claude/projects/-y`)
    write(`${H}/home/claude/projects/-y/p1/subagent.jsonl`)
    const move: MigrationOp = { op: 'move-session', sessionId: 's1', provider: 'claude', providerSessionId: 'p1', from: `${H}/home/claude`, to: `${H}/work/claude` }
    await migration({ failMoveOf: 'p1', oldRun: [move] }).atStart()
    // That run failed and was taken back: the chat is where it was, and nothing it made is left in the target.
    expect(fs.existsSync(`${H}/home/claude/projects/-y/p1.jsonl`)).toBe(true)
    expect(fs.existsSync(`${H}/home/claude/projects/-y/p1/subagent.jsonl`)).toBe(true)
    expect(fs.existsSync(`${H}/work/claude/projects/-y`)).toBe(false)
  })
})
