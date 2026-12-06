import { execFile } from 'node:child_process'
import * as path from 'node:path'
import type { Unsaved } from '../domain/temp-cleanup.js'

/**
 * What exists only in the git repositories of a session's temp folder (domain/temp-cleanup.ts Unsaved): changes not
 * committed, stashes, commits on no remote branch. git runs without optional locks, without the repository's
 * fsmonitor or hooks, never looks for a repository above the one it is asked about, and gets TIMEOUT_MS per command.
 * Whatever fails or takes too long reads as "could not check" (null), which keeps the folder.
 */

const TIMEOUT_MS = 10_000
const MAX_OUTPUT = 16 * 1024 * 1024
const SAFE = ['--no-optional-locks', '-c', 'core.fsmonitor=', '-c', 'core.hooksPath=/dev/null']

/** The host's environment without git's own variables, which would point git elsewhere. */
const gitEnv = (repo: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(repo)),
  GIT_TERMINAL_PROMPT: '0',
})

const run = (repo: string, args: string[]) => new Promise<string | null>((resolve) => {
  execFile('git', [...SAFE, ...args], { cwd: repo, env: gitEnv(repo), timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true },
    (err, stdout) => resolve(err ? null : String(stdout)))
})

const lines = (output: string) => output.split('\n').filter((line) => line.trim() !== '').length

/** One repository: changes, stashes, and whether it has commits on no remote branch; null: git could not tell. */
export async function repoUnsaved(repo: string): Promise<{ changes: number; stashes: number; unpushed: boolean } | null> {
  const status = await run(repo, ['status', '--porcelain'])
  if (status === null) return null
  const stashes = await run(repo, ['stash', 'list'])
  if (stashes === null) return null
  const unpushed = await run(repo, ['log', '--branches', '--not', '--remotes', '-1', '--format=%H'])
  if (unpushed === null) return null
  return { changes: lines(status), stashes: lines(stashes), unpushed: unpushed.trim() !== '' }
}

/**
 * A folder's work that exists nowhere else: its repositories (`gitDirs`, relative to `dir`), one after another, and
 * its kept files; null when one repository could not be checked.
 */
export async function unsavedWork(dir: string, gitDirs: readonly string[], keptFiles: number): Promise<Unsaved | null> {
  const total: Unsaved = { changes: 0, stashes: 0, unpushed: 0, keptFiles }
  for (const gitDir of gitDirs) {
    const repo = await repoUnsaved(path.join(dir, gitDir))
    if (!repo) return null
    total.changes += repo.changes
    total.stashes += repo.stashes
    if (repo.unpushed) total.unpushed += 1
  }
  return total
}
