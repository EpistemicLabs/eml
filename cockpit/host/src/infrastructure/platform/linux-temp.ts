import { execFile, execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { TempCleanupOs } from '../../domain/platform.js'

/**
 * The temp cleanup on Linux (Platform.tempCleanup). Whether a folder is in use comes from /proc: every process of
 * this user, its working folder, its open files and its temp variables. Removing is GNU rm with --one-file-system,
 * which never follows a link and never crosses into another file system mounted inside; a system whose rm is not GNU
 * coreutils has no cleanup.
 */

const TEMP_VARIABLES = ['TMPDIR=', 'CLAUDE_CODE_TMPDIR=']
const RM = ['/usr/bin/rm', '/bin/rm']

/** The folder right below `root` that `file` is in; null when it is not below it. */
function folderBelow(file: string, roots: readonly string[]): string | null {
  for (const root of roots) {
    if (!file.startsWith(root + path.sep)) continue
    const name = file.slice(root.length + 1).split(path.sep)[0]
    if (name) return name
  }
  return null
}

const readlink = (link: string) => fs.promises.readlink(link).catch(() => null)

/** The paths a process names: its working folder, its open files, its temp variables; empty when it is gone. */
async function pathsOf(proc: string, pid: string): Promise<string[]> {
  const dir = path.join(proc, pid)
  const [cwd, fds, environ] = await Promise.all([
    readlink(path.join(dir, 'cwd')),
    fs.promises.readdir(path.join(dir, 'fd')).catch(() => [] as string[]),
    fs.promises.readFile(path.join(dir, 'environ'), 'utf8').catch(() => ''),
  ])
  const files = await Promise.all(fds.map((fd) => readlink(path.join(dir, 'fd', fd))))
  const temps = environ.split('\0').flatMap((variable) => {
    const name = TEMP_VARIABLES.find((prefix) => variable.startsWith(prefix))
    return name ? [variable.slice(name.length)] : []
  })
  return [cwd, ...files, ...temps].filter((file): file is string => !!file && path.isAbsolute(file))
}

export async function procInUse(root: string, proc = '/proc', uid = process.getuid?.()): Promise<Set<string> | null> {
  let pids: string[]
  try {
    pids = (await fs.promises.readdir(proc)).filter((name) => /^\d+$/.test(name))
  } catch {
    return null
  }
  const real = await fs.promises.realpath(root).catch(() => root)
  const roots = [...new Set([path.resolve(root), real])]
  const used = new Set<string>()
  for (const pid of pids) {
    const owner = await fs.promises.stat(path.join(proc, pid)).then((stat) => stat.uid, () => null)
    if (owner === null || owner !== uid) continue
    for (const file of await pathsOf(proc, pid)) {
      const name = folderBelow(file, roots)
      if (name) used.add(name)
    }
  }
  return used
}

function rmRemove(rm: string) {
  return (dir: string) => new Promise<void>((resolve, reject) => {
    if (!path.isAbsolute(dir)) {
      reject(new Error('remove needs an absolute path'))
      return
    }
    // What rm says names the files it could not remove: only how it ended is passed on.
    execFile(rm, ['-rf', '--one-file-system', '--', dir], { timeout: 10 * 60_000 }, (err) => {
      if (!err) resolve()
      else reject(new Error(typeof err.code === 'number' ? `rm exited with ${err.code}` : `rm ended with ${err.signal ?? 'an error'}`))
    })
  })
}

let checked: TempCleanupOs | null | undefined

/** The cleanup, once rm has been found to be GNU coreutils' (asked once); null without it. */
export function linuxTempCleanup(): TempCleanupOs | null {
  if (checked !== undefined) return checked
  const rm = RM.find((bin) => fs.existsSync(bin))
  let gnu = false
  try {
    gnu = !!rm && execFileSync(rm, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 }).toString().includes('GNU coreutils')
  } catch {
    gnu = false
  }
  checked = rm && gnu ? { inUse: (root) => procInUse(root), remove: rmRemove(rm) } : null
  return checked
}
