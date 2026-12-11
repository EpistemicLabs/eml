import { parseSpaceUse } from '../domain/space-use.js'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { JournalLine, MigrationEffects, MigrationRun, MigrationRuns, MigrationSnapshot, MigrationSummary, RunFile } from '../application/runtime-migration.js'
import type { ProviderId } from '../domain/agent-provider.js'
import { agentRecordFile } from '../domain/agent-runtime.js'
import type { MemoryProject, MigrationAccount, MigrationOp, SpaceFolder } from '../domain/runtime-migration.js'
import { agentDirTaken } from './agent-folders.js'
import { agentRuntimeFile } from './agent-records.js'
import { diskTranscripts } from './session-transcripts.js'
import { CREDENTIALS, NO_LINK, USER_CONFIG, filesUnder, userPart, type SubscriptionFolders } from './subscription-folders.js'
import { SHARED_CHAT_DIRS } from '../domain/subscription-folders.js'

/**
 * The agent runtime migration on disk (application/runtime-migration.ts):
 *
 *   <root>/<stamp>/plan.json        the run (domain/runtime-migration.ts MigrationPlan, its answers)
 *   <root>/<stamp>/journal.jsonl    one line per op done or undone, and the run's outcome
 *   <root>/<stamp>/snapshot/        the files it changes as they were, under their path relative to the home
 *   <root>/<stamp>/aside/           what a take-back moved out of the way (never deleted)
 *   <root>/state.json               the home's state in one file, replaced in one step (the installer reads it)
 *
 * Folders move by rename only, on one disk: the preflight refuses a rename or move across disks, or into a target
 * that is there, before anything changes. The user's config is copied by an explicit list, and never a sign-in. The
 * layout run's folders, chat links and shared chats are infrastructure/subscription-folders.ts; its preflight refuses
 * a run whose copies (chats on another disk than the shared ones) do not fit on the disk.
 */

const OWNER_ONLY = 0o700
/** <root>/state.json: the home's state in one file (application/runtime-migration.ts MigrationSummary). */
export const SUMMARY_FILE = 'state.json'

const readJson = (file: string): unknown => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function copyTree(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true, mode: OWNER_ONLY })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (CREDENTIALS.has(entry.name)) continue
    const source = path.join(from, entry.name)
    const target = path.join(to, entry.name)
    if (entry.isDirectory()) copyTree(source, target)
    else if (entry.isFile()) fs.copyFileSync(source, target)
  }
}

const isLink = (file: string) => { try { return fs.lstatSync(file).isSymbolicLink() } catch { return false } }
const isRealFolder = (file: string) => { try { return fs.lstatSync(file).isDirectory() } catch { return false } }

/** The nearest folder above `file` (or itself) that exists: where a new folder would be made. */
function existingAncestor(file: string): string {
  let at = file
  while (!fs.existsSync(at)) {
    const up = path.dirname(at)
    if (up === at) return at
    at = up
  }
  return at
}

export interface DiskEffectsOptions {
  /** The disk a path is on (tests pass a stand-in to show two disks). */
  deviceOf?: (file: string) => number
  /** The subscription folders and shared chats of the home (the layout run's ops). */
  folders?: SubscriptionFolders
  /** The bytes free on the disk of a path (tests pass a stand-in). */
  freeBytes?: (file: string) => number
  /** A hard link, for the preflight's probe (tests pass one that fails, as on exFAT). */
  link?: (existing: string, target: string) => void
}

/** The bytes of the files under a path (links not followed); none when it is not there. */
function sizeOf(file: string): number {
  let stat: fs.Stats
  try { stat = fs.lstatSync(file) } catch { return 0 }
  if (!stat.isDirectory()) return stat.isFile() ? stat.size : 0
  return fs.readdirSync(file).reduce((sum, name) => sum + sizeOf(path.join(file, name)), 0)
}

const statfsFree = (file: string): number => {
  const stats = fs.statfsSync(file)
  return stats.bavail * stats.bsize
}

/** The file part of the effects: folders, copies, renames and records. */
export function diskMigrationFiles(options: DiskEffectsOptions = {}): Pick<MigrationEffects, 'preflight' | 'exists' | 'mkdir' | 'rename' | 'copyConfig' | 'moveAside' | 'removeEmpty' | 'transcripts' | 'writeRecord' | 'restoreRecord' | 'freshMainFolder' | 'restoreMainFolder' | 'ensureSubscriptionFolder' | 'shareChats'> {
  const deviceOf = options.deviceOf ?? ((file: string) => fs.statSync(file).dev)
  const freeBytes = options.freeBytes ?? statfsFree
  const link = options.link ?? ((existing: string, target: string) => fs.linkSync(existing, target))
  const folders = options.folders
  const moveAside = (dir: string, run: MigrationRun) => {
    const target = path.join(run.dir, 'aside', dir.replace(/^[/\\]+/, '').replace(/[:\\]/g, '_'))
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: OWNER_ONLY })
    const free = fs.existsSync(target) ? `${target}-${Date.now()}` : target
    fs.renameSync(dir, free)
  }
  return {
    preflight(ops: MigrationOp[]) {
      const problems: string[] = []
      const across = (from: string, to: string) => {
        if (!fs.existsSync(from)) return
        const at = existingAncestor(path.dirname(to))
        if (deviceOf(from) !== deviceOf(at)) problems.push(`${from} is on another disk than ${at}; the migration renames, it never copies a folder across disks.`)
      }
      // An agent that gets its folders now (not a v1 record's, whose folder holds its sign-in) needs a free folder:
      // nothing in it but the temp folder its sessions made before (agentDirTaken).
      for (const op of ops) {
        if ((op.op === 'runtime' || op.op === 'provision') && agentDirTaken(op.agent)) {
          problems.push(`The folder of agent "${op.agent}" holds more than its temp folder; the migration renames into a free place only.`)
        }
      }
      const renamedAway = new Set(ops.flatMap((op) => (op.op === 'account-folder' || op.op === 'rename' ? [op.from] : [])))
      for (const op of ops) {
        if (op.op === 'rename' || op.op === 'account-folder') {
          if (fs.existsSync(op.to)) problems.push(`${op.to} is there already; the migration renames into a free place only.`)
          across(op.from, op.to)
        } else if (op.op === 'main-folder') {
          if (!renamedAway.has(op.dir) && fs.existsSync(op.dir) && fs.readdirSync(op.dir).length > 0) problems.push(`${op.dir} is there already and not empty.`)
        } else if (op.op === 'move-session') {
          across(op.from, op.to)
        } else if (op.op === 'mkdir' && fs.existsSync(op.dir) && fs.readdirSync(op.dir).length > 0) {
          problems.push(`${op.dir} is there already and not empty.`)
        }
      }
      // What the layout run copies rather than links: chats on another disk than the shared ones, or on one where a hard
      // link fails (exFAT and the like): one probe per disk, a link of one chat file into a temp folder of its own on
      // that disk (the system's temp folder, else the one holding the home), removed at once; the home and its chats are
      // not touched. Where neither is on that disk, linking is taken to work.
      if (folders) {
        let copied = 0
        const links = new Map<number, boolean>()
        const linksFrom = (provider: ProviderId, from: string): boolean => {
          const device = deviceOf(from)
          const known = links.get(device)
          if (known !== undefined) return known
          const name = SHARED_CHAT_DIRS[provider].map((dir) => path.join(from, dir)).flatMap((dir) => filesUnder(dir).map((rel) => path.join(dir, rel)))[0]
          const home = path.dirname(path.dirname(folders.chatsDir(provider)))
          const place = [os.tmpdir(), path.dirname(home)].find((dir) => { try { return deviceOf(dir) === device } catch { return false } })
          if (!name || !place) return true
          const probe = fs.mkdtempSync(path.join(place, 'eml-link-probe-'))
          let works = true
          try {
            link(name, path.join(probe, 'probe'))
          } catch (err) {
            works = !NO_LINK.has((err as NodeJS.ErrnoException).code ?? '')
          } finally {
            fs.rmSync(probe, { recursive: true, force: true })
          }
          links.set(device, works)
          return works
        }
        for (const op of ops) {
          if (op.op === 'share-chats') {
            const chats = existingAncestor(folders.chatsDir(op.provider))
            if (fs.existsSync(op.from) && (deviceOf(op.from) !== deviceOf(chats) || !linksFrom(op.provider, op.from))) copied += SHARED_CHAT_DIRS[op.provider].reduce((sum, name) => sum + sizeOf(path.join(op.from, name)), 0)
          }
        }
        const at = existingAncestor(folders.chatsDir('claude'))
        const free = copied > 0 ? freeBytes(at) : Infinity
        if (copied > free) problems.push(`The move to one folder per subscription copies ${copied} bytes, and ${at} has ${free} free.`)
      }
      return [...new Set(problems)]
    },
    exists: (file) => fs.existsSync(file),
    mkdir(dir) {
      fs.mkdirSync(dir, { recursive: true, mode: OWNER_ONLY })
      fs.chmodSync(dir, OWNER_ONLY)
    },
    rename(from, to) {
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: OWNER_ONLY })
      fs.chmodSync(path.dirname(to), OWNER_ONLY)
      // A rename, never a copy: across disks it fails (EXDEV) and the folder stays where it was.
      fs.renameSync(from, to)
    },
    copyConfig(provider, from, to) {
      const list = USER_CONFIG[provider]
      fs.mkdirSync(to, { recursive: true, mode: OWNER_ONLY })
      for (const name of list.files) {
        const source = path.join(from, name)
        if (CREDENTIALS.has(name) || !fs.existsSync(source)) continue
        let text: string
        try { text = userPart(provider, name, fs.readFileSync(source, 'utf8')) } catch { continue }
        fs.writeFileSync(path.join(to, name), text, { mode: 0o600 })
      }
      for (const name of list.dirs) {
        const source = path.join(from, name)
        if (fs.existsSync(source) && fs.statSync(source).isDirectory()) copyTree(source, path.join(to, name))
      }
    },
    moveAside,
    removeEmpty(dir, stop) {
      const within = (d: string) => { const rel = path.relative(stop, d); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) }
      for (let at = dir; within(at); at = path.dirname(at)) {
        try { fs.rmdirSync(at) } catch { return }
      }
    },
    transcripts: diskTranscripts,
    writeRecord(record) {
      const file = agentRuntimeFile(record.agentId)
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: OWNER_ONLY })
      fs.writeFileSync(file, JSON.stringify(agentRecordFile(record), null, 2) + '\n', { mode: 0o600 })
      fs.chmodSync(file, 0o600)
    },
    freshMainFolder(provider, dir, account) {
      fs.mkdirSync(dir, { recursive: true, mode: OWNER_ONLY })
      fs.chmodSync(dir, OWNER_ONLY)
      if (provider !== 'claude') return
      // An alpha.1 run: it kept the agent's skills in its main folder, its account folders linking to them.
      const skills = path.join(account, 'skills')
      const home = path.join(dir, 'skills')
      if (!fs.existsSync(home) && isRealFolder(skills)) fs.renameSync(skills, home)
    },
    restoreMainFolder(provider, dir, account, run) {
      if (provider === 'claude') {
        const skills = path.join(account, 'skills')
        const home = path.join(dir, 'skills')
        if (isLink(skills)) fs.rmSync(skills, { force: true })
        if (!fs.existsSync(skills) && isRealFolder(home)) fs.renameSync(home, skills)
      }
      if (fs.existsSync(dir)) moveAside(dir, run)
    },
    ensureSubscriptionFolder: folders ? (provider, dir) => folders.ensureFolder(provider, dir) : undefined,
    shareChats: folders?.shareChats,
    restoreRecord(agentId, raw) {
      const file = agentRuntimeFile(agentId)
      if (raw === null) { fs.rmSync(file, { force: true }); return }
      fs.writeFileSync(file, raw, { mode: 0o600 })
      fs.chmodSync(file, 0o600)
    },
  }
}

export interface DiskRunsOptions {
  /** backups/agent-runtime */
  root: string
  /** The cockpit home: snapshot files are kept under their path relative to it. */
  home: string
  /** The files the snapshot keeps: the cockpit config, every agent.json, plugins/spaces.json, sessions.json, each .claude.json. */
  files: () => string[]
  configFile: string
  ledgerFile: string
  /** A space's id from its token (control.db), and the main space's id. */
  spaceIdOf: (token: string) => string | null
}

/** Where a run's snapshot keeps a file: under its path relative to `home`, one outside it under _outside/. */
export const snapshotPath = (run: string, home: string, file: string): string => {
  const rel = path.relative(home, file)
  const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel)
  return path.join(run, 'snapshot', inside ? rel : path.join('_outside', file.replace(/^[/\\]+/, '').replace(/[:\\]/g, '_')))
}

/**
 * Copies the files of `files` that are there into <run>/snapshot/, each under its path relative to `home` (one outside
 * it under _outside/), owner-only, and lists the ones kept in <run>/snapshot/files.json. The kept files.
 */
export function writeSnapshot(run: string, home: string, files: string[]): string[] {
  fs.mkdirSync(path.join(run, 'snapshot'), { recursive: true, mode: OWNER_ONLY })
  const kept: string[] = []
  for (const source of files) {
    if (!fs.existsSync(source)) continue
    const target = snapshotPath(run, home, source)
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: OWNER_ONLY })
    fs.copyFileSync(source, target)
    fs.chmodSync(target, 0o600)
    kept.push(source)
  }
  fs.writeFileSync(path.join(run, 'snapshot', 'files.json'), JSON.stringify(kept, null, 2) + '\n', { mode: 0o600 })
  return kept
}

/** The lines of a journal (one JSON value per line); a line a crash cut off is not a line, a missing journal has none. */
export function readJournal<T>(file: string): T[] {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line) as T] } catch { return [] }
    })
  } catch {
    return []
  }
}

/** Appends one line to a journal and syncs it to disk; a line a crash cut off (no newline) is ended first. */
export function appendJournal(file: string, line: unknown): void {
  let torn = false
  try {
    const size = fs.statSync(file).size
    if (size > 0) {
      const last = Buffer.alloc(1)
      const rd = fs.openSync(file, 'r')
      try { fs.readSync(rd, last, 0, 1, size - 1) } finally { fs.closeSync(rd) }
      torn = last.toString() !== '\n'
    }
  } catch { /* no journal yet */ }
  const fd = fs.openSync(file, 'a', 0o600)
  try {
    fs.writeSync(fd, (torn ? '\n' : '') + JSON.stringify(line) + '\n')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * A new run's folder under `root`, owner-only, named by its stamp; a second run of the same stamp gets -002, -003…, so
 * runs keep their order by name. Its path.
 */
export function newRunDir(root: string, stamp: string): string {
  fs.mkdirSync(root, { recursive: true, mode: OWNER_ONLY })
  let dir = path.join(root, stamp)
  for (let n = 2; fs.existsSync(dir); n++) dir = path.join(root, `${stamp}-${String(n).padStart(3, '0')}`)
  fs.mkdirSync(dir, { mode: OWNER_ONLY })
  return dir
}

export function diskMigrationRuns(options: DiskRunsOptions): MigrationRuns {
  const read = (dir: string): MigrationRun | null => {
    const file = readJson(path.join(dir, 'plan.json')) as RunFile | null
    if (!file || file.version !== 1) return null
    return { dir, file, journal: readJournal<JournalLine>(path.join(dir, 'journal.jsonl')) }
  }
  const write = (run: MigrationRun) => {
    const tmp = path.join(run.dir, 'plan.json.tmp')
    fs.writeFileSync(tmp, JSON.stringify(run.file, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, path.join(run.dir, 'plan.json'))
  }
  return {
    list() {
      let names: string[] = []
      try { names = fs.readdirSync(options.root).sort() } catch { return [] }
      return names.flatMap((name) => { const run = read(path.join(options.root, name)); return run ? [run] : [] })
    },
    latest() {
      let names: string[] = []
      try { names = fs.readdirSync(options.root).sort() } catch { return null }
      for (const name of names.reverse()) {
        const run = read(path.join(options.root, name))
        if (run) return run
      }
      return null
    },
    create(file) {
      const dir = newRunDir(options.root, file.stamp)
      writeSnapshot(dir, options.home, options.files())
      const run: MigrationRun = { dir, file, journal: [] }
      write(run)
      return run
    },
    write,
    append(run, line) {
      run.journal.push(line)
      appendJournal(path.join(run.dir, 'journal.jsonl'), line)
    },
    remove(run) {
      fs.rmSync(run.dir, { recursive: true, force: true })
    },
    writeSummary(summary) {
      fs.mkdirSync(options.root, { recursive: true, mode: OWNER_ONLY })
      const file = path.join(options.root, SUMMARY_FILE)
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 })
      fs.renameSync(tmp, file)
    },
    snapshot(run): MigrationSnapshot {
      const kept = new Set((readJson(path.join(run.dir, 'snapshot', 'files.json')) as string[] | null) ?? [])
      const at = (file: string) => snapshotPath(run.dir, options.home, file)
      const config = (readJson(at(options.configFile)) ?? {}) as { agent?: string; mainUse?: unknown; spaces?: Array<{ token?: string; agent?: string; use?: unknown }>; agents?: Array<{ id?: string; runtime?: boolean }> }
      const ledger = (readJson(at(options.ledgerFile)) ?? {}) as { sessions?: Record<string, { loginId?: unknown }> }
      return {
        record(agentId) {
          const file = agentRuntimeFile(agentId)
          return kept.has(file) ? fs.readFileSync(at(file), 'utf8') : null
        },
        sessionLogin(sessionId) {
          const entry = ledger.sessions?.[sessionId]
          if (!entry) return undefined
          return typeof entry.loginId === 'string' ? entry.loginId : null
        },
        runtime: (agentId) => config.agents?.some((a) => a.id === agentId && a.runtime === true) === true,
        spaceUse(spaceId) {
          return parseSpaceUse(run.file.mainSpace === spaceId ? config.mainUse
            : config.spaces?.find((space) => space.token && options.spaceIdOf(space.token) === spaceId)?.use)
        },
        spaceAgent(spaceId) {
          if (run.file.mainSpace === spaceId) return config.agent ?? null
          return config.spaces?.find((s) => typeof s.token === 'string' && options.spaceIdOf(s.token) === spaceId)?.agent ?? null
        },
      }
    },
  }
}

/** The projects of a Claude folder with files under projects/<p>/memory/, and the conversations each keeps. */
export function memoryProjects(claudeDir: string): MemoryProject[] {
  const projects = path.join(claudeDir, 'projects')
  let names: string[] = []
  try { names = fs.readdirSync(projects) } catch { return [] }
  const out: MemoryProject[] = []
  for (const name of names.sort()) {
    const memory = path.join(projects, name, 'memory')
    const files: string[] = []
    const walk = (dir: string) => {
      let entries: fs.Dirent[] = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.isFile()) files.push(full)
      }
    }
    walk(memory)
    if (files.length === 0) continue
    let transcripts: string[] = []
    try { transcripts = fs.readdirSync(path.join(projects, name)).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -'.jsonl'.length)) } catch { /* none */ }
    out.push({ name, files, transcripts })
  }
  return out
}

/** The folders the spaces' projects run in, from the cockpit's project registries (project-registry.ts). */
export function registryFolders(registries: Array<{ space: string; file: string }>): SpaceFolder[] {
  return registries.flatMap(({ space, file }) => {
    const parsed = readJson(file) as { projects?: Record<string, { path?: unknown; brainProjectId?: unknown }> } | null
    return Object.values(parsed?.projects ?? {}).flatMap((entry) => (typeof entry.path === 'string'
      ? [{ space, folder: entry.path, scope: typeof entry.brainProjectId === 'string' ? `mission.${entry.brainProjectId}` : null }]
      : []))
  })
}

/** The claims of a JWT (its middle part), unverified: only to say whose it is; null when it is not one. */
function jwtClaims(token: unknown): Record<string, unknown> | null {
  if (typeof token !== 'string') return null
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as unknown
    return claims && typeof claims === 'object' && !Array.isArray(claims) ? claims as Record<string, unknown> : null
  } catch {
    return null
  }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

/**
 * Who an old folder's browser sign-in belongs to, read from its files only: no CLI is started there (it would write
 * its own files into the folder). Claude Code: the account in .claude.json, the plan in .credentials.json (on macOS
 * the Keychain holds the token, so no plan). Codex: the claims of the ID token in auth.json. null: nobody is signed in
 * there; undefined: it can't be told (a Codex sign-in macOS may keep in the Keychain).
 */
export function accountInFolder(cli: 'claude' | 'codex', folder: string, os: string): MigrationAccount | null | undefined {
  if (cli === 'claude') {
    const oauth = (readJson(path.join(folder, '.credentials.json')) as { claudeAiOauth?: { subscriptionType?: unknown } } | null)?.claudeAiOauth
    const account = (readJson(path.join(folder, '.claude.json')) as { oauthAccount?: { emailAddress?: unknown } } | null)?.oauthAccount
    if (oauth) return { email: text(account?.emailAddress), plan: text(oauth.subscriptionType) }
    return os === 'darwin' && account ? { email: text(account.emailAddress), plan: null } : null
  }
  const auth = readJson(path.join(folder, 'auth.json')) as { tokens?: { id_token?: unknown } } | null
  if (!auth) return os === 'darwin' && ['config.toml', 'sessions'].some((name) => fs.existsSync(path.join(folder, name))) ? undefined : null
  if (!auth.tokens) return null
  const claims = jwtClaims(auth.tokens.id_token)
  if (!claims) return undefined
  const openai = claims['https://api.openai.com/auth'] as { chatgpt_plan_type?: unknown } | undefined
  return { email: text(claims.email), plan: text(openai?.chatgpt_plan_type) }
}

/**
 * The agent CLIs whose sign-in a folder set holds now, by the file each keeps it in (never read for its values). Qwen
 * Code's API key is kept per login, outside its folder, so only its own sign-in counts.
 */
export function signedInIn(configDirs: Record<ProviderId, string>, os: string): ProviderId[] {
  const out: ProviderId[] = []
  const claudeJson = readJson(path.join(configDirs.claude, '.claude.json')) as { oauthAccount?: unknown } | null
  if (fs.existsSync(path.join(configDirs.claude, '.credentials.json')) || (os === 'darwin' && claudeJson?.oauthAccount)) out.push('claude')
  if (fs.existsSync(path.join(configDirs.codex, 'auth.json'))) out.push('codex')
  if (fs.existsSync(path.join(configDirs.qwen, 'oauth_creds.json'))) out.push('qwen')
  return out
}

/** The paths of a folder's entries; none when it is not there. */
export function folderEntries(dir: string): string[] {
  try { return fs.readdirSync(dir).map((name) => path.join(dir, name)) } catch { return [] }
}

/** Those of `paths` that are there now. */
export function presentPaths(paths: string[]): string[] {
  return [...new Set(paths)].filter((p) => fs.existsSync(p))
}

/**
 * The files a run's snapshot keeps: the cockpit config, the session ledger, the plugins' spaces.json, every agent's
 * agent.json, and the .claude.json of each login's and each agent's Claude folder.
 */
export function snapshotFileList(input: { configFile: string; ledgerFile: string; pluginsFile: string; agentsDir: string; loginClaudeDirs: string[] }): string[] {
  const agents = folderEntries(input.agentsDir)
  return [
    input.configFile,
    input.ledgerFile,
    input.pluginsFile,
    ...agents.map((dir) => agentRuntimeFile(path.basename(dir))),
    ...[...input.loginClaudeDirs, ...agents.map((dir) => path.join(dir, 'claude-config'))].map((dir) => path.join(dir, '.claude.json')),
  ]
}

/** A login's folders out of the way (logins/<id>/ aside), and the logins folder when nothing else is in it. */
export function setLoginFoldersAside(loginsDir: string, id: string, aside: (dir: string) => void): void {
  const dir = path.join(loginsDir, id)
  if (fs.existsSync(dir)) aside(dir)
  if (fs.existsSync(loginsDir) && fs.readdirSync(loginsDir).length === 0) fs.rmdirSync(loginsDir)
}
