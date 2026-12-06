import { defineConfig } from 'vitest/config'

// One temp root per run that goes with it (scripts/vitest-temp-root.ts).
export default defineConfig({ test: { globalSetup: ['../../../scripts/vitest-temp-root.ts'] } })
