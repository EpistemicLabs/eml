import { defineConfig, mergeConfig } from 'vitest/config'
import shared from '../../vitest.config.ts'

// The tests run their relays on loopback (fake-relay.ts), which the server accepts only as a local relay.
export default mergeConfig(shared, defineConfig({ test: { env: { EML_LOCAL_RELAY: '1' } } }))
