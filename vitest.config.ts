import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * The test settings of every workspace package. vitest reads only the config in the folder it runs
 * in, so each package's vitest.config.ts imports this one: as it is, or merged with its own settings.
 */
export default defineConfig({
  test: {
    // better-sqlite3 can crash a process at exit after its tests passed; one fork per test file
    // keeps that inside the fork. vitest's default today, set so a changed default cannot undo it.
    pool: 'forks',
    // One temp root per run that goes with it. Absolute, so it resolves from every package; packages
    // do not list it again, since mergeConfig joins arrays and vitest would run it twice.
    globalSetup: [resolve(import.meta.dirname, 'scripts/vitest-temp-root.ts')],
    // The migration tests run the real forward-migration pipeline on brain files; on a Windows CI
    // runner one test takes 10-15 s, vitest's default is 5 s.
    testTimeout: 60_000,
  },
})
