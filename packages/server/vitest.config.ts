import { defineConfig } from 'vitest/config'

// The tests run their relays on loopback (fake-relay.ts), which the server accepts only as a local relay.
// One temp root per run that goes with it (scripts/vitest-temp-root.ts).
export default defineConfig({ test: { env: { EML_LOCAL_RELAY: '1' }, globalSetup: ['../../scripts/vitest-temp-root.ts'] } })
