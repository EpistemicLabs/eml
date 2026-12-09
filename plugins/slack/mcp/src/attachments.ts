import { constants } from 'node:fs'
import { open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'

export const MAX_ATTACHMENTS = 10
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024

/** One file that may go: its name for Slack, its size, and its bytes, read from the handle checked at the start. */
export interface Attachment {
  name: string
  size: number
  /** Reads the whole file and lets go of it. Call it at most once. */
  read(): Promise<Buffer>
}

export interface Attachments {
  ok: true
  files: Attachment[]
  /** Lets go of every file not read yet. */
  close(): Promise<void>
}

export type AttachmentsResult = Attachments | { ok: false; text: string }

// What an agent must not send out, best effort: places where credentials live and names they usually have.
const SECRET_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.password-store', 'claude-config', 'codex-config', 'qwen-config'])
const SECRET_SEGMENT_PAIRS: ReadonlyArray<readonly [string, string]> = [['.config', 'gcloud'], ['.config', 'gh']]
const COCKPIT_HOME_PREFIX = '.eml-cockpit'
const COCKPIT_PRIVATE_FOLDERS = new Set(['data', 'backups', 'logins'])
const SYSTEM_ROOTS = new Set(['proc', 'sys', 'dev', 'etc'])
const ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template'])
const SECRET_NAMES = new Set(['.netrc', '.npmrc', '.pypirc', '.git-credentials', '.htpasswd', '.credentials.json', 'credentials.json', 'credentials', 'qwen-api-key'])
const SECRET_NAME_PREFIXES = ['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519']
const SECRET_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx']

/** Whether a path, as given or as it resolves, names something that looks like a key or a credential. */
function looksSecret(path: string): boolean {
  const segments = path.toLowerCase().split(/[\\/]+/).filter((segment) => segment !== '')
  if (segments.length === 0) return false
  if (SYSTEM_ROOTS.has(segments[0])) return true
  if (segments.some((segment) => SECRET_SEGMENTS.has(segment))) return true
  for (let i = 0; i < segments.length - 1; i++) {
    if (SECRET_SEGMENT_PAIRS.some(([first, second]) => segments[i] === first && segments[i + 1] === second)) return true
    if (segments[i].startsWith(COCKPIT_HOME_PREFIX) && COCKPIT_PRIVATE_FOLDERS.has(segments[i + 1])) return true
  }
  const name = segments[segments.length - 1]
  if (name === '.env' || (name.startsWith('.env.') && !ENV_TEMPLATES.has(name))) return true
  if (SECRET_NAMES.has(name)) return true
  if (SECRET_NAME_PREFIXES.some((prefix) => name.startsWith(prefix))) return true
  if (SECRET_EXTENSIONS.some((extension) => name.endsWith(extension))) return true
  return name.startsWith('service-account') && name.endsWith('.json')
}

const refuse = (text: string): { ok: false; text: string } => ({ ok: false, text: `${text}: nothing was sent.` })

/**
 * Checks every path before anything is sent and opens the files for reading: no network, no knowledge of
 * Slack. A file is checked on the handle it is read from, so a swap after the check changes nothing. One
 * refused path refuses all. Refusals name the path the agent gave, never any content.
 */
export async function readAttachments(paths: string[]): Promise<AttachmentsResult> {
  if (paths.length < 1 || paths.length > MAX_ATTACHMENTS) return refuse(`Give between 1 and ${MAX_ATTACHMENTS} file paths`)
  const handles: FileHandle[] = []
  const release = async () => { await Promise.all(handles.splice(0).map((handle) => handle.close().catch(() => undefined))) }
  const files: Attachment[] = []
  const seen = new Set<string>()
  let refusal: { ok: false; text: string } | null = null
  try {
    for (const given of paths) {
      if (!isAbsolute(given)) { refusal = refuse(`"${given}" is not an absolute path`); break }
      let real: string
      try {
        real = await realpath(given)
      } catch {
        refusal = refuse(`"${given}" does not exist or cannot be reached`)
        break
      }
      if (seen.has(real)) { refusal = refuse(`"${given}" is given twice`); break }
      seen.add(real)
      if (looksSecret(given) || looksSecret(real)) { refusal = refuse(`"${given}" looks like a key or a credential and is not sent`); break }
      let handle: FileHandle
      try {
        handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      } catch {
        refusal = refuse(`"${given}" cannot be opened`)
        break
      }
      handles.push(handle)
      const info = await handle.stat()
      if (!info.isFile()) { refusal = refuse(`"${given}" is not a regular file`); break }
      if (info.size < 1) { refusal = refuse(`"${given}" is empty`); break }
      if (info.size > MAX_ATTACHMENT_BYTES) { refusal = refuse(`"${given}" is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`); break }
      files.push({
        name: basename(given),
        size: info.size,
        read: async () => {
          try {
            return await handle.readFile()
          } finally {
            await handle.close().catch(() => undefined)
            handles.splice(handles.indexOf(handle), 1)
          }
        },
      })
    }
  } catch {
    await release()
    return refuse('The files could not be checked')
  }
  if (refusal !== null) {
    await release()
    return refusal
  }
  return { ok: true, files, close: release }
}
