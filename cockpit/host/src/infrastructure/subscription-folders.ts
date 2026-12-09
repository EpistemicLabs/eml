import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ProviderId } from '../domain/agent-provider.js'
import { SHARED_CHAT_DIRS, chatCollision, chatsDirOf, subscriptionFolderOf, type CredentialFacts } from '../domain/subscription-folders.js'
import { platform } from './platform/index.js'
import { setTopLevelKey, tableHeaders, tableLines, upsertTables } from './providers/codex/toml.js'

/**
 * The subscription folders on disk (domain/subscription-folders.ts):
 *
 *   ensureSubscriptionFolder  <home>/subscriptions/<sub>/<cli>-config, owner-only, with its chat links
 *   ensureChatLinks           each chat folder of the CLI a link to <home>/chats/<cli>/<name> (a junction on Windows):
 *                             a correct link stays, a missing one is made; a real folder there has its files linked into
 *                             the shared one and is set aside as <name>.before-link[.N]; a link to elsewhere is set aside
 *   shareChats                every chat file of an old folder hard-linked into the shared one, copied only when linking
 *                             fails; a file met twice goes by chatCollision, a conflict to conflicts/<sha of the source>/
 *   credentialFacts           how old a folder's credential is (its renewal and mtime), never its value
 *   carrySignIn               the credential of an old folder into a subscription folder, never over one there
 *   carryConfig               the user's config of the old folders, from an explicit list; never a credential
 *
 * Nothing here deletes a file or writes into an old folder: what is in the way is set aside.
 */

const OWNER_ONLY = 0o700

/** Files that hold a sign-in: never copied as config, whatever the list says. */
export const CREDENTIALS = new Set(['.credentials.json', 'auth.json', 'oauth_creds.json', 'qwen-api-key'])

/** The user's own config of each agent CLI: what a subscription folder starts with from the old folders. */
export const USER_CONFIG: Record<ProviderId, { files: string[]; dirs: string[] }> = {
  claude: { files: ['settings.json', '.claude.json', 'CLAUDE.md'], dirs: ['skills', 'commands', 'agents'] },
  codex: { files: ['config.toml'], dirs: [] },
  qwen: { files: ['settings.json'], dirs: [] },
}
/** Keys of Claude Code's .claude.json that are an account or a key, left out of the copy. */
const CLAUDE_JSON_ACCOUNT = ['oauthAccount', 'primaryApiKey', 'customApiKeyResponses', 'userID']
/** Keys of Qwen Code's settings.json that are a sign-in or the cockpit's, left out of the copy. */
const QWEN_NOT_USER = ['security', 'mcpServers', 'env']
/**
 * The main config file of each CLI, which the cockpit writes its own part into (prepare): the user's part is merged
 * into one there already, the cockpit's tables and keys kept.
 */
const MERGED: Record<ProviderId, string[]> = { claude: ['settings.json', '.claude.json'], codex: ['config.toml'], qwen: ['settings.json'] }

/** The user's part merged into a main config file the cockpit wrote: the user's keys and tables, then the cockpit's over them. */
function mergeConfig(name: string, written: string, user: string): string {
  if (name.endsWith('.json')) {
    const parsed = (text: string) => { const value: unknown = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {} }
    return JSON.stringify({ ...parsed(written), ...parsed(user) }, null, 2)
  }
  let merged = upsertTables(user, tableHeaders(written).map((header) => ({ header, lines: tableLines(written, header) ?? [] })))
  for (const line of written.split('\n')) {
    if (/^\s*\[/.test(line)) break
    const key = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(.+?)\s*$/.exec(line)
    if (key) merged = setTopLevelKey(merged, key[1], key[2])
  }
  return merged
}

/** Files the CLI writes with its own state: carried when free, never named as a clash. */
const CLI_STATE = new Set(['.claude.json'])

/** What of a copied file is the user's: no account, no key, none of the cockpit's own tables (it writes them again). */
export function userPart(provider: ProviderId, name: string, text: string): string {
  if (provider === 'claude' && name === '.claude.json') {
    const parsed = JSON.parse(text) as Record<string, unknown>
    for (const key of CLAUDE_JSON_ACCOUNT) delete parsed[key]
    return JSON.stringify(parsed, null, 2)
  }
  if (provider === 'qwen' && name === 'settings.json') {
    const parsed = JSON.parse(text) as Record<string, unknown>
    for (const key of QWEN_NOT_USER) delete parsed[key]
    return JSON.stringify(parsed, null, 2)
  }
  if (provider === 'codex' && name === 'config.toml') {
    // The MCP servers and hooks tables are the cockpit's (codex/index.ts writes them per folder).
    const kept: string[] = []
    let skip = false
    for (const line of text.split('\n')) {
      const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*$/.exec(line)
      if (header) skip = /^(mcp_servers|hooks)(\.|$)/.test(header[1])
      if (!skip) kept.push(line)
    }
    return kept.join('\n')
  }
  return text
}

/** The file each CLI keeps its sign-in in, where the cockpit can read it (Qwen Code runs on APIs only here). */
const CREDENTIAL_FILE: Partial<Record<ProviderId, string>> = { claude: '.credentials.json', codex: 'auth.json' }

/** Link errors after which a copy is made instead: another disk, a file system without hard links, a limit. */
const NO_LINK = new Set(['EXDEV', 'EPERM', 'EMLINK', 'ENOTSUP', 'EOPNOTSUPP', 'EACCES'])

export interface SubscriptionFolderOptions {
  /** The OS the links are made for (tests pass 'win32' to see a junction). */
  os?: string
  symlink?: (target: string, path: string, type?: fs.symlink.Type | null) => void
  link?: (existing: string, target: string) => void
}

export interface SubscriptionFolders {
  /** Owner-only, with its chat links; returns its path. */
  ensureSubscriptionFolder(subscription: string, cli: ProviderId): string
  /** The same for a folder named by its path (a run's op). */
  ensureFolder(cli: ProviderId, dir: string): void
  ensureChatLinks(dir: string, cli: ProviderId): void
  shareChats(cli: ProviderId, from: string): void
  credentialFacts(cli: ProviderId, dir: string): CredentialFacts | null
  carrySignIn(cli: ProviderId, from: string, to: string): void
  /** Returns the names that clashed between the sources (the first one kept). */
  carryConfig(cli: ProviderId, sources: string[], to: string): string[]
  /** The shared chat folder of a CLI. */
  chatsDir(cli: ProviderId): string
  /** A chat file or folder of `fromDir` hard-linked (copied when it can't be) to the same place under `toDir`; what is there stays. */
  linkChat(file: string, fromDir: string, toDir: string): void
}

const lstatOf = (file: string): fs.Stats | null => { try { return fs.lstatSync(file) } catch { return null } }
const readJson = (file: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** The first free name for something set aside beside `file`: <file>.before-link, then .2, .3, … */
function asideName(file: string): string {
  const base = `${file}.before-link`
  for (let i = 1; ; i += 1) {
    const name = i === 1 ? base : `${base}.${i}`
    if (!lstatOf(name)) return name
  }
}

/** The files under a folder, relative to it, real folders followed and links to folders not (they could loop). */
function filesUnder(dir: string): string[] {
  const out: string[] = []
  const walk = (at: string, rel: string) => {
    let entries: fs.Dirent[] = []
    try { entries = fs.readdirSync(at, { withFileTypes: true }) } catch { return }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = rel ? path.join(rel, entry.name) : entry.name
      if (entry.isDirectory()) walk(path.join(at, entry.name), name)
      else if (entry.isFile()) out.push(name)
    }
  }
  walk(dir, '')
  return out
}

/** A digest of a file or a folder's files (links followed): two sources that differ here clash. */
function digestOf(file: string): string {
  const hash = createHash('sha256')
  const stat = fs.statSync(file)
  if (!stat.isDirectory()) return hash.update(fs.readFileSync(file)).digest('hex')
  const walk = (at: string, rel: string) => {
    for (const name of fs.readdirSync(at).sort()) {
      const full = path.join(at, name)
      const inner = fs.statSync(full)
      if (inner.isDirectory()) walk(full, `${rel}${name}/`)
      else hash.update(`${rel}${name}\0`).update(fs.readFileSync(full)).update('\0')
    }
  }
  walk(file, '')
  return hash.digest('hex')
}

export function subscriptionFolders(home: string, options: SubscriptionFolderOptions = {}): SubscriptionFolders {
  const os = options.os ?? platform.os
  const symlink = options.symlink ?? ((target, file, type) => fs.symlinkSync(target, file, type))
  const link = options.link ?? ((existing, target) => fs.linkSync(existing, target))

  /** A hard link, else a copy (never over a file there). */
  const linkOrCopy = (from: string, to: string) => {
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: OWNER_ONLY })
    try {
      link(from, to)
    } catch (err) {
      if (!NO_LINK.has((err as NodeJS.ErrnoException).code ?? '')) throw err
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
    }
  }

  /** `from` in place of `to` in one step: linked (or copied) beside it, then renamed over it. */
  const replace = (from: string, to: string) => {
    const tmp = `${to}.sharing`
    fs.rmSync(tmp, { force: true })
    linkOrCopy(from, tmp)
    fs.renameSync(tmp, to)
  }

  /** Every file of `src` into `dst` by chatCollision; what went apart goes under `conflicts`. */
  const shareTree = (src: string, dst: string, conflicts: string) => {
    for (const rel of filesUnder(src)) {
      const from = path.join(src, rel)
      const to = path.join(dst, rel)
      const there = lstatOf(to)
      if (!there) { linkOrCopy(from, to); continue }
      const incoming = fs.statSync(from)
      if (there.ino === incoming.ino && there.dev === incoming.dev) continue
      const outcome = chatCollision(fs.readFileSync(to), fs.readFileSync(from))
      if (outcome === 'take-incoming') replace(from, to)
      else if (outcome === 'conflict') {
        const aside = path.join(conflicts, rel)
        if (!lstatOf(aside)) linkOrCopy(from, aside)
      }
    }
  }

  const chatsDir = (cli: ProviderId) => chatsDirOf(home, cli)
  const conflictsOf = (cli: ProviderId, source: string) => path.join(chatsDir(cli), 'conflicts', createHash('sha256').update(source).digest('hex').slice(0, 16))
  /** The shared folder `name` of the CLI's chats, within the CLI's folder of chats. */
  const sharedOf = (cli: ProviderId, name: string) => path.join(chatsDir(cli), name)
  const sameFolder = (a: string, b: string) => { try { return fs.realpathSync(a) === fs.realpathSync(b) } catch { return false } }

  const ensureChatLinks = (dir: string, cli: ProviderId) => {
    for (const name of SHARED_CHAT_DIRS[cli]) {
      const shared = sharedOf(cli, name)
      fs.mkdirSync(shared, { recursive: true, mode: OWNER_ONLY })
      const entry = path.join(dir, name)
      const stat = lstatOf(entry)
      if (stat?.isSymbolicLink() && sameFolder(entry, shared)) continue
      if (stat?.isDirectory()) shareTree(entry, shared, conflictsOf(cli, entry))
      if (stat) fs.renameSync(entry, asideName(entry))
      symlink(shared, entry, os === 'win32' ? 'junction' : 'dir')
    }
  }

  const ensureFolder = (cli: ProviderId, dir: string) => {
    fs.mkdirSync(dir, { recursive: true, mode: OWNER_ONLY })
    fs.chmodSync(dir, OWNER_ONLY)
    ensureChatLinks(dir, cli)
  }

  return {
    ensureSubscriptionFolder(subscription, cli) {
      const dir = subscriptionFolderOf(home, subscription, cli)
      ensureFolder(cli, dir)
      return dir
    },
    ensureFolder,
    ensureChatLinks,
    shareChats(cli, from) {
      for (const name of SHARED_CHAT_DIRS[cli]) {
        const src = path.join(from, name)
        const stat = lstatOf(src)
        // A folder that links the shared one already (a subscription folder) has nothing of its own to share.
        if (!stat?.isDirectory()) continue
        shareTree(src, sharedOf(cli, name), path.join(conflictsOf(cli, from), name))
      }
    },
    credentialFacts(cli, dir) {
      const name = CREDENTIAL_FILE[cli]
      if (!name) return null
      const file = path.join(dir, name)
      let mtime: number
      try { mtime = fs.statSync(file).mtimeMs } catch { return null }
      const stored = readJson(file)
      if (cli === 'claude') {
        const expiresAt = (stored?.claudeAiOauth as { expiresAt?: unknown } | undefined)?.expiresAt
        return { refreshedAt: typeof expiresAt === 'number' ? expiresAt : null, mtime }
      }
      const refreshed = typeof stored?.last_refresh === 'string' ? Date.parse(stored.last_refresh) : NaN
      return { refreshedAt: Number.isNaN(refreshed) ? null : refreshed, mtime }
    },
    carrySignIn(cli, from, to) {
      const name = CREDENTIAL_FILE[cli]
      if (!name) return
      const source = path.join(from, name)
      const target = path.join(to, name)
      if (lstatOf(target) || !fs.existsSync(source)) return
      fs.mkdirSync(to, { recursive: true, mode: OWNER_ONLY })
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL)
      fs.chmodSync(target, 0o600)
      if (cli !== 'claude') return
      // Claude Code keeps the account beside the credential, in .claude.json: the whole file goes with it, unless
      // the folder names an account of its own already.
      const json = path.join(to, '.claude.json')
      if (readJson(json)?.oauthAccount || !fs.existsSync(path.join(from, '.claude.json'))) return
      fs.copyFileSync(path.join(from, '.claude.json'), json)
      fs.chmodSync(json, 0o600)
    },
    carryConfig(cli, sources, to) {
      const list = USER_CONFIG[cli]
      const clashes: string[] = []
      /** What each name carried holds, by the source it came from. */
      const carried = new Map<string, string>()
      fs.mkdirSync(to, { recursive: true, mode: OWNER_ONLY })
      for (const name of list.files) {
        if (CREDENTIALS.has(name)) continue
        for (const source of sources) {
          const file = path.join(source, name)
          if (!fs.existsSync(file)) continue
          let text: string
          try { text = userPart(cli, name, fs.readFileSync(file, 'utf8')) } catch { continue }
          const first = carried.get(name)
          if (first === undefined) {
            carried.set(name, text)
            const target = path.join(to, name)
            if (!lstatOf(target)) fs.writeFileSync(target, text, { mode: 0o600 })
            else if (MERGED[cli].includes(name)) {
              // The cockpit wrote its part there already (an earlier boot): the user's goes in beside it.
              try { fs.writeFileSync(target, mergeConfig(name, fs.readFileSync(target, 'utf8'), text), { mode: 0o600 }) } catch { /* a file that can't be read stays as it is */ }
            }
          } else if (first !== text && !CLI_STATE.has(name) && !clashes.includes(name)) {
            clashes.push(name)
          }
        }
      }
      for (const dir of list.dirs) {
        for (const source of sources) {
          let names: string[] = []
          try { names = fs.readdirSync(path.join(source, dir)).sort() } catch { continue }
          for (const entry of names) {
            const key = `${dir}/${entry}`
            const file = path.join(source, dir, entry)
            if (CREDENTIALS.has(entry) || !fs.existsSync(file)) continue
            const digest = digestOf(file)
            const first = carried.get(key)
            if (first === undefined) {
              carried.set(key, digest)
              const target = path.join(to, dir, entry)
              if (!lstatOf(target)) fs.cpSync(file, target, { recursive: true, dereference: true, filter: (item) => !CREDENTIALS.has(path.basename(item)) })
            } else if (first !== digest && !clashes.includes(key)) {
              clashes.push(key)
            }
          }
        }
      }
      return clashes
    },
    chatsDir,
    linkChat(file, fromDir, toDir) {
      const rel = path.relative(fromDir, file)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${file} is not in ${fromDir}`)
      const stat = fs.statSync(file)
      const pairs = stat.isDirectory() ? filesUnder(file).map((inner) => path.join(rel, inner)) : [rel]
      for (const item of pairs) {
        const target = path.join(toDir, item)
        if (!lstatOf(target)) linkOrCopy(path.join(fromDir, item), target)
      }
    },
  }
}
