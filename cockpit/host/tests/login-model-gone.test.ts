import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

// The login model of 0.26/0.27 is gone from the cockpit: its modules are deleted, and only the runtime migration's
// files (runtime-migration*) read what it left, through infrastructure/runtime-migration-legacy.ts. A path constant or
// a config key of it named anywhere else is a reader that was missed.

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return sources(full)
    return name.endsWith('.ts') ? [full] : []
  })
}

const isMigrationFile = (file: string) => basename(file).startsWith('runtime-migration')
const files = sources(SRC)

describe('the login model', () => {
  it('has no modules left', () => {
    for (const gone of ['domain/login.ts', 'application/logins.ts', 'login-book.ts', 'infrastructure/login-folders.ts', 'infrastructure/legacy-choices.ts']) {
      expect(existsSync(join(SRC, gone)), gone).toBe(false)
    }
  })

  it('is read only by the runtime migration, through its legacy module', () => {
    const importers = files.filter((file) => /runtime-migration-legacy(\.js)?['"]/.test(readFileSync(file, 'utf8')))
    expect(importers.length).toBeGreaterThan(0)
    expect(importers.filter((file) => !isMigrationFile(file)).map((file) => relative(SRC, file))).toEqual([])
  })

  it('names none of its folders, ids or config keys outside the migration', () => {
    const names = /\b(loginById|loginConfigDirs|LOGINS_DIR|HOME_LOGIN_ID|mainLogin|defaultLogin)\b/
    const named = files.filter((file) => !isMigrationFile(file) && names.test(readFileSync(file, 'utf8')))
    expect(named.map((file) => relative(SRC, file))).toEqual([])
  })
})
