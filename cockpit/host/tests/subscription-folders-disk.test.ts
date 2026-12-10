import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProviderId } from '../src/domain/agent-provider.js'
import { SHARED_CHAT_DIRS } from '../src/domain/subscription-folders.js'
import { subscriptionFolders } from '../src/infrastructure/subscription-folders.js'

// A subscription folder on disk (infrastructure/subscription-folders.ts): made owner-only, each chat folder of its CLI a
// link to the shared one; a real chat folder found there is merged into the shared one, set aside and replaced by the
// link; a link to elsewhere is set aside; a second run changes nothing. On Windows the link is a junction.

let home: string
beforeEach(() => { home = fs.mkdtempSync(join(tmpdir(), 'cockpit-subscription-folders-')) })
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const tree = (dir: string): string[] => {
  const out: string[] = []
  const walk = (at: string, rel: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(at, entry.name)
      const name = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) out.push(`${name} -> ${fs.readlinkSync(path)}`)
      else if (entry.isDirectory()) { out.push(`${name}/`); walk(path, name) } else out.push(`${name} ${fs.readFileSync(path, 'utf8')}`)
    }
  }
  walk(dir, '')
  return out
}

describe.each(['claude', 'codex', 'qwen'] as ProviderId[])('the chat links of a %s folder', (cli) => {
  const shared = (name: string) => join(home, 'chats', cli, name)

  it('a new folder: owner-only, every chat folder a link to the shared one', () => {
    const dir = subscriptionFolders(home).ensureSubscriptionFolder('sub-aaaaaaaaaaaa', cli)
    expect(dir).toBe(join(home, 'subscriptions', 'sub-aaaaaaaaaaaa', `${cli}-config`))
    if (process.platform !== 'win32') expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
    for (const name of SHARED_CHAT_DIRS[cli]) {
      expect(fs.lstatSync(join(dir, name)).isSymbolicLink()).toBe(true)
      expect(fs.realpathSync(join(dir, name))).toBe(fs.realpathSync(shared(name)))
    }
  })

  it('a correct link stays; a second run changes nothing', () => {
    const folders = subscriptionFolders(home)
    const dir = folders.ensureSubscriptionFolder('sub-aaaaaaaaaaaa', cli)
    const before = tree(home)
    folders.ensureChatLinks(dir, cli)
    folders.ensureSubscriptionFolder('sub-aaaaaaaaaaaa', cli)
    expect(tree(home)).toEqual(before)
  })

  it('a real chat folder: its files go into the shared one, it is set aside and replaced by the link', () => {
    const dir = join(home, 'subscriptions', 'sub-aaaaaaaaaaaa', `${cli}-config`)
    const name = SHARED_CHAT_DIRS[cli][0]
    fs.mkdirSync(join(dir, name, 'p'), { recursive: true })
    fs.writeFileSync(join(dir, name, 'p', 'one.jsonl'), 'one\n')
    fs.mkdirSync(shared(name), { recursive: true })
    fs.writeFileSync(join(shared(name), 'other.jsonl'), 'other\n')
    subscriptionFolders(home).ensureChatLinks(dir, cli)
    expect(fs.lstatSync(join(dir, name)).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(join(dir, name, 'p', 'one.jsonl'), 'utf8')).toBe('one\n')
    expect(fs.readFileSync(join(dir, name, 'other.jsonl'), 'utf8')).toBe('other\n')
    // Set aside, never deleted: the same file under both names.
    expect(fs.readFileSync(join(dir, `${name}.before-link`, 'p', 'one.jsonl'), 'utf8')).toBe('one\n')
    expect(fs.statSync(join(dir, `${name}.before-link`, 'p', 'one.jsonl')).ino).toBe(fs.statSync(join(shared(name), 'p', 'one.jsonl')).ino)
  })

  it('a link to elsewhere is set aside under the next free name', () => {
    const dir = join(home, 'subscriptions', 'sub-aaaaaaaaaaaa', `${cli}-config`)
    const name = SHARED_CHAT_DIRS[cli][0]
    const elsewhere = join(home, 'elsewhere')
    fs.mkdirSync(elsewhere)
    fs.mkdirSync(dir, { recursive: true })
    fs.mkdirSync(join(dir, `${name}.before-link`))
    fs.symlinkSync(elsewhere, join(dir, name))
    subscriptionFolders(home).ensureChatLinks(dir, cli)
    expect(fs.realpathSync(join(dir, name))).toBe(fs.realpathSync(shared(name)))
    expect(fs.readlinkSync(join(dir, `${name}.before-link.2`))).toBe(elsewhere)
  })
})

describe('on Windows', () => {
  it('a chat link is a junction', () => {
    const made: Array<{ target: string; type: string | null | undefined }> = []
    const folders = subscriptionFolders(home, {
      os: 'win32',
      symlink: (target, path, type) => { made.push({ target: String(target), type }); fs.symlinkSync(target, path) },
    })
    folders.ensureSubscriptionFolder('sub-aaaaaaaaaaaa', 'qwen')
    expect(made).toEqual([{ target: join(home, 'chats', 'qwen', 'projects'), type: 'junction' }])
  })
})
