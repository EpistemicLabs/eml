import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ProjectSkill } from '../../domain/skill-catalogue.js'
import { isOutsideName } from '../../domain/space-skills.js'
import { skillFrontMatter } from './skill-library.js'

/**
 * A project's own skills (<project>/.claude/skills/<name>/SKILL.md), read as untrusted input like its .mcp.json
 * (project-servers.ts): no link is followed (.claude, skills/, a skill's folder and its SKILL.md must each be what they
 * are, not a link to one), a SKILL.md over MAX_SKILL_MD_BYTES is not read, and at most MAX_PROJECT_SKILLS are kept.
 * Only a skill's name and description leave here.
 */

export const MAX_SKILL_MD_BYTES = 64 * 1024
export const MAX_PROJECT_SKILLS = 100
/** A description longer than this is cut. */
const MAX_DESCRIPTION = 1024

const isRealDir = (file: string) => { try { return fs.lstatSync(file).isDirectory() } catch { return false } }

/** A plain file's text, opened without following a link and read no further than the cap; null otherwise. */
function readCapped(file: string): string | null {
  let fd: number | null = null
  try {
    if (!fs.lstatSync(file).isFile()) return null
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0))
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.size > MAX_SKILL_MD_BYTES) return null
    const buffer = Buffer.alloc(opened.size)
    const read = fs.readSync(fd, buffer, 0, opened.size, 0)
    return buffer.toString('utf8', 0, read)
  } catch {
    return null
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }
}

/** The skills of a project folder, by folder name; none when it has none or they cannot be read. */
export function readProjectSkills(folder: string): Array<Omit<ProjectSkill, 'projectId' | 'projectName'>> {
  const claude = path.join(folder, '.claude')
  const skills = path.join(claude, 'skills')
  if (!isRealDir(claude) || !isRealDir(skills)) return []
  let names: string[]
  try { names = fs.readdirSync(skills).sort() } catch { return [] }
  const out: Array<Omit<ProjectSkill, 'projectId' | 'projectName'>> = []
  for (const name of names) {
    if (out.length >= MAX_PROJECT_SKILLS) break
    if (!isOutsideName(name) || !isRealDir(path.join(skills, name))) continue
    const text = readCapped(path.join(skills, name, 'SKILL.md'))
    if (text === null) continue
    const front = skillFrontMatter(text)
    out.push({ name, skillName: front.name ?? name, description: front.description?.slice(0, MAX_DESCRIPTION) ?? null })
  }
  return out
}

/** The skills of one project of a space; none for a project without a folder. */
export function foundProjectSkills(project: { projectId: string; name: string; path: string | null }): ProjectSkill[] {
  if (!project.path) return []
  return readProjectSkills(project.path).map((skill) => ({ projectId: project.projectId, projectName: project.name, ...skill }))
}
