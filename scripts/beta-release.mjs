#!/usr/bin/env node
// The betas: a tested alpha build promoted (.github/workflows/beta-release.yml).
//
//   node scripts/beta-release.mjs resolve   prints the alpha tag to promote and the command that runs
//                                            beta-release.yml on it
//   node scripts/beta-release.mjs resolve <alpha tag>
//                                            prints tag=, sha= and version= of the beta to build (the workflow)
//   node scripts/beta-release.mjs notes <version> <alpha tag> <sha> <file>
//                                            writes the beta's notes to <file>
//
// A beta is built from an alpha tag vX.Y.Z-alpha.N as X.Y.Z-beta.M, M one above
// the highest beta tag of X.Y.Z; the tags are the counter, so a failed run takes
// no number. Semver puts X.Y.Z-alpha.N below X.Y.Z-beta.M, so a beta of the base
// alpha still builds on would be offered to alpha cockpits as an update and hide
// that base's later alphas: only an alpha of a base below the newest alpha base
// is promoted. Without a tag, resolve suggests the newest alpha of X.Y.Z, only
// when the newest alpha base is X.Y.(Z+1): alpha was just bumped one patch. The
// tag must be on alpha, published as a GitHub pre-release and new enough to know
// the beta channel (its commit has this script); its base must not be stable yet,
// and its commit must come after the base's last beta. The notes list what came
// in since the previous beta (or since main, for the first): the pull requests
// merged into alpha by their title, other commits by their subject.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { noteLines, prTitleFromGh } from './alpha-release.mjs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

const BUMP_FIRST = 'Bump alpha a patch first (bash scripts/bump-version.sh X.Y.(Z+1) in a PR into alpha), publish one alpha, then promote.'
const ALPHA_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)-alpha\.(\d+)$/
const BETA_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)-beta\.(\d+)$/

const parse = (re, tag) => {
  const m = re.exec(tag)
  return m ? { tag, base: [Number(m[1]), Number(m[2]), Number(m[3])], n: Number(m[4]) } : null
}
const compareBase = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const compareTag = (a, b) => compareBase(a.base, b.base) || a.n - b.n
const alphasOf = (tags) => tags.map((tag) => parse(ALPHA_TAG_RE, tag)).filter(Boolean)
const newestBaseOf = (alphas) => alphas.reduce((newest, a) => (compareBase(a.base, newest) > 0 ? a.base : newest), alphas[0].base)

function parseAlpha(tag) {
  const alpha = parse(ALPHA_TAG_RE, tag)
  if (!alpha) throw new Error(`${tag} is not an alpha tag (vX.Y.Z-alpha.N).`)
  return alpha
}

export function newestAlphaTag(tags) {
  const alphas = alphasOf(tags)
  if (alphas.length === 0) throw new Error(BUMP_FIRST)
  const [x, y, z] = newestBaseOf(alphas)
  const below = alphas.filter((a) => z > 0 && compareBase(a.base, [x, y, z - 1]) === 0).sort(compareTag)
  if (below.length === 0) throw new Error(BUMP_FIRST)
  return below[below.length - 1].tag
}

export function assertPromotable(alphaTag, tags) {
  const alpha = parseAlpha(alphaTag)
  if (!tags.includes(alphaTag)) throw new Error(`There is no tag ${alphaTag}.`)
  if (compareBase(alpha.base, newestBaseOf(alphasOf(tags))) >= 0) {
    throw new Error(`${alphaTag} is of the base alpha still builds on: its beta would be offered to alpha cockpits as an update. ${BUMP_FIRST}`)
  }
}

export function betaVersion(alphaTag, tags) {
  const alpha = parseAlpha(alphaTag)
  const taken = tags.map((tag) => parse(BETA_TAG_RE, tag)).filter((b) => b && compareBase(b.base, alpha.base) === 0).map((b) => b.n)
  return `${alpha.base.join('.')}-beta.${Math.max(0, ...taken) + 1}`
}

export function previousBetaTag(tags, version) {
  const current = parse(BETA_TAG_RE, `v${version}`)
  const older = tags.map((tag) => parse(BETA_TAG_RE, tag)).filter((b) => b && (!current || compareTag(b, current) < 0)).sort(compareTag)
  return older.length > 0 ? older[older.length - 1].tag : null
}

/**
 * The beta to build: the alpha tag (the requested one, else the default), its
 * commit and the beta version. `repo` answers what git and GitHub know, so the
 * checks run without them in the tests.
 */
export function resolveBeta(requested, tags, repo) {
  const tag = requested || newestAlphaTag(tags)
  assertPromotable(tag, tags)
  const sha = repo.commitOf(tag)
  if (!repo.isAncestor(sha, 'origin/alpha')) throw new Error(`${tag} is not on the alpha branch: its commit is not in origin/alpha.`)
  if (!repo.isPrerelease(tag)) throw new Error(`${tag} has no GitHub pre-release; promote a published alpha.`)
  if (!repo.hasFile(sha, 'scripts/beta-release.mjs')) throw new Error(`${tag} predates the beta channel; promote a newer alpha`)
  const version = betaVersion(tag, tags)
  const base = version.replace(/-.*$/, '')
  if (tags.includes(`v${base}`)) throw new Error(`v${base} is already a stable release; a beta of it would come after it.`)
  const last = previousBetaTag(tags.filter((t) => t.startsWith(`v${base}-beta.`)), version)
  if (last) {
    const lastSha = repo.commitOf(last)
    if (lastSha === sha || !repo.isAncestor(lastSha, sha)) throw new Error(`${tag} is older than or equal to the last beta ${last}, nothing to promote.`)
  }
  return { tag, sha, version }
}

/** What git and GitHub know, for resolveBeta. */
const liveRepo = {
  commitOf: (tag) => git('rev-list', '-n', '1', tag),
  isAncestor: (a, b) => succeeds('git', ['merge-base', '--is-ancestor', a, b]),
  isPrerelease: (tag) => {
    try {
      return execFileSync('gh', ['release', 'view', tag, '--json', 'isPrerelease', '-q', '.isPrerelease'], { encoding: 'utf8' }).trim() === 'true'
    } catch {
      return false
    }
  },
  hasFile: (sha, file) => succeeds('git', ['cat-file', '-e', `${sha}:${file}`]),
}

function succeeds(file, args) {
  try {
    execFileSync(file, args, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function renderBetaNotes(version, alphaTag, lines) {
  return [
    `## EML v${version} (Beta)`,
    '',
    `A beta: the alpha build ${alphaTag}, tested on Linux, macOS and Windows. New features before they reach Stable,`,
    'offered to cockpits on the Beta (earlier updates) channel (Settings › About › Updates).',
    '',
    "### What's new",
    '',
    ...(lines.length > 0 ? lines : ['- No changes since the previous beta.']),
    '',
  ].join('\n')
}

function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'resolve') {
    const requested = args[0] ?? ''
    const { tag, sha, version } = resolveBeta(requested, git('tag', '-l', 'v*').split('\n').filter(Boolean), liveRepo)
    if (!requested) {
      console.log(`Promote ${tag} (${git('log', '-1', '--format=%cr', sha)}) as v${version}:`)
      console.log(`  gh workflow run beta-release.yml --ref ${tag}`)
      return
    }
    console.log(`tag=${tag}`)
    console.log(`sha=${sha}`)
    console.log(`version=${version}`)
    return
  }
  const [version, alphaTag, sha, file] = args
  if (command === 'notes' && version && alphaTag && sha && file) {
    const betas = git('tag', '-l', 'v*-beta.*', '--merged', sha).split('\n').filter(Boolean)
    const from = previousBetaTag(betas, version) ?? git('merge-base', sha, 'origin/main')
    const log = git('log', '--first-parent', '--format=%s', `${from}..${sha}`)
    const commits = log.split('\n').filter(Boolean).map((subject) => ({ subject }))
    writeFileSync(file, renderBetaNotes(version, alphaTag, noteLines(commits, prTitleFromGh)))
    console.log(`[beta] ${file}: ${commits.length} changes since ${from}`)
    return
  }
  console.error('usage: beta-release.mjs resolve [<alpha tag>] | notes <version> <alpha tag> <sha> <file>')
  process.exit(1)
}

if (import.meta.url === `file://${process.argv[1]}`) main()
