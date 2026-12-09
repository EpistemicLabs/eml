import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSpaceUse, type FolderMap, type SpaceUseDeps } from '../src/application/space-use.js'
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

function setup(opts: { running?: string[]; signedIn?: boolean; failWrite?: boolean } = {}) {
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
    { sessionId: 's1', provider: 'claude', providerSessionId: 'c1', loginId: null },
    { sessionId: 's2', provider: 'claude', providerSessionId: 'c2', loginId: null },
  ]
  let use: SpaceUse | undefined
  const folders = (u: SpaceUse | undefined): FolderMap => ({ claude: u?.claude === SUB_A ? account : main })
  const writes: SpaceUse[] = []
  const reopened: SpaceUse[] = []
  const deps: SpaceUseDeps = {
    spaces: {
      get: (id) => (id === 'life' ? { id, ledgerKey: 'life', agent: 'juno', ownRecord: true, folders: folders(use) } : null),
      foldersFor: (_id, next) => folders(next),
      async writeUse(_id, next) {
        if (opts.failWrite) throw new Error('disk full')
        writes.push(next)
        use = next
      },
      async reopen(_id, next) { reopened.push(next) },
    },
    subscriptions: {
      get: (id) => (id === SUB_A || id === SUB_B ? { cli: 'claude', kind: 'signin', name: id === SUB_A ? 'Work' : 'Home' } : undefined),
    },
    signedIn: async () => opts.signedIn ?? true,
    selected: () => use,
    sessions: { list: () => sessions, running: (id) => (opts.running ?? []).includes(id) },
    transcripts: diskTranscripts,
  }
  return { deps, useCase: createSpaceUse(deps), main, account, chat, writes, reopened }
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

  it('asks for the sign-in before a browser subscription is picked', async () => {
    const { useCase, writes } = setup({ signedIn: false })
    await expect(useCase.choose('life', { ...NONE, claude: SUB_A })).rejects.toMatchObject({ code: 'RUNTIME_PROBLEM', message: 'Sign in to “Work” before saving.' })
    expect(writes).toEqual([])
  })

  it('moves the chats back when the config cannot be written', async () => {
    const { useCase, main, account, chat } = setup({ failWrite: true })
    chat(main, 'c1')
    await expect(useCase.choose('life', { ...NONE, claude: SUB_A })).rejects.toMatchObject({ code: 'RUNTIME_PROBLEM' })
    expect(existsSync(join(main, 'projects/p/c1.jsonl'))).toBe(true)
    expect(existsSync(join(account, 'projects/p/c1.jsonl'))).toBe(false)
  })
})
