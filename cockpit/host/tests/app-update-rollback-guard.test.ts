import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Going back to the previous version (app-update.ts) on a home the runtime migration changed:
//   below 0.26   always refused, no undo tried, also on a home set up on this version;
//   0.26/0.27    the step to subscriptions per space is undone first; refused while a run is unfinished, and on a home
//                set up on this version (it chose per space, with nothing to undo);
//   0.28 on      nothing to do.
// The installers refuse to put such a version into such a home by the same rules.

const home = mkdtempSync(join(tmpdir(), 'cockpit-rollback-guard-test-'))
process.env.EML_COCKPIT_HOME = home
const configFile = join(home, 'config')
const writeConfig = (config: Record<string, unknown>) => writeFileSync(configFile, JSON.stringify({ token: 't', ...config }))
const NO_UNDO = async () => { throw new Error('must not run') }

describe('the rollback guard', () => {
  let mods: typeof import('../src/app-update.js')
  beforeAll(async () => { mods = await import('../src/app-update.js') })
  beforeEach(() => writeConfig({}))
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('refuses a version below 0.26 without trying an undo, also on a home set up on this version', async () => {
    const sentence = 'There is no way back below 0.26; restore the home from a backup made before the update.'
    await expect(mods.beforeRollback('0.25.3', { state: () => 'applied', hasSpaceSubscriptions: () => true, undo: NO_UNDO })).rejects.toThrow(sentence)
    writeConfig({ mainUse: { claude: 'sub-aaaaaaaaaaaa', codex: null, qwen: null } })
    await expect(mods.beforeRollback('0.25.3', { state: () => 'clean', hasSpaceSubscriptions: () => false, undo: NO_UNDO })).rejects.toThrow(sentence)
    expect(mods.rollbackRefusal('0.25.3', undefined)).toBe(sentence)
  })

  it('undoes the step first for 0.27 on a migrated home, then goes', async () => {
    let applied = true
    await mods.beforeRollback('0.27.1', { state: () => 'applied', hasSpaceSubscriptions: () => applied, undo: async () => { applied = false } })
    expect(applied).toBe(false)
  })

  it('refuses when the undo leaves the step in force', async () => {
    await expect(mods.beforeRollback('0.27.1', { state: () => 'applied', hasSpaceSubscriptions: () => true, undo: async () => {} }))
      .rejects.toThrow(/could not be undone completely/)
  })

  it('refuses 0.27 on a home set up on this version: it chose per space and has nothing to undo', async () => {
    writeConfig({ spaces: [{ token: 'x', use: { claude: 'sub-aaaaaaaaaaaa', codex: null, qwen: null } }] })
    const guard = { state: () => 'clean' as const, hasSpaceSubscriptions: () => false, undo: NO_UNDO }
    await expect(mods.beforeRollback('0.27.1', guard)).rejects.toThrow(/restore the home from a backup made before the update/)
    expect(mods.rollbackRefusal('0.27.1', guard)).toMatch(/nothing to undo/)
  })

  it('refuses 0.26 while a run is unfinished', async () => {
    const guard = { state: () => 'unfinished' as const, hasSpaceSubscriptions: () => true, undo: NO_UNDO }
    await expect(mods.beforeRollback('0.26.0', guard)).rejects.toThrow(/in the middle of a run/)
  })

  it('needs nothing for a version with the model, or a clean home', async () => {
    await expect(mods.beforeRollback('0.28.0-alpha.1', { state: () => 'unfinished', hasSpaceSubscriptions: () => true, undo: NO_UNDO })).resolves.toBeUndefined()
    await expect(mods.beforeRollback('0.27.1', { state: () => 'clean', hasSpaceSubscriptions: () => false, undo: NO_UNDO })).resolves.toBeUndefined()
  })
})

describe("the installers' check", () => {
  const script = resolve(__dirname, '../../../scripts/install.sh')
  const refusal = (dir: string, version: string): string => execFileSync('bash', ['-c', `source <(sed -n '/^older_version_refusal()/,/^}/p' "$0"); older_version_refusal "$1" "$2" && echo ok || true`, script, dir, version], { encoding: 'utf8' }).trim()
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

  it('refuses below 0.26 on a home the runtime model touched, also one set up on the newer version', () => {
    const dir = homeWith({ mainUse: { claude: 'sub-aaaaaaaaaaaa', codex: null, qwen: null } })
    expect(refusal(dir, '0.25.3')).toBe('There is no way back below 0.26; restore the home from a backup made before the update.')
    const migrated = homeWith({})
    summary(migrated, { state: 'applied', inProgress: false, userUndone: false })
    expect(refusal(migrated, '0.25.3')).toMatch(/no way back below 0.26/)
    // A home the model never touched, or none at all: an older version installs.
    expect(refusal(homeWith({}), '0.25.3')).toBe('ok')
    expect(refusal(mkdtempSync(join(tmpdir(), 'install-check-')), '0.25.3')).toBe('ok')
  })

  it('refuses 0.26/0.27 on a home on subscriptions per space until the step is undone, and while a run is unfinished', () => {
    const dir = homeWith({})
    summary(dir, { state: 'applied', inProgress: false, userUndone: false, spaceSubscriptions: true })
    expect(refusal(dir, '0.27.1')).toMatch(/undo that/)
    summary(dir, { state: 'applied', inProgress: true, userUndone: false })
    expect(refusal(dir, '0.27.1')).toMatch(/unfinished/)
    summary(dir, { state: 'applied', inProgress: false, userUndone: false })
    expect(refusal(dir, '0.27.1')).toBe('ok')
    expect(refusal(homeWith({ spaces: [{ token: 'x', use: { claude: null, codex: null, qwen: null } }] }), '0.26.0')).toMatch(/restore a backup/)
    expect(refusal(dir, '0.28.0')).toBe('ok')
  })
})

describe("the installer's runtime check", () => {
  const script = resolve(__dirname, '../../../scripts/install.sh')
  const applied = (dir: string): string => execFileSync('bash', ['-c', `source <(sed -n '/^runtime_migration_applied()/,/^}/p' "$0"); runtime_migration_applied "$1" && echo yes || echo no`, script, dir], { encoding: 'utf8' }).trim()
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
