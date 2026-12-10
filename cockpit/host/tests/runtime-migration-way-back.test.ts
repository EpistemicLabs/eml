import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

// The way back from this version, as the release notes and the refusals say it (no code does it): stop the cockpit;
// copy every file of the snapshot of the first run this version made in backups/agent-runtime/ back to where its
// files.json says; move subscriptions.json aside when the snapshot has none; move this version's runs, state.json,
// subscriptions/ and chats/ out of the home; install the older version with the installer. Checked here on disk for a
// 0.27 home: afterwards its files are as 0.27 left them, and the installer lets 0.27 in. Running 0.27 itself is not
// part of this test.

// paths.ts reads the home at import time — set it before loading the modules.
const home = fs.mkdtempSync(join(tmpdir(), 'cockpit-way-back-test-'))
process.env.EML_COCKPIT_HOME = home
const aside = fs.mkdtempSync(join(tmpdir(), 'cockpit-way-back-aside-'))
afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(aside, { recursive: true, force: true })
})

const write = (file: string, text: string) => {
  fs.mkdirSync(join(file, '..'), { recursive: true })
  fs.writeFileSync(file, text)
}
/** Every file of the home with its content, but the summary the next start writes again. */
const tree = (): Record<string, string> => {
  const out: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (relative(home, file) !== join('backups', 'agent-runtime', 'state.json')) out[relative(home, file)] = fs.readFileSync(file, 'utf8')
    }
  }
  walk(home)
  return out
}

describe('the way back to 0.27 by the backup made before the update', () => {
  it('puts the files back as 0.27 left them, and the installer lets 0.27 in', async () => {
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { writeAgentRuntime } = await import('../src/infrastructure/agent-records.js')
    const { hostRuntimeMigration } = await import('../src/runtime-migration-host.js')

    // A home 0.27 migrated: ada on her own folders, signed in to Claude Code there, with one chat; 0.27's base run.
    const main = join(home, 'agents', 'ada', 'claude-config')
    write(join(main, '.credentials.json'), 'secret')
    write(join(main, '.claude.json'), '{"projects":{}}')
    write(join(main, 'projects', 'p', 'c1.jsonl'), '{"type":"user"}\n')
    writeAgentRuntime({ ...newAgentRecord({ agentId: 'ada', folder: join(home, 'agents', 'ada'), skills: 'all', use: { claude: 'own', codex: null, qwen: null } }), login: 'home' })
    write(join(home, 'config'), JSON.stringify({ token: 'main-token', agent: 'ada', agents: [{ id: 'ada', token: 'ada-token', runtime: true }] }))
    write(join(home, 'sessions.json'), JSON.stringify({ sessions: { c1: { provider: 'claude', providerSessionId: 'c1', loginId: 'home' } } }))
    const base = join(home, 'backups', 'agent-runtime', '20261201T100000Z')
    write(join(base, 'plan.json'), JSON.stringify({ version: 1, stamp: '20261201T100000Z', appVersion: '0.27.0', at: '2026-12-01T10:00:00.000Z', mainSpace: null, plan: { agents: [], held: [], ops: [], orphans: [], problems: [], waits: [], notes: [] }, decisions: {}, kind: 'migration' }))
    write(join(base, 'journal.jsonl'), '{"mark":"applying","at":"2026-12-01T10:00:00.000Z"}\n{"mark":"applied","at":"2026-12-01T10:00:00.000Z"}\n')
    const before = tree()

    // This version's start lays the home out.
    const sessions = [{ sessionId: 'c1', provider: 'claude' as const, providerSessionId: 'c1', spaceId: null }]
    const report = await hostRuntimeMigration({ ledger: { list: () => sessions, setLoginId: () => {} }, log: () => {}, running: () => false }).atStart()
    expect(report.state).toBe('applied')
    expect(fs.existsSync(join(home, 'subscriptions'))).toBe(true)
    expect(JSON.parse(fs.readFileSync(join(home, 'config'), 'utf8')).mainUse).toBeTruthy()

    // The way back.
    const runsDir = join(home, 'backups', 'agent-runtime')
    const runs = fs.readdirSync(runsDir).filter((name) => fs.existsSync(join(runsDir, name, 'plan.json'))).sort()
    const ours = runs.filter((name) => !(JSON.parse(fs.readFileSync(join(runsDir, name, 'plan.json'), 'utf8')) as { appVersion: string }).appVersion.startsWith('0.27'))
    expect(ours.length).toBeGreaterThan(0)
    const snapshot = join(runsDir, ours[0], 'snapshot')
    const files = JSON.parse(fs.readFileSync(join(snapshot, 'files.json'), 'utf8')) as string[]
    for (const file of files) fs.copyFileSync(join(snapshot, relative(home, file)), file)
    if (!files.includes(join(home, 'subscriptions.json')) && fs.existsSync(join(home, 'subscriptions.json'))) fs.renameSync(join(home, 'subscriptions.json'), join(aside, 'subscriptions.json'))
    for (const name of ours) fs.renameSync(join(runsDir, name), join(aside, name))
    fs.renameSync(join(runsDir, 'state.json'), join(aside, 'state.json'))
    for (const name of ['subscriptions', 'chats']) fs.renameSync(join(home, name), join(aside, name))

    expect(tree()).toEqual(before)
    const script = resolve(__dirname, '../../../scripts/install.sh')
    const refusal = execFileSync('bash', ['-c', `source <(sed -n '/^older_version_refusal()/,/^}/p' "$0"); older_version_refusal "$1" "$2" && echo ok || true`, script, home, '0.27.0'], { encoding: 'utf8' }).trim()
    expect(refusal).toBe('ok')
  })
})
