import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the module.
// The tarballs come from the account service with the account login in <home>/account.
const home = mkdtempSync(join(tmpdir(), 'cockpit-update-download-test-'))
process.env.EML_COCKPIT_HOME = home
writeFileSync(join(home, 'account'), JSON.stringify({ url: 'http://account.test', email: 'a@example.com', session: 'emla_test' }), { mode: 0o600 })

const v = '0.22.0-alpha.3'
const files: Record<string, string> = {
  [`eml-cockpit-${v}.tgz`]: 'cockpit bytes',
  [`engramprotocol-mcp-server-${v}.tgz`]: 'mcp bytes',
}
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const sums = (overrides: Record<string, string> = {}) =>
  Object.entries(files).map(([name, text]) => `${overrides[name] ?? sha(text)}  ${name}`).join('\n') + '\n'
const release = (sumsText: string) => ({
  version: v,
  publishedAt: null,
  body: '',
  assets: [...Object.entries(files).map(([name, text]) => ({ name, size: text.length })), { name: 'SHA256SUMS', size: sumsText.length }],
})

describe('downloading a release through the account service', () => {
  let mod: typeof import('../src/app-update.js')
  let dir: string
  beforeAll(async () => { mod = await import('../src/app-update.js') })
  afterEach(() => { vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }) })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  const stubAssets = (sumsText: string) => {
    const fetch = vi.fn(async (url: string) => {
      const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
      const text = name === 'SHA256SUMS' ? sumsText : files[name]
      return text === undefined ? new Response('{}', { status: 404 }) : new Response(text)
    })
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('fetches each tarball and SHA256SUMS from the release route with the account login, and checks them', async () => {
    dir = mkdtempSync(join(tmpdir(), 'tarballs-'))
    const fetch = stubAssets(sums())
    await mod.downloadVerified(release(sums()), dir)
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      `http://account.test/v1/releases/v${v}/assets/eml-cockpit-${v}.tgz`,
      `http://account.test/v1/releases/v${v}/assets/engramprotocol-mcp-server-${v}.tgz`,
      `http://account.test/v1/releases/v${v}/assets/SHA256SUMS`,
    ])
    for (const [, init] of fetch.mock.calls as unknown as Array<[string, { headers: Record<string, string> }]>) {
      expect(init.headers.authorization).toBe('Bearer emla_test')
    }
    expect(readFileSync(join(dir, `eml-cockpit-${v}.tgz`), 'utf8')).toBe('cockpit bytes')
  })

  it('refuses a tarball that does not match SHA256SUMS', async () => {
    dir = mkdtempSync(join(tmpdir(), 'tarballs-'))
    const wrong = sums({ [`eml-cockpit-${v}.tgz`]: sha('other') })
    stubAssets(wrong)
    await expect(mod.downloadVerified(release(wrong), dir)).rejects.toThrow(/checksum mismatch/)
  })

  it('refuses a release without one of the assets', async () => {
    dir = mkdtempSync(join(tmpdir(), 'tarballs-'))
    stubAssets(sums())
    const partial = { ...release(sums()), assets: release(sums()).assets.filter((a) => a.name !== 'SHA256SUMS') }
    await expect(mod.downloadVerified(partial, dir)).rejects.toThrow(/has no asset SHA256SUMS/)
  })

  it('names the download that failed', async () => {
    dir = mkdtempSync(join(tmpdir(), 'tarballs-'))
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 502 })))
    await expect(mod.downloadVerified(release(sums()), dir)).rejects.toThrow(`download eml-cockpit-${v}.tgz → HTTP 502`)
  })
})
