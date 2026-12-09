import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { AGENTS_FILE } from '../src/paths.js'
import { cockpitWideChoices } from '../src/infrastructure/legacy-choices.js'

beforeEach(() => rmSync(AGENTS_FILE, { force: true }))

describe('the cockpit-wide choices an agent without a runtime of its own runs on', () => {
  it('reads and writes the start and "ask" for every agent CLI at once', () => {
    writeFileSync(AGENTS_FILE, JSON.stringify({ codexPermissionMode: 'ask' }))
    expect(cockpitWideChoices.read()).toEqual({ start: 'claude', ask: true })
    cockpitWideChoices.write({ start: 'codex', ask: false })
    expect(cockpitWideChoices.read()).toEqual({ start: 'codex', ask: false })
    expect(JSON.parse(readFileSync(AGENTS_FILE, 'utf8'))).toMatchObject({ defaultProvider: 'codex', permissionMode: 'bypassPermissions', codexPermissionMode: 'off', qwenPermissionMode: 'off' })
    cockpitWideChoices.write({ ask: true })
    expect(JSON.parse(readFileSync(AGENTS_FILE, 'utf8'))).toMatchObject({ permissionMode: 'auto', codexPermissionMode: 'auto', qwenPermissionMode: 'auto' })
  })

  it('says it asks only when every agent CLI asks, as its sessions do', () => {
    writeFileSync(AGENTS_FILE, JSON.stringify({ permissionMode: 'bypassPermissions', codexPermissionMode: 'auto', qwenPermissionMode: 'auto' }))
    expect(cockpitWideChoices.read().ask).toBe(false)
    writeFileSync(AGENTS_FILE, JSON.stringify({ permissionMode: 'auto', codexPermissionMode: 'off' }))
    expect(cockpitWideChoices.read().ask).toBe(false)
    writeFileSync(AGENTS_FILE, JSON.stringify({ permissionMode: 'auto', codexPermissionMode: 'ask' }))
    expect(cockpitWideChoices.read().ask).toBe(true)
  })
})

