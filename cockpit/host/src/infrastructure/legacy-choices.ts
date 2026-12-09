import type { CockpitWideChoices } from '../application/agents.js'
import { readDefaultProvider, writeDefaultProvider } from '../provider-settings.js'
import { readPermissionMode, writePermissionMode } from './providers/claude/login.js'
import { codexSettings, readCodexSettings } from './providers/codex/settings.js'
import { qwenSettings, readQwenSettings } from './providers/qwen/settings.js'

/** Whether every agent CLI asks before risky actions (none on Claude Code bypassPermissions, Codex or Qwen Code off). */
function everyCliAsks(): boolean {
  return readPermissionMode() !== 'bypassPermissions' && readCodexSettings().permissionMode !== 'off' && readQwenSettings().permissionMode !== 'off'
}

/**
 * The cockpit-wide choices an agent without a runtime of its own runs on (agents.json): the CLI new sessions start
 * with, and "ask" for every agent CLI at once: on only when every CLI asks; set on, each CLI that acts without asking
 * asks in its auto mode; set off, Claude Code bypassPermissions, Codex and Qwen Code off.
 */
export const cockpitWideChoices: CockpitWideChoices = {
  // On only when every agent CLI asks: what the switch shows is what each of its sessions does.
  read: () => ({ start: readDefaultProvider() ?? 'claude', ask: everyCliAsks() }),
  write(change) {
    if (change.start !== undefined) writeDefaultProvider(change.start)
    if (change.ask === false) {
      writePermissionMode('bypassPermissions')
      codexSettings.write({ permissionMode: 'off' })
      qwenSettings.write({ permissionMode: 'off' })
    } else if (change.ask === true) {
      if (readPermissionMode() === 'bypassPermissions') writePermissionMode('auto')
      if (readCodexSettings().permissionMode === 'off') codexSettings.write({ permissionMode: 'auto' })
      if (readQwenSettings().permissionMode === 'off') qwenSettings.write({ permissionMode: 'auto' })
    }
  },
}
