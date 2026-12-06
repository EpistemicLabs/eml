import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Going back to the previous version (app-update.ts) once the agent runtime migration is applied: a version that does
// not know the agents' own runtimes gets the home back as it was (the undo runs first), or the way back is refused.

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
    let undone = 0
    await mods.beforeRollback('0.26.0', { applied: () => true, undo: async () => { undone += 1 } })
    expect(undone).toBe(1)
  })

  it('refuses with the reason when the undo cannot run', async () => {
    await expect(mods.beforeRollback('0.26.0', { applied: () => true, undo: async () => { throw new Error('Sessions are running. Stop them first.') } }))
      .rejects.toThrow(/v0\.26\.0 does not know the agents' own runtimes.*Sessions are running/)
  })

  it('needs nothing when the migration is not applied, or the previous version knows the model', async () => {
    const undo = async () => { throw new Error('must not run') }
    await expect(mods.beforeRollback('0.26.0', { applied: () => false, undo })).resolves.toBeUndefined()
    await expect(mods.beforeRollback('0.27.1', { applied: () => true, undo })).resolves.toBeUndefined()
  })
})
