import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { platformFor } from '../src/infrastructure/platform/index.js'

// The temp cleanup's OS part (Platform.tempCleanup): Linux only, with real processes and files under the run's temp
// root. macOS and Windows have none: the OS cleans the folders there.

describe('Platform.tempCleanup', () => {
  it('is none on macOS and Windows', () => {
    expect(platformFor('darwin').tempCleanup).toBeNull()
    expect(platformFor('win32').tempCleanup).toBeNull()
  })
})

describe.runIf(process.platform === 'linux')('Platform.tempCleanup on Linux', () => {
  const cleanup = platformFor('linux').tempCleanup!
  let base: string
  let root: string
  const children: ChildProcess[] = []

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'cockpit-temp-os-test-'))
    root = join(base, 's')
    for (const name of ['cwd', 'file', 'env', 'idle']) mkdirSync(join(root, name), { recursive: true })
  })
  afterEach(() => {
    for (const child of children.splice(0)) child.kill('SIGKILL')
    rmSync(base, { recursive: true, force: true })
  })

  const start = (args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv }) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'ignore'], ...opts })
    children.push(child)
    return new Promise<ChildProcess>((resolve) => { child.stdout!.once('data', () => resolve(child)) })
  }
  const exited = (child: ChildProcess) => new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve()
    else child.once('exit', () => resolve())
  })
  const HOLD = 'process.stdout.write("ready"); setInterval(() => {}, 1000)'

  it('is there on this Linux', () => {
    expect(cleanup).not.toBeNull()
  })

  it('sees a folder in use by a working folder, an open file, or the temp variables alone, and free once they exit', async () => {
    const env = { ...process.env, TMPDIR: tmpdir() }
    const atCwd = await start(['-e', HOLD], { cwd: join(root, 'cwd'), env })
    const holding = await start(['-e', `require("fs").openSync(${JSON.stringify(join(root, 'file', 'held.log'))}, "w"); ${HOLD}`], { cwd: base, env })
    const withEnv = await start(['-e', HOLD], { cwd: base, env: { ...env, TMPDIR: join(root, 'env') } })
    expect([...(await cleanup.inUse(root))!].sort()).toEqual(['cwd', 'env', 'file'])

    for (const child of [atCwd, holding, withEnv]) child.kill('SIGKILL')
    await Promise.all([atCwd, holding, withEnv].map(exited))
    expect(await cleanup.inUse(root)).toEqual(new Set())
  })

  it('sees a folder named by CLAUDE_CODE_TMPDIR', async () => {
    await start(['-e', HOLD], { cwd: base, env: { ...process.env, CLAUDE_CODE_TMPDIR: join(root, 'idle', 'deeper') } })
    expect(await cleanup.inUse(root)).toEqual(new Set(['idle']))
  })

  it('removes a folder with all in it, and never what a link in it points to', async () => {
    const outside = join(base, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'sentinel'), 'keep me')
    const item = join(base, 'trash', 'a1-1')
    mkdirSync(join(item, 'folder', 'deep'), { recursive: true })
    writeFileSync(join(item, 'folder', 'deep', 'x'), 'x')
    symlinkSync(outside, join(item, 'folder', 'link'))
    symlinkSync(join(outside, 'sentinel'), join(item, 'folder', 'file-link'))
    await cleanup.remove(item)
    expect(existsSync(item)).toBe(false)
    expect(readFileSync(join(outside, 'sentinel'), 'utf8')).toBe('keep me')
  })

  it.skipIf(process.getuid?.() === 0)('fails when rm could not remove everything, and refuses a relative path', async () => {
    const item = join(base, 'trash', 'a1-1')
    mkdirSync(join(item, 'locked'), { recursive: true })
    writeFileSync(join(item, 'locked', 'x'), 'x')
    chmodSync(join(item, 'locked'), 0o500)
    try {
      const failed = await cleanup.remove(item).then(() => null, (err: Error) => err)
      expect(failed?.message).toBe('rm exited with 1')
      expect(failed?.message).not.toContain(item)
      expect(existsSync(join(item, 'locked', 'x'))).toBe(true)
    } finally {
      chmodSync(join(item, 'locked'), 0o700)
    }
    await expect(cleanup.remove('trash/a1-1')).rejects.toThrow(/absolute/)
  })
})
