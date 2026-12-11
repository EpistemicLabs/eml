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
const writeState = (state: Record<string, unknown>) => {
  mkdirSync(join(home, 'app'), { recursive: true })
  writeFileSync(stateFile, JSON.stringify(state))
}

// The host runs as an installed app of the test home (<home>/app/versions/<v>/node_modules/eml-cockpit): only then
// does a check ask the account service.
const INSTALLED = '0.28.0-alpha.14'
const installedHost = join(home, 'app', 'versions', INSTALLED, 'node_modules', 'eml-cockpit')
const install = () => {
  mkdirSync(installedHost, { recursive: true })
  writeFileSync(join(installedHost, 'package.json'), JSON.stringify({ name: 'eml-cockpit', version: INSTALLED }))
}
vi.mock('../src/paths.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/paths.js')>()), HOST_ROOT: installedHost }))
const release = (version: string, extra: Record<string, unknown> = {}) =>
  ({ version, tag: `v${version}`, prerelease: version.includes('-'), published_at: null, assets: [], body: `### What's new\n- in ${version}\n`, ...extra })

describe('update channels', () => {
  let mod: typeof import('../src/app-update.js')
  beforeAll(async () => { mod = await import('../src/app-update.js') })
  beforeEach(() => { rmSync(join(home, 'app'), { recursive: true, force: true }); install(); signIn() })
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
    writeState({ latest: { version: '0.21.5', url: 'u', publishedAt: null }, skipVersion: '0.21.4' })
    expect(mod.setUpdateChannel('beta')).toBeNull()
    expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ channel: 'beta', latest: null, skipVersion: '0.21.4' })
    expect(mod.readAppUpdateStatus()).toMatchObject({ channel: 'beta', latest: null })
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

  it('never offers a release of another channel that a check still running during the switch stored', () => {
    const latest = (version: string) => ({ version, url: 'u', publishedAt: null })
    writeState({ channel: 'stable', latest: latest('0.29.0-alpha.2') })
    expect(mod.readAppUpdateStatus()).toMatchObject({ channel: 'stable', latest: null, available: false })
    writeState({ channel: 'stable', latest: latest('0.29.0-beta.1') })
    expect(mod.readAppUpdateStatus()).toMatchObject({ channel: 'stable', latest: null, available: false })
    writeState({ channel: 'beta', latest: latest('0.29.0-alpha.2') })
    expect(mod.readAppUpdateStatus()).toMatchObject({ channel: 'beta', latest: null, available: false })
    writeState({ channel: 'beta', latest: latest('0.29.0-beta.1') })
    expect(mod.readAppUpdateStatus()).toMatchObject({ latest: { version: '0.29.0-beta.1' }, available: true })
    writeState({ channel: 'alpha', latest: latest('0.29.0-alpha.2') })
    expect(mod.readAppUpdateStatus().latest?.version).toBe('0.29.0-alpha.2')
  })

  it('refuses a channel it does not know and keeps the current one', () => {
    expect(mod.setUpdateChannel('next')).toEqual({ code: 'INVALID_INPUT', message: 'The update channel is stable, beta or alpha.' })
    expect(mod.setUpdateChannel(undefined)).toMatchObject({ code: 'INVALID_INPUT' })
    expect(mod.readAppUpdateStatus().channel).toBe('stable')
  })

  it('refuses a channel the account does not allow and keeps the current one', () => {
    expect(mod.setUpdateChannel('alpha')).toEqual({ code: 'CHANNEL_NOT_ALLOWED', message: 'The alpha channel is not open to your account.' })
    expect(mod.readAppUpdateStatus().channel).toBe('stable')
    writeState({ allowedChannels: ['stable', 'beta', 'alpha'] })
    expect(mod.setUpdateChannel('alpha')).toBeNull()
    expect(mod.readAppUpdateStatus().channel).toBe('alpha')
    writeState({ channel: 'stable', allowedChannels: ['stable'] })
    expect(mod.setUpdateChannel('beta')).toMatchObject({ code: 'CHANNEL_NOT_ALLOWED' })
  })

  it('a pick clears the notice of a move', () => {
    writeState({ channel: 'beta', notice: 'Alpha is for internal accounts only. This cockpit now gets beta updates.' })
    expect(mod.readAppUpdateStatus().notice).toBe('Alpha is for internal accounts only. This cockpit now gets beta updates.')
    expect(mod.setUpdateChannel('stable')).toBeNull()
    expect(mod.readAppUpdateStatus()).toMatchObject({ channel: 'stable', notice: null })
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

  it('on beta, takes the betas and the releases, never an alpha, even when the service lists one', async () => {
    stubReleases([release('0.29.0-alpha.2'), release('0.28.0-beta.2'), release('0.28.0-beta.10'), release('0.27.1')])
    expect((await mod.findLatestRelease('beta')).version).toBe('0.28.0-beta.10')
  })

  it('an update installs only a release the channel lists', async () => {
    stubReleases([release('0.22.0-alpha.2'), release('0.22.0-beta.1'), release('0.21.5')])
    expect((await mod.releaseFor('0.21.5')).version).toBe('0.21.5')
    await expect(mod.releaseFor('0.22.0-alpha.2')).rejects.toThrow('v0.22.0-alpha.2 is not a release of the stable channel.')
    await expect(mod.releaseFor('0.22.0-beta.1')).rejects.toThrow('v0.22.0-beta.1 is not a release of the stable channel.')
    mod.setUpdateChannel('beta')
    expect((await mod.releaseFor('0.22.0-beta.1')).version).toBe('0.22.0-beta.1')
    await expect(mod.releaseFor('0.22.0-alpha.2')).rejects.toThrow('v0.22.0-alpha.2 is not a release of the beta channel.')
    writeState({ channel: 'alpha' })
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
    writeState({ channel: 'alpha' })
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

  it('on beta, the notes leave the alphas out', async () => {
    mod.setUpdateChannel('beta')
    stubReleases([release('0.22.0-beta.2'), release('0.22.0-alpha.9'), release('0.22.0-beta.1'), release('0.21.5')])
    expect((await mod.releaseNotesBetween('0.21.5', '0.22.0-beta.2')).map((n) => n.version)).toEqual(['0.22.0-beta.2', '0.22.0-beta.1'])
  })
})

describe('a check and the channels the account allows', () => {
  let mod: typeof import('../src/app-update.js')
  beforeAll(async () => { mod = await import('../src/app-update.js') })
  beforeEach(() => { rmSync(join(home, 'app'), { recursive: true, force: true }); install(); signIn() })
  afterEach(() => vi.unstubAllGlobals())

  type Answer = { status: number; body: unknown } | 'down'
  const NOT_ALLOWED: Answer = { status: 403, body: { error: 'channel_not_allowed', message: 'the alpha channel is not open to this account; use beta' } }
  const listed = (...versions: string[]): Answer => ({ status: 200, body: { releases: versions.map((v) => release(v)) } })
  /** The account service: /v1/me and the release list of each channel; `meanwhile` runs while a list is asked for. */
  const stubService = (me: Answer, lists: Partial<Record<string, Answer>>, meanwhile?: (channel: string) => void) => {
    const answer = (a: Answer | undefined) => {
      if (a === 'down') throw new TypeError('fetch failed')
      return new Response(JSON.stringify(a?.body ?? { error: 'not_found' }), { status: a?.status ?? 404 })
    }
    const fetch = vi.fn(async (url: string) => {
      const { pathname, searchParams } = new URL(url)
      if (pathname === '/v1/me') return answer(me)
      const channel = searchParams.get('channel') ?? ''
      meanwhile?.(channel)
      return answer(lists[channel])
    })
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const releaseCalls = (fetch: ReturnType<typeof stubService>) =>
    fetch.mock.calls.map(([url]) => new URL(url)).filter((u) => u.pathname === '/v1/releases').map((u) => u.searchParams.get('channel'))
  const me = (channels: unknown): Answer => ({ status: 200, body: { account: 'acc_1', email: 'a@example.com', beta: false, brains: [], channels } })
  const MOVED = 'Alpha is for internal accounts only. This cockpit now gets beta updates.'

  it('stores the channels /v1/me names and offers them', async () => {
    stubService(me(['stable', 'beta', 'alpha', 'next']), { stable: listed('0.27.1') })
    expect((await mod.checkForUpdate()).channels).toEqual(['stable', 'beta', 'alpha'])
    expect(JSON.parse(readFileSync(stateFile, 'utf8')).allowedChannels).toEqual(['stable', 'beta', 'alpha'])
    stubService(me(['stable', 'beta']), { stable: listed('0.27.1') })
    expect((await mod.checkForUpdate()).channels).toEqual(['stable', 'beta'])
  })

  it('keeps the stored channels when /v1/me cannot be read', async () => {
    writeState({ allowedChannels: ['stable', 'beta', 'alpha'] })
    for (const answer of ['down', { status: 500, body: {} }, me(undefined), me('alpha')] as Answer[]) {
      stubService(answer, { stable: listed('0.27.1') })
      const status = await mod.checkForUpdate()
      expect(status.channels).toEqual(['stable', 'beta', 'alpha'])
      expect(status.latest?.version).toBe('0.27.1')
    }
  })

  it('on a channel the account does not allow, moves to beta with a notice and lists beta in the same check', async () => {
    writeState({ channel: 'alpha', latest: { version: '0.28.0-alpha.15', publishedAt: null } })
    const fetch = stubService(me(['stable', 'beta']), { alpha: NOT_ALLOWED, beta: listed('0.27.1-beta.3', '0.27.0') })
    const status = await mod.checkForUpdate()
    expect(releaseCalls(fetch)).toEqual(['alpha', 'beta'])
    expect(status).toMatchObject({ channel: 'beta', notice: MOVED, channels: ['stable', 'beta'], error: null })
    // No downgrade: the beta is lower than the alpha this cockpit runs.
    expect(status.latest?.version).toBe('0.27.1-beta.3')
    expect(status.available).toBe(false)
    expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ channel: 'beta', notice: MOVED })
  })

  it('a 403 with another body is an error, and the channel stays', async () => {
    writeState({ channel: 'alpha', allowedChannels: ['stable', 'beta', 'alpha'] })
    const fetch = stubService(me(['stable', 'beta', 'alpha']), { alpha: { status: 403, body: { error: 'forbidden' } }, beta: listed('0.27.1-beta.3') })
    const status = await mod.checkForUpdate()
    expect(releaseCalls(fetch)).toEqual(['alpha'])
    expect(status).toMatchObject({ channel: 'alpha', notice: null, error: 'The account service answered 403 for the releases.' })
  })

  it('a refused beta is an error, not another move', async () => {
    writeState({ channel: 'beta' })
    const fetch = stubService(me(['stable']), { beta: { ...NOT_ALLOWED, body: { error: 'channel_not_allowed' } }, stable: listed('0.27.1') })
    const status = await mod.checkForUpdate()
    expect(releaseCalls(fetch)).toEqual(['beta'])
    expect(status).toMatchObject({ channel: 'beta', notice: null, error: 'The beta channel is not open to your account.' })
  })

  it('the notes and an update on a refused channel say so and leave the channel to the check', async () => {
    writeState({ channel: 'alpha', allowedChannels: ['stable', 'beta', 'alpha'] })
    stubService(me(['stable', 'beta']), { alpha: NOT_ALLOWED })
    await expect(mod.releaseFor('0.28.0-alpha.15')).rejects.toThrow('The alpha channel is not open to your account.')
    await expect(mod.releaseNotesBetween('0.28.0-alpha.14', '0.28.0-alpha.15')).rejects.toThrow('The alpha channel is not open to your account.')
    expect(mod.readAppUpdateStatus()).toMatchObject({ channel: 'alpha', notice: null })
  })

  it('a refusal of a channel the user has left meanwhile moves nothing', async () => {
    writeState({ channel: 'alpha', allowedChannels: ['stable', 'beta', 'alpha'] })
    const fetch = stubService(me(['stable', 'beta', 'alpha']), { alpha: NOT_ALLOWED, beta: listed('0.27.1-beta.3') }, (channel) => {
      if (channel === 'alpha') expect(mod.setUpdateChannel('stable')).toBeNull()
    })
    const status = await mod.checkForUpdate()
    expect(releaseCalls(fetch)).toEqual(['alpha'])
    expect(status).toMatchObject({ channel: 'stable', notice: null, latest: null, error: null, lastCheckAt: null })
  })

  it('a check that finishes after a switch stores nothing of the channel it listed', async () => {
    writeState({ channel: 'beta', allowedChannels: ['stable', 'beta', 'alpha'] })
    stubService(me(['stable', 'beta', 'alpha']), { beta: listed('0.28.0-beta.1') }, (channel) => {
      if (channel === 'beta') expect(mod.setUpdateChannel('alpha')).toBeNull()
    })
    const status = await mod.checkForUpdate()
    expect(status).toMatchObject({ channel: 'alpha', latest: null, error: null, lastCheckAt: null })
    writeState({ channel: 'beta' })
    stubService(me(['stable', 'beta', 'alpha']), { beta: { status: 500, body: {} } }, (channel) => {
      if (channel === 'beta') expect(mod.setUpdateChannel('stable')).toBeNull()
    })
    expect(await mod.checkForUpdate()).toMatchObject({ channel: 'stable', error: null, lastCheckAt: null })
  })
})
