import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ClaudeFolderSkills } from '../../domain/skill-catalogue.js'
import { isOutsideName, parseSkillId } from '../../domain/space-skills.js'
import { asObject } from './json-object.js'
import { readProjectFile } from './project-files.js'

/**
 * What one Claude config folder brings beside the library (domain/skill-catalogue.ts):
 *
 *   plugins  the Claude Code plugins installed there, from plugins/installed_plugins.json (version 2:
 *            `plugins["<name>@<marketplace>"]` lists the installs, each with its `installPath`), each with the skills
 *            in <installPath>/skills/<skill>/SKILL.md of its installs, and where Claude Code enables it, which it
 *            loads it only then: an install of scope `user` everywhere where the folder's settings.json says
 *            `enabledPlugins["<name>@<marketplace>"]: true`; one of scope `project` or `local` in its `projectPath`,
 *            where that project's .claude/settings.local.json, else its .claude/settings.json, says so (Claude Code
 *            merges them in that order over the folder's for a session working there)
 *   synced   the skills claude.ai synced into skills/synced/<account>/ (its manifest.json lists them), by the full name
 *            Claude Code knows them by: anthropic-skills:<name>
 *
 * Read tolerantly: a file that is missing, broken or of another shape gives nothing. A project's settings file is
 * untrusted input, read as readProjectFile reads it. Only names and project folders leave here.
 */

/** The prefix Claude Code puts before a synced skill's name. */
const SYNCED_PREFIX = 'anthropic-skills:'
/** A folder's plugins or synced skills beyond this are left out. */
const MAX_ENTRIES = 500
/** A project's settings file larger than this is not read. */
export const MAX_PROJECT_SETTINGS_BYTES = 1024 * 1024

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

/** The `enabledPlugins` of a project's settings file; none where it cannot be read. */
function projectEnabled(file: string): Record<string, unknown> {
  const text = readProjectFile(file, MAX_PROJECT_SETTINGS_BYTES)
  if (text === null) return {}
  try { return asObject(asObject(JSON.parse(text))?.enabledPlugins) ?? {} } catch { return {} }
}

/** Whether a project's own settings enable a plugin: its local file over its shared one. */
function enabledInProject(projectPath: string, id: string, read: Map<string, Record<string, unknown>[]>): boolean {
  const files = read.get(projectPath) ?? [
    projectEnabled(path.join(projectPath, '.claude', 'settings.local.json')),
    projectEnabled(path.join(projectPath, '.claude', 'settings.json')),
  ]
  read.set(projectPath, files)
  const found = files.map((enabled) => enabled[id]).find((value) => typeof value === 'boolean')
  return found === true
}

function installedPlugins(configDir: string): ClaudeFolderSkills['plugins'] {
  const root = asObject(readJson(path.join(configDir, 'plugins', 'installed_plugins.json')))
  const plugins = root?.version === 2 ? asObject(root.plugins) : null
  if (!plugins) return []
  const enabled = asObject(asObject(readJson(path.join(configDir, 'settings.json')))?.enabledPlugins) ?? {}
  const projectFiles = new Map<string, Record<string, unknown>[]>()
  return Object.entries(plugins).slice(0, MAX_ENTRIES).flatMap(([id, installs]) => {
    if (!parseSkillId(`ccplugin:${id}`) || !Array.isArray(installs)) return []
    const read = installs.slice(0, MAX_ENTRIES).map((install) => asObject(install) ?? {})
    const paths = read.flatMap(({ installPath }) => (typeof installPath === 'string' && installPath ? [installPath] : []))
    const projects = read.flatMap(({ scope, projectPath }) => {
      if ((scope !== 'project' && scope !== 'local') || typeof projectPath !== 'string' || !path.isAbsolute(projectPath)) return []
      return enabledInProject(projectPath, id, projectFiles) ? [projectPath] : []
    })
    return [{ id, skills: [...new Set(paths.flatMap(installSkills))].sort(), enabled: enabled[id] === true, projects: [...new Set(projects)].sort() }]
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
