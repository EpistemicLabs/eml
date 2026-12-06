import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * vitest globalSetup: one temp root per test run. It points TMPDIR, TMP and TEMP at a fresh
 * `eml-test-run-*` folder before any worker starts, so every os.tmpdir() in the tests, in the
 * forked workers and in the processes they spawn lands inside it, and the run removes it at the end.
 * A run that was killed leaves its root behind; the next run removes the ones older than a day.
 */
const RUN_ROOT_PREFIX = 'eml-test-run-'
const STALE_AFTER_MS = 24 * 60 * 60 * 1000
// Windows keeps a file locked for a moment after a process used it; rmSync retries EBUSY and
// EPERM with a growing delay, with the cockpit's retry budget (cockpit/host/src/fs-retry.ts).
const FS_RETRY = { maxRetries: 10, retryDelay: 100 }

let runRoot: string | undefined

/**
 * Removes this user's run roots in `dir` older than a day: only directories, never through a
 * symlink. It never stops a test run: a root it cannot remove stays, with a warning.
 */
export function removeStaleRunRoots(dir: string, now: number): void {
  const uid = process.getuid?.()
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(RUN_ROOT_PREFIX)) continue
    const path = join(dir, entry.name)
    try {
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (!stat?.isDirectory() || (uid !== undefined && stat.uid !== uid)) continue
      if (now - stat.mtimeMs > STALE_AFTER_MS) rmSync(path, { recursive: true, force: true, ...FS_RETRY })
    } catch (e) {
      console.warn(`could not remove the old test run root ${path}: ${(e as NodeJS.ErrnoException).code ?? String(e)}`)
    }
  }
}

export function setup(): void {
  removeStaleRunRoots(tmpdir(), Date.now())
  runRoot = mkdtempSync(join(tmpdir(), RUN_ROOT_PREFIX))
  process.env.TMPDIR = runRoot
  process.env.TMP = runRoot
  process.env.TEMP = runRoot
}

export function teardown(): void {
  if (runRoot) rmSync(runRoot, { recursive: true, force: true, ...FS_RETRY })
}
