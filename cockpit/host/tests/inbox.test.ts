import { describe, it, expect } from 'vitest'
import { inboxItems, itemKey, stallText, type InboxTask, contactItems } from '../src/domain/inbox.js'

const NOW = Date.parse('2026-11-19T10:00:00Z')
type W = Omit<InboxTask['waits'][number], 'id'>
const t = (id: string, ...waits: W[]): InboxTask => ({ id, space: 'main', title: id, waits: waits.map((w, i) => ({ id: w.session_id ?? `w${i}`, ...w })) })

describe('the Inbox', () => {
  const tasks = [
    t('asked', { who: 'lara', kind: 'question', why: 'Which list?', since: '2026-11-19T09:00:00Z', session_id: 's1' }),
    t('finished', { who: 'lara', kind: 'review', why: 'result ready', since: '2026-11-19T08:00:00Z' }),
    t('go', { who: 'lara', kind: 'go', why: 'ready to send', since: '2026-11-19T07:00:00Z' }),
    t('customer', { who: 'kim', kind: 'outside', since: '2026-11-18T07:00:00Z' }),
    t('stopped', { who: 'lara', kind: 'stopped', why: 'No activity for 1 h', since: '2026-11-18T06:00:00Z', session_id: 's9' }),
    t('quiet'),
  ]
  it('holds questions, gos, results to review and stopped workers, newest first', () => {
    const { live } = inboxItems(tasks, 'lara', [], NOW)
    expect(live.map((i) => [i.kind, i.taskId])).toEqual([
      ['question', 'asked'],
      ['review', 'finished'],
      ['question', 'go'],
      ['stopped', 'stopped'],
    ])
    expect(live[3]).toMatchObject({ text: 'No activity for 1 h', sessionId: 's9', key: 'task:stopped@2026-11-18T06:00:00Z' })
    expect(live[0]).toMatchObject({ text: 'Which list?', sessionId: 's1', since: '2026-11-19T09:00:00Z' })
  })

  it('holds back a review on a task with open steps; its question stays', () => {
    const parent = { ...t('parent', { who: 'lara', kind: 'review', why: 'Review: done', since: '2026-11-19T09:00:00Z' }, { who: 'lara', kind: 'question', why: 'Which?', since: '2026-11-19T08:00:00Z', session_id: 's2' }), holdReviews: true }
    expect(inboxItems([parent], 'lara', [], NOW).live.map((i) => i.kind)).toEqual(['question'])
  })

  it('puts one row per stalled step on the owner of its main task, opening the step', () => {
    const stalls = [{ id: 'parent', space: 'main', owner: 'lara', stalls: [{ stepId: 'step', name: 'Delete the legacy service', since: '2026-11-18T08:00:00Z', why: 'idle' as const }] }]
    const { live } = inboxItems([], 'lara', [], NOW, stalls)
    expect(live).toEqual([{
      key: 'stall:step@2026-11-18T08:00:00Z', kind: 'stalled', space: 'main', title: 'Delete the legacy service', since: '2026-11-18T08:00:00Z', taskId: 'step', parentId: 'parent',
      text: 'Sub-task Delete the legacy service stalled: nothing happened on it for 26 h, and nothing will start it.',
    }])
    expect(inboxItems([], 'dominik', [], NOW, stalls).live).toEqual([])
    expect(stallText({ stepId: 's', name: 'X', since: '2026-11-01T00:00:00Z', why: 'due', due: '2026-11-18' }, NOW)).toBe('Sub-task X stalled: it was due 2026-11-18 and is still open.')
  })

  it('leaves out an outside wait that names the viewer: someone outside has the next move', () => {
    const kept = [t('blocker', { who: 'lara', kind: 'outside', why: 'Waiting for the supplier', since: '2026-11-19T09:00:00Z' })]
    expect(inboxItems(kept, 'lara', [], NOW)).toEqual({ live: [], snoozed: [] })
  })

  it('a snooze hides an item until its time; a newer question on the same task is a new item', () => {
    const snoozes = [{ key: itemKey({ taskId: 'asked', since: '2026-11-19T09:00:00Z' }), until: '2026-11-20T01:00:00Z' }]
    const hidden = inboxItems(tasks, 'lara', snoozes, NOW)
    expect(hidden.live.map((i) => i.taskId)).not.toContain('asked')
    expect(hidden.snoozed.map((i) => [i.taskId, i.until])).toEqual([['asked', '2026-11-20T01:00:00Z']])

    const later = inboxItems(tasks, 'lara', snoozes, Date.parse('2026-11-20T02:00:00Z'))
    expect(later.live.map((i) => i.taskId)).toContain('asked')

    const newer = [t('asked', { who: 'lara', kind: 'question', why: 'And the other list?', since: '2026-11-19T09:45:00Z' })]
    expect(inboxItems(newer, 'lara', snoozes, NOW).live.map((i) => i.text)).toEqual(['And the other list?'])
  })

  it('a parked wait is listed as snoozed until its date, on every device; past it, it is live again (v0.23)', () => {
    const parked = t('parked', { who: 'lara', kind: 'question', why: 'later', since: '2026-11-19T09:00:00Z', snoozed_until: '2026-11-20T00:00:00.000Z' })
    const back = t('back', { who: 'lara', kind: 'question', why: 'now', since: '2026-11-19T08:00:00Z', snoozed_until: '2026-11-19T00:00:00.000Z' })
    const r = inboxItems([parked, back], 'lara', [], Date.parse('2026-11-19T10:00:00Z'))
    expect(r.live.map((i) => i.taskId)).toEqual(['back'])
    expect(r.snoozed.map((i) => [i.taskId, i.until])).toEqual([['parked', '2026-11-20T00:00:00.000Z']])
  })

  it('a parked wait leaves the task\'s other wait in the list when neither has a since', () => {
    const r = inboxItems([t('both', { who: 'lara', kind: 'question', why: 'Parked?', session_id: 'a', snoozed_until: 'open' }, { who: 'lara', kind: 'question', why: 'Live?', session_id: 'b' })], 'lara', [], NOW)
    expect(r.live.map((i) => i.text)).toEqual(['Live?'])
    expect(r.snoozed.map((i) => [i.text, i.until])).toEqual([['Parked?', 'open']])
  })

  it('the wait\'s own date wins over a snooze of this cockpit', () => {
    const since = '2026-11-19T09:00:00Z'
    const r = inboxItems([t('x', { who: 'lara', kind: 'question', since, snoozed_until: 'open' })], 'lara', [{ key: itemKey({ taskId: 'x', since }), until: '2026-11-20T01:00:00Z' }], NOW)
    expect(r.snoozed.map((i) => i.until)).toEqual(['open'])
  })

  it('a stopped worker is an item only for the person it waits on, and can be parked like a question', () => {
    const stopped = (patch: Partial<W> = {}) => [t('hung', { who: 'lara', kind: 'stopped', why: 'No activity for 1 h', since: '2026-11-19T09:00:00Z', session_id: 's1', ...patch })]
    expect(inboxItems(stopped(), 'kim', [], NOW)).toEqual({ live: [], snoozed: [] })
    const parked = inboxItems(stopped({ snoozed_until: '2026-11-20T00:00:00.000Z' }), 'lara', [], NOW)
    expect(parked.live).toEqual([])
    expect(parked.snoozed.map((i) => [i.kind, i.until])).toEqual([['stopped', '2026-11-20T00:00:00.000Z']])
  })

  it('lists every wait of a task on the viewer as an item of its own, each opening its session', () => {
    const two = [t('both', { who: 'lara', kind: 'question', why: 'First?', since: '2026-11-19T08:00:00Z', session_id: 'a' }, { who: 'lara', kind: 'review', why: 'Review: done', since: '2026-11-19T09:00:00Z', session_id: 'b' }, { who: 'kim', kind: 'outside', since: '2026-11-19T09:30:00Z' })]
    expect(inboxItems(two, 'lara', [], NOW).live.map((i) => [i.kind, i.sessionId])).toEqual([['review', 'b'], ['question', 'a']])
  })

  it('keys an item by its task and the moment its wait began', () => {
    expect(itemKey({ taskId: 'a', since: 's' })).toBe('task:a@s')
  })
})

describe('a step that is the viewer\'s to take (do, "Your move")', () => {
  const withWake = (task: InboxTask, extra: Partial<InboxTask>): InboxTask => ({ ...task, ...extra })
  it('is an item of kind do with the wait\'s id for Done, its due date, the task\'s check-back and whether it repeats', () => {
    const asked = withWake(t('contract', { who: 'dev-user', kind: 'do', why: 'Sign the contract', since: '2026-11-19T09:00:00Z', session_id: 's1', due: '2026-11-20' }),
      { wake: { at: '2026-11-21T09:00:00.000Z', by: 'atlas' } })
    const reminder = withWake(t('bank', { who: 'dev-user', kind: 'do', why: 'Call the bank', since: '2026-11-19T08:00:00Z' }), { repeating: true })
    const { live } = inboxItems([asked, reminder], 'dev-user', [], NOW)
    expect(live).toEqual([
      { key: 'task:contract@2026-11-19T09:00:00Z', kind: 'do', space: 'main', title: 'contract', text: 'Sign the contract', since: '2026-11-19T09:00:00Z', taskId: 'contract', sessionId: 's1', waitId: 's1', due: '2026-11-20', checkBack: { at: '2026-11-21T09:00:00.000Z', by: 'atlas' } },
      { key: 'task:bank@2026-11-19T08:00:00Z', kind: 'do', space: 'main', title: 'bank', text: 'Call the bank', since: '2026-11-19T08:00:00Z', taskId: 'bank', waitId: 'w0', repeating: true },
    ])
  })

  it('a do wait for someone else is not the viewer\'s item; every item names its wait', () => {
    const theirs = t('theirs', { who: 'kim', kind: 'do', why: 'Send the invoice', since: '2026-11-19T09:00:00Z' })
    expect(inboxItems([theirs], 'dev-user', [], NOW).live).toEqual([])
    const review = t('rev', { who: 'dev-user', kind: 'review', why: 'Review: done', since: '2026-11-19T09:00:00Z', session_id: 'b' })
    expect(inboxItems([review], 'dev-user', [], NOW).live[0]).toMatchObject({ kind: 'review', waitId: 'b' })
    expect(inboxItems([review], 'dev-user', [], NOW).live[0]).not.toHaveProperty('checkBack')
  })
})

describe('a stalled step put off', () => {
  const stalls = [{ id: 'main', space: 'main', owner: 'lara', stalls: [{ stepId: 's', name: 'List', since: '2026-11-17T08:00:00Z', why: 'idle' as const }] }]
  const at = (key: string, until: string) => inboxItems([], 'lara', [{ key, until }], NOW, stalls)
  it('is snoozed until its date; once the step moved, or the date passed, it is a row again', () => {
    const key = 'stall:s@2026-11-17T08:00:00Z'
    expect(at(key, '2026-11-20T01:00:00Z')).toMatchObject({ live: [], snoozed: [{ kind: 'stalled', taskId: 's', until: '2026-11-20T01:00:00Z' }] })
    expect(at(key, '2026-11-18T01:00:00Z').live).toHaveLength(1)
    expect(at('stall:s@2026-11-16T08:00:00Z', '2026-11-20T01:00:00Z').live).toHaveLength(1)
  })
})

describe('contactItems', () => {
  const entry = { accountId: 'whatsapp-1', chatId: '491701234567@s.whatsapp.net', address: '+491701234567', name: 'Kim', count: 3, lastAt: '2026-12-06T10:00:00.000Z', spaces: ['atlas', 'borealis', 'gone'], earlierTaskId: null }

  it('makes one item per entry and space the board has, keyed by the chat and its last message', () => {
    const items = contactItems([entry], ['atlas', 'borealis'])
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({
      key: 'contact:whatsapp-1:491701234567@s.whatsapp.net@2026-12-06T10:00:00.000Z', kind: 'contact', space: 'atlas', title: '+491701234567',
      text: '3 new messages on WhatsApp', since: '2026-12-06T10:00:00.000Z', contact: { ref: 'whatsapp-1:491701234567@s.whatsapp.net', count: 3 },
    })
    expect(items[1]?.space).toBe('borealis')
  })

  it('gets a new key with a new message, and names the earlier task', () => {
    const [later] = contactItems([{ ...entry, count: 1, lastAt: '2026-12-06T11:00:00.000Z', earlierTaskId: 'task-1' }], ['atlas'])
    expect(later?.key).toBe('contact:whatsapp-1:491701234567@s.whatsapp.net@2026-12-06T11:00:00.000Z')
    expect(later?.text).toBe('1 new message on WhatsApp')
    expect(later?.contact).toEqual({ ref: 'whatsapp-1:491701234567@s.whatsapp.net', count: 1, earlierTaskId: 'task-1' })
  })

  it('carries neither the name the sender gave nor any text of theirs, and no task', () => {
    const [item] = contactItems([entry], ['atlas'])
    expect(JSON.stringify(item)).not.toContain('Kim')
    expect(item?.taskId).toBeUndefined()
    expect(contactItems([{ ...entry, address: null }], ['atlas'])[0]?.title).toBe('A number WhatsApp does not show')
  })
})

describe('a run that went silent', () => {
  const task = (owner: string, since: string): InboxTask => ({ id: 't9', space: 'main', title: 'Sync Acme', waits: [], silent: { since, owner } })

  it('is an item of kind stopped for the task\'s owner: no sign of life for so long', () => {
    const { live } = inboxItems([task('kim', '2026-11-19T07:00:00.000Z')], 'kim', [], NOW)
    expect(live).toEqual([{ key: 'silent:t9@2026-11-19T07:00:00.000Z', kind: 'stopped', space: 'main', title: 'Sync Acme', text: 'No sign of life for 3 h', since: '2026-11-19T07:00:00.000Z', taskId: 't9' }])
    expect(inboxItems([task('sam', '2026-11-19T07:00:00.000Z')], 'kim', [], NOW).live).toEqual([])
  })

  it('is put off in this cockpit, as a stalled step is', () => {
    const { live, snoozed } = inboxItems([task('kim', '2026-11-19T08:00:00.000Z')], 'kim', [{ key: 'silent:t9@2026-11-19T08:00:00.000Z', until: '2026-11-20T08:00:00.000Z' }], NOW)
    expect(live).toEqual([])
    expect(snoozed[0]).toMatchObject({ kind: 'stopped', until: '2026-11-20T08:00:00.000Z' })
  })
})
