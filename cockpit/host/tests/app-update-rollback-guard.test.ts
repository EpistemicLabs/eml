import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Going back to the previous version (app-update.ts) on a home the runtime migration changed:
//   below 0.26   always refused, no undo tried, also on a home set up on this version;
//   0.26/0.27    the steps are undone first, the layout run before alpha.1's step to account folders; refused while a run
//                is unfinished, and on a home set up on this version (mainUse, and no migration run ever: nothing to undo);
//   0.28 up to alpha.1   the layout run (one folder per subscription) is undone first, alpha.1's step stays;
//   later        nothing to do.
// The installers refuse to put such a version into such a home by the same rules, with the same script.

const home = mkdtempSync(join(tmpdir(), 'cockpit-rollback-guard-test-'))
process.env.EML_COCKPIT_HOME = home
const configFile = join(home, 'config')
const writeConfig = (config: Record<string, unknown>) => writeFileSync(configFile, JSON.stringify({ token: 't', ...config }))
const NO_UNDO = async () => { throw new Error('must not run') }
/** A run of the runtime migration in the home (backups/agent-runtime/<stamp>/plan.json): one ran here once. */
const writeRun = (dir: string) => {
  mkdirSync(join(dir, 'backups', 'agent-runtime', '20261206T100000Z'), { recursive: true })
  writeFileSync(join(dir, 'backups', 'agent-runtime', '20261206T100000Z', 'plan.json'), '{}')
}

describe('the rollback guard', () => {
  let mods: typeof import('../src/app-update.js')
  beforeAll(async () => { mods = await import('../src/app-update.js') })
  const afterTest: Array<() => void> = []
  afterEach(() => { for (const done of afterTest.splice(0)) done() })
  beforeEach(() => {
    writeConfig({})
    rmSync(join(home, 'backups'), { recursive: true, force: true })
  })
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

  it('refuses 0.27 on a home set up on this version: it picks per space, no migration ever ran, nothing to undo', async () => {
    writeConfig({ mainUse: { claude: 'sub-aaaaaaaaaaaa', codex: null, qwen: null } })
    const guard = { state: () => 'clean' as const, hasSpaceSubscriptions: () => false, undo: NO_UNDO }
    await expect(mods.beforeRollback('0.27.1', guard)).rejects.toThrow(/restore the home from a backup made before the update/)
    expect(mods.rollbackRefusal('0.27.1', guard)).toMatch(/nothing to undo/)
  })

  it('goes back to 0.27 after the undo, also when spaces made since keep a choice, and on a retry', async () => {
    writeRun(home)
    // The undo reset what the run added; a space made since on a setup-token keeps its choice.
    writeConfig({ spaces: [{ token: 'x', use: { claude: 'sub-token00001', codex: null, qwen: null } }] })
    let applied = true
    const guard = { state: () => (applied ? 'applied' as const : 'clean' as const), hasSpaceSubscriptions: () => applied, undo: async () => { applied = false } }
    await mods.beforeRollback('0.27.1', guard)
    expect(applied).toBe(false)
    // The switch failed after the undo, say; the user clicks again.
    expect(mods.rollbackRefusal('0.27.1', guard)).toBeNull()
    await expect(mods.beforeRollback('0.27.1', guard)).resolves.toBeUndefined()
    // The main space had a choice before the run too: a home that ran the migration is not one set up on this version.
    writeConfig({ mainUse: { claude: 'sub-token00001', codex: null, qwen: null } })
    expect(mods.rollbackRefusal('0.27.1', guard)).toBeNull()
  })

  it('refuses 0.26 while a run is unfinished', async () => {
    const guard = { state: () => 'unfinished' as const, hasSpaceSubscriptions: () => true, undo: NO_UNDO }
    await expect(mods.beforeRollback('0.26.0', guard)).rejects.toThrow(/in the middle of a run/)
  })

  describe('the update status says so before the click', () => {
    const previous = (version: string) => {
      mkdirSync(join(home, 'app', 'versions', version, 'node_modules', 'eml-cockpit'), { recursive: true })
      writeFileSync(join(home, 'app', 'update.json'), JSON.stringify({ previous: version }))
    }
    const CLEAN = { state: () => 'clean' as const, hasSpaceSubscriptions: () => false, undo: NO_UNDO }

    it('0.25.x: no way back below 0.26', () => {
      previous('0.25.3')
      expect(mods.readAppUpdateStatus(CLEAN).rollbackBlocked).toBe('There is no way back below 0.26; restore the home from a backup made before the update.')
    })

    it('0.27.x with an unfinished run', () => {
      previous('0.27.0-alpha.1')
      expect(mods.readAppUpdateStatus({ state: () => 'unfinished', hasSpaceSubscriptions: () => true, undo: NO_UNDO }).rollbackBlocked).toMatch(/in the middle of a run/)
    })

    it('0.27.x on a home set up on this version', () => {
      previous('0.27.0-alpha.1')
      writeConfig({ mainUse: { claude: 'sub-aaaaaaaaaaaa', codex: null, qwen: null } })
      expect(mods.readAppUpdateStatus(CLEAN).rollbackBlocked).toMatch(/nothing to undo/)
    })
  })

  it('undoes the layout run first for alpha.1, and only that one, then goes', async () => {
    let folders = true
    const undone: string[] = []
    await mods.beforeRollback('0.28.0-alpha.1', {
      state: () => 'applied', hasSpaceSubscriptions: () => true, hasSubscriptionFolders: () => folders,
      undo: NO_UNDO, undoFolders: async () => { undone.push('folders'); folders = false },
    })
    expect(undone).toEqual(['folders'])
  })

  it('refuses alpha.1 when the layout run stays in force, and while a run is unfinished', async () => {
    await expect(mods.beforeRollback('0.28.0-alpha.1', { state: () => 'applied', hasSpaceSubscriptions: () => true, hasSubscriptionFolders: () => true, undo: NO_UNDO, undoFolders: async () => {} }))
      .rejects.toThrow(/could not be undone completely/)
    await expect(mods.beforeRollback('0.28.0-alpha.1', { state: () => 'unfinished', hasSpaceSubscriptions: () => true, hasSubscriptionFolders: () => true, undo: NO_UNDO, undoFolders: NO_UNDO }))
      .rejects.toThrow(/in the middle of a run/)
  })

  it('goes back to alpha.1 on a home set up on alpha.1 whose layout run did not stay: its account folders are there', async () => {
    const { fileSubscriptionStore } = await import('../src/infrastructure/subscription-store.js')
    const store = fileSubscriptionStore(join(home, 'subscriptions.json'))
    const sub = store.add({ cli: 'claude', kind: 'signin', name: 'Work', label: null, who: null }, {})
    writeConfig({ agent: 'ada', mainUse: { claude: sub.id, codex: null, qwen: null } })
    const guard = { state: () => 'clean' as const, hasSpaceSubscriptions: () => false, hasSubscriptionFolders: () => false, undo: NO_UNDO, undoFolders: NO_UNDO }
    mkdirSync(join(home, 'agents', 'ada', 'accounts', sub.id, 'claude-config'), { recursive: true })
    try {
      expect(mods.rollbackRefusal('0.28.0-alpha.1', guard)).toBeNull()
      rmSync(join(home, 'agents'), { recursive: true, force: true })
      expect(mods.rollbackRefusal('0.28.0-alpha.1', guard)).toMatch(/nothing to undo/)
    } finally {
      store.remove(sub.id)
      rmSync(join(home, 'agents'), { recursive: true, force: true })
    }
  })

  it('refuses alpha.1 on a home with choices and nothing to undo: alpha.1 finds no account folders for them', async () => {
    const { fileSubscriptionStore } = await import('../src/infrastructure/subscription-store.js')
    const store = fileSubscriptionStore(join(home, 'subscriptions.json'))
    const sub = store.add({ cli: 'claude', kind: 'signin', name: 'Work', label: null, who: null }, {})
    afterTest.push(() => store.remove(sub.id))
    writeConfig({ agent: 'ada', mainUse: { claude: sub.id, codex: null, qwen: null } })
    const guard = { state: () => 'clean' as const, hasSpaceSubscriptions: () => false, hasSubscriptionFolders: () => false, undo: NO_UNDO, undoFolders: NO_UNDO }
    await expect(mods.beforeRollback('0.28.0-alpha.1', guard)).rejects.toThrow('v0.28.0-alpha.1 keeps each space\'s sign-in in account folders this home does not have, and there is nothing to undo; restore the home from a backup made before the update.')
    expect(mods.rollbackRefusal('0.28.0-alpha.1', guard)).toMatch(/nothing to undo/)
    // alpha.1's own step in force: its account folders are there.
    expect(mods.rollbackRefusal('0.28.0-alpha.1', { ...guard, state: () => 'applied' as const, hasSpaceSubscriptions: () => true })).toBeNull()
  })

  it('refuses alpha.1 when the undo of the layout run fails, with why', async () => {
    const guard = { state: () => 'applied' as const, hasSpaceSubscriptions: () => true, hasSubscriptionFolders: () => true, undo: NO_UNDO, undoFolders: async () => { throw new Error('sessions are running') } }
    await expect(mods.beforeRollback('0.28.0-alpha.1', guard)).rejects.toThrow('v0.28.0-alpha.1 does not know one folder per subscription, and that move could not be undone: sessions are running')
  })

  it('needs nothing for a version with the subscription folders, or a clean home', async () => {
    await expect(mods.beforeRollback('0.28.0-alpha.2', { state: () => 'unfinished', hasSpaceSubscriptions: () => true, hasSubscriptionFolders: () => true, undo: NO_UNDO, undoFolders: NO_UNDO })).resolves.toBeUndefined()
    await expect(mods.beforeRollback('0.28.0-alpha.1', { state: () => 'clean', hasSpaceSubscriptions: () => false, hasSubscriptionFolders: () => false, undo: NO_UNDO, undoFolders: NO_UNDO })).resolves.toBeUndefined()
    await expect(mods.beforeRollback('0.27.1', { state: () => 'clean', hasSpaceSubscriptions: () => false, undo: NO_UNDO })).resolves.toBeUndefined()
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
    ['install.sh', (dir: string, version: string): string => execFileSync('bash', ['-c', `source <(sed -n '/^older_version_refusal()/,/^}/p' "$0"); older_version_refusal "$1" "$2" && echo ok || true`, join(scripts, 'install.sh'), dir, version], { encoding: 'utf8' }).trim()],
    ['install.ps1', (dir: string, version: string): string => {
      try { return (execFileSync(process.execPath, ['-e', ps1, dir, version], { encoding: 'utf8' }).trim() || 'ok') } catch (err) { return String((err as { stdout?: string }).stdout ?? '').trim() }
    }],
  ] as const) {
    describe(name, () => {
      it('refuses below 0.26 on a home the runtime model touched, also one set up on the newer version or not marked yet', () => {
        const dir = homeWith({ mainUse: { claude: 'sub-aaaaaaaaaaaa', codex: null, qwen: null } })
        expect(refusal(dir, '0.25.3')).toBe('There is no way back below 0.26; restore the home from a backup made before the update.')
        const migrated = homeWith({})
        summary(migrated, { state: 'applied', inProgress: false, userUndone: false })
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

      it('refuses 0.26/0.27 on a home on subscriptions per space until the step is undone, and while a run is unfinished', () => {
        const dir = homeWith({})
        summary(dir, { state: 'applied', inProgress: false, userUndone: false, spaceSubscriptions: true })
        expect(refusal(dir, '0.27.1')).toMatch(/undo that/)
        summary(dir, { state: 'applied', inProgress: true, userUndone: false })
        expect(refusal(dir, '0.27.1')).toMatch(/unfinished/)
        summary(dir, { state: 'applied', inProgress: false, userUndone: false })
        expect(refusal(dir, '0.27.1')).toBe('ok')
        expect(refusal(dir, '0.28.0')).toBe('ok')
      })

      it('refuses 0.26/0.27 on a home set up on the newer version, never on one whose step was undone', () => {
        const fresh = homeWith({ mainUse: { claude: null, codex: null, qwen: null } })
        expect(refusal(fresh, '0.26.0')).toMatch(/restore a backup/)
        // The undo the refusal asked for: a run in the home, spaces made since keep their choices.
        const undone = homeWith({ mainUse: { claude: 'sub-token00001', codex: null, qwen: null }, spaces: [{ token: 'x', use: { claude: 'sub-token00001', codex: null, qwen: null } }] })
        writeRun(undone)
        summary(undone, { state: 'applied', inProgress: false, userUndone: false })
        expect(refusal(undone, '0.27.1')).toBe('ok')
        expect(refusal(homeWith({ spaces: [{ token: 'x', use: { claude: null, codex: null, qwen: null } }] }), '0.27.1')).toBe('ok')
      })
    })
  }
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
