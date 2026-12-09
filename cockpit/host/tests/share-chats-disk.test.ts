import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { subscriptionFolders } from '../src/infrastructure/subscription-folders.js'

// The chats of an old folder shared (infrastructure/subscription-folders.ts shareChats): each file hard-linked into
// <home>/chats/<cli>/…, copied only when linking fails; a file there already is the same, the start of the old one
// (taken), longer (kept) or apart (kept aside under conflicts/). The old folder is never written.

let home: string
beforeEach(() => { home = fs.mkdtempSync(join(tmpdir(), 'cockpit-share-chats-')) })
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const write = (file: string, text: string) => { fs.mkdirSync(join(file, '..'), { recursive: true }); fs.writeFileSync(file, text) }
const read = (file: string) => fs.readFileSync(file, 'utf8')
const files = (dir: string): string[] => {
  const out: string[] = []
  const walk = (at: string, rel: string) => {
    let entries: fs.Dirent[] = []
    try { entries = fs.readdirSync(at, { withFileTypes: true }) } catch { return }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(at, entry.name), name)
      else out.push(`${name} ${read(join(at, entry.name))}`)
    }
  }
  walk(dir, '')
  return out
}
/** The old folder as it is: every file, its bytes and its mtime. */
const snapshot = (dir: string) => files(dir).map((line) => `${line} ${fs.statSync(join(dir, line.split(' ')[0])).mtimeMs}`)

describe('sharing the chats of an old folder', () => {
  it('hard-links each file: the same inode, the old folder untouched', () => {
    const old = join(home, 'agents', 'ada', 'claude-config')
    write(join(old, 'projects', 'p', 's1.jsonl'), 'one\n')
    write(join(old, 'file-history', 's1', 'a.txt'), 'v1')
    write(join(old, '.credentials.json'), '{}')
    const before = snapshot(old)
    subscriptionFolders(home).shareChats('claude', old)
    expect(fs.statSync(join(home, 'chats', 'claude', 'projects', 'p', 's1.jsonl')).ino).toBe(fs.statSync(join(old, 'projects', 'p', 's1.jsonl')).ino)
    expect(read(join(home, 'chats', 'claude', 'file-history', 's1', 'a.txt'))).toBe('v1')
    expect(fs.existsSync(join(home, 'chats', 'claude', '.credentials.json'))).toBe(false)
    expect(snapshot(old)).toEqual(before)
  })

  it('a file with the same bytes there already stays as it is', () => {
    const old = join(home, 'a')
    write(join(old, 'projects', 'p', 's1.jsonl'), 'one\n')
    write(join(home, 'chats', 'claude', 'projects', 'p', 's1.jsonl'), 'one\n')
    const ino = fs.statSync(join(home, 'chats', 'claude', 'projects', 'p', 's1.jsonl')).ino
    subscriptionFolders(home).shareChats('claude', old)
    expect(fs.statSync(join(home, 'chats', 'claude', 'projects', 'p', 's1.jsonl')).ino).toBe(ino)
  })

  it('a chat that went on: the longer copy is the shared one, from whichever side', () => {
    const shared = join(home, 'chats', 'claude', 'projects', 'p')
    const old = join(home, 'a')
    write(join(old, 'projects', 'p', 'longer.jsonl'), 'one\ntwo\n')
    write(join(shared, 'longer.jsonl'), 'one\n')
    write(join(old, 'projects', 'p', 'shorter.jsonl'), 'one\n')
    write(join(shared, 'shorter.jsonl'), 'one\ntwo\n')
    const before = snapshot(old)
    subscriptionFolders(home).shareChats('claude', old)
    expect(read(join(shared, 'longer.jsonl'))).toBe('one\ntwo\n')
    expect(read(join(shared, 'shorter.jsonl'))).toBe('one\ntwo\n')
    expect(snapshot(old)).toEqual(before)
    expect(fs.existsSync(join(home, 'chats', 'claude', 'conflicts'))).toBe(false)
  })

  it('two copies that went apart: the shared one stays, the old one is kept aside under conflicts/', () => {
    const shared = join(home, 'chats', 'claude', 'projects', 'p')
    const old = join(home, 'a')
    write(join(old, 'projects', 'p', 's1.jsonl'), 'one\nthree\n')
    write(join(shared, 's1.jsonl'), 'one\ntwo\n')
    subscriptionFolders(home).shareChats('claude', old)
    const sha = createHash('sha256').update(old).digest('hex').slice(0, 16)
    expect(read(join(shared, 's1.jsonl'))).toBe('one\ntwo\n')
    expect(read(join(home, 'chats', 'claude', 'conflicts', sha, 'projects', 'p', 's1.jsonl'))).toBe('one\nthree\n')
  })

  it("merges Claude Code's session folders and Codex's dated trees file by file", () => {
    const a = join(home, 'a')
    const b = join(home, 'b')
    write(join(a, 'projects', 'p', 's1', 'subagents', 'x.jsonl'), 'x')
    write(join(b, 'projects', 'p', 's1', 'subagents', 'y.jsonl'), 'y')
    write(join(a, 'sessions', '2026', '12', '01', 'rollout-1-t1.jsonl'), 't1')
    write(join(b, 'sessions', '2026', '12', '01', 'rollout-2-t2.jsonl'), 't2')
    const folders = subscriptionFolders(home)
    folders.shareChats('claude', a)
    folders.shareChats('claude', b)
    folders.shareChats('codex', a)
    folders.shareChats('codex', b)
    expect(files(join(home, 'chats'))).toEqual([
      'claude/projects/p/s1/subagents/x.jsonl x',
      'claude/projects/p/s1/subagents/y.jsonl y',
      'codex/sessions/2026/12/01/rollout-1-t1.jsonl t1',
      'codex/sessions/2026/12/01/rollout-2-t2.jsonl t2',
    ])
  })

  it('copies a file when it cannot be linked (another disk)', () => {
    const old = join(home, 'a')
    write(join(old, 'projects', 'p', 'q', 'chats', 's1.jsonl'), 'one\n')
    const across = Object.assign(new Error('cross-device link'), { code: 'EXDEV' })
    subscriptionFolders(home, { link: () => { throw across } }).shareChats('qwen', old)
    const shared = join(home, 'chats', 'qwen', 'projects', 'p', 'q', 'chats', 's1.jsonl')
    expect(read(shared)).toBe('one\n')
    expect(fs.statSync(shared).ino).not.toBe(fs.statSync(join(old, 'projects', 'p', 'q', 'chats', 's1.jsonl')).ino)
  })

  it('killed halfway, run again: the same tree as one run', () => {
    const old = join(home, 'a')
    for (const n of [1, 2, 3, 4]) write(join(old, 'projects', 'p', `s${n}.jsonl`), `chat ${n}\n`)
    write(join(home, 'chats', 'claude', 'projects', 'p', 's3.jsonl'), 'chat')
    const whole = fs.mkdtempSync(join(tmpdir(), 'cockpit-share-chats-whole-'))
    try {
      fs.cpSync(join(home, 'a'), join(whole, 'a'), { recursive: true })
      fs.cpSync(join(home, 'chats'), join(whole, 'chats'), { recursive: true })
      subscriptionFolders(whole).shareChats('claude', join(whole, 'a'))

      let calls = 0
      const killed = subscriptionFolders(home, { link: (from, to) => { if (++calls === 3) throw new Error('killed'); fs.linkSync(from, to) } })
      expect(() => killed.shareChats('claude', old)).toThrow('killed')
      subscriptionFolders(home).shareChats('claude', old)
      expect(files(join(home, 'chats'))).toEqual(files(join(whole, 'chats')))
    } finally {
      fs.rmSync(whole, { recursive: true, force: true })
    }
  })
})

describe('linking a chat back into an old folder (linkChat, for the undo)', () => {
  const chats = () => join(home, 'chats', 'claude')
  it('a file: the same inode; a session folder: file by file; what is there stays', () => {
    write(join(chats(), 'projects', 'p', 's1.jsonl'), 'one\n')
    write(join(chats(), 'projects', 'p', 's1', 'subagents', 'a.jsonl'), 'a')
    write(join(chats(), 'projects', 'p', 's1', 'subagents', 'b.jsonl'), 'b')
    const old = join(home, 'agents', 'ada', 'claude-config')
    write(join(old, 'projects', 'p', 's1', 'subagents', 'b.jsonl'), 'mine')
    const folders = subscriptionFolders(home)
    folders.linkChat(join(chats(), 'projects', 'p', 's1.jsonl'), chats(), old)
    folders.linkChat(join(chats(), 'projects', 'p', 's1'), chats(), old)
    expect(fs.statSync(join(old, 'projects', 'p', 's1.jsonl')).ino).toBe(fs.statSync(join(chats(), 'projects', 'p', 's1.jsonl')).ino)
    expect(read(join(old, 'projects', 'p', 's1', 'subagents', 'a.jsonl'))).toBe('a')
    expect(read(join(old, 'projects', 'p', 's1', 'subagents', 'b.jsonl'))).toBe('mine')
  })

  it('refuses a file outside the folder it is said to be in', () => {
    write(join(home, 'elsewhere', 'x.jsonl'), 'x')
    expect(() => subscriptionFolders(home).linkChat(join(home, 'elsewhere', 'x.jsonl'), chats(), join(home, 'old'))).toThrow(/is not in/)
  })
})
