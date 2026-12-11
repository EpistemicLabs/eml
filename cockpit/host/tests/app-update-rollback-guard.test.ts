import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Going back to the previous version (app-update.ts): every version below 0.28.0-alpha.4 is refused on any home, with
// the backup made before the update as the way back; later versions need nothing. The installers refuse to put such a
// version into a home this version laid out (or one set up on it) by the same rule, with the same script.

const home = mkdtempSync(join(tmpdir(), 'cockpit-rollback-guard-test-'))
process.env.EML_COCKPIT_HOME = home
const configFile = join(home, 'config')
const writeConfig = (config: Record<string, unknown>) => writeFileSync(configFile, JSON.stringify({ token: 't', ...config }))
/** A run of the runtime migration in the home (backups/agent-runtime/<stamp>/plan.json): one ran here once. */
const writeRun = (dir: string) => {
  mkdirSync(join(dir, 'backups', 'agent-runtime', '20261206T100000Z'), { recursive: true })
  writeFileSync(join(dir, 'backups', 'agent-runtime', '20261206T100000Z', 'plan.json'), '{}')
}
const refused = (version: string) => `There is no way back to v${version} in the app. Go back by the backup made before the update: stop the cockpit, copy the files of snapshot/ in this version's first run in backups/agent-runtime/ back to where its files.json says, move this version's runs, subscriptions/ and chats/ out of the home, then install v${version} with the installer. The release notes of 0.28.0-alpha.4 have the steps.`

describe('the rollback guard', () => {
  let mods: typeof import('../src/app-update.js')
  beforeAll(async () => { mods = await import('../src/app-update.js') })
  beforeEach(() => {
    writeConfig({})
    rmSync(join(home, 'backups'), { recursive: true, force: true })
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('refuses every version below 0.28.0-alpha.4 on any home, naming the backup', () => {
    for (const version of ['0.25.3', '0.26.0', '0.27.1', '0.27.0-alpha.14', '0.28.0-alpha.1', '0.28.0-alpha.2', '0.28.0-alpha.3']) expect(mods.rollbackRefusal(version)).toBe(refused(version))
    writeRun(home)
    writeConfig({ mainUse: { claude: 'sub-aaaaaaaaaaaa', codex: null, qwen: null } })
    expect(mods.rollbackRefusal('0.27.1')).toBe(refused('0.27.1'))
  })

  it('lets a version with the subscription folders go', () => {
    for (const version of ['0.28.0-alpha.4', '0.28.0-alpha.5', '0.28.0-beta.1', '0.28.0', '0.29.0']) expect(mods.rollbackRefusal(version)).toBeNull()
  })

  it('says so in the update status before the click', () => {
    mkdirSync(join(home, 'app', 'versions', '0.27.0-alpha.14', 'node_modules', 'eml-cockpit'), { recursive: true })
    writeFileSync(join(home, 'app', 'update.json'), JSON.stringify({ previous: '0.27.0-alpha.14' }))
    expect(mods.readAppUpdateStatus()).toMatchObject({ rollbackBlocked: refused('0.27.0-alpha.14'), canRollback: false })
  })
})

describe("the installers' check", () => {
  const scripts = resolve(__dirname, '../../../scripts')
  // The check as each installer carries it: install.sh in older_version_refusal, install.ps1 in $olderVersionCheck.
  const sh = /older_version_refusal\(\) \{\n  node -e '\n([\s\S]*?)\n' "\$1" "\$2"\n\}/.exec(readFileSync(join(scripts, 'install.sh'), 'utf8'))?.[1] ?? ''
  const ps1 = /\$olderVersionCheck = @'\r?\n([\s\S]*?)\r?\n'@/.exec(readFileSync(join(scripts, 'install.ps1'), 'utf8'))?.[1] ?? ''

  it('is the same script in install.sh and install.ps1', () => {
    expect(sh).toContain('process.argv')
    expect(ps1.replace(/\r\n/g, '\n')).toBe(sh)
  })

  const root = (dir: string) => join(dir, 'backups', 'agent-runtime')
  const summary = (dir: string, state: Record<string, unknown>) => {
    mkdirSync(root(dir), { recursive: true })
    writeFileSync(join(root(dir), 'state.json'), JSON.stringify(state))
  }
  const homeWith = (config: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), 'install-check-'))
    writeFileSync(join(dir, 'config'), JSON.stringify(config))
    return dir
  }

  for (const [name, refusal] of [
    // install.sh runs its function; install.ps1 runs its script with the node it brings (as `node -e <script> <home> <v>`).
    ['install.sh', (dir: string, version: string): string => execFileSync('bash', ['-c', `eval "$(sed -n '/^older_version_refusal()/,/^}/p' "$0")"; older_version_refusal "$1" "$2" && echo ok || true`, join(scripts, 'install.sh'), dir, version], { encoding: 'utf8' }).trim()],
    ['install.ps1', (dir: string, version: string): string => {
      try { return (execFileSync(process.execPath, ['-e', ps1, dir, version], { encoding: 'utf8' }).trim() || 'ok') } catch (err) { return String((err as { stdout?: string }).stdout ?? '').trim() }
    }],
  ] as const) {
    describe(name, () => {
      it('refuses below 0.26 on a home the runtime model touched, also one set up on the newer version or not marked yet', () => {
        const dir = homeWith({ mainUse: { claude: 'sub-aaaaaaaaaaaa', codex: null, qwen: null } })
        expect(refusal(dir, '0.25.3')).toBe('There is no way back below 0.26; restore the home from a backup made before the update.')
        const migrated = homeWith({})
        summary(migrated, { state: 'applied', inProgress: false })
        expect(refusal(migrated, '0.25.3')).toMatch(/no way back below 0.26/)
        // A fresh home of a version with the model, before anything marked it: an agent's record, or its config entry.
        const recorded = homeWith({})
        mkdirSync(join(recorded, 'agents', 'ada'), { recursive: true })
        writeFileSync(join(recorded, 'agents', 'ada', 'agent.json'), '{}')
        expect(refusal(recorded, '0.25.3')).toMatch(/no way back below 0.26/)
        expect(refusal(homeWith({ agents: [{ id: 'ada', token: 't', runtime: true }] }), '0.25.3')).toMatch(/no way back below 0.26/)
        // A home the model never touched, or none at all: an older version installs.
        expect(refusal(homeWith({ agents: [{ id: 'ada', token: 't' }] }), '0.25.3')).toBe('ok')
        expect(refusal(homeWith({}), '0.25.3')).toBe('ok')
        expect(refusal(mkdtempSync(join(tmpdir(), 'install-check-')), '0.25.3')).toBe('ok')
      })

      it('refuses every version below 0.28.0-alpha.4 on a home this version laid out, naming the backup', () => {
        const dir = homeWith({})
        summary(dir, { state: 'applied', inProgress: false, spaceSubscriptions: true })
        for (const version of ['0.27.1', '0.28.0-alpha.1', '0.28.0-alpha.2', '0.28.0-alpha.3']) expect(refusal(dir, version)).toBe(`There is no way back to v${version} on this home: it runs on one folder per subscription. Go back by the backup made before the update: the release notes of 0.28.0-alpha.4 have the steps.`)
        // Cut off in the middle of the layout run: refused the same way.
        summary(dir, { state: 'applied', inProgress: true, spaceSubscriptions: true })
        expect(refusal(dir, '0.27.1')).toMatch(/Go back by the backup made before the update/)
        for (const version of ['0.28.0-alpha.4', '0.28.0', '0.29.1']) expect(refusal(dir, version)).toBe('ok')
      })

      it('refuses every version below 0.28.0-alpha.4 on a home with subscription folders, shared chats or a layout run, also without a summary', () => {
        const message = (version: string) => `There is no way back to v${version} on this home: it runs on one folder per subscription. Go back by the backup made before the update: the release notes of 0.28.0-alpha.4 have the steps.`
        const folders = homeWith({})
        mkdirSync(join(folders, 'subscriptions', 'sub-aaaaaaaaaaaa', 'claude-config'), { recursive: true })
        expect(refusal(folders, '0.27.1')).toBe(message('0.27.1'))
        const chats = homeWith({})
        mkdirSync(join(chats, 'chats', 'claude'), { recursive: true })
        expect(refusal(chats, '0.28.0-alpha.1')).toBe(message('0.28.0-alpha.1'))
        const run = homeWith({})
        mkdirSync(join(root(run), '20261210T100000Z'), { recursive: true })
        writeFileSync(join(root(run), '20261210T100000Z', 'plan.json'), JSON.stringify({ kind: 'subscription-folders' }))
        expect(refusal(run, '0.26.0')).toBe(message('0.26.0'))
        expect(refusal(run, '0.28.0-alpha.4')).toBe('ok')
      })

      it('refuses 0.26/0.27 while a run of an older version is unfinished, and lets them go on a home it migrated', () => {
        const dir = homeWith({})
        summary(dir, { state: 'applied', inProgress: true })
        expect(refusal(dir, '0.27.1')).toMatch(/unfinished/)
        summary(dir, { state: 'applied', inProgress: false })
        expect(refusal(dir, '0.27.1')).toBe('ok')
      })

      it('refuses every version below 0.28.0-alpha.4 on a home set up on the newer version', () => {
        const fresh = homeWith({ mainUse: { claude: null, codex: null, qwen: null } })
        expect(refusal(fresh, '0.26.0')).toMatch(/Go back by the backup made before the update/)
        expect(refusal(fresh, '0.28.0-alpha.1')).toMatch(/Go back by the backup made before the update/)
        expect(refusal(fresh, '0.28.0-alpha.4')).toBe('ok')
        // A home an older version migrated, whose spaces chose since: not one set up on the newer version.
        const migrated = homeWith({ mainUse: { claude: 'sub-token00001', codex: null, qwen: null } })
        writeRun(migrated)
        summary(migrated, { state: 'applied', inProgress: false })
        expect(refusal(migrated, '0.27.1')).toBe('ok')
      })
    })
  }
})

describe("the installer's runtime check", () => {
  const script = resolve(__dirname, '../../../scripts/install.sh')
  const applied = (dir: string): string => execFileSync('bash', ['-c', `eval "$(sed -n '/^runtime_migration_applied()/,/^}/p' "$0")"; runtime_migration_applied "$1" && echo yes || echo no`, script, dir], { encoding: 'utf8' }).trim()
  const root = (dir: string) => join(dir, 'backups', 'agent-runtime')
  const summary = (dir: string, state: Record<string, unknown>) => {
    mkdirSync(root(dir), { recursive: true })
    writeFileSync(join(root(dir), 'state.json'), JSON.stringify(state))
  }

  it("reads the migration's summary: applied, held or in progress is a changed home", () => {
    const dir = mkdtempSync(join(tmpdir(), 'install-check-'))
    expect(applied(dir)).toBe('no')
    summary(dir, { state: 'applied', inProgress: false, userUndone: false })
    expect(applied(dir)).toBe('yes')
    summary(dir, { state: 'held', inProgress: false, userUndone: false })
    expect(applied(dir)).toBe('yes')
    summary(dir, { state: 'undone', inProgress: true, userUndone: true })
    expect(applied(dir)).toBe('yes')
    summary(dir, { state: 'undone', inProgress: false, userUndone: true })
    expect(applied(dir)).toBe('no')
    summary(dir, { state: 'failed', inProgress: false, userUndone: false })
    expect(applied(dir)).toBe('no')
  })

  it('takes a run without a summary as in progress', () => {
    const dir = mkdtempSync(join(tmpdir(), 'install-check-'))
    mkdirSync(join(root(dir), '20261206T100000Z'), { recursive: true })
    writeFileSync(join(root(dir), '20261206T100000Z', 'plan.json'), '{}')
    expect(applied(dir)).toBe('yes')
  })
})
