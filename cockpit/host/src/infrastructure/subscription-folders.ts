import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ProviderId } from '../domain/agent-provider.js'
import { SHARED_CHAT_DIRS, chatCollision, chatsDirOf, subscriptionFolderOf, subscriptionsDirOf } from '../domain/subscription-folders.js'
import { platform } from './platform/index.js'
import { libraryDirOf } from '../domain/space-skills.js'
import { reportLines, syncLinks } from './plugins/skill-library.js'

/**
 * The subscription folders on disk (domain/subscription-folders.ts):
 *
 *   ensureSubscriptionFolder  <home>/subscriptions/<sub>/<cli>-config, owner-only, with its chat links and its links to
 *                             the skill library (plugins/skill-library.ts)
 *   ensureChatLinks           each chat folder of the CLI a link to <home>/chats/<cli>/<name> (a junction on Windows):
 *                             a correct link stays, a missing one is made; a real folder there has its files linked into
 *                             the shared one and is set aside as <name>.before-link[.N]; a link to elsewhere is set aside
 *   shareChats                every chat file of an old folder hard-linked into the shared one, copied only when linking
 *                             fails; a file met twice goes by chatCollision, a conflict to conflicts/<sha of the source>/
 *
 * Nothing here deletes a file or rearranges an old folder: what is in the way is set aside. A hard-linked chat is one
 * file in both places, so an old chat continued on a subscription also grows in its old folder (no version runs there
 * any more). No sign-in and no config is carried from an old folder: a subscription's folder starts with its chat links
 * only. The Claude Code plugins of the old folders are carried in once by the plugin restore
 * (plugins/claude-plugin-restore.ts).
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

/** Link errors after which a copy is made instead: another disk, a file system without hard links, a limit. */
export const NO_LINK = new Set(['EXDEV', 'EPERM', 'EMLINK', 'ENOTSUP', 'EOPNOTSUPP', 'EACCES'])

export interface SubscriptionFolderOptions {
  /** The OS the links are made for (tests pass 'win32' to see a junction). */
  os?: string
  symlink?: (target: string, path: string, type?: fs.symlink.Type | null) => void
  link?: (existing: string, target: string) => void
  /** A file's copy where a link fails (tests pass one that fails half-way). */
  copy?: (from: string, to: string) => void
}

export interface SubscriptionFolders {
  /** Owner-only, with its chat links; returns its path. */
  ensureSubscriptionFolder(subscription: string, cli: ProviderId): string
  /** The same for a folder named by its path (a run's op). */
  ensureFolder(cli: ProviderId, dir: string): void
  ensureChatLinks(dir: string, cli: ProviderId): void
  shareChats(cli: ProviderId, from: string): void
  /** The shared chat folder of a CLI. */
  chatsDir(cli: ProviderId): string
  /** A removed subscription's folder, with its sign-in, into backups/subscriptions/<id>-<stamp>; its chats are shared. */
  setAside(subscription: string): void
}

const lstatOf = (file: string): fs.Stats | null => { try { return fs.lstatSync(file) } catch { return null } }

/** The first free name for something set aside beside `file`: <file>.before-link, then .2, .3, … */
function asideName(file: string): string {
  const base = `${file}.before-link`
  for (let i = 1; ; i += 1) {
    const name = i === 1 ? base : `${base}.${i}`
    if (!lstatOf(name)) return name
  }
}

/** The files under a folder, relative to it, real folders followed and links to folders not (they could loop). */
export function filesUnder(dir: string): string[] {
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

export function subscriptionFolders(home: string, options: SubscriptionFolderOptions = {}): SubscriptionFolders {
  const os = options.os ?? platform.os
  const symlink = options.symlink ?? ((target, file, type) => fs.symlinkSync(target, file, type))
  const link = options.link ?? ((existing, target) => fs.linkSync(existing, target))
  const copy = options.copy ?? ((from, to) => fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL))

  /**
   * A hard link, else a copy (never over a file there). A copy is made beside the target and renamed onto it: one cut
   * off half-way leaves no half chat, and the next share makes it whole.
   */
  const linkOrCopy = (from: string, to: string) => {
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: OWNER_ONLY })
    try {
      link(from, to)
    } catch (err) {
      if (!NO_LINK.has((err as NodeJS.ErrnoException).code ?? '')) throw err
      const tmp = `${to}.copying`
      fs.rmSync(tmp, { force: true })
      try {
        copy(from, tmp)
        if (lstatOf(to)) throw Object.assign(new Error(`${to} is there already`), { code: 'EEXIST' })
        fs.renameSync(tmp, to)
      } catch (failed) {
        fs.rmSync(tmp, { force: true })
        throw failed
      }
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
    const skills = syncLinks(libraryDirOf(home), [path.join(dir, 'skills')], { os, symlink })
    for (const line of reportLines(skills)) process.stderr.write(`[skills] ${line}\n`)
  }

  return {
    setAside(subscription) {
      const dir = path.join(subscriptionsDirOf(home), subscription)
      if (!lstatOf(dir)) return
      const backups = path.join(home, 'backups', 'subscriptions')
      fs.mkdirSync(backups, { recursive: true, mode: OWNER_ONLY })
      fs.renameSync(dir, path.join(backups, `${subscription}-${new Date().toISOString().replace(/[-:.]/g, '')}`))
    },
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
    chatsDir,
  }
}
