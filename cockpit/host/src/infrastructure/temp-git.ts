import { execFile } from 'node:child_process'
import * as path from 'node:path'
import type { Unsaved } from '../domain/temp-cleanup.js'

/**
 * What exists only in the git repositories of a session's temp folder (domain/temp-cleanup.ts Unsaved): changes not
 * committed, stashes, commits on no remote branch. git never runs a program a repository names: it reads no system
 * or global config, runs without the fsmonitor and hooks, and every filter (clean, smudge, process) and diff driver
 * (textconv, command) the repository's own config names is blanked for the call, so an attribute that points at one
 * finds nothing to run. It takes no optional locks, never looks into submodules or for a repository above the one it
 * is asked about, and gets TIMEOUT_MS per command. Whatever fails or takes too long reads as "could not check" (null),
 * which keeps the folder.
 */

const TIMEOUT_MS = 10_000
const MAX_OUTPUT = 16 * 1024 * 1024
/** No file, for git on every OS: Git for Windows maps /dev/null to NUL, and refuses os.devNull there (\\.\nul). */
const GIT_NULL = '/dev/null'
const SAFE = ['--no-optional-locks', '-c', 'core.fsmonitor=', '-c', `core.hooksPath=${GIT_NULL}`]
/** The variables of a driver that name a program, blanked for every driver the repository names. */
const DRIVER_PROGRAMS: Record<string, string[]> = {
  filter: ['clean=', 'smudge=', 'process=', 'required=false'],
  diff: ['textconv=', 'command='],
}

/** The host's environment without git's own variables, which would point git elsewhere, and without its config. */
const gitEnv = (repo: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(repo)),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: GIT_NULL,
  GIT_TERMINAL_PROMPT: '0',
})

/** A git command's exit code and output; code null when it did not run to an end (no git, a timeout, too much output). */
const git = (repo: string, args: string[]) => new Promise<{ code: number | null; stdout: string }>((resolve) => {
  execFile('git', [...SAFE, ...args], { cwd: repo, env: gitEnv(repo), timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true },
    (err, stdout) => resolve({ code: !err ? 0 : typeof err.code === 'number' && !err.killed ? err.code : null, stdout: String(stdout) }))
})

const run = async (repo: string, args: string[]) => {
  const result = await git(repo, args)
  return result.code === 0 ? result.stdout : null
}

/** `-c` arguments that blank every filter and diff driver the repository's config names; null: its config could not be read. */
async function blankedDrivers(repo: string): Promise<string[] | null> {
  const listed = await git(repo, ['config', '--name-only', '--get-regexp', '^(filter|diff)\\.'])
  // 1: nothing of the kind is set.
  if (listed.code === 1) return []
  if (listed.code !== 0) return null
  const drivers = new Set<string>()
  for (const key of listed.stdout.split('\n')) {
    const first = key.indexOf('.')
    const last = key.lastIndexOf('.')
    if (last > first) drivers.add(`${key.slice(0, first)}.${key.slice(first + 1, last)}`)
  }
  return [...drivers].flatMap((driver) => DRIVER_PROGRAMS[driver.slice(0, driver.indexOf('.'))].flatMap((variable) => ['-c', `${driver}.${variable}`]))
}

const lines = (output: string) => output.split('\n').filter((line) => line.trim() !== '').length

/** One repository: changes, stashes, and whether it has commits on no remote branch; null: git could not tell. */
export async function repoUnsaved(repo: string): Promise<{ changes: number; stashes: number; unpushed: boolean } | null> {
  const blanked = await blankedDrivers(repo)
  if (blanked === null) return null
  const status = await run(repo, [...blanked, 'status', '--porcelain', '--ignore-submodules=all'])
  if (status === null) return null
  const stashes = await run(repo, [...blanked, 'stash', 'list'])
  if (stashes === null) return null
  const unpushed = await run(repo, [...blanked, 'log', '--branches', '--not', '--remotes', '-1', '--format=%H'])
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
