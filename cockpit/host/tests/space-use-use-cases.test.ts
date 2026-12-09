import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSpaceUse, type FolderMap, type SpaceSwitchIntent, type SpaceUseDeps } from '../src/application/space-use.js'
import type { SessionTranscripts } from '../src/application/agents.js'
import type { SpaceSession } from '../src/application/agents.js'
import type { SpaceUse } from '../src/domain/space-use.js'
import { diskTranscripts } from '../src/infrastructure/session-transcripts.js'

// A space switches what its CLIs run on: its chats move from the folders it runs in now to the ones of the new choice
// (a rename, never a copy), the config keeps the choice, and the space opens again on it.

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const NONE: SpaceUse = { claude: null, codex: null, qwen: null }
const SUB_A = 'sub-aaaaaaaaaaaa'
const SUB_B = 'sub-bbbbbbbbbbbb'

function setup(opts: { running?: string[]; failWrite?: boolean; failReopen?: boolean; failMoveAt?: number; transcripts?: SessionTranscripts } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cockpit-space-use-'))
  roots.push(root)
  const main = join(root, 'agents/juno/claude-config')
  const account = join(root, 'agents/juno/accounts', SUB_A, 'claude-config')
  for (const dir of [main, account]) mkdirSync(dir, { recursive: true })
  const chat = (dir: string, id: string) => {
    mkdirSync(join(dir, 'projects/p'), { recursive: true })
    writeFileSync(join(dir, 'projects/p', `${id}.jsonl`), id)
    return join(dir, 'projects/p', `${id}.jsonl`)
  }
  const sessions: SpaceSession[] = [
    { sessionId: 's1', provider: 'claude', providerSessionId: 'c1' },
    { sessionId: 's2', provider: 'claude', providerSessionId: 'c2' },
  ]
  let use: SpaceUse | undefined
  const folderFor: Array<[string, string, string]> = []
  const folders = (u: SpaceUse | undefined): FolderMap => ({ claude: u?.claude === SUB_A ? account : main })
  const writes: Array<SpaceUse | undefined> = []
  const reopened: Array<SpaceUse | undefined> = []
  const locks: Array<[string, boolean]> = []
  const intents: Array<SpaceSwitchIntent | null> = []
  let intent: SpaceSwitchIntent | null = null
  let moves = 0
  const transcripts: SessionTranscripts = opts.transcripts ?? {
    find: diskTranscripts.find,
    move(file, from, to) {
      moves += 1
      if (opts.failMoveAt === moves) throw new Error('EXDEV')
      return diskTranscripts.move(file, from, to)
    },
  }
  const deps: SpaceUseDeps = {
    spaces: {
      get: (id) => (id === 'life' ? { id, ledgerKey: 'life', agent: 'juno', ownRecord: true, folders: folders(use), configKey: 'life' } : null),
      foldersFor: (_id, next) => folders(next),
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
      get: (id) => (id === SUB_A || id === SUB_B ? { cli: 'claude', kind: 'signin', name: id === SUB_A ? 'Work' : 'Home' } : undefined),
    },
    accountFolder: (agent, provider, subscription) => { folderFor.push([agent, provider, subscription]) },
    selected: () => use,
    sessions: { list: () => sessions, running: (id) => (opts.running ?? []).includes(id) },
    transcripts,
    intents: {
      read: () => intent,
      write(next) { intent = next; intents.push(next) },
      clear() { intent = null; intents.push(null) },
    },
    log: () => {},
  }
  return { deps, useCase: createSpaceUse(deps), folderFor, main, account, chat, writes, reopened, locks, intents, selected: () => use }
}

describe('the space switch', () => {
  it('moves the chats into the folder of the new choice, keeps the choice and reopens the space', async () => {
    const { useCase, main, account, chat, writes, reopened } = setup()
    chat(main, 'c1')
    chat(main, 'c2')
    expect(await useCase.choose('life', { ...NONE, claude: SUB_A })).toEqual({ kept: 0 })
    expect(existsSync(join(account, 'projects/p/c1.jsonl'))).toBe(true)
    expect(existsSync(join(account, 'projects/p/c2.jsonl'))).toBe(true)
    expect(existsSync(join(main, 'projects/p/c1.jsonl'))).toBe(false)
    expect(writes).toEqual([{ ...NONE, claude: SUB_A }])
    expect(reopened).toEqual([{ ...NONE, claude: SUB_A }])
  })

  it('keeps a chat the target already has where it was', async () => {
    const { useCase, main, account, chat } = setup()
    chat(main, 'c1')
    chat(account, 'c1')
    expect(await useCase.choose('life', { ...NONE, claude: SUB_A })).toEqual({ kept: 1 })
    expect(existsSync(join(main, 'projects/p/c1.jsonl'))).toBe(true)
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

  it('puts a space on a browser sign-in its agent has not signed in to yet, with the agent\'s folder for it made first', async () => {
    const { useCase, writes, folderFor } = setup()
    expect(await useCase.choose('life', { ...NONE, claude: SUB_A })).toEqual({ kept: 0 })
    expect(folderFor).toEqual([['juno', 'claude', SUB_A]])
    expect(writes).toEqual([{ ...NONE, claude: SUB_A }])
  })

  it('moves the chats back when the config cannot be written', async () => {
    const { useCase, main, account, chat } = setup({ failWrite: true })
    chat(main, 'c1')
    await expect(useCase.choose('life', { ...NONE, claude: SUB_A })).rejects.toMatchObject({ code: 'RUNTIME_PROBLEM' })
    expect(existsSync(join(main, 'projects/p/c1.jsonl'))).toBe(true)
    expect(existsSync(join(account, 'projects/p/c1.jsonl'))).toBe(false)
  })

  it('locks the space for the switch, writes its intent first and clears it at the end', async () => {
    const { useCase, main, account, locks, intents } = setup()
    await useCase.choose('life', { ...NONE, claude: SUB_A })
    expect(locks).toEqual([['life', true], ['life', false]])
    expect(intents).toEqual([{
      space: 'life', ledgerKey: 'life', configKey: 'life',
      before: { use: null, folders: { claude: main } },
      after: { use: { ...NONE, claude: SUB_A }, folders: { claude: account } },
    }, null])
  })

  it('takes the first chat back when the second cannot move; config and choice unchanged', async () => {
    const { useCase, main, account, chat, writes, selected, intents, locks } = setup({ failMoveAt: 2 })
    chat(main, 'c1')
    chat(main, 'c2')
    await expect(useCase.choose('life', { ...NONE, claude: SUB_A })).rejects.toMatchObject({ code: 'RUNTIME_PROBLEM', message: 'EXDEV' })
    expect(existsSync(join(main, 'projects/p/c1.jsonl'))).toBe(true)
    expect(existsSync(join(main, 'projects/p/c2.jsonl'))).toBe(true)
    expect(existsSync(join(account, 'projects/p/c1.jsonl'))).toBe(false)
    expect(writes).toEqual([])
    expect(selected()).toBeUndefined()
    expect(intents.at(-1)).toBeNull()
    expect(locks.at(-1)).toEqual(['life', false])
  })

  it('puts config and chats back when the space cannot be reopened after the write', async () => {
    const { useCase, main, account, chat, writes, reopened, selected } = setup({ failReopen: true })
    chat(main, 'c1')
    await expect(useCase.choose('life', { ...NONE, claude: SUB_A })).rejects.toMatchObject({ code: 'RUNTIME_PROBLEM' })
    expect(writes).toEqual([{ ...NONE, claude: SUB_A }, undefined])
    expect(selected()).toBeUndefined()
    expect(reopened).toEqual([{ ...NONE, claude: SUB_A }, undefined])
    expect(existsSync(join(main, 'projects/p/c1.jsonl'))).toBe(true)
    expect(existsSync(join(account, 'projects/p/c1.jsonl'))).toBe(false)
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
    await expect(useCase.choose('life', NONE)).resolves.toEqual({ kept: 0 })
  })

  it('refuses the first run\'s switch too while a session runs', async () => {
    const { useCase, writes } = setup({ running: ['s1'] })
    await expect(useCase.apply('life', { ...NONE, claude: SUB_A })).rejects.toMatchObject({ code: 'SESSIONS_RUNNING' })
    expect(writes).toEqual([])
  })
})
