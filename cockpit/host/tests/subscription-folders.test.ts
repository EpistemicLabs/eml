import { describe, it, expect } from 'vitest'
import { join } from 'node:path'
import { SHARED_CHAT_DIRS, chatCollision, chatsDirOf, freshestCredential, subscriptionFolderOf } from '../src/domain/subscription-folders.js'

// One folder per subscription per CLI (domain/subscription-folders.ts): where it is, which chat folders every one of
// them links to the shared ones, which old sign-in is carried over, and what a chat met twice becomes.

const H = '/h'
const bytes = (text: string) => new TextEncoder().encode(text)

describe('the subscription folders', () => {
  it('one folder per subscription and CLI under subscriptions/, one chat folder per CLI under chats/', () => {
    expect(subscriptionFolderOf(H, 'sub-aaaaaaaaaaaa', 'claude')).toBe(join(H, 'subscriptions', 'sub-aaaaaaaaaaaa', 'claude-config'))
    expect(subscriptionFolderOf(H, 'sub-aaaaaaaaaaaa', 'codex')).toBe(join(H, 'subscriptions', 'sub-aaaaaaaaaaaa', 'codex-config'))
    expect(subscriptionFolderOf(H, 'sub-aaaaaaaaaaaa', 'qwen')).toBe(join(H, 'subscriptions', 'sub-aaaaaaaaaaaa', 'qwen-config'))
    expect(chatsDirOf(H, 'claude')).toBe(join(H, 'chats', 'claude'))
    expect(chatsDirOf(H, 'qwen')).toBe(join(H, 'chats', 'qwen'))
  })

  it('shares the folders each CLI keeps its chats in', () => {
    expect(SHARED_CHAT_DIRS).toEqual({ claude: ['projects', 'file-history'], codex: ['sessions'], qwen: ['projects'] })
  })
})

describe('the freshest credential', () => {
  it('the latest refresh wins, then the latest change, then the first path', () => {
    expect(freshestCredential([
      { folder: '/b', facts: { refreshedAt: 100, mtime: 900 } },
      { folder: '/a', facts: { refreshedAt: 200, mtime: 1 } },
    ])).toBe('/a')
    expect(freshestCredential([
      { folder: '/b', facts: { refreshedAt: null, mtime: 900 } },
      { folder: '/a', facts: { refreshedAt: null, mtime: 100 } },
    ])).toBe('/b')
    expect(freshestCredential([
      { folder: '/b', facts: { refreshedAt: 5, mtime: 5 } },
      { folder: '/a', facts: { refreshedAt: 5, mtime: 5 } },
    ])).toBe('/a')
    // A refresh beats a later change without one.
    expect(freshestCredential([
      { folder: '/a', facts: { refreshedAt: null, mtime: 999 } },
      { folder: '/b', facts: { refreshedAt: 1, mtime: 1 } },
    ])).toBe('/b')
  })

  it('none without a source', () => {
    expect(freshestCredential([])).toBeNull()
  })
})

describe('a chat met twice', () => {
  it('the same bytes are the same chat', () => {
    expect(chatCollision(bytes('{"a":1}\n'), bytes('{"a":1}\n'))).toBe('same')
  })

  it('a chat that went on in one folder: the longer one is taken, whichever side it is on', () => {
    expect(chatCollision(bytes('one\n'), bytes('one\ntwo\n'))).toBe('take-incoming')
    expect(chatCollision(bytes('one\ntwo\n'), bytes('one\n'))).toBe('keep')
  })

  it('two chats that went apart are a conflict', () => {
    expect(chatCollision(bytes('one\ntwo\n'), bytes('one\nthree\n'))).toBe('conflict')
    expect(chatCollision(bytes('abc'), bytes('xyz'))).toBe('conflict')
  })
})
