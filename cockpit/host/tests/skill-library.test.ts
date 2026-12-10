import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MANAGED_SKILL_MARKER, MAX_SKILL_DESCRIPTION, foundInLibrary, librarySkills, plainLinkTarget, syncLinks } from '../src/infrastructure/plugins/skill-library.js'
import { subscriptionFolders } from '../src/infrastructure/subscription-folders.js'
import { libraryDirOf } from '../src/domain/space-skills.js'

// The skill library (infrastructure/plugins/skill-library.ts): every entry of <home>/library/skills linked into each
// CLI's skills folder. A correct link stays; a folder the cockpit put there (the managed marker) gives way to the
// link; one of the user's stays and is reported; a link into the library that leads nowhere goes; synced/ and .trash
// are never touched; a name outside the rule is skipped; nothing throws.

let home: string
let library: string
let claude: string
let codex: string
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'cockpit-skill-library-'))
  library = libraryDirOf(home)
  claude = join(home, 'claude-config', 'skills')
  codex = join(home, 'codex-config', 'skills')
})
afterEach(() => {
  for (const dir of [library, claude, codex]) if (fs.existsSync(dir)) fs.chmodSync(dir, 0o700)
  fs.rmSync(home, { recursive: true, force: true })
})

const skill = (dir: string, name: string, text = `---\nname: ${name}\n---\n`) => {
  fs.mkdirSync(join(dir, name), { recursive: true })
  fs.writeFileSync(join(dir, name, 'SKILL.md'), text)
}
const linksTo = (entry: string, target: string) => fs.lstatSync(entry).isSymbolicLink() && fs.realpathSync(entry) === fs.realpathSync(target)
const posix = process.platform !== 'win32'

describe('the links of the library', () => {
  it('makes a missing link in every CLI folder, and keeps a correct one on the next run', () => {
    skill(library, 'review')
    const first = syncLinks(library, [claude, codex])
    expect(first.made.sort()).toEqual([join(claude, 'review'), join(codex, 'review')].sort())
    expect(linksTo(join(claude, 'review'), join(library, 'review'))).toBe(true)
    expect(linksTo(join(codex, 'review'), join(library, 'review'))).toBe(true)
    const inode = fs.lstatSync(join(claude, 'review')).ino
    const second = syncLinks(library, [claude, codex])
    expect(second).toEqual({ made: [], replaced: [], setAside: [], pruned: [], leftAlone: [], skipped: [], problems: [] })
    expect(fs.lstatSync(join(claude, 'review')).ino).toBe(inode)
  })

  it('makes a junction on Windows', () => {
    skill(library, 'review')
    const made: Array<{ target: string; type: string | null | undefined }> = []
    syncLinks(library, [claude], { os: 'win32', symlink: (target, path, type) => { made.push({ target: String(target), type }); fs.symlinkSync(target, path) } })
    expect(made).toEqual([{ target: join(library, 'review'), type: 'junction' }])
  })

  describe('a junction as Windows reads it back (\\\\?\\ or \\??\\ before the path)', () => {
    const windows = (prefix: string) => ({ os: 'win32', readlink: (file: string) => `${prefix}${fs.readlinkSync(file)}` })

    it.each(['\\\\?\\', '\\??\\'])('with %s: a correct one stays, one to another entry is replaced, one whose entry is gone goes', (prefix) => {
      skill(library, 'review')
      skill(library, 'notes')
      skill(library, 'gone')
      fs.mkdirSync(claude, { recursive: true })
      fs.symlinkSync(join(library, 'review'), join(claude, 'review'))
      fs.symlinkSync(join(library, 'review'), join(claude, 'notes'))
      fs.symlinkSync(join(library, 'gone'), join(claude, 'gone'))
      fs.rmSync(join(library, 'gone'), { recursive: true })
      const result = syncLinks(library, [claude], windows(prefix))
      expect(result).toEqual({ made: [], replaced: [join(claude, 'notes')], setAside: [], pruned: [join(claude, 'gone')], leftAlone: [], skipped: [], problems: [] })
      expect(linksTo(join(claude, 'notes'), join(library, 'notes'))).toBe(true)
      expect(syncLinks(library, [claude], windows(prefix))).toEqual({ made: [], replaced: [], setAside: [], pruned: [], leftAlone: [], skipped: [], problems: [] })
    })
  })

  it('reads a Windows junction target without its NT prefix, a UNC one as a share', () => {
    expect(plainLinkTarget('\\\\?\\C:\\Users\\u\\library\\skills\\review')).toBe('C:\\Users\\u\\library\\skills\\review')
    expect(plainLinkTarget('\\??\\C:\\library\\review')).toBe('C:\\library\\review')
    expect(plainLinkTarget('\\\\?\\UNC\\server\\share\\review')).toBe('\\\\server\\share\\review')
    expect(plainLinkTarget('/home/u/library/skills/review')).toBe('/home/u/library/skills/review')
  })

  it('links a library entry that is itself a link (a skill from another repository) like any other', () => {
    const repo = join(home, 'repo', 'deploy')
    skill(join(home, 'repo'), 'deploy')
    fs.mkdirSync(library, { recursive: true })
    fs.symlinkSync(repo, join(library, 'deploy'))
    const result = syncLinks(library, [claude])
    expect(result.made).toEqual([join(claude, 'deploy')])
    expect(fs.realpathSync(join(claude, 'deploy'))).toBe(fs.realpathSync(repo))
    expect(syncLinks(library, [claude])).toEqual({ made: [], replaced: [], setAside: [], pruned: [], leftAlone: [], skipped: [], problems: [] })
  })

  it('reports a library entry that is a link leading nowhere, and links nothing for it', () => {
    skill(library, 'review')
    fs.symlinkSync(join(home, 'nowhere'), join(library, 'lost'))
    const result = syncLinks(library, [claude])
    expect(result.problems).toEqual([expect.stringContaining(join(library, 'lost'))])
    expect(fs.readdirSync(claude)).toEqual(['review'])
  })

  it('replaces a folder the cockpit copied there (managed marker) by the link', () => {
    skill(library, 'consolidate', `---\nname: consolidate\n---\n<!-- ${MANAGED_SKILL_MARKER} -->\n`)
    skill(claude, 'consolidate', `old copy\n<!-- ${MANAGED_SKILL_MARKER} -->\n`)
    const result = syncLinks(library, [claude])
    expect(result.replaced).toEqual([join(claude, 'consolidate')])
    expect(linksTo(join(claude, 'consolidate'), join(library, 'consolidate'))).toBe(true)
  })

  it('sets a copy aside that holds more than the cockpit\'s SKILL.md, into .before-link, and links in its place', () => {
    skill(library, 'consolidate', `<!-- ${MANAGED_SKILL_MARKER} -->\n`)
    skill(claude, 'consolidate', `old copy\n<!-- ${MANAGED_SKILL_MARKER} -->\n`)
    fs.writeFileSync(join(claude, 'consolidate', 'notes.md'), 'mine')
    const result = syncLinks(library, [claude])
    const aside = join(claude, '.before-link', 'consolidate')
    expect(result.replaced).toEqual([join(claude, 'consolidate')])
    expect(result.setAside).toEqual([aside])
    expect(linksTo(join(claude, 'consolidate'), join(library, 'consolidate'))).toBe(true)
    expect(fs.readFileSync(join(aside, 'notes.md'), 'utf8')).toBe('mine')
    // Set aside, never pruned, and not again: a second run changes nothing.
    expect(syncLinks(library, [claude])).toEqual({ made: [], replaced: [], setAside: [], pruned: [], leftAlone: [], skipped: [], problems: [] })
    expect(fs.existsSync(join(aside, 'notes.md'))).toBe(true)
  })

  it.each([['only the cockpit\'s SKILL.md', false], ['more besides', true]])('puts a copy with %s back when the link cannot be made', (_label, extra) => {
    skill(library, 'consolidate', `<!-- ${MANAGED_SKILL_MARKER} -->\n`)
    skill(claude, 'consolidate', `old copy\n<!-- ${MANAGED_SKILL_MARKER} -->\n`)
    if (extra) fs.writeFileSync(join(claude, 'consolidate', 'notes.md'), 'mine')
    const result = syncLinks(library, [claude], { symlink: () => { throw new Error('no links here') } })
    expect(result.problems).toEqual([expect.stringContaining('no links here')])
    expect(result.replaced).toEqual([])
    expect(fs.lstatSync(join(claude, 'consolidate')).isDirectory()).toBe(true)
    expect(fs.readFileSync(join(claude, 'consolidate', 'SKILL.md'), 'utf8')).toContain('old copy')
    if (extra) expect(fs.readFileSync(join(claude, 'consolidate', 'notes.md'), 'utf8')).toBe('mine')
    expect(fs.existsSync(join(claude, '.before-link', 'consolidate'))).toBe(false)
  })

  it('leaves a folder of the user\'s own of the same name alone and says so', () => {
    skill(library, 'review')
    skill(claude, 'review', 'my own')
    const result = syncLinks(library, [claude])
    expect(result.leftAlone).toEqual([join(claude, 'review')])
    expect(fs.lstatSync(join(claude, 'review')).isDirectory()).toBe(true)
    expect(fs.readFileSync(join(claude, 'review', 'SKILL.md'), 'utf8')).toBe('my own')
  })

  it('removes a link into the library whose entry is gone, and leaves other links and folders alone', () => {
    skill(library, 'gone')
    syncLinks(library, [claude])
    fs.rmSync(join(library, 'gone'), { recursive: true })
    const elsewhere = join(home, 'elsewhere')
    skill(elsewhere, 'mine')
    fs.symlinkSync(join(elsewhere, 'mine'), join(claude, 'mine'))
    fs.symlinkSync(join(home, 'nowhere'), join(claude, 'dangling-elsewhere'))
    skill(claude, 'own')
    const result = syncLinks(library, [claude])
    expect(result.pruned).toEqual([join(claude, 'gone')])
    expect(fs.readdirSync(claude).sort()).toEqual(['dangling-elsewhere', 'mine', 'own'])
  })

  it('never touches synced/ and .trash, in the library or in a CLI folder', () => {
    skill(join(library, 'synced'), 'pdf')
    skill(join(library, '.trash'), 'old')
    fs.mkdirSync(claude, { recursive: true })
    fs.symlinkSync(join(library, 'synced', 'pdf'), join(claude, 'pdf'))
    fs.rmSync(join(library, 'synced', 'pdf'), { recursive: true })
    fs.symlinkSync(join(library, '.trash', 'gone'), join(claude, 'trashed'))
    const result = syncLinks(library, [claude])
    expect(result).toEqual({ made: [], replaced: [], setAside: [], pruned: [], leftAlone: [], skipped: [], problems: [] })
    expect(fs.readdirSync(claude).sort()).toEqual(['pdf', 'trashed'])
    expect(fs.existsSync(join(library, '.trash', 'old', 'SKILL.md'))).toBe(true)
  })

  it('skips an entry whose name breaks the rule and says so', () => {
    skill(library, 'bad name')
    skill(library, 'good')
    const result = syncLinks(library, [claude])
    expect(result.skipped).toEqual([join(library, 'bad name')])
    expect(fs.readdirSync(claude)).toEqual(['good'])
  })

  it('makes nothing, not even the CLI folder, from a library that is not there', () => {
    expect(syncLinks(library, [claude])).toEqual({ made: [], replaced: [], setAside: [], pruned: [], leftAlone: [], skipped: [], problems: [] })
    expect(fs.existsSync(claude)).toBe(false)
  })

  it.runIf(posix && process.getuid?.() !== 0)('reports a folder it cannot read and goes on with the others', () => {
    skill(library, 'review')
    fs.mkdirSync(claude, { recursive: true })
    fs.chmodSync(claude, 0o000)
    const result = syncLinks(library, [claude, codex])
    expect(result.problems).toEqual([expect.stringContaining(claude)])
    expect(linksTo(join(codex, 'review'), join(library, 'review'))).toBe(true)
    fs.chmodSync(claude, 0o700)
    fs.chmodSync(library, 0o000)
    const unreadable = syncLinks(library, [codex])
    expect(unreadable.problems).toEqual([expect.stringContaining(library)])
  })
})

describe('what the library holds', () => {
  it('names each entry by its folder, the SKILL.md name beside it, and the cockpit\'s own as EML skills', () => {
    skill(library, 'review', '---\nname: code-review\ndescription: x\n---\nbody')
    skill(library, 'plain')
    skill(library, 'consolidate', `---\nname: "consolidate"\n---\n<!-- ${MANAGED_SKILL_MARKER} -->\n`)
    skill(join(library, 'synced'), 'pdf')
    skill(library, 'bad name')
    skill(join(home, 'repo'), 'deploy', '---\nname: ship-it\n---\n')
    fs.symlinkSync(join(home, 'repo', 'deploy'), join(library, 'deploy'))
    fs.symlinkSync(join(home, 'nowhere'), join(library, 'lost'))
    expect(foundInLibrary(library).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'eml:consolidate', name: 'consolidate' },
      { id: 'lib:deploy', name: 'ship-it' },
      { id: 'lib:plain', name: 'plain' },
      { id: 'lib:review', name: 'code-review' },
    ])
    expect(foundInLibrary(join(home, 'none'))).toEqual([])
  })
})

describe('the library as the catalogue lists it', () => {
  it('gives each skill its id, name and description; none without a description, a long one cut', () => {
    skill(library, 'review', '---\nname: code-review\ndescription: Reviews a diff.\n---\nbody')
    skill(library, 'plain')
    skill(library, 'long', `---\nname: long\ndescription: ${'x'.repeat(MAX_SKILL_DESCRIPTION + 10)}\n---\n`)
    skill(library, 'consolidate', `---\nname: consolidate\ndescription: Writes the session down.\n---\n<!-- ${MANAGED_SKILL_MARKER} -->\n`)
    expect(librarySkills(library).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'eml:consolidate', name: 'consolidate', description: 'Writes the session down.' },
      { id: 'lib:long', name: 'long', description: 'x'.repeat(MAX_SKILL_DESCRIPTION) },
      { id: 'lib:plain', name: 'plain', description: null },
      { id: 'lib:review', name: 'code-review', description: 'Reviews a diff.' },
    ])
    expect(librarySkills(join(home, 'none'))).toEqual([])
  })
})

describe('a SKILL.md name', () => {
  it('is read without a trailing comment or the quotes around it', () => {
    skill(library, 'one', '---\nname: code-review # the reviewer\n---\n')
    skill(library, 'two', "---\nname: 'ship-it'  # quoted\n---\n")
    skill(library, 'three', '---\nname: "hash # inside"\n---\n')
    skill(library, 'four', '---\nname: plain#not-a-comment\n---\n')
    expect(foundInLibrary(library).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'lib:four', name: 'plain#not-a-comment' },
      { id: 'lib:one', name: 'code-review' },
      { id: 'lib:three', name: 'hash # inside' },
      { id: 'lib:two', name: 'ship-it' },
    ])
  })
})

describe('a new subscription folder', () => {
  it('gets the library\'s links where it is made', () => {
    skill(library, 'review')
    const dir = subscriptionFolders(home).ensureSubscriptionFolder('sub-aaaaaaaaaaaa', 'codex')
    expect(linksTo(join(dir, 'skills', 'review'), join(library, 'review'))).toBe(true)
  })
})
