import { describe, expect, it } from 'vitest'
import { createJournalNews } from '../src/application/journal-news.js'
import { NEWS_HEADER, type JournalEntry } from '../src/domain/journal-news.js'
import type { JournalSeen } from '../src/session-ledger.js'

const at = (minute: number) => new Date(Date.UTC(2026, 11, 10, 10, 0) + minute * 60_000).toISOString()
const note = (id: string, minute: number, session: string | null = 'other'): JournalEntry => ({ id, kind: 'note', at: at(minute), author: 'lara', agent: 'atlas', session_id: session, text: `note ${id}` })

function world() {
  const stored = new Map<string, JournalSeen>()
  const make = () => createJournalNews({ seenOf: (id) => stored.get(id), setSeen: (id, seen) => { stored.set(id, seen) }, zoned: (a) => a })
  return { stored, news: make(), make }
}

describe('what a session has seen of its task\'s journal', () => {
  it('the first sight of a task counts all of it as seen and shows nothing', () => {
    const { news, stored } = world()
    expect(news.unseen('s', 't', [note('e1', 1), note('e2', 2)])).toBeNull()
    expect(stored.get('s')).toEqual({ taskId: 't', ids: ['e1', 'e2'] })
  })

  it('a new entry is unseen until it is seen', () => {
    const { news } = world()
    news.unseen('s', 't', [note('e1', 1)])
    const journal = [note('e1', 1), note('e2', 2)]
    const found = news.unseen('s', 't', journal)
    expect(found?.ids).toEqual(['e2'])
    expect(found?.text.startsWith(`${NEWS_HEADER}\n- lara via atlas`)).toBe(true)
    expect(found?.lines).toHaveLength(1)
    expect(news.unseen('s', 't', journal)?.ids).toEqual(['e2'])
    news.seen('s', 't', ['e2'])
    expect(news.unseen('s', 't', journal)).toBeNull()
  })

  it('what is taken back is unseen again', () => {
    const { news } = world()
    news.unseen('s', 't', [note('e1', 1)])
    const journal = [note('e1', 1), note('e2', 2)]
    news.unseen('s', 't', journal)
    news.seen('s', 't', ['e2'])
    news.takeBack('s', 't', ['e2'])
    expect(news.unseen('s', 't', journal)?.ids).toEqual(['e2'])
  })

  it('an entry synced late, older than the newest seen, is shown', () => {
    const { news } = world()
    news.unseen('s', 't', [note('e1', 1), note('e3', 3)])
    expect(news.unseen('s', 't', [note('e1', 1), note('late', 2), note('e3', 3)])?.ids).toEqual(['late'])
  })

  it('its own entries and what is no news are not shown', () => {
    const { news } = world()
    news.unseen('s', 't', [])
    expect(news.unseen('s', 't', [note('mine', 1, 's'), { id: 'c', kind: 'change', at: at(2), text: 'stage a → b' }])).toBeNull()
  })

  it('another task is a first sight again', () => {
    const { news, stored } = world()
    news.unseen('s', 't', [note('e1', 1)])
    expect(news.unseen('s', 'u', [note('u1', 1), note('u2', 2)])).toBeNull()
    expect(stored.get('s')).toEqual({ taskId: 'u', ids: ['u1', 'u2'] })
    // What is marked for the task it left changes nothing.
    news.seen('s', 't', ['e9'])
    expect(stored.get('s')).toEqual({ taskId: 'u', ids: ['u1', 'u2'] })
  })

  it('at 200 ids the oldest make way at the next read, the floor moves, and they stay seen', () => {
    const { news, stored } = world()
    const journal = Array.from({ length: 205 }, (_, i) => note(`e${i}`, i))
    expect(news.unseen('s', 't', journal)).toBeNull()
    expect(stored.get('s')?.ids).toHaveLength(200)
    expect(stored.get('s')?.floor).toBe(at(4))
    const more = [...journal, note('new', 300)]
    expect(news.unseen('s', 't', more)?.ids).toEqual(['new'])
    news.seen('s', 't', ['new'])
    expect(news.unseen('s', 't', more)).toBeNull()
    expect(stored.get('s')?.ids).toHaveLength(200)
    expect(stored.get('s')?.floor).toBe(at(5))
  })

  it('holds nothing beyond the ledger\'s data: each call of a fresh instance does what the same one would', () => {
    const one = world()
    const fresh = world()
    const journal = Array.from({ length: 205 }, (_, i) => note(`e${i}`, i))
    const more = [...journal, note('new', 300)]
    one.news.unseen('s', 't', journal)
    one.news.unseen('s', 't', more)
    one.news.seen('s', 't', ['new'])
    one.news.unseen('s', 't', more)
    fresh.make().unseen('s', 't', journal)
    fresh.make().unseen('s', 't', more)
    fresh.make().seen('s', 't', ['new'])
    fresh.make().unseen('s', 't', more)
    expect(fresh.stored.get('s')).toEqual(one.stored.get('s'))
  })

  it('after a restart, what was seen is neither sent again nor lost', () => {
    const { news, make } = world()
    news.unseen('s', 't', [note('e1', 1)])
    const journal = [note('e1', 1), note('e2', 2), note('e3', 3)]
    news.unseen('s', 't', journal)
    news.seen('s', 't', ['e2'])
    expect(make().unseen('s', 't', journal)?.ids).toEqual(['e3'])
  })
})
