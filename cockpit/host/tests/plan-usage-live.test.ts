import { describe, expect, it } from 'vitest'
import { readClaudePlanUsage } from '../src/infrastructure/providers/claude/plan-usage-reader.js'
import { baseAgentEnv } from '../src/pty-bridge.js'

// The idle read of a Claude Code sign-in's plan limits against the real CLI, opt-in (never in CI): it reads the folder
// named here and must find at least one window. It sends no prompt and spends nothing of the plan. (Codex is never read
// this way: its usage comes from its sessions.)
//   EML_LIVE_USAGE_CLAUDE_DIR  a Claude Code config folder signed in with a browser sign-in
const claudeDir = process.env.EML_LIVE_USAGE_CLAUDE_DIR

describe('the plan limits read from the real Claude Code', () => {
  it.runIf(Boolean(claudeDir))('reads a Claude Code sign-in\'s windows', async () => {
    const reading = await readClaudePlanUsage(claudeDir as string, baseAgentEnv())
    expect(reading?.windows.length).toBeGreaterThan(0)
  }, 60_000)
})
