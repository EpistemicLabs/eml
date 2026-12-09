import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { subscriptionFolders } from '../src/infrastructure/subscription-folders.js'

// What a subscription folder gets from the old folders (infrastructure/subscription-folders.ts): the freshest sign-in
// (carrySignIn, never over one there, owner-only) and the user's config (carryConfig: the sign-in source first, then
// the others where a name is free; a clash keeps the first and is reported by name; a skill that is a link is copied
// from where it points). Only facts of a credential are read, never its value.

let home: string
beforeEach(() => { home = fs.mkdtempSync(join(tmpdir(), 'cockpit-carry-sign-in-')) })
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const write = (file: string, text: string) => { fs.mkdirSync(join(file, '..'), { recursive: true }); fs.writeFileSync(file, text) }
const read = (file: string) => fs.readFileSync(file, 'utf8')
const dir = (name: string) => join(home, name)

describe('carrying the sign-in', () => {
  it('copies the credential owner-only, and for Claude Code the whole .claude.json', () => {
    write(join(dir('old'), '.credentials.json'), '{"claudeAiOauth":{}}')
    write(join(dir('old'), '.claude.json'), '{"oauthAccount":{"emailAddress":"a@example.com"},"projects":{}}')
    fs.mkdirSync(dir('new'))
    subscriptionFolders(home).carrySignIn('claude', dir('old'), dir('new'))
    expect(read(join(dir('new'), '.credentials.json'))).toBe('{"claudeAiOauth":{}}')
    expect(JSON.parse(read(join(dir('new'), '.claude.json'))).oauthAccount).toEqual({ emailAddress: 'a@example.com' })
    if (process.platform !== 'win32') expect(fs.statSync(join(dir('new'), '.credentials.json')).mode & 0o777).toBe(0o600)
  })

  it('never overwrites a credential in the target', () => {
    write(join(dir('old'), 'auth.json'), 'old')
    write(join(dir('new'), 'auth.json'), 'new')
    subscriptionFolders(home).carrySignIn('codex', dir('old'), dir('new'))
    expect(read(join(dir('new'), 'auth.json'))).toBe('new')

    write(join(dir('old'), '.credentials.json'), 'old')
    write(join(dir('old'), '.claude.json'), '{"oauthAccount":{"emailAddress":"old@example.com"}}')
    write(join(dir('new'), '.credentials.json'), 'new')
    write(join(dir('new'), '.claude.json'), '{"oauthAccount":{"emailAddress":"new@example.com"}}')
    subscriptionFolders(home).carrySignIn('claude', dir('old'), dir('new'))
    expect(read(join(dir('new'), '.credentials.json'))).toBe('new')
    expect(JSON.parse(read(join(dir('new'), '.claude.json'))).oauthAccount.emailAddress).toBe('new@example.com')
  })

  it('reads the age of a credential, never its value', () => {
    write(join(dir('c'), '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'x', expiresAt: 1234 } }))
    write(join(dir('x'), 'auth.json'), JSON.stringify({ last_refresh: '2026-12-09T10:00:00Z', tokens: { access_token: 'x' } }))
    const folders = subscriptionFolders(home)
    expect(folders.credentialFacts('claude', dir('c'))).toEqual({ refreshedAt: 1234, mtime: fs.statSync(join(dir('c'), '.credentials.json')).mtimeMs })
    expect(folders.credentialFacts('codex', dir('x'))).toEqual({ refreshedAt: Date.parse('2026-12-09T10:00:00Z'), mtime: fs.statSync(join(dir('x'), 'auth.json')).mtimeMs })
    expect(folders.credentialFacts('codex', dir('c'))).toBeNull()
    expect(folders.credentialFacts('qwen', dir('c'))).toBeNull()
  })
})

describe("carrying the user's config", () => {
  it('the first source first, then the others where a name is free; a clash keeps the first and is named', () => {
    write(join(dir('a'), 'CLAUDE.md'), 'mine')
    write(join(dir('a'), 'skills', 'write', 'SKILL.md'), 'a')
    write(join(dir('b'), 'CLAUDE.md'), 'theirs')
    write(join(dir('b'), 'settings.json'), '{"model":"opus"}')
    write(join(dir('b'), 'skills', 'write', 'SKILL.md'), 'b')
    write(join(dir('b'), 'skills', 'read', 'SKILL.md'), 'read')
    write(join(dir('b'), 'commands', 'go.md'), 'go')
    write(join(dir('b'), '.credentials.json'), 'secret')
    fs.mkdirSync(dir('new'))
    const clashes = subscriptionFolders(home).carryConfig('claude', [dir('a'), dir('b')], dir('new'))
    expect(read(join(dir('new'), 'CLAUDE.md'))).toBe('mine')
    expect(read(join(dir('new'), 'settings.json'))).toBe('{"model":"opus"}')
    expect(read(join(dir('new'), 'skills', 'write', 'SKILL.md'))).toBe('a')
    expect(read(join(dir('new'), 'skills', 'read', 'SKILL.md'))).toBe('read')
    expect(read(join(dir('new'), 'commands', 'go.md'))).toBe('go')
    expect(fs.existsSync(join(dir('new'), '.credentials.json'))).toBe(false)
    expect(clashes).toEqual(['CLAUDE.md', 'skills/write'])
  })

  it('a skill that is a link is copied from where it points', () => {
    write(join(dir('repo'), 'mine', 'SKILL.md'), 'linked')
    fs.mkdirSync(join(dir('a'), 'skills'), { recursive: true })
    fs.symlinkSync(join(dir('repo'), 'mine'), join(dir('a'), 'skills', 'mine'))
    fs.mkdirSync(dir('new'))
    subscriptionFolders(home).carryConfig('claude', [dir('a')], dir('new'))
    expect(fs.lstatSync(join(dir('new'), 'skills', 'mine')).isSymbolicLink()).toBe(false)
    expect(read(join(dir('new'), 'skills', 'mine', 'SKILL.md'))).toBe('linked')
  })

  it("the cockpit's own tables and an account are left out", () => {
    write(join(dir('a'), 'config.toml'), 'model = "x"\n[mcp_servers.eml_brain]\nurl = "u"\n')
    write(join(dir('q'), 'settings.json'), '{"model":{"name":"q"},"mcpServers":{"a":{}},"security":{"auth":{}}}')
    fs.mkdirSync(dir('new'))
    fs.mkdirSync(dir('newq'))
    const folders = subscriptionFolders(home)
    folders.carryConfig('codex', [dir('a')], dir('new'))
    folders.carryConfig('qwen', [dir('q')], dir('newq'))
    expect(read(join(dir('new'), 'config.toml'))).toBe('model = "x"')
    expect(JSON.parse(read(join(dir('newq'), 'settings.json')))).toEqual({ model: { name: 'q' } })
  })

  it("merges the user's part into the main config file the cockpit wrote there already, its own tables and keys kept", () => {
    write(join(dir('a'), 'config.toml'), 'model = "gpt-x"\n\n[profiles.fast]\nmodel = "mini"\n\n[mcp_servers.old]\ncommand = "old"\n')
    write(join(dir('new'), 'config.toml'), 'check_for_update_on_startup = false\n\n[mcp_servers.eml_brain]\nurl = "http://127.0.0.1:1/mcp"\n')
    write(join(dir('q'), 'settings.json'), JSON.stringify({ model: { name: 'q' }, mcpServers: { a: {} }, ui: { theme: 'dark' } }))
    write(join(dir('newq'), 'settings.json'), JSON.stringify({ mcpServers: { eml_brain: { url: 'u' } }, telemetry: { enabled: false } }))
    write(join(dir('c'), '.claude.json'), JSON.stringify({ projects: { '/work': { hasTrustDialogAccepted: true } }, theme: 'light', oauthAccount: { emailAddress: 'a@example.com' } }))
    write(join(dir('newc'), '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, theme: 'auto', projects: {} }))
    const folders = subscriptionFolders(home)
    folders.carryConfig('codex', [dir('a')], dir('new'))
    folders.carryConfig('qwen', [dir('q')], dir('newq'))
    folders.carryConfig('claude', [dir('c')], dir('newc'))
    const toml = read(join(dir('new'), 'config.toml'))
    expect(toml).toContain('model = "gpt-x"')
    expect(toml).toContain('check_for_update_on_startup = false')
    expect(toml).toContain('[profiles.fast]\nmodel = "mini"')
    expect(toml).toContain('[mcp_servers.eml_brain]\nurl = "http://127.0.0.1:1/mcp"')
    expect(toml).not.toContain('mcp_servers.old')
    expect(JSON.parse(read(join(dir('newq'), 'settings.json')))).toEqual({ mcpServers: { eml_brain: { url: 'u' } }, telemetry: { enabled: false }, model: { name: 'q' }, ui: { theme: 'dark' } })
    expect(JSON.parse(read(join(dir('newc'), '.claude.json')))).toEqual({ hasCompletedOnboarding: true, theme: 'light', projects: { '/work': { hasTrustDialogAccepted: true } } })
  })

  it('a file the user keeps there already stays', () => {
    write(join(dir('a'), 'CLAUDE.md'), 'old')
    write(join(dir('new'), 'CLAUDE.md'), 'kept')
    expect(subscriptionFolders(home).carryConfig('claude', [dir('a')], dir('new'))).toEqual([])
    expect(read(join(dir('new'), 'CLAUDE.md'))).toBe('kept')
  })
})
