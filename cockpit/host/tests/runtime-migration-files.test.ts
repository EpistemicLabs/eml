import { describe, it, expect, beforeEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { accountInFolder, diskMigrationFiles, diskMigrationRuns, memoryProjects, setLoginFoldersAside, signedInIn, snapshotFileList } from '../src/infrastructure/runtime-migration-files.js'

// The runtime migration on disk (infrastructure/runtime-migration-files.ts): a rename keeps the folder as it is, a
// copy never carries a sign-in, the preflight refuses another disk, the journal survives a torn line.

let root: string
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-migration-files-')) })

const write = (file: string, text = 'x', mode = 0o600) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, { mode })
}

describe('the migration on disk', () => {
  it.skipIf(process.platform === 'win32')('a rename keeps the folder: the same inode, its mode, its sign-in', () => {
    const from = path.join(root, 'claude-config')
    fs.mkdirSync(from, { mode: 0o700 })
    write(path.join(from, '.credentials.json'), '{"secret":1}')
    const before = fs.statSync(from)
    const to = path.join(root, 'agents', 'ada', 'claude-config')
    diskMigrationFiles().rename(from, to)
    const after = fs.statSync(to)
    expect(after.ino).toBe(before.ino)
    expect(after.mode & 0o777).toBe(0o700)
    expect(fs.statSync(path.join(root, 'agents', 'ada')).mode & 0o777).toBe(0o700)
    expect(fs.existsSync(path.join(to, '.credentials.json'))).toBe(true)
    expect(fs.existsSync(from)).toBe(false)
  })

  it('copies the user config by its list, and never a credential', () => {
    const from = path.join(root, 'login')
    const to = path.join(root, 'agent')
    write(path.join(from, 'claude', '.credentials.json'))
    write(path.join(from, 'claude', 'settings.json'), '{"theme":"dark"}')
    write(path.join(from, 'claude', '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'a@b' }, primaryApiKey: 'k', userID: 'u', projects: { '/x': {} } }))
    write(path.join(from, 'claude', 'CLAUDE.md'), '# me')
    write(path.join(from, 'claude', 'skills', 'a', 'SKILL.md'), 'skill')
    write(path.join(from, 'claude', 'skills', 'a', '.credentials.json'))
    write(path.join(from, 'claude', 'projects', '-x', 's.jsonl'), 'chat')
    write(path.join(from, 'codex', 'auth.json'))
    write(path.join(from, 'codex', 'config.toml'), 'model = "o3"\n[mcp_servers.eml_brain]\nurl = "x"\n[projects."/x"]\ntrust_level = "trusted"\n[hooks.state.a]\nx = 1\n')
    write(path.join(from, 'qwen', 'oauth_creds.json'))
    write(path.join(from, 'qwen', 'settings.json'), JSON.stringify({ model: { name: 'q' }, security: { auth: { selectedType: 'qwen-oauth' } }, mcpServers: {} }))
    const files = diskMigrationFiles()
    for (const p of ['claude', 'codex', 'qwen'] as const) files.copyConfig(p, path.join(from, p), path.join(to, p))
    const all = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.join(dir, e.name)) : [path.relative(to, path.join(dir, e.name)).split(path.sep).join('/')]))
    expect(all(to).sort()).toEqual(['claude/.claude.json', 'claude/CLAUDE.md', 'claude/settings.json', 'claude/skills/a/SKILL.md', 'codex/config.toml', 'qwen/settings.json'])
    expect(JSON.parse(fs.readFileSync(path.join(to, 'claude', '.claude.json'), 'utf8'))).toEqual({ projects: { '/x': {} } })
    const toml = fs.readFileSync(path.join(to, 'codex', 'config.toml'), 'utf8')
    expect(toml).toContain('model = "o3"')
    expect(toml).toContain('trust_level = "trusted"')
    expect(toml).not.toContain('mcp_servers')
    expect(toml).not.toContain('hooks')
    expect(JSON.parse(fs.readFileSync(path.join(to, 'qwen', 'settings.json'), 'utf8'))).toEqual({ model: { name: 'q' } })
  })

  it('the preflight refuses a rename onto another disk and a taken target, and changes nothing', () => {
    const from = path.join(root, 'claude-config')
    fs.mkdirSync(from)
    fs.mkdirSync(path.join(root, 'agents', 'juno', 'claude-config'), { recursive: true })
    const files = diskMigrationFiles({ deviceOf: (file) => (file.startsWith(path.join(root, 'agents')) ? 2 : 1) })
    const problems = files.preflight([
      { op: 'rename', agent: 'ada', login: 'home', from, to: path.join(root, 'agents', 'ada', 'claude-config') },
      { op: 'rename', agent: 'juno', login: 'home', from, to: path.join(root, 'agents', 'juno', 'claude-config') },
    ])
    expect(problems.some((p) => p.includes('another disk'))).toBe(true)
    expect(problems.some((p) => p.includes('is there already'))).toBe(true)
    expect(fs.existsSync(from)).toBe(true)
    expect(fs.existsSync(path.join(root, 'agents', 'ada'))).toBe(false)
  })

  it('the preflight counts the chats the layout run copies from another disk against the free disk', async () => {
    const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
    const old = path.join(root, 'other-disk', 'claude-config')
    write(path.join(old, 'projects', 'p', 's1.jsonl'), 'x'.repeat(100))
    const deviceOf = (file: string) => (file.includes('other-disk') ? 2 : 1)
    const share = [{ op: 'share-chats' as const, provider: 'claude' as const, from: old }]
    expect(diskMigrationFiles({ folders: subscriptionFolders(root), deviceOf, freeBytes: () => 50 }).preflight(share).join(' ')).toMatch(/copies 100 bytes, and .* has 50 free/)
    expect(diskMigrationFiles({ folders: subscriptionFolders(root), deviceOf, freeBytes: () => 500 }).preflight(share)).toEqual([])
  })

  it('the preflight counts chats on the same disk as copies when a hard link there fails, and leaves nothing of its probe', async () => {
    const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
    const old = path.join(root, 'exfat', 'claude-config')
    write(path.join(old, 'projects', 'p', 's1.jsonl'), 'x'.repeat(100))
    const share = [{ op: 'share-chats' as const, provider: 'claude' as const, from: old }]
    const before = fs.readdirSync(root).sort()
    const noLink = () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }) }
    expect(diskMigrationFiles({ folders: subscriptionFolders(root), freeBytes: () => 50, link: noLink }).preflight(share).join(' ')).toMatch(/copies 100 bytes, and .* has 50 free/)
    // A disk that links: nothing is copied.
    expect(diskMigrationFiles({ folders: subscriptionFolders(root), freeBytes: () => 50 }).preflight(share)).toEqual([])
    expect(fs.readdirSync(root).sort()).toEqual(before)
    expect(fs.statSync(path.join(old, 'projects', 'p', 's1.jsonl')).nlink).toBe(1)
    // The probe links into a temp folder of its own, outside the home and its shared chats.
    const probes: string[] = []
    diskMigrationFiles({ folders: subscriptionFolders(root), freeBytes: () => 50, link: (_from, to) => { probes.push(to) } }).preflight(share)
    expect(probes).toHaveLength(1)
    expect(path.relative(root, probes[0]).startsWith('..')).toBe(true)
    expect(fs.existsSync(path.dirname(probes[0]))).toBe(false)
  })

  it("the preflight takes an agent's folder that holds only its temp folder, and refuses one that holds more", async () => {
    const { AGENTS_DIR } = await import('../src/paths.js')
    fs.mkdirSync(path.join(AGENTS_DIR, 'ada', 'tmp'), { recursive: true })
    fs.mkdirSync(path.join(AGENTS_DIR, 'juno', 'tmp'), { recursive: true })
    write(path.join(AGENTS_DIR, 'juno', 'notes.txt'))
    const files = diskMigrationFiles()
    expect(files.preflight([{ op: 'runtime', agent: 'ada' }])).toEqual([])
    expect(files.preflight([{ op: 'runtime', agent: 'juno' }])).toEqual(['The folder of agent "juno" holds more than its temp folder; the migration renames into a free place only.'])
    expect(files.preflight([{ op: 'runtime', agent: 'nobody-yet' }])).toEqual([])
  })

  it("sets a login's folders aside, and the logins folder with them when it holds nothing else", () => {
    const logins = path.join(root, 'logins')
    fs.mkdirSync(path.join(logins, 'bo', 'claude-config'), { recursive: true })
    fs.mkdirSync(path.join(logins, 'work'), { recursive: true })
    const aside: string[] = []
    const move = (dir: string) => { aside.push(dir); fs.renameSync(dir, path.join(root, `aside-${path.basename(dir)}`)) }
    setLoginFoldersAside(logins, 'bo', move)
    expect(fs.existsSync(logins)).toBe(true)
    setLoginFoldersAside(logins, 'work', move)
    expect(fs.existsSync(logins)).toBe(false)
    expect(aside).toEqual([path.join(logins, 'bo'), path.join(logins, 'work')])
  })

  it("lists the snapshot's files: the config, the ledger, the plugins, each record and each .claude.json", () => {
    fs.mkdirSync(path.join(root, 'agents', 'ada'), { recursive: true })
    const files = snapshotFileList({ configFile: '/h/config', ledgerFile: '/h/sessions.json', pluginsFile: '/h/plugins/spaces.json', agentsDir: path.join(root, 'agents'), loginClaudeDirs: ['/h/claude-config'] })
    expect(files).toContain('/h/config')
    expect(files).toContain(path.join('/h/claude-config', '.claude.json'))
    expect(files).toContain(path.join(root, 'agents', 'ada', 'claude-config', '.claude.json'))
    expect(files.some((f) => f.endsWith(path.join('ada', 'agent.json')))).toBe(true)
  })

  it('replaces the summary in one step', () => {
    const home = path.join(root, 'home')
    const runs = diskMigrationRuns({ root: path.join(home, 'backups', 'agent-runtime'), home, files: () => [], configFile: '', ledgerFile: '', spaceIdOf: () => null })
    runs.writeSummary({ state: 'applied', inProgress: true })
    runs.writeSummary({ state: 'applied', inProgress: false, spaceSubscriptions: true })
    expect(JSON.parse(fs.readFileSync(path.join(home, 'backups', 'agent-runtime', 'state.json'), 'utf8'))).toEqual({ state: 'applied', inProgress: false, spaceSubscriptions: true })
    expect(fs.readdirSync(path.join(home, 'backups', 'agent-runtime'))).toEqual(['state.json'])
    // the summary is no run
    expect(runs.list()).toEqual([])
  })

  it('keeps the run: the snapshot, the plan, the journal; a line torn by a crash is no line', () => {
    const home = path.join(root, 'home')
    write(path.join(home, 'config'), JSON.stringify({ token: 't', agent: 'ada', agents: [{ id: 'ada', token: 'a' }] }))
    write(path.join(home, 'sessions.json'), JSON.stringify({ sessions: { s1: { loginId: 'work' }, s2: {} } }))
    const runs = diskMigrationRuns({
      root: path.join(home, 'backups', 'agent-runtime'), home, files: () => [path.join(home, 'config'), path.join(home, 'sessions.json'), path.join(home, 'nope')],
      configFile: path.join(home, 'config'), ledgerFile: path.join(home, 'sessions.json'), spaceIdOf: () => null,
    })
    const plan = { agents: [], held: [], ops: [], orphans: [], problems: [], waits: [], notes: [] }
    const run = runs.create({ version: 1, stamp: '20261206T100000Z', appVersion: '0.27.0', at: 'now', mainSpace: 'm', plan, decisions: {}, kind: 'migration' })
    runs.append(run, { step: 0, at: 'now' })
    fs.appendFileSync(path.join(run.dir, 'journal.jsonl'), '{"step":1,')
    const latest = runs.latest()
    expect(latest?.journal).toEqual([{ step: 0, at: 'now' }])
    // the next line starts on a line of its own
    runs.append(latest!, { step: 1, at: 'again' })
    expect(runs.latest()?.journal).toEqual([{ step: 0, at: 'now' }, { step: 1, at: 'again' }])
    const snapshot = runs.snapshot(run)
    expect(snapshot.sessionLogin('s1')).toBe('work')
    expect(snapshot.sessionLogin('s2')).toBeNull()
    expect(snapshot.sessionLogin('s3')).toBeUndefined()
    expect(snapshot.spaceAgent('m')).toBe('ada')
    expect(snapshot.runtime('ada')).toBe(false)
  })

  it('finds the memory files of a Claude folder, and which sign-ins a folder set holds', () => {
    const claude = path.join(root, 'claude-config')
    write(path.join(claude, 'projects', '-work-eml', 'memory', 'MEMORY.md'))
    write(path.join(claude, 'projects', '-work-eml', 'abc.jsonl'))
    write(path.join(claude, 'projects', '-nomemory', 'x.jsonl'))
    expect(memoryProjects(claude)).toEqual([{ name: '-work-eml', files: [path.join(claude, 'projects', '-work-eml', 'memory', 'MEMORY.md')], transcripts: ['abc'] }])
    write(path.join(claude, '.credentials.json'))
    expect(signedInIn({ claude, codex: path.join(root, 'codex'), qwen: path.join(root, 'qwen') }, 'linux')).toEqual(['claude'])
  })

  it('reads who an old folder is signed in as from its files only, starting no CLI and writing nothing there', () => {
    const listing = (dir: string) => fs.readdirSync(dir, { recursive: true }).map(String).sort()
    const jwt = (claims: Record<string, unknown>) => ['{}', JSON.stringify(claims), 'sig'].map((part) => Buffer.from(part).toString('base64url')).join('.')
    const codex = path.join(root, 'old-codex')
    write(path.join(codex, 'auth.json'), JSON.stringify({ tokens: { id_token: jwt({ email: 'ada@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }), access_token: 'a', refresh_token: 'r' } }))
    const before = listing(codex)
    expect(accountInFolder('codex', codex, 'linux')).toEqual({ email: 'ada@example.com', plan: 'plus' })
    expect(listing(codex)).toEqual(before)
    // An API key is no browser sign-in; a folder without auth.json has none, unless macOS may keep it in the Keychain.
    write(path.join(root, 'old-codex-key', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-x' }))
    expect(accountInFolder('codex', path.join(root, 'old-codex-key'), 'linux')).toBeNull()
    write(path.join(root, 'old-codex-mac', 'config.toml'), 'model = "x"')
    expect(accountInFolder('codex', path.join(root, 'old-codex-mac'), 'linux')).toBeNull()
    expect(accountInFolder('codex', path.join(root, 'old-codex-mac'), 'darwin')).toBeUndefined()
    const claude = path.join(root, 'old-claude')
    write(path.join(claude, '.credentials.json'), JSON.stringify({ claudeAiOauth: { subscriptionType: 'max', accessToken: 'x' } }))
    write(path.join(claude, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'ada@example.com' } }))
    expect(accountInFolder('claude', claude, 'linux')).toEqual({ email: 'ada@example.com', plan: 'max' })
    // macOS keeps the token in the Keychain: the account in .claude.json says who, without the plan.
    const mac = path.join(root, 'old-claude-mac')
    write(path.join(mac, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'ada@example.com' } }))
    expect(accountInFolder('claude', mac, 'darwin')).toEqual({ email: 'ada@example.com', plan: null })
    expect(accountInFolder('claude', path.join(root, 'nobody'), 'linux')).toBeNull()
  })
})
