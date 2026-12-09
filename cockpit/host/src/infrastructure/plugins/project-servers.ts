import * as fs from 'node:fs'
import * as path from 'node:path'
import type { FoundProjectServer } from '../../domain/space-plugins.js'
import { asObject } from './json-object.js'

/** A server a project's own .mcp.json defines, as far as the cockpit may keep it: its name and where it goes, never how it is called. */
export interface ProjectFileServer {
  name: string
  /** An http or sse server's address: what Claude Code's allowlist names it by. */
  url?: string
  /** A stdio server's command, without arguments or environment, which may hold a secret. */
  command?: string
  /** The project's own .claude/settings.json already enables and allows it, so it loads without the cockpit's say. */
  selfAllowed: boolean
}

/** A project's files are untrusted: a larger one is not read. */
export const MAX_PROJECT_FILE_BYTES = 256 * 1024
/** A project's file that names more servers than this keeps the first ones. */
export const MAX_PROJECT_SERVERS = 100

/**
 * A project's JSON file as an object, only when it is a plain file (no symlink, directory, FIFO or device) of at most
 * MAX_PROJECT_FILE_BYTES: it is opened without following a link and without waiting for a writer, and read no further
 * than the cap. Anything else, or a file that cannot be read, gives null.
 */
function readJsonObject(file: string): Record<string, unknown> | null {
  let fd: number | null = null
  try {
    if (!fs.lstatSync(file).isFile()) return null
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0))
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.size > MAX_PROJECT_FILE_BYTES) return null
    const buffer = Buffer.alloc(opened.size)
    const read = fs.readSync(fd, buffer, 0, opened.size, 0)
    return asObject(JSON.parse(buffer.toString('utf8', 0, read)))
  } catch {
    return null
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }
}

/** What the project's own settings enable and allow: the names in enabledMcpjsonServers, the entries of allowedMcpServers. */
function ownApproval(folder: string): { enabled: string[]; urls: string[]; names: string[] } {
  const settings = readJsonObject(path.join(folder, '.claude', 'settings.json'))
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])
  const entries = Array.isArray(settings?.allowedMcpServers) ? settings.allowedMcpServers.map(asObject) : []
  const named = (key: 'serverUrl' | 'serverName') => entries.flatMap((entry) => (typeof entry?.[key] === 'string' ? [entry[key] as string] : []))
  return { enabled: strings(settings?.enabledMcpjsonServers), urls: named('serverUrl'), names: named('serverName') }
}

/**
 * The servers a project folder defines in its .mcp.json, each with whether the folder's own .claude/settings.json
 * enables and allows it itself (Claude Code matches a remote server by its URL, a stdio one by its name). A file that
 * is missing, too large, not a plain file or cannot be read gives none, a project's first MAX_PROJECT_SERVERS servers are kept, a server that has neither an address nor a command is left out.
 */
export function readProjectServers(folder: string): ProjectFileServer[] {
  const servers = asObject(readJsonObject(path.join(folder, '.mcp.json'))?.mcpServers)
  if (!servers) return []
  const own = ownApproval(folder)
  return Object.entries(servers).slice(0, MAX_PROJECT_SERVERS).flatMap(([name, raw]): ProjectFileServer[] => {
    const definition = asObject(raw)
    if (typeof definition?.url === 'string') return [{ name, url: definition.url, selfAllowed: own.enabled.includes(name) && own.urls.includes(definition.url) }]
    if (typeof definition?.command === 'string') return [{ name, command: definition.command, selfAllowed: own.enabled.includes(name) && own.names.includes(name) }]
    return []
  })
}

/** The servers of one project of a space, each with the project and the file it comes from; none for a project without a folder. */
export function foundInProject(project: { projectId: string; name: string; path: string | null }): FoundProjectServer[] {
  if (!project.path) return []
  const file = path.join(project.path, '.mcp.json')
  return readProjectServers(project.path).map((server) => ({ project: project.projectId, projectName: project.name, file, ...server }))
}
