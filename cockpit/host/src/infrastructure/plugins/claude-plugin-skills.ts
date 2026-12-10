import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ClaudeFolderSkills } from '../../domain/skill-catalogue.js'
import { isOutsideName, parseSkillId } from '../../domain/space-skills.js'
import { asObject } from './json-object.js'

/**
 * What one Claude config folder brings beside the library (domain/skill-catalogue.ts):
 *
 *   plugins  the Claude Code plugins installed there, from plugins/installed_plugins.json (version 2:
 *            `plugins["<name>@<marketplace>"]` lists the installs, each with its `installPath`), each with the skills
 *            in <installPath>/skills/<skill>/SKILL.md of its installs, and whether the folder enables it: Claude Code
 *            loads an installed plugin only where its settings.json says `enabledPlugins["<name>@<marketplace>"]: true`
 *   synced   the skills claude.ai synced into skills/synced/<account>/ (its manifest.json lists them), by the full name
 *            Claude Code knows them by: anthropic-skills:<name>
 *
 * Read tolerantly: a file that is missing, broken or of another shape gives nothing. Only names leave here.
 */

/** The prefix Claude Code puts before a synced skill's name. */
const SYNCED_PREFIX = 'anthropic-skills:'
/** A folder's plugins or synced skills beyond this are left out. */
const MAX_ENTRIES = 500

function readJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

const entriesOf = (dir: string): fs.Dirent[] => {
  try { return fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] }
}

/** The skills of a plugin's install: the folders of its skills/ with a SKILL.md. */
function installSkills(installPath: string): string[] {
  const skills = path.join(installPath, 'skills')
  return entriesOf(skills).slice(0, MAX_ENTRIES).flatMap((entry) => {
    if (!entry.isDirectory() || !fs.existsSync(path.join(skills, entry.name, 'SKILL.md'))) return []
    return isOutsideName(entry.name) ? [entry.name] : []
  })
}

function installedPlugins(configDir: string): ClaudeFolderSkills['plugins'] {
  const root = asObject(readJson(path.join(configDir, 'plugins', 'installed_plugins.json')))
  const plugins = root?.version === 2 ? asObject(root.plugins) : null
  if (!plugins) return []
  const enabled = asObject(asObject(readJson(path.join(configDir, 'settings.json')))?.enabledPlugins) ?? {}
  return Object.entries(plugins).slice(0, MAX_ENTRIES).flatMap(([id, installs]) => {
    if (!parseSkillId(`ccplugin:${id}`) || !Array.isArray(installs)) return []
    const paths = installs.flatMap((install) => {
      const where = asObject(install)?.installPath
      return typeof where === 'string' && where ? [where] : []
    })
    return [{ id, skills: [...new Set(paths.flatMap(installSkills))].sort(), enabled: enabled[id] === true }]
  }).sort((a, b) => a.id.localeCompare(b.id))
}

function syncedSkills(configDir: string): string[] {
  const synced = path.join(configDir, 'skills', 'synced')
  const names = new Set<string>()
  for (const account of entriesOf(synced)) {
    if (!account.isDirectory() || account.name.startsWith('.')) continue
    const skills = asObject(readJson(path.join(synced, account.name, 'manifest.json')))?.skills
    if (!Array.isArray(skills)) continue
    for (const skill of skills.slice(0, MAX_ENTRIES)) {
      const name = asObject(skill)?.name
      if (typeof name === 'string' && /^[^\s:]+$/.test(name)) names.add(`${SYNCED_PREFIX}${name}`)
    }
  }
  return [...names].sort()
}

export function readClaudeFolderSkills(configDir: string): ClaudeFolderSkills {
  return { synced: syncedSkills(configDir), plugins: installedPlugins(configDir) }
}
