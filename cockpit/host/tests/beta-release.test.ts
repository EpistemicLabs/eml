import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assertPromotable, betaVersion, newestAlphaTag, previousBetaTag, renderBetaNotes, resolveBeta, type Repo } from '../../../scripts/beta-release.mjs'
import { extractReleaseHighlights } from '../src/app-update.js'

// The betas the updater's beta channel offers: a tested alpha build promoted (.github/workflows/beta-release.yml).
const BUMP_FIRST = 'Bump alpha a patch first (bash scripts/bump-version.sh X.Y.(Z+1) in a PR into alpha), publish one alpha, then promote.'

describe('beta release script', () => {
  it('numbers the first beta of a base 1', () => {
    expect(betaVersion('v0.28.0-alpha.14', [])).toBe('0.28.0-beta.1')
  })

  it('numbers the next beta one above the highest of the same base; another base and look-alikes do not count', () => {
    expect(betaVersion('v0.28.0-alpha.14', ['v0.28.0-beta.1', 'v0.28.0-beta.2', 'v0.28.0-beta.3'])).toBe('0.28.0-beta.4')
    expect(betaVersion('v0.28.0-alpha.14', ['v0.27.1-beta.7', 'v0.28.1-beta.2', 'v0.28.0-beta.2-fix', 'v0.28.0-alpha.20'])).toBe('0.28.0-beta.1')
  })

  it('promotes only an alpha tag', () => {
    for (const tag of ['v0.28.0', 'v0.28.0-beta.1', 'v0.28.0-rc.1', '0.28.0-alpha.1', 'v0.28.0-alpha.1-fix']) {
      expect(() => betaVersion(tag, []), tag).toThrow(/is not an alpha tag/)
    }
  })

  it('by default takes the newest alpha of X.Y.Z once alpha is bumped one patch to X.Y.(Z+1)', () => {
    const tags = ['v0.27.1', 'v0.28.0-alpha.9', 'v0.28.0-alpha.10', 'v0.28.0-alpha.2', 'v0.28.1-alpha.1', 'v0.28.0-beta.1', 'v0.27.0-alpha.30']
    expect(newestAlphaTag(tags)).toBe('v0.28.0-alpha.10')
    expect(newestAlphaTag(['v0.9.0-alpha.4', 'v0.9.1-alpha.1'])).toBe('v0.9.0-alpha.4')
  })

  it('by default says to bump alpha a patch first unless the newest alpha base is one patch above an alpha base', () => {
    // alpha not bumped yet (newest base 0.28.0, no 0.28.1): an older base (0.27.0) is not taken
    expect(() => newestAlphaTag(['v0.27.0-alpha.13', 'v0.28.0-alpha.13', 'v0.28.0-alpha.14', 'v0.27.1'])).toThrow(BUMP_FIRST)
    // a minor bump is not a patch bump
    expect(() => newestAlphaTag(['v0.28.0-alpha.14', 'v0.29.0-alpha.1'])).toThrow(BUMP_FIRST)
    // a bump of two patches has no X.Y.Z one below
    expect(() => newestAlphaTag(['v0.28.0-alpha.14', 'v0.28.2-alpha.1'])).toThrow(BUMP_FIRST)
    expect(() => newestAlphaTag([])).toThrow(BUMP_FIRST)
  })

  it('refuses an alpha tag of the newest base, or one that does not exist', () => {
    const tags = ['v0.28.0-alpha.14', 'v0.28.1-alpha.1']
    expect(() => assertPromotable('v0.28.0-alpha.14', tags)).not.toThrow()
    expect(() => assertPromotable('v0.28.1-alpha.1', tags)).toThrow(BUMP_FIRST)
    expect(() => assertPromotable('v0.28.0-alpha.15', tags)).toThrow('There is no tag v0.28.0-alpha.15.')
    expect(() => assertPromotable('v0.28.0-beta.1', [...tags, 'v0.28.0-beta.1'])).toThrow(/is not an alpha tag/)
  })

  it('finds the previous beta below the version; none for the first', () => {
    expect(previousBetaTag([], '0.28.0-beta.1')).toBeNull()
    expect(previousBetaTag(['v0.28.0-alpha.3', 'v0.27.1'], '0.28.0-beta.1')).toBeNull()
    expect(previousBetaTag(['v0.28.0-beta.9', 'v0.28.0-beta.10', 'v0.27.1-beta.2', 'v0.28.0-beta.11'], '0.28.0-beta.11')).toBe('v0.28.0-beta.10')
    expect(previousBetaTag(['v0.27.1-beta.2', 'v0.28.0-beta.1'], '0.28.1-beta.1')).toBe('v0.28.0-beta.1')
  })

  it("marks the notes beta, names the alpha build, and the updater reads their What's new", () => {
    const notes = renderBetaNotes('0.28.0-beta.1', 'v0.28.0-alpha.14', ['- one (#1)'])
    expect(notes).toMatch(/^## EML v0\.28\.0-beta\.1 \(Beta\)/)
    expect(notes).toContain('v0.28.0-alpha.14')
    expect(extractReleaseHighlights(notes)).toEqual(['one (#1)'])
    expect(extractReleaseHighlights(renderBetaNotes('0.28.0-beta.2', 'v0.28.0-alpha.15', []))).toEqual(['No changes since the previous beta.'])
  })

  it('writes notes that pass check-release-notes, also without a change', () => {
    const dir = mkdtempSync(join(tmpdir(), 'beta-release-notes-test-'))
    try {
      mkdirSync(join(dir, 'docs', 'release-notes'), { recursive: true })
      const check = resolve(__dirname, '../../../scripts/check-release-notes.mjs')
      for (const [version, lines] of [['0.28.0-beta.1', ['- one (#1)']], ['0.28.0-beta.2', []]] as const) {
        writeFileSync(join(dir, 'docs', 'release-notes', `v${version}.md`), renderBetaNotes(version, 'v0.28.0-alpha.14', lines))
        expect(execFileSync(process.execPath, [check, version], { cwd: dir, encoding: 'utf8' })).toContain(`v${version}.md: 1 highlights`)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('resolving the beta to build', () => {
  const ALPHA = 'v0.28.0-alpha.14'
  const TAGS = ['v0.27.1', 'v0.28.0-alpha.13', ALPHA, 'v0.28.1-alpha.1']
  const commits: Record<string, string> = { 'v0.28.0-alpha.13': 'sha13', [ALPHA]: 'sha14', 'v0.28.1-alpha.1': 'sha15', 'v0.28.0-beta.1': 'sha13' }
  /** A repository where every check passes; `ancestors` lists the pairs "a<b" where a is an ancestor of b. */
  const repo = (patch: Partial<Repo> = {}): Repo => ({
    commitOf: (tag) => commits[tag],
    isAncestor: (a, b) => ['sha13<sha14', 'sha14<origin/alpha', 'sha13<origin/alpha'].includes(`${a}<${b}`),
    isPrerelease: () => true,
    hasFile: () => true,
    ...patch,
  })

  it('names the alpha tag, its commit and the beta version', () => {
    expect(resolveBeta('', TAGS, repo())).toEqual({ tag: ALPHA, sha: 'sha14', version: '0.28.0-beta.1' })
    expect(resolveBeta(ALPHA, [...TAGS, 'v0.28.0-beta.1'], repo())).toEqual({ tag: ALPHA, sha: 'sha14', version: '0.28.0-beta.2' })
  })

  it('refuses a tag whose commit is not on the alpha branch', () => {
    expect(() => resolveBeta(ALPHA, TAGS, repo({ isAncestor: () => false }))).toThrow(`${ALPHA} is not on the alpha branch: its commit is not in origin/alpha.`)
  })

  it('refuses a tag without a GitHub pre-release', () => {
    const asked: string[] = []
    expect(() => resolveBeta('', TAGS, repo({ isPrerelease: (tag) => { asked.push(tag); return false } }))).toThrow(`${ALPHA} has no GitHub pre-release; promote a published alpha.`)
    expect(asked).toEqual([ALPHA])
  })

  it('refuses a commit from before the beta channel', () => {
    const files: string[] = []
    expect(() => resolveBeta(ALPHA, TAGS, repo({ hasFile: (sha, file) => { files.push(`${sha}:${file}`); return false } }))).toThrow(`${ALPHA} predates the beta channel; promote a newer alpha`)
    expect(files).toEqual(['sha14:scripts/beta-release.mjs'])
  })

  it('refuses a base already released as stable', () => {
    expect(() => resolveBeta(ALPHA, [...TAGS, 'v0.28.0'], repo())).toThrow('v0.28.0 is already a stable release; a beta of it would come after it.')
  })

  it('refuses a commit older than or equal to the last beta of the base', () => {
    const tags = [...TAGS, 'v0.28.0-beta.1']
    // the last beta is on the same commit
    expect(() => resolveBeta(ALPHA, tags, repo({ commitOf: (tag) => (tag === 'v0.28.0-beta.1' ? 'sha14' : commits[tag]) })))
      .toThrow(`${ALPHA} is older than or equal to the last beta v0.28.0-beta.1, nothing to promote.`)
    // the last beta is on a commit that is not an ancestor of this one
    expect(() => resolveBeta('v0.28.0-alpha.13', tags, repo({ commitOf: (tag) => (tag === 'v0.28.0-beta.1' ? 'sha14' : commits[tag]) })))
      .toThrow('v0.28.0-alpha.13 is older than or equal to the last beta v0.28.0-beta.1, nothing to promote.')
    // a beta of another base does not count
    expect(resolveBeta(ALPHA, [...TAGS, 'v0.27.1-beta.4'], repo({ commitOf: (tag) => commits[tag] ?? 'other' })).version).toBe('0.28.0-beta.1')
  })
})
