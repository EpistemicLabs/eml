import { defineConfig, mergeConfig } from 'vitest/config'
import shared from '../../vitest.config.ts'
import viteConfig from './vite.config.ts'

export default mergeConfig(mergeConfig(viteConfig, shared), defineConfig({
  // Tests run in UTC on every machine: the time-zone tests set the user's zone apart from it.
  test: { env: { TZ: 'UTC' } },
}))
