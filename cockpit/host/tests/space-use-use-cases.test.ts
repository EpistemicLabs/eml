import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { createSpaceUse, settleSpaceSwitch, type SpaceSwitchIntent, type SpaceUseDeps } from '../src/application/space-use.js'
import type { SpaceSession } from '../src/application/agents.js'
import type { SpaceUse } from '../src/domain/space-use.js'
import { diskTranscripts } from '../src/infrastructure/session-transcripts.js'

// A space switches what its CLIs run on: the config keeps the choice and the space opens again on it. No chat moves:
// every subscription folder of a CLI links the same chat folders (infrastructure/subscription-folders.ts). A switch
// alpha.1 left half done (its intent on disk) is still settled at the next start.

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const NONE: SpaceUse = { claude: null, codex: null, qwen: null }
const SUB_A = 'sub-aaaaaaaaaaaa'
const SUB_B = 'sub-bbbbbbbbbbbb'
const SUB_T = 'sub-tttttttttttt'

/** Every file under a folder, by its path relative to it. */
const files = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(dir.length).split(sep).join('/')).sort()

function setup(opts: { running?: string[]; failWrite?: boolean; failReopen?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cockpit-space-use-'))
  roots.push(root)
  // Chats in every CLI's folder the space runs in now.
  for (const [cli, file] of [['claude', 'projects/p/c1.jsonl'], ['codex', 'sessions/2026/12/09/rollout-1-x1.jsonl'], ['qwen', 'projects/p/chats/q1.jsonl']]) {
    mkdirSync(join(root, 'subscriptions', SUB_B, `${cli}-config`, file, '..'), { recursive: true })
    writeFileSync(join(root, 'subscriptions', SUB_B, `${cli}-config`, file), cli)
  }
  const sessions: SpaceSession[] = [{ sessionId: 's1', provider: 'claude', providerSessionId: 'c1' }, { sessionId: 's2', provider: 'codex', providerSessionId: 'x1' }]
  let use: SpaceUse | undefined
  const folderFor: Array<[string, string]> = []
  const writes: Array<SpaceUse | undefined> = []
  const reopened: Array<SpaceUse | undefined> = []
  const locks: Array<[string, boolean]> = []
  const deps: SpaceUseDeps = {
    spaces: {
      get: (id) => (id === 'life' ? { id, ledgerKey: 'life', agent: 'juno', ownRecord: true } : null),
      async writeUse(_id, next) {
        if (opts.failWrite) throw new Error('disk full')
        writes.push(next)
        use = next
      },
      async reopen(_id, next) {
        reopened.push(next)
        if (opts.failReopen && next) throw new Error('reopen failed')
      },
      lock: (id, locked) => { locks.push([id, locked]) },
    },
    subscriptions: {
      get: (id) => (id === SUB_A || id === SUB_B ? { cli: 'claude', kind: 'signin', name: id === SUB_A ? 'Work' : 'Home' } : id === SUB_T ? { cli: 'codex', kind: 'api', name: 'Azure' } : undefined),
    },
    subscriptionFolder: (provider, subscription) => { folderFor.push([provider, subscription]) },
    selected: () => use,
    sessions: { list: () => sessions, running: (id) => (opts.running ?? []).includes(id) },
    log: () => {},
  }
  return { deps, useCase: createSpaceUse(deps), folderFor, root, writes, reopened, locks, selected: () => use }
}

describe('the space switch', () => {
  it('moves no file in any CLI and writes no intent: it keeps the choice and reopens the space', async () => {
    const { useCase, root, writes, reopened, locks } = setup()
    const before = files(root)
    await useCase.choose('life', { ...NONE, claude: SUB_A })
    expect(files(root)).toEqual(before)
    expect(files(root).some((file) => file.endsWith('space-switch.json'))).toBe(false)
    expect(writes).toEqual([{ ...NONE, claude: SUB_A }])
    expect(reopened).toEqual([{ ...NONE, claude: SUB_A }])
    expect(locks).toEqual([['life', true], ['life', false]])
  })

  it('is refused while a session of the space runs', async () => {
    const { useCase, writes } = setup({ running: ['s2'] })
    await expect(useCase.choose('life', { ...NONE, claude: SUB_A })).rejects.toMatchObject({ code: 'SESSIONS_RUNNING' })
    expect(writes).toEqual([])
  })

  it('refuses a subscription of another CLI, an unknown one and an unknown space', async () => {
    const { useCase } = setup()
    await expect(useCase.choose('life', { ...NONE, codex: SUB_A })).rejects.toMatchObject({ code: 'NO_SUCH_SUBSCRIPTION' })
    await expect(useCase.choose('life', { ...NONE, claude: 'sub-cccccccccccc' })).rejects.toMatchObject({ code: 'NO_SUCH_SUBSCRIPTION' })
    await expect(useCase.choose('gone', NONE)).rejects.toMatchObject({ code: 'NO_SUCH_SPACE' })
  })

  it('puts a space on a browser sign-in nobody signed in to yet, with the subscription\'s folder made first', async () => {
    const { useCase, writes, folderFor } = setup()
    await useCase.choose('life', { ...NONE, claude: SUB_A })
    expect(folderFor).toEqual([['claude', SUB_A]])
    expect(writes).toEqual([{ ...NONE, claude: SUB_A }])
  })

  it('makes the folder of a setup-token or an API it newly picks too: it runs there as well', async () => {
    const { useCase, folderFor } = setup()
    await useCase.choose('life', { ...NONE, claude: SUB_A, codex: SUB_T })
    expect(folderFor).toEqual([['claude', SUB_A], ['codex', SUB_T]])
  })

  it('changes nothing when the config cannot be written', async () => {
    const { useCase, writes, reopened, selected, locks } = setup({ failWrite: true })
    await expect(useCase.choose('life', { ...NONE, claude: SUB_A })).rejects.toMatchObject({ code: 'RUNTIME_PROBLEM', message: 'disk full' })
    expect(writes).toEqual([])
    expect(reopened).toEqual([])
    expect(selected()).toBeUndefined()
    expect(locks.at(-1)).toEqual(['life', false])
  })

  it('puts the config back when the space cannot be reopened after the write', async () => {
    const { useCase, writes, reopened, selected } = setup({ failReopen: true })
    await expect(useCase.choose('life', { ...NONE, claude: SUB_A })).rejects.toMatchObject({ code: 'RUNTIME_PROBLEM' })
    expect(writes).toEqual([{ ...NONE, claude: SUB_A }, undefined])
    expect(selected()).toBeUndefined()
    expect(reopened).toEqual([{ ...NONE, claude: SUB_A }, undefined])
  })

  it('refuses a second switch of the same space while the first runs', async () => {
    let release = () => {}
    const { deps, useCase } = setup()
    const write = deps.spaces.writeUse
    let held = false
    deps.spaces.writeUse = async (id, next) => {
      if (!held) {
        held = true
        await new Promise<void>((resolve) => { release = resolve })
      }
      await write(id, next)
    }
    const first = useCase.choose('life', { ...NONE, claude: SUB_A })
    await new Promise((resolve) => setImmediate(resolve))
    await expect(useCase.choose('life', { ...NONE, claude: SUB_B })).rejects.toMatchObject({ code: 'SWITCHING' })
    await expect(useCase.apply('life', NONE)).rejects.toMatchObject({ code: 'SWITCHING' })
    release()
    await first
    await expect(useCase.choose('life', NONE)).resolves.toBeUndefined()
  })

  it('refuses the first run\'s switch too while a session runs', async () => {
    const { useCase, writes } = setup({ running: ['s1'] })
    await expect(useCase.apply('life', { ...NONE, claude: SUB_A })).rejects.toMatchObject({ code: 'SESSIONS_RUNNING' })
    expect(writes).toEqual([])
  })
})

describe('a switch alpha.1 left half done', () => {
  const intentOf = (main: string, account: string): SpaceSwitchIntent => ({
    space: 'life', ledgerKey: 'life', configKey: 'life',
    before: { use: null, folders: { claude: main } },
    after: { use: { ...NONE, claude: SUB_A }, folders: { claude: account } },
  })

  it('with the config still on the old choice, its chats go back to the folders of before; with the new one, only the intent goes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cockpit-space-settle-'))
    roots.push(root)
    const main = join(root, 'agents/juno/claude-config')
    const account = join(root, 'agents/juno/accounts', SUB_A, 'claude-config')
    mkdirSync(join(account, 'projects/p'), { recursive: true })
    writeFileSync(join(account, 'projects/p/c1.jsonl'), 'c1')
    let intent: SpaceSwitchIntent | null = intentOf(main, account)
    const intents = { read: () => intent, write: (next: SpaceSwitchIntent) => { intent = next }, clear: () => { intent = null } }
    const deps = { intents, sessions: { list: () => [{ sessionId: 's1', provider: 'claude' as const, providerSessionId: 'c1' }] }, transcripts: diskTranscripts, log: () => {} }
    expect(await settleSpaceSwitch({ ...deps, configUse: async () => undefined })).toBe('moved-back')
    expect(files(main)).toEqual(['/projects/p/c1.jsonl'])
    expect(intent).toBeNull()

    intent = intentOf(main, account)
    expect(await settleSpaceSwitch({ ...deps, configUse: async () => ({ ...NONE, claude: SUB_A }) })).toBe('cleared')
    expect(files(main)).toEqual(['/projects/p/c1.jsonl'])
    expect(await settleSpaceSwitch({ ...deps, configUse: async () => undefined })).toBe('none')
  })
})
