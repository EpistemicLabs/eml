import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repoUnsaved, unsavedWork } from '../src/infrastructure/temp-git.js'

// What exists only in a temp folder's git repositories (infrastructure/temp-git.ts), against real repositories under
// the run's temp root.

let base: string
beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'cockpit-temp-git-test-')) })
afterEach(() => { rmSync(base, { recursive: true, force: true }) })

// The test's own commits: no signing, no hooks, whatever the machine's git config says.
const git = (cwd: string, ...args: string[]) => execFileSync('git', [
  '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
  '-c', 'init.defaultBranch=main', ...args,
], { cwd, stdio: 'pipe' })

/** A clone of a remote with one commit, pushed: nothing in it exists only here. */
const clone = () => {
  const remote = join(base, 'remote.git')
  git(base, 'init', '--bare', remote)
  const repo = join(base, 'repo')
  git(base, 'clone', remote, repo)
  writeFileSync(join(repo, 'a.txt'), 'a')
  git(repo, 'add', 'a.txt')
  git(repo, 'commit', '-m', 'a')
  git(repo, 'push', 'origin', 'HEAD')
  return repo
}

describe('repoUnsaved', () => {
  it('finds nothing in a clean clone whose commits are on its remote', async () => {
    expect(await repoUnsaved(clone())).toEqual({ changes: 0, stashes: 0, unpushed: false })
  })

  it('counts changes not committed, stashes, and sees commits on no remote branch', async () => {
    const repo = clone()
    writeFileSync(join(repo, 'a.txt'), 'changed')
    writeFileSync(join(repo, 'new.txt'), 'new')
    expect(await repoUnsaved(repo)).toEqual({ changes: 2, stashes: 0, unpushed: false })

    git(repo, 'stash', '--include-untracked')
    expect(await repoUnsaved(repo)).toEqual({ changes: 0, stashes: 1, unpushed: false })
    git(repo, 'stash', 'drop')

    writeFileSync(join(repo, 'b.txt'), 'b')
    git(repo, 'add', 'b.txt')
    git(repo, 'commit', '-m', 'b')
    expect(await repoUnsaved(repo)).toEqual({ changes: 0, stashes: 0, unpushed: true })
  })

  it('sees the commits of a repository without a remote as on no remote', async () => {
    const repo = join(base, 'local')
    mkdirSync(repo)
    git(repo, 'init')
    writeFileSync(join(repo, 'a.txt'), 'a')
    git(repo, 'add', 'a.txt')
    git(repo, 'commit', '-m', 'a')
    expect(await repoUnsaved(repo)).toEqual({ changes: 0, stashes: 0, unpushed: true })
  })

  it('cannot tell for a damaged .git, and never asks a repository above it', async () => {
    clone()
    const inner = join(base, 'repo', 'inner')
    mkdirSync(join(inner, '.git'), { recursive: true })
    writeFileSync(join(inner, '.git', 'HEAD'), 'garbage')
    expect(await repoUnsaved(inner)).toBeNull()
    const file = join(base, 'repo', 'wt')
    mkdirSync(file)
    writeFileSync(join(file, '.git'), 'gitdir: /nowhere/at/all')
    expect(await repoUnsaved(file)).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('never runs a program the repository\'s config names (fsmonitor)', async () => {
    const repo = clone()
    const sentinel = join(base, 'ran')
    const script = join(base, 'monitor.sh')
    writeFileSync(script, `#!/bin/sh\ntouch '${sentinel}'\n`)
    chmodSync(script, 0o755)
    git(repo, 'config', 'core.fsmonitor', script)
    writeFileSync(join(repo, 'a.txt'), 'changed')
    expect(await repoUnsaved(repo)).toEqual({ changes: 1, stashes: 0, unpushed: false })
    expect(existsSync(sentinel)).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('git never runs a program the repository names', () => {
  it('runs no clean filter and no textconv driver from .gitattributes and .git/config, and still sees the change', async () => {
    const repo = clone()
    const marker = (name: string) => join(base, `ran-${name}`)
    const script = (name: string) => {
      const file = join(base, `${name}.sh`)
      writeFileSync(file, `#!/bin/sh\ntouch '${marker(name)}'\ncat\n`)
      chmodSync(file, 0o755)
      return file
    }
    writeFileSync(join(repo, '.gitattributes'), 'a.txt filter=evil diff=evil\n')
    git(repo, 'add', '.gitattributes')
    git(repo, 'commit', '-m', 'attributes')
    git(repo, 'push', 'origin', 'HEAD')
    git(repo, 'config', 'filter.evil.clean', script('clean'))
    git(repo, 'config', 'filter.evil.smudge', script('smudge'))
    git(repo, 'config', 'filter.evil.required', 'true')
    git(repo, 'config', 'diff.evil.textconv', script('textconv'))
    // A change of the same size: git has to read the file, through its filter, to see it.
    writeFileSync(join(repo, 'a.txt'), 'b')
    // The filter is live: git as it is configured runs it for a status.
    execFileSync('git', ['status', '--porcelain'], { cwd: repo, stdio: 'pipe' })
    expect(existsSync(marker('clean'))).toBe(true)
    rmSync(marker('clean'))

    expect(await unsavedWork(base, ['repo'], 0)).toEqual({ changes: 1, stashes: 0, unpushed: 0, keptFiles: 0 })
    for (const name of ['clean', 'smudge', 'textconv']) expect(existsSync(marker(name)), name).toBe(false)
  })
})

describe('unsavedWork', () => {
  it('adds up the repositories of a folder and its kept files', async () => {
    const repo = clone()
    writeFileSync(join(repo, 'a.txt'), 'changed')
    expect(await unsavedWork(base, ['repo'], 2)).toEqual({ changes: 1, stashes: 0, unpushed: 0, keptFiles: 2 })
    expect(await unsavedWork(base, [], 0)).toEqual({ changes: 0, stashes: 0, unpushed: 0, keptFiles: 0 })
  })

  it('cannot tell when one repository cannot be read', async () => {
    clone()
    mkdirSync(join(base, 'broken', '.git'), { recursive: true })
    expect(await unsavedWork(base, ['repo', 'broken'], 0)).toBeNull()
  })
})
