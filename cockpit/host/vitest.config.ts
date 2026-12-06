import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // One temp root per run that goes with it (scripts/vitest-temp-root.ts).
    globalSetup: ['../../scripts/vitest-temp-root.ts'],
    // Before any test file loads: paths.ts reads the home at import time.
    setupFiles: ['tests/setup-home.ts'],
    // Every machine runs the tests in UTC: the time-zone tests set the user's zone apart from it.
    env: { TZ: 'UTC' },
  },
})
