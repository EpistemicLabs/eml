import { describe, expect, it } from 'vitest'
import { readClaudePlanUsage } from '../src/infrastructure/providers/claude/plan-usage-reader.js'
import { readCodexRateLimits, spawnAccountServer } from '../src/infrastructure/providers/codex/account.js'
import { baseAgentEnv } from '../src/pty-bridge.js'

// The idle readers of the plan limits against the real agent CLIs, opt-in (never in CI): each reads the folder of a
// browser sign-in named here and must find at least one window. They send no prompt and spend nothing of the plan.
//   EML_LIVE_USAGE_CLAUDE_DIR  a Claude Code config folder signed in with a browser sign-in
//   EML_LIVE_USAGE_CODEX_HOME  a Codex home signed in with ChatGPT, with no Codex session running on it (its refresh
//                              tokens are single-use: two processes in one folder can sign each other out)
const claudeDir = process.env.EML_LIVE_USAGE_CLAUDE_DIR
const codexHome = process.env.EML_LIVE_USAGE_CODEX_HOME

describe('the plan limits read from the real agent CLIs', () => {
  it.runIf(Boolean(claudeDir))('reads a Claude Code sign-in\'s windows', async () => {
    const reading = await readClaudePlanUsage(claudeDir as string, baseAgentEnv())
    expect(reading?.windows.length).toBeGreaterThan(0)
  }, 60_000)

  it.runIf(Boolean(codexHome))('reads a Codex sign-in\'s windows', async () => {
    const reading = await readCodexRateLimits(() => spawnAccountServer(codexHome as string))
    expect(reading?.windows.length).toBeGreaterThan(0)
  }, 60_000)
})
