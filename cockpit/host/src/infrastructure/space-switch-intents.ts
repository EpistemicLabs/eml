import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SpaceSwitchIntent, SpaceSwitchIntents } from '../application/space-use.js'
import { COCKPIT_HOME } from '../paths.js'

/** Where a switch under way keeps its intent (application/space-use.ts), owner-only. */
export const spaceSwitchFile = (): string => path.join(COCKPIT_HOME, 'space-switch.json')

/** The intent on disk; a file that cannot be read as one is no intent. */
export function fileSpaceSwitchIntents(file: string = spaceSwitchFile()): SpaceSwitchIntents {
  return {
    read() {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SpaceSwitchIntent>
        return typeof raw.space === 'string' && typeof raw.configKey === 'string' && raw.before && raw.after ? raw as SpaceSwitchIntent : null
      } catch {
        return null
      }
    },
    write(intent) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(intent, null, 2), { mode: 0o600 })
      fs.renameSync(tmp, file)
    },
    clear() { fs.rmSync(file, { force: true }) },
  }
}
