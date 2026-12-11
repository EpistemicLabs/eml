import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SessionTranscripts, SpaceSession } from '../application/agents.js'

/**
 * Where each agent CLI keeps a session's conversation in its config folder, for finding and moving it (the runtime
 * migration of before, its take-back, and the shared chat folders):
 *
 *   Claude Code  projects/<project>/<id>.jsonl and the folder projects/<project>/<id>/ (subagents, tool results);
 *                <id> is the provider's id, else the cockpit's (it starts under the cockpit's id)
 *   Codex        sessions/<yyyy>/<mm>/<dd>/rollout-…-<provider id>.jsonl
 *   Qwen Code    projects/<project>/chats/<provider id>.jsonl
 *
 * Only these move, by rename on the same disk: a sign-in or any other file of the folder never leaves it.
 */

const entries = (dir: string): fs.Dirent[] => {
  try { return fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] }
}

function claudeFiles(session: SpaceSession, configDir: string): string[] {
  const id = session.providerSessionId ?? session.sessionId
  const projects = path.join(configDir, 'projects')
  return entries(projects).filter((e) => e.isDirectory()).flatMap((project) =>
    [path.join(projects, project.name, `${id}.jsonl`), path.join(projects, project.name, id)].filter((file) => fs.existsSync(file)))
}

function codexFiles(session: SpaceSession, configDir: string): string[] {
  const id = session.providerSessionId
  if (!id) return []
  const found: string[] = []
  const walk = (dir: string, depth: number) => {
    for (const entry of entries(dir)) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory() && depth > 0) walk(full, depth - 1)
      else if (entry.isFile() && entry.name.endsWith(`-${id}.jsonl`)) found.push(full)
    }
  }
  walk(path.join(configDir, 'sessions'), 3)
  return found
}

function qwenFiles(session: SpaceSession, configDir: string): string[] {
  const id = session.providerSessionId
  if (!id) return []
  const projects = path.join(configDir, 'projects')
  return entries(projects).filter((e) => e.isDirectory())
    .map((project) => path.join(projects, project.name, 'chats', `${id}.jsonl`))
    .filter((file) => fs.existsSync(file))
}

export const diskTranscripts: SessionTranscripts = {
  find(session, configDir) {
    if (session.provider === 'claude') return claudeFiles(session, configDir)
    if (session.provider === 'codex') return codexFiles(session, configDir)
    return qwenFiles(session, configDir)
  },
  move(file, fromDir, toDir) {
    const rel = path.relative(fromDir, file)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${file} is not in ${fromDir}`)
    const target = path.join(toDir, rel)
    if (fs.existsSync(target)) return false
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
    // A rename, never a copy: across disks it fails, and the file stays where it was.
    fs.renameSync(file, target)
    return true
  },
}
