import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the module.
// The releases come from the account service with the account login in <home>/account.
const home = mkdtempSync(join(tmpdir(), 'cockpit-update-channel-test-'))
process.env.EML_COCKPIT_HOME = home
const accountFile = join(home, 'account')
const signIn = () => writeFileSync(accountFile, JSON.stringify({ url: 'http://account.test', email: 'a@example.com', session: 'emla_test' }), { mode: 0o600 })

const stateFile = join(home, 'app', 'update.json')
const release = (version: string, extra: Record<string, unknown> = {}) =>
  ({ version, tag: `v${version}`, prerelease: version.includes('-'), published_at: null, assets: [], body: `### What's new\n- in ${version}\n`, ...extra })

describe('update channels', () => {
  let mod: typeof import('../src/app-update.js')
  beforeAll(async () => { mod = await import('../src/app-update.js') })
  beforeEach(() => { rmSync(join(home, 'app'), { recursive: true, force: true }); signIn() })
  afterEach(() => vi.unstubAllGlobals())
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  const stubReleases = (list: unknown[], status = 200) => {
    const fetch = vi.fn(async (_url: string, _init?: { headers?: Record<string, string> }) =>
      new Response(JSON.stringify(status === 200 ? { releases: list } : { error: 'x' }), { status }))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('is on the stable channel until the user picks another', () => {
    expect(mod.readAppUpdateStatus().channel).toBe('stable')
  })

  it('stores the channel in the update state and forgets the release the other channel found', () => {
    mkdirSync(join(home, 'app'), { recursive: true })
    writeFileSync(stateFile, JSON.stringify({ latest: { version: '0.21.5', url: 'u', publishedAt: null }, skipVersion: '0.21.4' }))
    expect(mod.setUpdateChannel('alpha')).toBeNull()
    expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ channel: 'alpha', latest: null, skipVersion: '0.21.4' })
    expect(mod.readAppUpdateStatus()).toMatchObject({ channel: 'alpha', latest: null })
    expect(mod.setUpdateChannel('stable')).toBeNull()
    expect(mod.readAppUpdateStatus().channel).toBe('stable')
  })

  it('reads a channel it does not know from the update state as stable', () => {
    mkdirSync(join(home, 'app'), { recursive: true })
    for (const channel of ['next', 42, null]) {
      writeFileSync(stateFile, JSON.stringify({ channel }))
      expect(mod.readAppUpdateStatus().channel).toBe('stable')
    }
  })

  it('on stable, never offers a pre-release a check still running during the switch stored', () => {
    mkdirSync(join(home, 'app'), { recursive: true })
    writeFileSync(stateFile, JSON.stringify({ channel: 'stable', latest: { version: '0.22.0-alpha.2', url: 'u', publishedAt: null } }))
    expect(mod.readAppUpdateStatus()).toMatchObject({ channel: 'stable', latest: null, available: false })
    writeFileSync(stateFile, JSON.stringify({ channel: 'alpha', latest: { version: '0.22.0-alpha.2', url: 'u', publishedAt: null } }))
    expect(mod.readAppUpdateStatus().latest?.version).toBe('0.22.0-alpha.2')
  })

  it('refuses a channel it does not know and keeps the current one', () => {
    expect(mod.setUpdateChannel('next')).toMatch(/stable or alpha/)
    expect(mod.setUpdateChannel(undefined)).toMatch(/stable or alpha/)
    expect(mod.readAppUpdateStatus().channel).toBe('stable')
  })

  it('asks the account service for the channel, with the account login', async () => {
    const fetch = stubReleases([release('0.21.5')])
    expect((await mod.findLatestRelease('stable')).version).toBe('0.21.5')
    expect(String(fetch.mock.calls[0][0])).toBe('http://account.test/v1/releases?channel=stable')
    expect(fetch.mock.calls[0][1]?.headers?.authorization).toBe('Bearer emla_test')
    await mod.findLatestRelease('alpha').catch(() => {})
    expect(String(fetch.mock.calls[1][0])).toBe('http://account.test/v1/releases?channel=alpha')
  })

  it('takes the highest release listed, tags that are no version left out', async () => {
    stubReleases([
      release('0.22.0-alpha.3'),
      release('0.22.0-alpha.10'),
      { ...release('x'), version: 'bench-baseline', tag: 'bench-baseline' },
      release('0.21.5'),
    ])
    expect((await mod.findLatestRelease('alpha')).version).toBe('0.22.0-alpha.10')
  })

  it('on stable, never takes a pre-release, even when the service lists one', async () => {
    stubReleases([release('0.22.0-alpha.2'), release('0.21.5')])
    expect((await mod.findLatestRelease('stable')).version).toBe('0.21.5')
  })

  it('an update installs only a release the channel lists', async () => {
    stubReleases([release('0.22.0-alpha.2'), release('0.21.5')])
    expect((await mod.releaseFor('0.21.5')).version).toBe('0.21.5')
    await expect(mod.releaseFor('0.22.0-alpha.2')).rejects.toThrow('v0.22.0-alpha.2 is not a release of the stable channel.')
    mod.setUpdateChannel('alpha')
    expect((await mod.releaseFor('0.22.0-alpha.2')).version).toBe('0.22.0-alpha.2')
  })

  it('says so when there is no release at all', async () => {
    stubReleases([])
    await expect(mod.findLatestRelease('alpha')).rejects.toThrow(/No release found/)
  })

  it('without an account login, a check asks to sign in and calls nothing', async () => {
    rmSync(accountFile)
    const fetch = stubReleases([release('0.21.5')])
    await expect(mod.findLatestRelease('stable')).rejects.toThrow(/Sign in to your EML account/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('a login the service refuses is dropped, and the check asks to sign in again', async () => {
    stubReleases([], 401)
    await expect(mod.findLatestRelease('stable')).rejects.toThrow(/Sign in/)
    expect(existsSync(accountFile)).toBe(false)
  })

  it('says the service cannot be reached when it is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    await expect(mod.findLatestRelease('stable')).rejects.toThrow(/cannot be reached/)
  })

  it('on alpha, the notes after an update include the pre-releases it went through', async () => {
    mod.setUpdateChannel('alpha')
    stubReleases([
      release('0.22.0-alpha.3'),
      release('0.22.0-alpha.2'),
      release('0.22.0-alpha.1'),
    ])
    expect((await mod.releaseNotesBetween('0.22.0-alpha.1', '0.22.0-alpha.3')).map((n) => n.version)).toEqual(['0.22.0-alpha.3', '0.22.0-alpha.2'])
  })

  it('on stable, the notes leave the pre-releases out', async () => {
    stubReleases([release('0.22.0'), release('0.22.0-alpha.2'), release('0.21.5')])
    expect((await mod.releaseNotesBetween('0.21.5', '0.22.0')).map((n) => n.version)).toEqual(['0.22.0'])
  })
})
