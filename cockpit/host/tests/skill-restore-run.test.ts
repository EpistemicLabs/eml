import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { restoreLines, restoreSkills, type RestoreInput } from '../src/infrastructure/plugins/skill-restore.js'
import { SkillStore } from '../src/infrastructure/plugins/skill-store.js'
import { MANAGED_SKILL_MARKER } from '../src/infrastructure/plugins/skill-library.js'
import { RESTORE_STEP } from '../src/domain/skill-restore.js'
import { libraryDirOf } from '../src/domain/space-skills.js'

// The one-time restore on a home (infrastructure/plugins/skill-restore.ts): a snapshot first, then the skills of the
// agents' folders, their account folders, the subscription folders and the old home folders copied into the library in
// that order, the
// switches written, and a copy in a subscription folder set aside for its link. Resumes after a crash; the old folders
// of the agents and the home are never changed.

const posix = process.platform !== 'win32'

let home: string
let library: string
let elsewhere: string
let store: SkillStore
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'cockpit-skill-restore-'))
  library = libraryDirOf(home)
  elsewhere = fs.mkdtempSync(join(tmpdir(), 'cockpit-skill-restore-repo-'))
  store = new SkillStore(join(home, 'plugins', 'skills.json'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(elsewhere, { recursive: true, force: true })
})

const skill = (dir: string, name: string, body = `Body of ${name}\n`) => {
  fs.mkdirSync(join(dir, name), { recursive: true })
  fs.writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n${body}`)
}
const subSkills = (sub: string) => join(home, 'subscriptions', sub, 'claude-config', 'skills')
const agentSkills = (agent: string) => join(home, 'agents', agent, 'claude-config', 'skills')
const homeSkills = () => join(home, 'claude-config', 'skills')

/** Every path under a folder with what it is: a link's target, a file's text. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (at: string, rel: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name)
      const key = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) out[key] = `-> ${fs.readlinkSync(full)}`
      else if (entry.isDirectory()) walk(full, key)
      else out[key] = fs.readFileSync(full, 'utf8')
    }
  }
  walk(dir, '')
  return out
}

/** The home of an older cockpit: the agents' skills in their own folders, a copy of some in a subscription folder. */
function olderHome() {
  skill(agentSkills('atlas'), 'deploy')
  skill(join(elsewhere, 'repo'), 'linked')
  if (posix) fs.symlinkSync(join(elsewhere, 'repo', 'linked'), join(agentSkills('atlas'), 'linked'))
  skill(join(agentSkills('atlas'), '.trash'), 'thrown')
  fs.writeFileSync(join(home, 'agents', 'atlas', 'agent.json'), JSON.stringify({ version: 2, skills: 'all' }))
  skill(agentSkills('sachi'), 'invoice')
  skill(join(home, 'agents', 'sachi', 'accounts', 'sub-x', 'claude-config', 'skills'), 'account-only')
  fs.writeFileSync(join(home, 'agents', 'sachi', 'agent.json'), JSON.stringify({ version: 2, skills: ['invoice'] }))
  // The stopgap: a copy of atlas's deploy in a subscription folder, and one only there.
  skill(subSkills('sub-a'), 'deploy')
  skill(subSkills('sub-a'), 'mine')
  skill(subSkills('sub-a'), 'consolidate', `${MANAGED_SKILL_MARKER}\n`)
  skill(join(subSkills('sub-a'), 'synced', 'acct'), 'pdf')
  skill(join(subSkills('sub-a'), '.before-link'), 'old')
  skill(homeSkills(), 'handy')
  skill(homeSkills(), 'consolidate', `${MANAGED_SKILL_MARKER}\n`)
}

const input = (extra: Partial<RestoreInput> = {}): RestoreInput => ({
  home,
  libraryDir: library,
  backupsDir: join(home, 'backups', 'skills'),
  store,
  subscriptions: [{ id: 'sub-a', cli: 'claude' }, { id: 'sub-b', cli: 'codex' }],
  agents: [{ id: 'atlas', skills: 'all', spaces: ['main'] }, { id: 'sachi', skills: ['invoice'], spaces: ['life'] }],
  spaces: { bySubscription: { 'sub-a': ['main', 'other'] } },
  now: () => new Date('2026-12-10T08:00:00.000Z'),
  ...extra,
})

describe('the restore', () => {
  it.runIf(posix)('snapshots, adopts in order, keeps links as links, writes the switches and links the subscription folder', async () => {
    olderHome()
    await store.update((state) => ({ ...state, skills: { 'lib:kept': { on: ['life'], newSpaces: true } } }))
    const before = { atlas: tree(join(home, 'agents', 'atlas')), sachi: tree(join(home, 'agents', 'sachi')), home: tree(homeSkills()) }

    const report = await restoreSkills(input())
    expect(report).not.toBeNull()
    const run = join(home, 'backups', 'skills', '20261210T080000000Z')
    expect(report?.snapshot).toBe(run)
    expect(JSON.parse(fs.readFileSync(join(run, 'snapshot', 'files.json'), 'utf8'))).toEqual([join(home, 'plugins', 'skills.json')])
    expect(JSON.parse(fs.readFileSync(join(run, 'snapshot', 'plugins', 'skills.json'), 'utf8')).skills).toEqual({ 'lib:kept': { on: ['life'], newSpaces: true } })
    const journal = fs.readFileSync(join(run, 'journal.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(journal.at(-1)).toEqual({ mark: 'done' })

    expect(report?.adopted).toEqual([
      { name: 'deploy', from: join(agentSkills('atlas'), 'deploy') },
      { name: 'linked', from: join(agentSkills('atlas'), 'linked') },
      { name: 'invoice', from: join(agentSkills('sachi'), 'invoice') },
      { name: 'account-only', from: join(home, 'agents', 'sachi', 'accounts', 'sub-x', 'claude-config', 'skills', 'account-only') },
      { name: 'mine', from: join(subSkills('sub-a'), 'mine') },
      { name: 'handy', from: join(homeSkills(), 'handy') },
    ])
    expect(report?.clashes).toEqual([])
    expect(fs.readdirSync(library).sort()).toEqual(['account-only', 'deploy', 'handy', 'invoice', 'linked', 'mine'])
    expect(fs.lstatSync(join(library, 'linked')).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(join(library, 'linked'))).toBe(join(elsewhere, 'repo', 'linked'))
    expect(fs.readFileSync(join(library, 'deploy', 'SKILL.md'), 'utf8')).toContain('Body of deploy')

    // The real folders in the subscription folder gave way to their links, set aside; the cockpit's own copy and
    // synced/, .before-link/ stay for the boot's link sync.
    for (const name of ['deploy', 'mine']) {
      expect(fs.realpathSync(join(subSkills('sub-a'), name))).toBe(fs.realpathSync(join(library, name)))
      expect(fs.existsSync(join(subSkills('sub-a'), '.before-link', name, 'SKILL.md'))).toBe(true)
    }
    expect(fs.lstatSync(join(subSkills('sub-a'), 'consolidate')).isDirectory()).toBe(true)
    expect(fs.existsSync(join(subSkills('sub-a'), '.before-link', 'old', 'SKILL.md'))).toBe(true)

    const state = await store.read()
    expect(state.skills).toEqual({
      'lib:kept': { on: ['life'], newSpaces: true },
      'lib:deploy': { on: ['main'], newSpaces: false },
      'lib:linked': { on: ['main'], newSpaces: false },
      'lib:mine': { on: ['main', 'other'], newSpaces: false },
      'lib:invoice': { on: ['life'], newSpaces: false },
      'lib:account-only': { on: [], newSpaces: false },
    })
    expect(state.done).toContain(RESTORE_STEP)
    expect({ atlas: tree(join(home, 'agents', 'atlas')), sachi: tree(join(home, 'agents', 'sachi')), home: tree(homeSkills()) }).toEqual(before)
  })

  it.runIf(posix)('does nothing on the next boot', async () => {
    olderHome()
    await restoreSkills(input())
    const library1 = tree(library)
    const state = fs.readFileSync(store.file, 'utf8')
    expect(await restoreSkills(input({ now: () => new Date('2026-12-11T08:00:00.000Z') }))).toBeNull()
    expect(tree(library)).toEqual(library1)
    expect(fs.readFileSync(store.file, 'utf8')).toBe(state)
    expect(fs.readdirSync(join(home, 'backups', 'skills'))).toEqual(['20261210T080000000Z'])
  })

  it('on a home with nothing to restore: no snapshot, the step marked done', async () => {
    const report = await restoreSkills(input())
    expect(report).toEqual({ snapshot: null, adopted: [], relinked: [], clashes: [], skipped: [] })
    expect((await store.read()).done).toEqual([RESTORE_STEP])
    expect(fs.existsSync(join(home, 'backups', 'skills'))).toBe(false)
  })

  it('keeps an agent\'s own version over a different copy in a subscription folder, which stays as it is', async () => {
    skill(subSkills('sub-a'), 'deploy', 'The stopgap\'s\n')
    skill(agentSkills('atlas'), 'deploy', 'Atlas\'s\n')
    const report = await restoreSkills(input())
    expect(report?.adopted).toEqual([{ name: 'deploy', from: join(agentSkills('atlas'), 'deploy') }])
    expect(report?.clashes).toEqual([{ name: 'deploy', kept: join(agentSkills('atlas'), 'deploy'), left: join(subSkills('sub-a'), 'deploy') }])
    expect(fs.readFileSync(join(library, 'deploy', 'SKILL.md'), 'utf8')).toContain('Atlas\'s')
    expect(fs.lstatSync(join(subSkills('sub-a'), 'deploy')).isDirectory()).toBe(true)
    expect((await store.read()).skills['lib:deploy']).toEqual({ on: ['main'], newSpaces: false })
  })

  it.runIf(posix)('makes a link inside a skill that leads out of it absolute in the library; one that stays inside stays relative', async () => {
    skill(agentSkills('atlas'), 'deploy')
    fs.mkdirSync(join(home, 'agents', 'atlas', 'claude-config', 'shared'), { recursive: true })
    fs.writeFileSync(join(home, 'agents', 'atlas', 'claude-config', 'shared', 'notes.md'), 'shared notes')
    fs.symlinkSync('../../shared/notes.md', join(agentSkills('atlas'), 'deploy', 'notes.md'))
    fs.mkdirSync(join(agentSkills('atlas'), 'deploy', 'docs'))
    fs.symlinkSync('../SKILL.md', join(agentSkills('atlas'), 'deploy', 'docs', 'skill.md'))
    await restoreSkills(input())
    expect(fs.readlinkSync(join(library, 'deploy', 'notes.md'))).toBe(join(home, 'agents', 'atlas', 'claude-config', 'shared', 'notes.md'))
    expect(fs.readFileSync(join(library, 'deploy', 'notes.md'), 'utf8')).toBe('shared notes')
    expect(fs.readlinkSync(join(library, 'deploy', 'docs', 'skill.md'))).toBe('../SKILL.md')
    expect(fs.readlinkSync(join(agentSkills('atlas'), 'deploy', 'notes.md'))).toBe('../../shared/notes.md')
  })

  it.runIf(posix)('tells a library copy whose links lead where the skill\'s do from one whose links lead elsewhere', async () => {
    const withLink = (dir: string, target: string) => {
      skill(dir, 'deploy')
      fs.symlinkSync(target, join(dir, 'deploy', 'notes.md'))
    }
    const shared = join(home, 'agents', 'atlas', 'claude-config', 'shared', 'notes.md')
    withLink(agentSkills('atlas'), '../../shared/notes.md')
    withLink(library, shared)
    expect((await restoreSkills(input()))?.clashes).toEqual([])

    fs.rmSync(library, { recursive: true, force: true })
    await store.update((state) => ({ ...state, done: [] }))
    withLink(library, '../../shared/notes.md')
    expect((await restoreSkills(input()))?.clashes).toEqual([{ name: 'deploy', kept: 'the library', left: join(agentSkills('atlas'), 'deploy') }])
  })

  it('reports a clash and keeps the first', async () => {
    skill(agentSkills('atlas'), 'invoice', 'Atlas\'s\n')
    skill(agentSkills('sachi'), 'invoice', 'Sachi\'s\n')
    const report = await restoreSkills(input())
    expect(report?.clashes).toEqual([{ name: 'invoice', kept: join(agentSkills('atlas'), 'invoice'), left: join(agentSkills('sachi'), 'invoice') }])
    expect(fs.readFileSync(join(library, 'invoice', 'SKILL.md'), 'utf8')).toContain('Atlas\'s')
  })

  it.runIf(posix)('restores the other skills when one cannot be copied: that one is skipped, gets no record, and its copies stay', async () => {
    olderHome()
    const before = { atlas: tree(join(home, 'agents', 'atlas')), sachi: tree(join(home, 'agents', 'sachi')), sub: tree(subSkills('sub-a')) }
    const report = await restoreSkills(input({
      copy: (from, to) => {
        if (from === join(agentSkills('atlas'), 'deploy')) {
          fs.mkdirSync(to, { recursive: true })
          fs.writeFileSync(join(to, 'half'), 'cut off')
          throw new Error('disk full')
        }
        fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })
      },
    }))
    expect(report?.skipped).toEqual([{ path: join(agentSkills('atlas'), 'deploy'), why: 'it could not be copied into the library — disk full' }])
    expect(report?.adopted.map((one) => one.name)).toEqual(['linked', 'invoice', 'account-only', 'mine', 'handy'])
    expect(fs.readdirSync(library).sort()).toEqual(['account-only', 'handy', 'invoice', 'linked', 'mine'])
    const state = await store.read()
    expect(state.skills['lib:deploy']).toBeUndefined()
    expect(state.skills['lib:invoice']).toEqual({ on: ['life'], newSpaces: false })
    expect(state.done).toContain(RESTORE_STEP)
    // The subscription folder's copy of the skill that was not copied stays a folder: there is no library entry to link.
    expect(fs.lstatSync(join(subSkills('sub-a'), 'deploy')).isDirectory()).toBe(true)
    expect(fs.lstatSync(join(subSkills('sub-a'), 'mine')).isSymbolicLink()).toBe(true)
    expect({ atlas: tree(join(home, 'agents', 'atlas')), sachi: tree(join(home, 'agents', 'sachi')) }).toEqual({ atlas: before.atlas, sachi: before.sachi })
    const journal = fs.readFileSync(join(report?.snapshot ?? '', 'journal.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(journal.at(-1)).toEqual({ mark: 'done' })
    expect(restoreLines(report ?? { snapshot: null, adopted: [], relinked: [], clashes: [], skipped: [] }))
      .toContain(`skills: ${join(agentSkills('atlas'), 'deploy')} not restored: it could not be copied into the library — disk full`)
  })

  it.runIf(posix && process.getuid?.() !== 0)('restores the other skills when one holds a folder it cannot read', async () => {
    skill(agentSkills('atlas'), 'deploy')
    fs.mkdirSync(join(agentSkills('atlas'), 'deploy', 'private'))
    fs.chmodSync(join(agentSkills('atlas'), 'deploy', 'private'), 0o000)
    skill(agentSkills('atlas'), 'review')
    skill(agentSkills('sachi'), 'invoice')
    try {
      const report = await restoreSkills(input())
      expect(report?.skipped.map((one) => one.path)).toEqual([join(agentSkills('atlas'), 'deploy')])
      expect(report?.skipped[0].why).toMatch(/^it cannot be read — /)
      expect(fs.readdirSync(library).sort()).toEqual(['invoice', 'review'])
      const state = await store.read()
      expect(state.skills).toEqual({ 'lib:review': { on: ['main'], newSpaces: false }, 'lib:invoice': { on: ['life'], newSpaces: false } })
      expect(state.done).toContain(RESTORE_STEP)
    } finally {
      fs.chmodSync(join(agentSkills('atlas'), 'deploy', 'private'), 0o700)
    }
  })

  it.runIf(posix)('resumes after a crash in the same run: a skill copied before it gets its record, and nothing is copied twice', async () => {
    olderHome()
    let updates = 0
    class CrashingStore extends SkillStore {
      override update(change: Parameters<SkillStore['update']>[0]) {
        updates += 1
        if (updates === 3) return Promise.reject(new Error('disk gone'))
        return super.update(change)
      }
    }
    await expect(restoreSkills(input({ store: new CrashingStore(store.file) }))).rejects.toThrow('disk gone')
    expect((await store.read()).done).not.toContain(RESTORE_STEP)
    // deploy and linked have their records; invoice was copied, its record not written.
    expect(fs.readdirSync(library).filter((name) => !name.startsWith('.')).sort()).toEqual(['deploy', 'invoice', 'linked'])
    expect((await store.read()).skills['lib:invoice']).toBeUndefined()

    let copies = 0
    const report = await restoreSkills(input({
      now: () => new Date('2026-12-10T09:00:00.000Z'),
      copy: (from, to) => { copies += 1; fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true }) },
    }))
    expect(report?.snapshot).toBe(join(home, 'backups', 'skills', '20261210T080000000Z'))
    expect(fs.readdirSync(join(home, 'backups', 'skills'))).toEqual(['20261210T080000000Z'])
    expect(copies).toBe(3)
    expect(fs.readdirSync(library).sort()).toEqual(['account-only', 'deploy', 'handy', 'invoice', 'linked', 'mine'])
    expect(report?.clashes).toEqual([])
    const state = await store.read()
    expect(state.skills['lib:invoice']).toEqual({ on: ['life'], newSpaces: false })
    expect(state.skills['lib:deploy']).toEqual({ on: ['main'], newSpaces: false })
    expect(state.done).toContain(RESTORE_STEP)
  })

  it.runIf(posix)('takes up only a run of its own: a folder in backups/skills without the restore\'s run.json is left alone', async () => {
    olderHome()
    const backups = join(home, 'backups', 'skills')
    fs.mkdirSync(join(backups, '20260101T000000000Z'), { recursive: true })
    fs.writeFileSync(join(backups, '20260101T000000000Z', 'journal.jsonl'), '{"plan":{}}\n')
    const first = await restoreSkills(input())
    const run = join(backups, '20261210T080000000Z')
    expect(first?.snapshot).toBe(run)
    expect(JSON.parse(fs.readFileSync(join(run, 'run.json'), 'utf8'))).toEqual({ kind: 'skills-restore' })
    expect(fs.readFileSync(join(backups, '20260101T000000000Z', 'journal.jsonl'), 'utf8')).toBe('{"plan":{}}\n')
  })

  it.runIf(posix)('resumes its own run when a foreign folder sorts after it', async () => {
    olderHome()
    let updates = 0
    class CrashingStore extends SkillStore {
      override update(change: Parameters<SkillStore['update']>[0]) {
        updates += 1
        if (updates === 1) return Promise.reject(new Error('disk gone'))
        return super.update(change)
      }
    }
    await expect(restoreSkills(input({ store: new CrashingStore(store.file) }))).rejects.toThrow('disk gone')
    const backups = join(home, 'backups', 'skills')
    fs.mkdirSync(join(backups, 'zz-copied-by-hand'))
    const report = await restoreSkills(input({ now: () => new Date('2026-12-10T09:00:00.000Z') }))
    expect(report?.snapshot).toBe(join(backups, '20261210T080000000Z'))
    expect(fs.readdirSync(backups).sort()).toEqual(['20261210T080000000Z', 'zz-copied-by-hand'])
    expect(fs.readdirSync(join(backups, 'zz-copied-by-hand'))).toEqual([])
  })

  it.runIf(posix)('puts a subscription folder\'s skill back when its link cannot be made, and tries again on the next boot', async () => {
    skill(subSkills('sub-a'), 'mine')
    await expect(restoreSkills(input({ symlink: () => { throw new Error('no links here') } }))).rejects.toThrow('no links here')
    expect(fs.lstatSync(join(subSkills('sub-a'), 'mine')).isDirectory()).toBe(true)
    expect(fs.readFileSync(join(subSkills('sub-a'), 'mine', 'SKILL.md'), 'utf8')).toContain('Body of mine')
    expect((await store.read()).done).not.toContain(RESTORE_STEP)
    const report = await restoreSkills(input())
    expect(report?.relinked).toEqual([join(subSkills('sub-a'), 'mine')])
    expect(fs.lstatSync(join(subSkills('sub-a'), 'mine')).isSymbolicLink()).toBe(true)
  })
})

describe('the restore\'s log', () => {
  it('says per folder what was restored and linked, each clash, and where the snapshot is', () => {
    expect(restoreLines({
      snapshot: '/h/backups/skills/1',
      adopted: [{ name: 'a', from: '/h/sub/skills/a' }, { name: 'b', from: '/h/sub/skills/b' }, { name: 'c', from: '/h/agents/x/skills/c' }],
      relinked: ['/h/sub/skills/a', '/h/sub/skills/b'],
      clashes: [{ name: 'd', kept: '/h/agents/x/skills/d', left: '/h/agents/y/skills/d' }],
      skipped: [],
    })).toEqual([
      'skills: restored into the library from /h/sub/skills: a, b',
      'skills: restored into the library from /h/agents/x/skills: c',
      'skills: in /h/sub/skills, 2 folders gave way to the library\'s links, kept in .before-link/ there: a, b',
      'skills: /h/agents/y/skills/d not restored: the library keeps d from /h/agents/x/skills/d, which differs',
      'skills: the restore\'s snapshot and journal are in /h/backups/skills/1',
    ])
  })
})
