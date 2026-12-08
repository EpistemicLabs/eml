import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Going back to the previous version (app-update.ts) once the agent runtime migration is applied: a version that does
// not know the agents' own runtimes gets the home back as it was (the undo runs first), or the way back is refused.
// The installer refuses to put such a version into a home the migration changed.

const home = mkdtempSync(join(tmpdir(), 'cockpit-rollback-guard-test-'))
process.env.EML_COCKPIT_HOME = home

const install = (version: string, knows: boolean) => {
  const dist = join(home, 'app', 'versions', version, 'node_modules', 'eml-cockpit', 'dist', 'domain')
  mkdirSync(dist, { recursive: true })
  if (knows) writeFileSync(join(dist, 'runtime-migration.js'), '')
}

describe('the rollback guard of the runtime migration', () => {
  let mods: typeof import('../src/app-update.js')
  beforeAll(async () => {
    mods = await import('../src/app-update.js')
    install('0.26.0', false)
    install('0.27.1', true)
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('runs the undo before going back to a version without the runtime model', async () => {
    let state: 'applied' | 'clean' = 'applied'
    await mods.beforeRollback('0.26.0', { state: () => state, undo: async () => { state = 'clean' } })
    expect(state).toBe('clean')
  })

  it('refuses with the reason when the undo cannot run, or leaves the home unclean', async () => {
    await expect(mods.beforeRollback('0.26.0', { state: () => 'applied', undo: async () => { throw new Error('Sessions are running. Stop them first.') } }))
      .rejects.toThrow(/v0\.26\.0 does not know the agents' own runtimes.*Sessions are running/)
    await expect(mods.beforeRollback('0.26.0', { state: () => 'applied', undo: async () => {} }))
      .rejects.toThrow(/v0\.26\.0 does not know the agents' own runtimes/)
  })

  it('undoes only space subscriptions for an older runtime-aware version', async () => {
    let applied = true
    const guard = { state: () => 'applied' as const, hasSpaceSubscriptions: () => applied, undo: async () => { applied = false } }
    await expect(mods.beforeRollback('0.26.0', guard)).rejects.toThrow(/Restore a backup/)
    expect(applied).toBe(true)
    await mods.beforeRollback('0.27.1', guard)
    expect(applied).toBe(false)
  })

  it('refuses while a run is unfinished', async () => {
    const undo = async () => { throw new Error('must not run') }
    await expect(mods.beforeRollback('0.26.0', { state: () => 'unfinished', undo })).rejects.toThrow(/in the middle of a run/)
  })

  it('needs nothing when the home is clean, or the previous version knows the model', async () => {
    const undo = async () => { throw new Error('must not run') }
    await expect(mods.beforeRollback('0.26.0', { state: () => 'clean', undo })).resolves.toBeUndefined()
    await expect(mods.beforeRollback('0.27.1', { state: () => 'unfinished', undo })).resolves.toBeUndefined()
  })
})

describe("the installer's check", () => {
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
