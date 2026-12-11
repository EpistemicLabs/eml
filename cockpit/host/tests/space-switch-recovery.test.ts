import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SpaceSwitchIntent } from '../src/application/space-use.js'
import type { SpaceUse } from '../src/domain/space-use.js'

// A switch a crash cut off is settled at the next start, before the spaces open: with the config still on the old
// choice the chats go back to the folders of before; with the new choice written, only the intent is cleared.

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-space-switch-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

const SUB = 'sub-aaaaaaaaaaaa'
const NONE: SpaceUse = { claude: null, codex: null, qwen: null }

async function crashed(configUse: SpaceUse | undefined) {
  const { writeCockpitConfig } = await import('../src/config.js')
  const host = await import('../src/space-use-host.js')
  const { fileSpaceSwitchIntents, spaceSwitchFile } = await import('../src/infrastructure/space-switch-intents.js')
  const main = join(home, 'agents/juno/claude-config')
  const account = join(home, 'agents/juno/accounts', SUB, 'claude-config')
  rmSync(join(home, 'agents'), { recursive: true, force: true })
  // The first chat had moved when the host went down; the second had not.
  mkdirSync(join(account, 'projects/p'), { recursive: true })
  mkdirSync(join(main, 'projects/p'), { recursive: true })
  writeFileSync(join(account, 'projects/p/c1.jsonl'), 'c1')
  writeFileSync(join(main, 'projects/p/c2.jsonl'), 'c2')
  await writeCockpitConfig({ token: 'eml_test_secret', ...(configUse ? { mainUse: configUse } : {}) })
  const intent: SpaceSwitchIntent = {
    space: 'main-id', ledgerKey: null, configKey: 'main',
    before: { use: null, folders: { claude: main } },
    after: { use: { ...NONE, claude: SUB }, folders: { claude: account } },
  }
  const intents = fileSpaceSwitchIntents()
  intents.write(intent)
  if (process.platform !== 'win32') expect(statSync(spaceSwitchFile()).mode & 0o077).toBe(0)
  const ledger = {
    list: () => [
      { sessionId: 's1', provider: 'claude' as const, providerSessionId: 'c1' },
      { sessionId: 's2', provider: 'claude' as const, providerSessionId: 'c2' },
    ],
  }
  const result = await host.settleHostSpaceSwitch({ ledger, log: () => {} })
  return { result, main, account, file: spaceSwitchFile() }
}

describe('a space switch cut off by a crash', () => {
  it('before the config write: the start moves the chats back', async () => {
    const { result, main, account, file } = await crashed(undefined)
    expect(result).toBe('moved-back')
    expect(existsSync(join(main, 'projects/p/c1.jsonl'))).toBe(true)
    expect(existsSync(join(main, 'projects/p/c2.jsonl'))).toBe(true)
    expect(existsSync(join(account, 'projects/p/c1.jsonl'))).toBe(false)
    expect(existsSync(file)).toBe(false)
  })

  it('after the config write: the start clears the intent and leaves the chats', async () => {
    const { result, account, file } = await crashed({ ...NONE, claude: SUB })
    expect(result).toBe('cleared')
    expect(existsSync(join(account, 'projects/p/c1.jsonl'))).toBe(true)
    expect(existsSync(file)).toBe(false)
  })

  it('without an intent, nothing happens', async () => {
    const host = await import('../src/space-use-host.js')
  const { fileSpaceSwitchIntents, spaceSwitchFile } = await import('../src/infrastructure/space-switch-intents.js')
    expect(await host.settleHostSpaceSwitch({ ledger: { list: () => [] }, log: () => {} })).toBe('none')
  })
})
