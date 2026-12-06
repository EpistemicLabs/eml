import { describe, it, expect, vi, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { platform, platformFor } from '../src/infrastructure/platform/index.js'
import { folderName } from '../src/domain/session-temp.js'

const SRC = join(__dirname, '..', 'src')
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const file = join(dir, name)
  return statSync(file).isDirectory() ? files(file) : file.endsWith('.ts') ? [file] : []
})

describe('platform', () => {
  it('is the only code that asks which OS it runs on', () => {
    const offenders = files(SRC)
      .filter((file) => !relative(SRC, file).startsWith(join('infrastructure', 'platform') + sep))
      .filter((file) => /process\.platform\b/.test(readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')))
      .map((file) => relative(SRC, file))
    expect(offenders).toEqual([])
  })

  it('names executables and release builds per OS', () => {
    expect(platformFor('darwin').exe('codex')).toBe('codex')
    expect(platformFor('win32').exe('codex')).toBe('codex.exe')
    expect(platformFor('win32').exe('codex.exe')).toBe('codex.exe')
    expect(platformFor('win32').runtimeKey()).toMatch(/^win32-(x64|arm64)$/)
    expect(platformFor('darwin').runtimeKey()).toMatch(/^darwin-(x64|arm64)$/)
    expect(() => platformFor('aix')).toThrow(/unsupported platform/)
  })
  it('switches a directory link to another directory, on this OS', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-platform-link-'))
    try {
      for (const v of ['1', '2']) {
        mkdirSync(join(dir, 'versions', v), { recursive: true })
        writeFileSync(join(dir, 'versions', v, 'id'), v)
      }
      const link = join(dir, 'current')
      platform.switchDirLink(join(dir, 'versions', '1'), link)
      expect(readFileSync(join(link, 'id'), 'utf8')).toBe('1')
      platform.switchDirLink(join(dir, 'versions', '2'), link)
      expect(readFileSync(join(link, 'id'), 'utf8')).toBe('2')
      // The old target is untouched, and nothing temporary is left beside the link.
      expect(readFileSync(join(dir, 'versions', '1', 'id'), 'utf8')).toBe('1')
      expect(readdirSync(dir).sort()).toEqual(['current', 'versions'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('gives a downloaded binary on Windows what it needs to start, from the system folder', () => {
    const env = platformFor('win32').minimalEnv()
    expect(env.PATH).toMatch(/System32/)
    expect(platformFor('darwin').minimalEnv().PATH).toBe('/usr/bin:/bin')
    expect(platformFor('win32').linksFiles).toBe(false)
  })

  describe('where the sessions keep their own temp folders', () => {
    afterEach(() => { vi.unstubAllEnvs() })
    const home = resolve(tmpdir(), '.eml-cockpit')
    const key = createHash('sha256').update(home).digest('hex').slice(0, 8)

    it('Linux: under the user\'s cache folder, XDG_CACHE_HOME when it is absolute', () => {
      vi.stubEnv('XDG_CACHE_HOME', join(tmpdir(), 'xdg-cache'))
      expect(platformFor('linux').sessionTempRoot(home)).toBe(join(tmpdir(), 'xdg-cache', 'eml-cockpit', key, 's'))
    })

    it('Linux: ~/.cache when XDG_CACHE_HOME is unset, empty or relative', () => {
      for (const value of [undefined, '', 'relative/cache']) {
        vi.stubEnv('XDG_CACHE_HOME', value)
        expect(platformFor('linux').sessionTempRoot(home)).toBe(join(homedir(), '.cache', 'eml-cockpit', key, 's'))
      }
    })

    it('macOS and Windows: inside the system\'s own temp space, which the OS cleans', () => {
      for (const os of ['darwin', 'win32']) {
        expect(platformFor(os).sessionTempRoot(home)).toBe(join(tmpdir(), 'eml-cockpit', key, 's'))
      }
    })

    it('gives every cockpit home a folder of its own: a dev cockpit never shares the real one\'s', () => {
      const real = platformFor('darwin').sessionTempRoot(resolve(tmpdir(), '.eml-cockpit'))
      const dev = platformFor('darwin').sessionTempRoot(resolve(tmpdir(), '.eml-cockpit-dev'))
      const elsewhere = platformFor('darwin').sessionTempRoot(resolve(tmpdir(), 'other', '.eml-cockpit'))
      expect(new Set([real, dev, elsewhere]).size).toBe(3)
      expect(relative(join(tmpdir(), 'eml-cockpit'), dev)).toMatch(/^[0-9a-f]{8}[\\/]s$/)
    })

    it('keeps a session\'s folder short: room for the sockets tools make in it (104 bytes on macOS, 108 on Linux)', () => {
      vi.stubEnv('XDG_CACHE_HOME', '/home/alexander/.cache')
      const folder = join(platformFor('linux').sessionTempRoot('/home/alexander/.eml-cockpit'), folderName('3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f')!)
      expect(folder.length).toBeLessThan(60)
    })
  })
})
