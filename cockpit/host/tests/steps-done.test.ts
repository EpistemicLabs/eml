import { describe, it, expect } from 'vitest'
import { APPROVED_CHECK_STAYS } from '../src/application/task-commands.js'
import { answeredSince, createStepsDone, stepsDoneWait } from '../src/application/steps-done.js'

const NOW = Date.parse('2026-11-28T10:00:00Z')
type T = { id: string; status: string; parent_id?: string | null; updated_at?: string; properties?: Record<string, unknown>; entries?: Array<{ kind: string; at: string; text: string; field?: string; to?: unknown; note_kind?: string; data?: Record<string, unknown> }> }

function world(tasks: T[], opts: { working?: string[]; me?: string; unreadable?: string[]; onWrite?: () => void } = {}) {
  const posts: Array<{ path: string; body: Record<string, unknown> }> = []
  const fetched: string[] = []
  const revs = new Map<string, number>()
  const brain = {
    async get(path: string, query?: Record<string, unknown>) {
      if (path === '/list') {
        const rows = tasks.filter((t) => t.status === query?.status).sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? '')).slice(Number(query?.offset ?? 0), Number(query?.offset ?? 0) + Number(query?.limit ?? 50))
        return { engrams: rows.map((t) => ({ id: t.id, status: t.status, parent_id: t.parent_id ?? null, updated_at: t.updated_at, properties: t.properties })) }
      }
      const id = decodeURIComponent(path.slice('/engram/'.length))
      fetched.push(id)
      if (opts.unreadable?.includes(id)) throw new Error('down')
      const t = tasks.find((x) => x.id === id)!
      return structuredClone({ ...t, rev: revs.get(id) ?? 0, relations: tasks.filter((x) => x.parent_id === id).map((x) => ({ relation: 'part_of', source_id: x.id, target_id: id })) })
    },
    async post(path: string, body: Record<string, unknown>) {
      const id = path.split('/')[2]
      if (opts.onWrite) { const once = opts.onWrite; opts.onWrite = undefined; once(); revs.set(id, (revs.get(id) ?? 0) + 1) }
      const { base_rev, ...rest } = body
      if (base_rev !== (revs.get(id) ?? 0)) throw Object.assign(new Error('moved'), { status: 409 })
      body = rest
      posts.push({ path, body })
      const t = tasks.find((x) => x.id === decodeURIComponent(/^\/task\/([^/]+)\/track$/.exec(path)![1]))!
      t.properties = { ...t.properties, waits: body.waits }
      t.entries = [...(t.entries ?? []), { kind: 'note', at: new Date(NOW).toISOString(), text: String(body.text), note_kind: body.kind as string | undefined, data: body.data as Record<string, unknown> | undefined }]
      return t
    },
  }
  const done = createStepsDone({ me: opts.me ?? 'lara', working: (id) => (opts.working ?? []).includes(id), scheduleFacts: () => ({}), now: () => NOW, log: () => {} })
  return { brain, posts, fetched, check: (shared = false) => done.check({ id: 'main', shared }, brain) }
}

const parent = (props: Record<string, unknown> = {}, entries: T['entries'] = []): T => ({ id: 'p', status: 'active', properties: { assignee_ids: ['lara'], ...props }, entries })
const step = (id: string, status: string, updated_at = '2026-11-28T09:00:00.000Z'): T => ({ id, status, parent_id: 'p', updated_at })

describe('all steps done', () => {
  it('brings the main task back once, as a review for its owner, when its last step closed', async () => {
    const w = world([parent(), step('a', 'resolved', '2026-11-27T09:00:00.000Z'), step('b', 'invalidated')])
    await w.check()
    expect(w.posts).toEqual([{ path: '/task/p/track', body: {
      waits: [{ id: 'steps-done', who: 'lara', kind: 'review', why: 'All sub-tasks done: review the result.', since: '2026-11-28T10:00:00.000Z' }],
      text: 'All sub-tasks done: its last sub-task closed, so the task comes back to lara for review.',
      kind: 'came_back',
      data: { owner: 'lara' },
    } }])
    await w.check()
    expect(w.posts).toHaveLength(1)
    // A restart forgets what it settled; the journal says it was done.
    const again = world([parent({}, [{ kind: 'note', at: '2026-11-28T09:30:00.000Z', text: 'All sub-tasks done: its last sub-task closed, so the task comes back to lara for review.', note_kind: 'came_back' }]), step('b', 'resolved')])
    await again.check()
    expect(again.posts).toEqual([])
  })

  it('folds a review held back during the steps into its one ask, and keeps the other waits', async () => {
    const held = { id: 's1', who: 'lara', kind: 'review', why: 'Review: the new service runs.', since: '2026-11-27T08:00:00.000Z', session_id: 's1' }
    const kim = { id: 'kim', who: 'outside:Kim', kind: 'outside', why: 'invoice', since: '2026-11-27T08:00:00.000Z' }
    const w = world([parent({ waits: [held, kim] }), step('a', 'resolved')])
    await w.check()
    expect(w.posts[0].body.waits).toEqual([kim, { id: 'steps-done', who: 'lara', kind: 'review', why: 'All sub-tasks done: the new service runs. Review the result.', since: '2026-11-28T10:00:00.000Z' }])
  })

  it('leaves a main task with an open step, a session working on it, a review asked since the close, another member\'s in a shared space, or an old close', async () => {
    const open = world([parent(), step('a', 'resolved'), step('b', 'active')])
    await open.check()
    const working = world([parent(), step('a', 'resolved')], { working: ['p'] })
    await working.check()
    const asked = world([parent({ waits: [{ id: 's1', who: 'lara', kind: 'review', why: 'Review: x', since: '2026-11-28T09:30:00.000Z' }] }, [{ kind: 'change', at: '2026-11-28T09:30:00.000Z', text: 'waits → lara · review', field: 'waits', to: [{ who: 'lara', kind: 'review' }] }]), step('a', 'resolved')])
    await asked.check()
    const theirs = world([parent({ assignee_ids: ['dominik'] }), step('a', 'resolved')])
    await theirs.check(true)
    const old = world([parent(), step('a', 'resolved', '2026-11-01T00:00:00.000Z')])
    await old.check()
    const closed = world([{ ...parent(), status: 'resolved' }, step('a', 'resolved')])
    await closed.check()
    for (const w of [open, working, asked, theirs, old, closed]) expect(w.posts).toEqual([])
  })

  it('writes nothing when a step cannot be read: it may be open; the next tick tries again', async () => {
    const opts = { unreadable: ['b'] }
    const w = world([parent(), step('a', 'resolved'), step('b', 'planned')], opts)
    await w.check()
    expect(w.posts).toEqual([])
    const back = { unreadable: ['b'] }
    const later = world([parent(), step('a', 'resolved'), step('b', 'resolved')], back)
    await later.check()
    back.unreadable = []
    await later.check()
    expect(later.posts).toHaveLength(1)
  })

  it('sees an open step that no list shows', async () => {
    const w = world([parent(), step('a', 'resolved'), step('b', 'planned')])
    const get = w.brain.get
    w.brain.get = async (path, query) => (path === '/list' && query?.status === 'planned' ? { engrams: [] } : get(path, query)) as never
    await w.check()
    expect(w.posts).toEqual([])
  })

  it('keeps a question asked between its read and its write', async () => {
    const p = parent()
    const question = { id: 's2', who: 'lara', kind: 'question', why: 'Which list?', since: '2026-11-28T09:59:00.000Z' }
    const w = world([p, step('a', 'resolved')], { onWrite: () => { p.properties = { ...p.properties, waits: [question] } } })
    await w.check()
    expect((w.posts[0].body.waits as Array<{ id: string }>).map((x) => x.id)).toEqual(['s2', 'steps-done'])
  })

  it('does not come back when a closed step is only edited later, also after a line in the words from before sub-tasks', async () => {
    // Written before sub-tasks were called that: journals still hold the old words.
    const edited: T = { ...step('a', 'resolved', '2026-11-28T09:45:00.000Z'), entries: [{ kind: 'change', at: '2026-11-28T09:00:00.000Z', text: 'resolved: done', field: 'closed', to: { status: 'resolved', outcome: 'done' } }] }
    const w = world([parent({}, [{ kind: 'note', at: '2026-11-28T09:30:00.000Z', text: 'All steps done: its last step closed, so the task comes back to lara for review.', note_kind: 'came_back' }]), edited])
    await w.check()
    expect(w.posts).toEqual([])
  })

  it('finds a close behind more than a page of newer closed tasks', async () => {
    const others = Array.from({ length: 450 }, (_, i): T => ({ id: `x${i}`, status: 'resolved', updated_at: '2026-11-28T09:30:00.000Z' }))
    const w = world([parent(), step('a', 'resolved'), ...others])
    await w.check()
    expect(w.posts).toHaveLength(1)
  })

  it('stops paging the closed tasks at the window, and leaves a task without an owner', async () => {
    const old = Array.from({ length: 600 }, (_, i): T => ({ id: `x${i}`, status: 'resolved', updated_at: '2026-10-01T00:00:00.000Z' }))
    const w = world([parent(), step('a', 'resolved'), ...old])
    const pages: unknown[] = []
    const get = w.brain.get
    w.brain.get = async (path, query) => { if (path === '/list' && query?.status === 'resolved') pages.push(query.offset); return get(path, query) }
    await w.check()
    expect(pages).toEqual(['0'])
    const nobody = world([parent({ assignee_ids: [] }), step('a', 'resolved')])
    await nobody.check()
    expect(nobody.posts).toEqual([])
  })

  it('folds what an earlier ask of its own carried, once, and keeps the earliest due date', () => {
    const review = (why: string, due?: string) => ({ id: 's1', who: 'lara', kind: 'review', why, ...(due ? { due } : {}) })
    const first = stepsDoneWait('lara', [review('Review: it runs.', '2026-12-05'), review('Second', '2026-12-01')], 'T1')
    expect(first).toEqual({ id: 'steps-done', who: 'lara', kind: 'review', why: 'All sub-tasks done: it runs. · Second. Review the result.', since: 'T1', due: '2026-12-01' })
    expect(stepsDoneWait('lara', [first], 'T2')).toEqual({ ...first, since: 'T2' })
    expect(stepsDoneWait('lara', [stepsDoneWait('lara', [], 'T1')], 'T2').why).toBe('All sub-tasks done: review the result.')
  })

  it('rebuilds from an earlier ask of its own in the old words or the new ones, without carrying their question', () => {
    const own = (why: string) => ({ id: 'steps-done', who: 'lara', kind: 'review', why })
    const again = (why: string) => stepsDoneWait('lara', [own(why)], 'T2').why
    // Written before the review's button was named by what it does.
    expect(again('All steps done: looks good?')).toBe('All sub-tasks done: review the result.')
    expect(again('All steps done: it runs. Looks good?')).toBe('All sub-tasks done: it runs. Review the result.')
    expect(again('All sub-tasks done: review the result.')).toBe('All sub-tasks done: review the result.')
    expect(again('All sub-tasks done: it runs. · Second. Review the result.')).toBe('All sub-tasks done: it runs. · Second. Review the result.')
  })

  it('leaves an agent\'s own words as they are', () => {
    const why = (w: string) => stepsDoneWait('lara', [{ id: 's1', who: 'lara', kind: 'review', why: w }], 'T').why
    expect(why('Review: Can you confirm the header looks good?')).toBe('All sub-tasks done: Can you confirm the header looks good? Review the result.')
    expect(why('Is the copy right?')).toBe('All sub-tasks done: Is the copy right? Review the result.')
  })
})

it('a result approved with its check kept answers the close, as an approved run does', () => {
  const entries = [{ kind: 'note', at: '2026-11-19T10:00:00Z', text: APPROVED_CHECK_STAYS, note_kind: 'reviewed' }]
  expect(answeredSince({ entries }, 'lara', '2026-11-19T09:00:00Z')).toBe(true)
  expect(answeredSince({ entries }, 'lara', '2026-11-19T11:00:00Z')).toBe(false)
})
