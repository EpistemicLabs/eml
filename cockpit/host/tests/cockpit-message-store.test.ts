import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import './setup-home.js'
import { CockpitMessageStore } from '../src/cockpit-message-store.js'

describe('which messages the cockpit wrote', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'cockpit-messages-'))

  it('outlives a restart, per session, owner-only and without any text', () => {
    const at = dir()
    new CockpitMessageStore(at).add('s1', 'm1', { kind: 'schedule', at: 5 })
    const fresh = new CockpitMessageStore(at)
    expect(fresh.get('s1', 'm1')).toEqual({ kind: 'schedule', at: 5 })
    expect(fresh.get('s2', 'm1')).toBeNull()
    if (process.platform !== 'win32') expect(statSync(join(at, 's1.jsonl')).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(join(at, 's1.jsonl'), 'utf8').trim())).toEqual({ id: 'm1', kind: 'schedule', at: 5 })
  })

  it('skips a line a crash cut off, keeps what follows, and a kind it does not know stays the cockpit\'s', () => {
    const at = dir()
    new CockpitMessageStore(at).add('s1', 'm1', { kind: 'slack', at: 1 })
    appendFileSync(join(at, 's1.jsonl'), '\n{"id":"u","kind":"later","at":1}\n{"id":"cut')
    new CockpitMessageStore(at).add('s1', 'm2', { kind: 'notice', at: 2 })
    const fresh = new CockpitMessageStore(at)
    expect(fresh.get('s1', 'm1')?.kind).toBe('slack')
    expect(fresh.get('s1', 'u')).toEqual({ kind: 'notice', at: 1 })
    expect(fresh.get('s1', 'm2')?.kind).toBe('notice')
  })

  it('keeps what was noted while the file could not be read, takes no id then, and reads the rest later', () => {
    const at = dir()
    mkdirSync(join(at, 's1.jsonl'))
    const store = new CockpitMessageStore(at)
    store.add('s1', 'new', { kind: 'slack', at: 2 })
    expect(store.taken('s1', 'any')).toBe(true)
    rmSync(join(at, 's1.jsonl'), { recursive: true })
    writeFileSync(join(at, 's1.jsonl'), '{"id":"old","kind":"schedule","at":1}')
    expect(store.get('s1', 'old')?.kind).toBe('schedule')
    expect(store.get('s1', 'new')?.kind).toBe('slack')
    expect(store.taken('s1', 'any')).toBe(false)
  })

  it('goes with the session, and no id leaves its folder', () => {
    const at = dir()
    const store = new CockpitMessageStore(at)
    store.add('../x:1', 'm1', { kind: 'slack', at: 1 })
    expect(readdirSync(at)).toEqual(['..%2Fx%3A1.jsonl'])
    store.remove('../x:1')
    expect(readdirSync(at)).toEqual([])
    expect(store.get('../x:1', 'm1')).toBeNull()
  })

  it('goes on in memory when it cannot write', () => {
    // A file stands where its folder would be.
    const file = join(dir(), 'taken')
    writeFileSync(file, '')
    const store = new CockpitMessageStore(join(file, 'sub'))
    store.add('s1', 'm1', { kind: 'slack', at: 1 })
    expect(store.get('s1', 'm1')?.kind).toBe('slack')
  })
})
