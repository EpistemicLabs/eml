import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the host modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-task-router-'))
process.env.EML_COCKPIT_HOME = home

type Router = typeof import('../src/application/task-router.js')
type HandoffMod = typeof import('../src/domain/handoff.js')
type Ledger = typeof import('../src/session-ledger.js')['SessionLedger']
type JournalSeen = import('../src/session-ledger.js').JournalSeen
type JournalEntry = import('../src/domain/journal-news.js').JournalEntry

const HANDOFF = `Done, the page is built.

### Handoff
Result: Homepage v4b hero built on the canvas.
Checked: copy rules R1–R10 · Claimed: the prices from the brief
Decided: kept the old CTA
Next: review by Lara
Questions:
- [lara] Ship the shorter headline?
- [task] Do we need a German variant?`

const require = createRequire(import.meta.url)
const { mostUrgentWait } = require('@engramprotocol/core') as { mostUrgentWait: (w: Array<Record<string, string>>) => Record<string, string> | undefined }

type Props = Record<string, unknown>

/**
 * A brain with one task that mirrors waits like core (task-state.ts): a waits
 * write sets waiting_on to the most urgent entry, a waiting_on write replaces
 * waits with that one wait. Every write moves rev; a stale base_rev is a 409.
 */
function fakeBrain(task: Record<string, unknown>) {
  const posts: Array<{ path: string; body: Record<string, unknown> }> = []
  task.rev = 1
  const brain = {
    posts, task,
    /** The session a write is stamped with, as the server stamps its entries; null: none. */
    session: null as string | null,
    /** Runs once before the next write lands, as another writer would. */
    before: null as null | (() => void),
    async get() { return structuredClone(task) },
    async post(path: string, body: Record<string, unknown>) {
      brain.before?.(); brain.before = null
      if (typeof body.base_rev === 'number' && body.base_rev !== task.rev) {
        throw Object.assign(new Error(`engram changed since rev ${body.base_rev as number}`), { status: 409 })
      }
      const { base_rev: _rev, ...rest } = body
      posts.push({ path, body: rest })
      write(rest)
      return task
    },
  }
  const write = (body: Props) => {
    const props = { ...(task.properties as Props) }
    if ('waits' in body) {
      const waits = (body.waits ?? []) as Array<Record<string, string>>
      if (waits.length) props.waits = waits; else delete props.waits
      const top = mostUrgentWait(waits)
      if (top) { const { id: _id, ...flat } = top; props.waiting_on = flat } else delete props.waiting_on
    } else if ('waiting_on' in body) {
      const w = body.waiting_on as Record<string, string> | null
      if (w) { props.waiting_on = w; props.waits = [{ id: w.session_id ?? 'waiting_on', ...w }] } else { delete props.waiting_on; delete props.waits }
    }
    task.properties = props
    // Its journal, as the brain returns it with the task: a text is a note, and a waits write a change after it (core task-track).
    const at = '2026-11-17T09:00:00.000Z'
    const stamp = brain.session ? { session_id: brain.session } : {}
    if (typeof body.text === 'string') task.entries = [...((task.entries ?? []) as unknown[]), { id: `n${task.rev as number}`, kind: 'note', at, text: body.text, ...stamp }]
    if ('waits' in body) task.entries = [...((task.entries ?? []) as unknown[]), { kind: 'change', at, field: 'waits', to: ((body.waits ?? []) as Array<Record<string, string>>).map((w) => ({ who: w.who, kind: w.kind ?? null })), text: `waits → ${((body.waits ?? []) as Array<Record<string, string>>).map((w) => `${w.who} · ${w.kind}`).join(', ') || 'none'}` }]
    task.rev = (task.rev as number) + 1
  }
  return Object.assign(brain, { write })
}

const waitsOfTask = (brain: ReturnType<typeof fakeBrain>) => ((brain.task.properties as Props).waits ?? []) as Array<Record<string, string>>

describe('handoff', () => {
  let mod: HandoffMod
  beforeAll(async () => { mod = await import('../src/domain/handoff.js') })

  it('reads the last handoff block of a message', () => {
    const h = mod.parseHandoff(`### Handoff\nResult: old\n\n${HANDOFF}`)!
    expect(h.result).toBe('Homepage v4b hero built on the canvas.')
    expect(h.next).toBe('review by Lara')
    expect(h.forUser).toEqual(['Ship the shorter headline?'])
    expect(h.forTask).toEqual(['Do we need a German variant?'])
    expect(h.text.startsWith('### Handoff\nResult: Homepage')).toBe(true)
  })

  it('reads a block in a code fence, with bold labels, untagged and empty questions', () => {
    const h = mod.parseHandoff('Text\n```\n## Handoff\n**Result:** ok\nQuestions:\n1. Which colour?\n- none\n```\nAfter the fence')!
    expect(h.result).toBe('ok')
    expect(h.forUser).toEqual(['Which colour?'])
    expect(h.text).not.toContain('After the fence')
    expect(mod.parseHandoff('### Handoff\nResult: done\nQuestions: none')!.forUser).toEqual([])
  })

  it('finds none in a message without the heading', () => {
    expect(mod.parseHandoff('Result: done, no block here')).toBeNull()
  })
})

describe('task router', () => {
  let router: Router
  let parseHandoff: HandoffMod['parseHandoff']
  let SessionLedger: Ledger
  let createJournalNews: typeof import('../src/application/journal-news.js')['createJournalNews']
  beforeAll(async () => {
    router = await import('../src/application/task-router.js')
    ;({ createJournalNews } = await import('../src/application/journal-news.js'))
    ;({ parseHandoff } = await import('../src/domain/handoff.js'))
    SessionLedger = (await import('../src/session-ledger.js')).SessionLedger
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  /** The task's owner in these tests: the one an ask for the user names. */
  const OWNER = 'lara'
  const setup = (task: Record<string, unknown>, space: { shared: boolean; agent?: string } = { shared: false }, handles: string[] = []) => {
    const ledger = new SessionLedger()
    const brain = fakeBrain(task)
    const logs: string[] = []
    const r = router.createTaskRouter({
      ledger, spaces: { resolve: () => space as never }, brain: () => brain, owner: OWNER, handles: async () => handles,
      log: (l) => logs.push(l), now: () => new Date('2026-11-17T09:00:00Z'),
    })
    return { ledger, brain, r, logs }
  }

  it('writes for a session as that session: its own handoff is no news to it on its next prompt', async () => {
    const { ledger, brain } = setup({ id: 't1', status: 'active', properties: {} })
    ledger.recordSpawn('s1', null, 'bp-eml', 'claude', false, 't1')
    const asked: Array<string | undefined> = []
    const r = router.createTaskRouter({
      ledger, spaces: { resolve: () => ({ shared: false }) as never }, owner: OWNER, log: () => {},
      brain: (_space, sessionId) => {
        asked.push(sessionId)
        return { get: brain.get, post: async (path: string, body: Record<string, unknown>) => { brain.session = sessionId ?? null; try { return await brain.post(path, body) } finally { brain.session = null } } } as never
      },
    })
    const stored = new Map<string, JournalSeen>()
    const news = createJournalNews({ seenOf: (id) => stored.get(id), setSeen: (id, seen) => { stored.set(id, seen) }, zoned: (at) => at })
    news.unseen('s1', 't1', [])
    await r.turnEnded('s1', '', { result: 'Draft ready', ask: { who: 'user', what: 'read the draft' } }, { ctx: { owner: OWNER, agent: 'atlas', members: [] } })
    await r.answered('s1', 'Looks good.')
    expect(asked).toEqual(['s1', 's1'])
    const entries = brain.task.entries as JournalEntry[]
    expect(entries.filter((e) => e.kind === 'note').map((e) => e.session_id)).toEqual(['s1'])
    expect(news.unseen('s1', 't1', entries)).toBeNull()
  })

  it('a session that was cut off and does not go on puts its task on the owner, also when the brain was down at first', async () => {
    const { ledger, brain, r } = setup({ id: 't1', status: 'active', properties: {} })
    ledger.recordSpawn('s1', null, 'bp-eml', 'claude', false, 't1')
    const why = 'Cut off by host restarts twice in one turn.'
    ledger.setUnrouted('s1', { call: { result: why, failed: why }, ctx: null })
    const { routeUnrouted } = await import('../src/application/unrouted-turns.js')
    const left = () => routeUnrouted({ ledger, router: r, working: () => false, log: () => {} })
    const { post } = brain
    brain.post = async () => { throw new Error('down') }
    await left()
    expect(ledger.get('s1')!.unrouted).toBeDefined()
    brain.post = post
    await left()
    await left()
    expect(waitsOfTask(brain)).toMatchObject([{ id: 's1', who: 'lara', kind: 'stopped', why }])
    expect(brain.posts).toHaveLength(1)
  })

  it('a cut that came after the step closed itself writes nothing over its result', async () => {
    const { ledger, brain, r } = setup({ id: 't1', status: 'resolved', properties: {} })
    ledger.recordSpawn('s1', null, 'bp-eml', 'claude', false, 't1')
    await r.turnEnded('s1', '', { result: 'Cut off.', failed: 'Cut off.' }, { ctx: null })
    expect(brain.posts).toEqual([])
  })

  it.each([
    ['a step that failed as it closed', { result: 'Tried.', failed: 'No access.' }, null],
    ['one that says both with the same words', { result: 'No access.', failed: 'No access.' }, { owner: 'lara', agent: 'atlas', members: [] }],
  ])('%s is no cut: it is written', async (_what, call, ctx) => {
    const { ledger, brain, r } = setup({ id: 't1', status: 'resolved', properties: {} })
    ledger.recordSpawn('s1', null, 'bp-eml', 'claude', false, 't1')
    await r.turnEnded('s1', '', call, { ctx })
    expect(brain.posts.map((p) => p.body.text)).toEqual([expect.stringContaining('Failed: No access.')])
  })

  it('a step that closed itself in its turn keeps its result and points in its journal, once', async () => {
    const finished: string[] = []
    const { ledger, brain } = setup({ id: 't1', status: 'resolved', properties: {} })
    ledger.recordSpawn('s1', null, 'bp-eml', 'claude', false, 't1')
    const r = router.createTaskRouter({ ledger, spaces: { resolve: () => ({ shared: false }) as never }, brain: () => brain, owner: OWNER, finished: (id) => finished.push(id), log: () => {} })
    const call = { result: 'Checked.', for_parent: [{ kind: 'open_point' as const, text: 'Two links are left.' }] }
    for (let i = 0; i < 2; i++) await r.turnEnded('s1', '', call)
    expect(brain.posts.map((p) => p.body.text)).toEqual([expect.stringContaining('open_point: Two links are left.')])
    expect(finished).toEqual(['s1'])
    // What it asks there is still open.
    await r.turnEnded('s1', '', { result: 'x', questions: ['Which one?'] })
    expect(finished).toEqual(['s1'])
  })

  it('puts the task on the user for a [lara] question and writes the handoff once; the session itself is not marked as waiting', async () => {
    const { ledger, brain, r } = setup({ id: 't1', status: 'active', properties: {} })
    ledger.recordSpawn('s1', null, 'bp-eml', 'claude', false, 't1')
    await r.turnEnded('s1', HANDOFF)
    await r.turnEnded('s1', HANDOFF)
    expect(brain.posts).toHaveLength(1)
    expect(brain.posts[0].path).toBe('/task/t1/track')
    expect(brain.posts[0].body.text).toContain('Result: Homepage v4b hero')
    expect(brain.posts[0].body.waits).toEqual([{ id: 's1', who: 'lara', kind: 'question', why: 'Ship the shorter headline?', since: '2026-11-17T09:00:00.000Z', session_id: 's1' }])
    expect(brain.task.properties).toMatchObject({ waiting_on: { who: 'lara', kind: 'question', session_id: 's1' } })
    expect(ledger.get('s1')!.attention).toBeFalsy()
  })

  it('does not read the chat\'s flag on a worker that said nothing as a review hand-over, but a status it gave still is one', async () => {
    const silent = setup({ id: 't1', status: 'active', properties: { checkpoint: 'after', delegate: 'atlas' } })
    silent.ledger.recordSpawn('s1', null, 'bp-eml', 'claude', true, 't1')
    // attentionAfterTurn: the worker stopped without a call, a handoff or a status.
    silent.ledger.setAttention('s1', { kind: 'review', reason: null })
    await silent.r.turnEnded('s1', 'OK', null, { unsaid: true })
    expect(silent.brain.posts).toHaveLength(0)

    const failed = setup({ id: 't1', status: 'active', properties: {} })
    failed.ledger.recordSpawn('s1', null, 'bp-eml', 'claude', true, 't1')
    failed.ledger.setAttention('s1', { kind: 'failed', reason: null })
    await failed.r.turnEnded('s1', '', null, { unsaid: true })
    expect(waitsOfTask(failed.brain)).toMatchObject([{ who: 'lara', kind: 'stopped' }])

    const told = setup({ id: 't1', status: 'active', properties: {} })
    told.ledger.recordSpawn('s1', null, 'bp-eml', 'claude', true, 't1')
    told.ledger.setAttention('s1', { kind: 'review', reason: 'Report' })
    await told.r.turnEnded('s1', 'Done.', null, { unsaid: false })
    expect(waitsOfTask(told.brain)).toMatchObject([{ who: 'lara', kind: 'review', why: 'Review: Report' }])
  })

  describe('from an end_turn call', () => {
    const SPACE = { shared: true, agent: 'atlas' }
    const HANDLES = ['lara', 'dominik', 'atlas', 'motti']
    const called = (properties: Props = {}) => {
      const made = setup({ id: 't-c', status: 'active', properties }, SPACE, HANDLES)
      made.ledger.recordSpawn('s-c', null, 'bp-eml', 'claude', true, 't-c')
      return made
    }
    const wait = (w: Props) => ({ id: 's-c', since: '2026-11-17T09:00:00.000Z', session_id: 's-c', ...w })

    it.each<[string, Record<string, unknown>, Props, Props | null]>([
      ['a question waits on the owner', { result: 'Draft ready', questions: ['Send it today? It is long.', 'To whom?'] }, {}, { who: 'lara', kind: 'question', why: 'Send it today? · To whom?' }],
      ['a question of a step with checkpoint before is a go', { result: 'Plan ready', questions: ['Start?'] }, { checkpoint: 'before' }, { who: 'lara', kind: 'go', why: 'Start?' }],
      ['the owner asked is a review', { result: 'Draft ready', ask: { who: 'lara', what: 'read the draft' } }, {}, { who: 'lara', kind: 'review', why: 'read the draft' }],
      ['another member asked is waited on like someone outside: no review of theirs', { result: 'Draft ready', ask: { who: '@Dominik', what: 'sign it' }, check: { when: '2026-11-27T10:00', why: '' } }, {}, { who: 'dominik', kind: 'outside', why: 'sign it' }],
      ['another agent asked is waited on like someone outside', { result: 'Draft ready', ask: { who: 'motti', what: 'translate it' }, check: { when: '2026-11-27T10:00', why: '' } }, {}, { who: 'motti', kind: 'outside', why: 'translate it' }],
      ['someone outside asked is an outside wait', { result: 'Mail sent', ask: { who: 'outside:Acme support', what: 'answer the mail' }, check: { when: '2026-11-27T10:00', why: '' } }, {}, { who: 'Acme support', kind: 'outside', why: 'answer the mail' }],
      ['an unknown handle is someone outside', { result: 'Mail sent', ask: { who: 'kim', what: 'answer' }, check: { when: '2026-11-27T10:00', why: '' } }, {}, { who: 'kim', kind: 'outside', why: 'answer' }],
      ['a step for someone else without a time is no next step: nobody waits', { result: 'Draft ready', ask: { who: 'dominik', what: 'sign it' } }, {}, null],
      ['a step for someone outside without a time is none either', { result: 'Mail sent', ask: { who: 'outside:Acme', what: 'answer' } }, {}, null],
      ['a failure stops on the owner', { result: 'Stuck', failed: 'No access to the shop', ask: { who: 'dominik', what: 'x' } }, {}, { who: 'lara', kind: 'stopped', why: 'No access to the shop' }],
      ['its own check at a time waits on nobody', { result: 'Mail sent', check: { when: '2026-11-27T10:00', why: '' } }, {}, null],
      ['nothing next waits on nobody', { result: 'All done' }, { checkpoint: 'after' }, null],
      ['an ask for the owner is a review', { result: 'Draft ready', ask: { who: 'user', what: 'read the draft' } }, {}, { who: OWNER, kind: 'review', why: 'read the draft' }],
      ['a do ask for the owner is their move, with its due', { result: 'Form ready', ask: { who: 'user', what: 'sign the form', kind: 'do', due: '2026-11-28' } }, {}, { who: OWNER, kind: 'do', why: 'sign the form', due: '2026-11-28' }],
      ['an ask for someone outside with a check is an outside wait', { result: 'Mail sent', ask: { who: 'outside:Acme', what: 'answer' }, check: { when: '2026-11-27T10:00', why: 'answered?' } }, {}, { who: 'Acme', kind: 'outside', why: 'answer' }],
      ['an ask for someone outside without a check is no wait', { result: 'Mail sent', ask: { who: 'outside:Acme', what: 'answer' } }, {}, null],
      ['a check alone waits on nobody', { result: 'Mail sent', check: { when: '2026-11-27T10:00', why: 'look again' } }, {}, null],
    ])('%s', async (_row, call, properties, expected) => {
      const { brain, r } = called(properties)
      await r.turnEnded('s-c', 'The reply, without a block.', call as never)
      expect(waitsOfTask(brain)).toEqual(expected ? [wait(expected)] : [])
    })

    it('writes the call into the journal as its block, once, and takes the call over a block in the reply', async () => {
      const { brain, r } = called()
      const call = { result: 'Mail sent to Acme', checked: 'the address', decided: 'no reminder', ask: { who: 'outside:Acme', what: 'answer the mail' }, check: { when: '2026-11-27T10:00', why: 'look for the answer' } }
      await r.turnEnded('s-c', HANDOFF, call)
      await r.turnEnded('s-c', HANDOFF, call)
      expect(brain.posts).toEqual([{ path: '/task/t-c/track', body: {
        text: 'Result: Mail sent to Acme\nChecked: the address\nDecided: no reminder\nAsk: [outside:Acme] answer the mail\nCheck: 2026-11-27T10:00 · look for the answer',
        kind: 'handoff',
        data: { result: 'Mail sent to Acme', checked: 'the address', decided: 'no reminder', ask: '[outside:Acme] answer the mail', check: '2026-11-27T10:00 · look for the answer' },
        waits: [wait({ who: 'Acme', kind: 'outside', why: 'answer the mail' })],
      } }])
    })

    it('writes an older call\'s next into the journal as the check it stands for', async () => {
      const { brain, r } = called()
      await r.turnEnded('s-c', '', { result: 'Mail sent to Acme', check: { when: '2026-11-27T10:00', why: '' } })
      expect(brain.posts).toEqual([{ path: '/task/t-c/track', body: { text: 'Result: Mail sent to Acme\nCheck: 2026-11-27T10:00', kind: 'handoff', data: { result: 'Mail sent to Acme', check: '2026-11-27T10:00' } } }])
    })

    it('a call replaces the wait of the session\'s last call and keeps another session\'s', async () => {
      const { ledger, brain, r } = called({ waits: [{ id: 's-o', who: 'lara', kind: 'review', why: 'Review: x', since: '2026-11-17T08:00:00.000Z', session_id: 's-o' }] })
      ledger.recordSpawn('s-o', null, 'bp-eml', 'claude', false, 't-c')
      await r.turnEnded('s-c', '', { result: 'Draft ready', ask: { who: 'dominik', what: 'sign it' }, check: { when: '2026-11-27T10:00', why: '' } })
      await r.turnEnded('s-c', '', { result: 'Signed', ask: { who: 'outside:Acme', what: 'countersign' }, check: { when: '2026-11-27T10:00', why: '' } })
      expect(waitsOfTask(brain).map((w) => [w.id, w.who, w.kind])).toEqual([['s-o', 'lara', 'review'], ['s-c', 'Acme', 'outside']])
      // A wait on another member is nothing the Inbox of anyone lists (domain/inbox.ts skips outside waits).
      await r.turnEnded('s-c', '', { result: 'Countersigned, nothing left' })
      expect(waitsOfTask(brain).map((w) => w.id)).toEqual(['s-o'])
    })

    it('a later turn without a call leaves the call\'s wait: the status the call left is not routed on its own', async () => {
      const { ledger, brain, r } = called()
      // What the chat does with a call: the session's attention is the call's status.
      ledger.setAttention('s-c', { kind: 'done', reason: 'Draft ready' })
      await r.turnEnded('s-c', '', { result: 'Draft ready', ask: { who: 'dominik', what: 'sign it' }, check: { when: '2026-11-27T10:00', why: '' } })
      await r.turnEnded('s-c', 'Still waiting.')
      expect(brain.posts).toHaveLength(1)
      expect(waitsOfTask(brain)).toEqual([wait({ who: 'dominik', kind: 'outside', why: 'sign it' })])
      // An answer ends it, and the same call again is routed anew.
      await r.answered('s-c')
      await r.turnEnded('s-c', '', { result: 'Draft ready', ask: { who: 'dominik', what: 'sign it' }, check: { when: '2026-11-27T10:00', why: '' } })
      expect(waitsOfTask(brain)).toHaveLength(1)
    })

    it('reads whether the journal ends with a note: the waits bookkeeping after it does not count, any other entry does', () => {
      const note = (text: string) => ({ kind: 'note', at: '2026-11-17T09:00:00.000Z', text })
      const change = (text: string) => ({ kind: 'change', at: '2026-11-17T09:00:00.000Z', text, field: text.startsWith('waits') ? 'waits' : text.startsWith('waiting on') ? 'waiting_on' : 'status' })
      expect(router.journalEndsWith({ entries: [note('a'), change('waits → lara · question'), change('waits → none'), change('waiting on lara → nobody')] }, 'a')).toBe(true)
      expect(router.journalEndsWith({ entries: [note('a'), change('reopened (active)')] }, 'a')).toBe(false)
      expect(router.journalEndsWith({ entries: [note('a'), change('waits → none'), note('b')] }, 'a')).toBe(false)
      expect(router.journalEndsWith({}, 'a')).toBe(false)
    })

    it('writes a block once: the same call after an answer writes its wait again, not its block; another block is written', async () => {
      const { brain, r } = called()
      const notes = () => ((brain.task.entries ?? []) as Array<{ kind: string; text: string }>).filter((e) => e.kind === 'note').map((e) => e.text)
      const call = { result: 'Draft ready', ask: { who: 'dominik', what: 'sign it' }, check: { when: '2026-11-27T10:00', why: '' } }
      await r.turnEnded('s-c', '', call)
      expect(notes()).toHaveLength(1)
      await r.answered('s-c')
      expect(waitsOfTask(brain)).toEqual([])
      await r.turnEnded('s-c', '', call)
      expect(notes()).toHaveLength(1)
      expect(waitsOfTask(brain)).toEqual([wait({ who: 'dominik', kind: 'outside', why: 'sign it' })])
      await r.turnEnded('s-c', '', { ...call, result: 'Signed by Dominik' })
      expect(notes()).toHaveLength(2)
      expect(notes()[1]).toContain('Signed by Dominik')
    })

    it('asks the same question again after an answer: its wait is written, its block not doubled', async () => {
      const { brain, r } = called()
      const notes = () => ((brain.task.entries ?? []) as Array<{ kind: string }>).filter((e) => e.kind === 'note')
      const call = { result: 'Draft ready', questions: ['Send it today?'] }
      await r.turnEnded('s-c', '', call)
      await r.answered('s-c')
      await r.turnEnded('s-c', '', call)
      expect(notes()).toHaveLength(1)
      expect(waitsOfTask(brain)).toEqual([wait({ who: 'lara', kind: 'question', why: 'Send it today?' })])
    })

    it('writes the same block again after a reopen', async () => {
      const { brain, r } = called()
      const notes = () => ((brain.task.entries ?? []) as Array<{ kind: string }>).filter((e) => e.kind === 'note')
      const call = { result: 'Draft ready', questions: ['Send it today?'] }
      await r.turnEnded('s-c', '', call)
      brain.task.entries = [...((brain.task.entries ?? []) as unknown[]), { kind: 'change', at: '2026-11-17T09:00:00.000Z', text: 'reopened (active)', field: 'reopened' }]
      await r.answered('s-c')
      await r.turnEnded('s-c', '', call)
      expect(notes()).toHaveLength(2)
    })

    it('writes the same block of another session: it is that session\'s', async () => {
      const { brain, ledger, r } = called()
      ledger.recordSpawn('s-d', null, 'bp-eml', 'claude', true, 't-c')
      const notes = () => ((brain.task.entries ?? []) as Array<{ kind: string }>).filter((e) => e.kind === 'note')
      const call = { result: 'Draft ready', questions: ['Send it today?'] }
      await r.turnEnded('s-c', '', call)
      await r.turnEnded('s-d', '', call)
      expect(notes()).toHaveLength(2)
    })

    it('finishes a session whose call closes a closed task, and keeps one that asks', async () => {
      const done: string[] = []
      const finished = (call: Record<string, unknown>) => {
        const ledger = new SessionLedger()
        ledger.recordSpawn('s-f', null, 'bp-eml', 'claude', true, 't-f')
        const r = router.createTaskRouter({ ledger, spaces: { resolve: () => SPACE as never }, brain: () => fakeBrain({ id: 't-f', status: 'resolved', properties: {} }), owner: 'lara', finished: (id) => done.push(id), log: () => {} })
        return r.turnEnded('s-f', '', call as never)
      }
      await finished({ result: 'Closed it', questions: ['Also the other one?'] })
      expect(done).toEqual([])
      await finished({ result: 'Closed it' })
      expect(done).toEqual(['s-f'])
    })
  })

  describe('what brings the task back without a check', () => {
    const CALL = { result: 'Mail sent', ask: { who: 'outside:Kim', what: 'answer' } }
    const CTX = { owner: OWNER, agent: 'atlas', members: [OWNER, 'atlas'], taskId: 't-k' }
    const COVERED = { open: 2, covered: true }
    const BLOCK = '### Handoff\nResult: Mail sent\nAsk: [outside:Kim] answer'
    const routed = async (back: Record<string, unknown>, call: unknown, ctx?: Record<string, unknown>, properties: Props = {}) => {
      const ledger = new SessionLedger()
      ledger.recordSpawn('s-k', null, 'bp-eml', 'claude', true, 't-k')
      const brain = fakeBrain({ id: 't-k', status: 'active', properties })
      const r = router.createTaskRouter({ ledger, spaces: { resolve: () => ({ shared: false, agent: 'atlas' }) as never }, brain: () => brain, owner: OWNER, bringsBack: () => back, log: () => {} })
      await r.turnEnded('s-k', call ? '' : BLOCK, call as never, ctx ? { ctx: ctx as never } : undefined)
      return waitsOfTask(brain).map((w) => [w.who, w.kind])
    }
    const KIM = [['Kim', 'outside']]

    it.each<[string, Record<string, unknown>, unknown, Record<string, unknown> | undefined, unknown[]]>([
      ['a call answered with a next run', { nextRun: true }, CALL, { ...CTX, nextRun: true }, KIM],
      ['a call answered with covered steps, which the board has not read again yet', {}, CALL, { ...CTX, steps: COVERED }, KIM],
      ['a call answered with a next run that is gone', { nextRun: false }, CALL, { ...CTX, nextRun: true }, []],
      ['a call answered with steps that are not covered', {}, CALL, { ...CTX, steps: { open: 1, covered: false } }, []],
      ['a call answered with neither stays without a wait, whatever the task has since', { nextRun: true, steps: COVERED }, CALL, CTX, []],
      ['a call answered with covered steps that closed since', { steps: null }, CALL, { ...CTX, steps: COVERED }, []],
      ['a call answered with covered steps that are not covered any more', { steps: { open: 1, covered: false } }, CALL, { ...CTX, steps: COVERED }, []],
      ['a call answered on a task the session has moved off since: its steps do not count here', {}, CALL, { ...CTX, taskId: 't-old', steps: COVERED }, []],
      ['a call without a kept context reads the task', { nextRun: true }, CALL, undefined, KIM],
      ['a block on a task with a next run', { nextRun: true }, null, undefined, KIM],
      ['a block on a task with covered steps', { steps: COVERED }, null, undefined, KIM],
      ['a block on a task with neither', {}, null, undefined, []],
    ])('%s', async (_row, back, call, ctx, expected) => {
      expect(await routed(back, call, ctx)).toEqual(expected)
    })

    it('routes the same call again when its answer changed, in both directions', async () => {
      const back = { nextRun: true }
      const ledger = new SessionLedger()
      ledger.recordSpawn('s-k', null, 'bp-eml', 'claude', true, 't-k')
      const brain = fakeBrain({ id: 't-k', status: 'active', properties: {} })
      const r = router.createTaskRouter({ ledger, spaces: { resolve: () => ({ shared: false, agent: 'atlas' }) as never }, brain: () => brain, owner: OWNER, bringsBack: () => back, log: () => {} })
      const after = async (ctx: object) => { await r.turnEnded('s-k', '', CALL, { ctx: ctx as never }); return waitsOfTask(brain).map((w) => w.who) }
      expect(await after(CTX)).toEqual([])
      expect(await after({ ...CTX, nextRun: true })).toEqual(['Kim'])
      expect(await after(CTX)).toEqual([])
      expect(await after({ ...CTX, steps: COVERED })).toEqual(['Kim'])
    })

    it('a schedule that cannot be read stops no question from reaching the owner', async () => {
      const ledger = new SessionLedger()
      ledger.recordSpawn('s-k', null, 'bp-eml', 'claude', true, 't-k')
      const brain = fakeBrain({ id: 't-k', status: 'active', properties: {} })
      const logs: string[] = []
      const r = router.createTaskRouter({ ledger, spaces: { resolve: () => ({ shared: false, agent: 'atlas' }) as never }, brain: () => brain, owner: OWNER, bringsBack: () => { throw new Error('bad cron') }, log: (l) => logs.push(l) })
      await r.turnEnded('s-k', '', { result: 'x', questions: ['Go?'] })
      expect(waitsOfTask(brain).map((w) => w.why)).toEqual(['Go?'])
      expect(logs.join()).toContain('bad cron')
    })

    it('replaces the wait the session had, instead of removing it', async () => {
      const before = { waits: [{ id: 's-k', who: OWNER, kind: 'review', why: 'Review: x', since: '2026-11-17T08:00:00.000Z', session_id: 's-k' }] }
      expect(await routed({ nextRun: true }, CALL, { ...CTX, nextRun: true }, before)).toEqual(KIM)
    })

    it('waitContext keeps the main task and takes the checkpoint as the task has it now', () => {
      const who = { ...CTX, checkpoint: 'before', parent: { answers: true }, nextRun: true, steps: COVERED }
      expect(router.waitContext(who, { id: 't-k', checkpoint: 'after', now: { nextRun: true } })).toEqual({ ...who, checkpoint: 'after' })
      expect(router.waitContext(who, { id: 't-other', now: {} })).toEqual({ ...CTX, parent: { answers: true } })
    })
  })

  describe('from a block that names who is next', () => {
    it.each<[string, string, Props | null]>([
      ['a member, with the time the agent looks again', 'Next: [dominik] sign it @ 2026-11-27T10:00', { who: 'dominik', kind: 'outside', why: 'sign it' }],
      ['a member without a time: no next step, as from a call', 'Next: [dominik] sign it', null],
      ['someone outside without a time', 'Next: [outside:Acme] countersign', null],
      ['someone outside', 'Next: [outside:Acme] countersign @ 2026-11-27T10:00', { who: 'Acme', kind: 'outside', why: 'countersign' }],
      ['the owner', 'Next: [lara] read it', { who: 'lara', kind: 'review', why: 'read it' }],
      ['the agent itself', 'Next: [atlas] look again @ 2026-11-27T10:00', null],
      ['nobody', 'Next: review by Lara', null],
      ['an Ask for the owner, kind do', 'Ask: [user] sign it · do · due 2026-11-28', { who: OWNER, kind: 'do', why: 'sign it', due: '2026-11-28' }],
      ['an Ask for a member with a Check', 'Ask: [dominik] sign it\nCheck: 2026-11-27T10:00 · signed?', { who: 'dominik', kind: 'outside', why: 'sign it' }],
      ['an Ask for a member without a Check', 'Ask: [dominik] sign it', null],
    ])('%s', async (_who, next, expected) => {
      const { ledger, brain, r } = setup({ id: 't-b', status: 'active', properties: {} }, { shared: true, agent: 'atlas' }, ['lara', 'dominik', 'atlas'])
      ledger.recordSpawn('s-b', null, 'bp-eml', 'claude', false, 't-b')
      const block = `### Handoff\nResult: Draft ready\n${next}`
      await r.turnEnded('s-b', `Done.\n\n${block}`)
      // The journal keeps the block's lines as the session wrote them; the entry's kind says it is a handoff (v0.29).
      expect(brain.posts[0].body).toMatchObject({ text: block.split('\n').slice(1).join('\n'), kind: 'handoff', data: { result: 'Draft ready' } })
      expect(waitsOfTask(brain)).toEqual(expected ? [{ id: 's-b', since: '2026-11-17T09:00:00.000Z', session_id: 's-b', ...expected }] : [])
    })

    it('a Failed line stops on the owner', async () => {
      const { ledger, brain, r } = setup({ id: 't-b', status: 'active', properties: {} })
      ledger.recordSpawn('s-b', null, 'bp-eml', 'claude', false, 't-b')
      await r.turnEnded('s-b', '### Handoff\nResult: Stuck\nFailed: No access to the shop')
      expect(waitsOfTask(brain)).toEqual([expect.objectContaining({ who: 'lara', kind: 'stopped', why: 'No access to the shop' })])
    })
  })

  describe('decideWaiting', () => {
    const ctx: { owner: string; agent: string; members: string[]; checkpoint?: string } = { owner: 'lara', agent: 'atlas', members: ['lara', 'dominik', 'atlas'] }
    const base = { handoff: null, attention: null, ctx, sessionId: 's1', now: new Date('2026-11-17T09:00:00Z') }
    const block = (text: string) => parseHandoff(`### Handoff\n${text}`)

    it('reads a call against the context it is given, and an unknown handle as outside', () => {
      const call = { result: 'x', ask: { who: 'dominik', what: 'sign' }, check: { when: '2026-11-27T10:00', why: '' } }
      expect(router.decideWaiting({ ...base, call })).toMatchObject({ who: 'dominik', kind: 'outside' })
      expect(router.decideWaiting({ ...base, call: { result: 'x', ask: { who: 'robin', what: 'sign' }, check: { when: '2026-11-27T10:00', why: '' } } })).toMatchObject({ who: 'robin', kind: 'outside' })
      expect(router.decideWaiting({ ...base, call: { result: 'x', questions: ['Go?'] }, ctx: { ...ctx, checkpoint: 'before' } })).toMatchObject({ who: 'lara', kind: 'go' })
      // Without the time the agent looks again, a step for someone else is none.
      expect(router.decideWaiting({ ...base, call: { result: 'x', ask: { who: 'dominik', what: 'sign' } } })).toBeNull()
    })

    it('a call without a wait wins over the status and the checkpoint', () => {
      expect(router.decideWaiting({ ...base, call: { result: 'x' }, attention: { kind: 'review', reason: 'old' }, ctx: { ...ctx, checkpoint: 'after' } })).toBeNull()
    })

    it('without a call or a block, the status decides', () => {
      expect(router.decideWaiting({ ...base, attention: { kind: 'question', reason: 'A or B?' } })).toMatchObject({ who: 'lara', kind: 'question', why: 'A or B?' })
      expect(router.decideWaiting({ ...base, attention: { kind: 'failed', reason: null } })).toMatchObject({ kind: 'stopped', why: 'The session failed' })
      expect(router.decideWaiting({ ...base, attention: { kind: 'review', reason: 'Report' } })).toMatchObject({ kind: 'review', why: 'Review: Report' })
      expect(router.decideWaiting({ ...base, attention: { kind: 'done', reason: 'ok' } })).toBeNull()
    })

    describe('a status that needs an answer comes before a block\'s Next', () => {
      const tagged = () => block('Result: Draft ready\nNext: [dominik] sign it @ 2026-11-27T10:00')

      it('a question status waits on the owner, not on whom Next names', () => {
        expect(router.decideWaiting({ ...base, handoff: tagged(), attention: { kind: 'question', reason: 'Send it today?' } })).toMatchObject({ who: 'lara', kind: 'question', why: 'Send it today?' })
      })

      it('a failed status stops on the owner, not on whom Next names', () => {
        expect(router.decideWaiting({ ...base, handoff: tagged(), attention: { kind: 'failed', reason: 'No access' } })).toMatchObject({ who: 'lara', kind: 'stopped', why: 'No access' })
      })

      it('a done status leaves the tagged Next to decide', () => {
        expect(router.decideWaiting({ ...base, handoff: tagged(), attention: { kind: 'done', reason: 'ok' } })).toMatchObject({ who: 'dominik', kind: 'outside', why: 'sign it' })
        expect(router.decideWaiting({ ...base, handoff: block('Result: Draft ready\nNext: [lara] read it'), attention: { kind: 'done', reason: 'ok' } })).toMatchObject({ who: 'lara', kind: 'review', why: 'read it' })
      })

      it('the block\'s own questions come before the status and the Next', () => {
        const asks = block('Result: Draft ready\nNext: [dominik] sign it\nQuestions:\n- [lara] Which price?')
        expect(router.decideWaiting({ ...base, handoff: asks, attention: { kind: 'failed', reason: 'No access' } })).toMatchObject({ who: 'lara', kind: 'question', why: 'Which price?' })
      })

      it('a review status after a tagged Next for someone else leaves the Next', () => {
        expect(router.decideWaiting({ ...base, handoff: tagged(), attention: { kind: 'review', reason: 'Report' } })).toMatchObject({ who: 'dominik', kind: 'outside' })
      })
    })
  })

  it('writes with the rev it read, and redoes the change once when another write came in between', async () => {
    const { ledger, brain, r } = setup({ id: 't-rev', status: 'active', properties: {} })
    ledger.recordSpawn('s-a', null, 'bp-eml', 'claude', false, 't-rev')
    brain.before = () => brain.write({ waits: [{ id: 's-other', who: 'lara', kind: 'review', why: 'Review: x', since: '2026-11-17T08:00:00.000Z', session_id: 's-other' }] })
    await r.turnEnded('s-a', HANDOFF)
    expect(waitsOfTask(brain).map((w) => w.id)).toEqual(['s-other', 's-a'])
  })

  it('removes its own wait when the next handoff has no question, and leaves another session\'s', async () => {
    const { ledger, brain, r } = setup({ id: 't2', status: 'active', properties: { waiting_on: { who: 'lara', why: 'old', since: 'x', session_id: 's2' } } })
    ledger.recordSpawn('s2', null, 'bp-eml', 'claude', false, 't2')
    ledger.recordSpawn('s3', null, 'bp-eml', 'claude', false, 't2')
    await r.turnEnded('s3', '### Handoff\nResult: side work done')
    expect(brain.posts.at(-1)!.body).toEqual({ text: 'Result: side work done', kind: 'handoff', data: { result: 'side work done' } })
    await r.turnEnded('s2', '### Handoff\nResult: answered and finished')
    expect(brain.posts.at(-1)!.body.waits).toBeNull()
    expect(brain.task.properties).not.toHaveProperty('waiting_on')
  })

  it('routes a failed session and a step with checkpoint after that handed over a result', async () => {
    const failed = setup({ id: 't3', status: 'active', properties: {} })
    failed.ledger.recordSpawn('s4', null, 'bp-eml', 'claude', true, 't3')
    failed.ledger.setAttention('s4', { kind: 'failed', reason: 'Build broke' })
    await failed.r.turnEnded('s4', 'No block')
    expect(failed.brain.posts[0].body).toEqual({ waits: [expect.objectContaining({ id: 's4', kind: 'stopped', why: 'Build broke' })] })

    const after = setup({ id: 't4', status: 'active', properties: { checkpoint: 'after' } })
    after.ledger.recordSpawn('s5', null, 'bp-eml', 'claude', false, 't4')
    await after.r.turnEnded('s5', '### Handoff\nResult: draft written')
    expect(waitsOfTask(after.brain)).toEqual([expect.objectContaining({ kind: 'review', why: 'Review: draft written' })])
  })

  it('a question from a step with checkpoint before is a go', async () => {
    const { ledger, brain, r } = setup({ id: 't-go', status: 'active', properties: { checkpoint: 'before' } })
    ledger.recordSpawn('s-go', null, 'bp-eml', 'claude', false, 't-go')
    await r.turnEnded('s-go', HANDOFF)
    expect(waitsOfTask(brain)).toEqual([expect.objectContaining({ kind: 'go', why: 'Ship the shorter headline?' })])
  })

  it('puts a task on review when its session said review, whatever the checkpoint', async () => {
    const { ledger, brain, r } = setup({ id: 't-rv', status: 'active', properties: {} })
    ledger.recordSpawn('s-rv', null, 'bp-eml', 'claude', true, 't-rv')
    ledger.setAttention('s-rv', { kind: 'review', reason: 'Kim withdrew the cancellation' })
    await r.turnEnded('s-rv', '### Handoff\nResult: Kim withdrew the cancellation')
    expect(waitsOfTask(brain)).toEqual([expect.objectContaining({ who: 'lara', kind: 'review', why: 'Review: Kim withdrew the cancellation' })])
  })

  it('replaces its own wait by session id: a new question takes the old one\'s place, the same one again changes nothing', async () => {
    const { ledger, brain, r } = setup({ id: 't-rp', status: 'active', properties: {} })
    ledger.recordSpawn('s-p', null, 'bp-eml', 'claude', false, 't-rp')
    ledger.recordSpawn('s-q2', null, 'bp-eml', 'claude', false, 't-rp')
    await r.turnEnded('s-p', HANDOFF)
    await r.turnEnded('s-q2', HANDOFF.replace('Ship the shorter headline?', 'Use the blue variant?'))
    await r.turnEnded('s-p', HANDOFF.replace('Ship the shorter headline?', 'Or the longer one?'))
    expect(waitsOfTask(brain).map((w) => [w.id, w.why])).toEqual([['s-p', 'Or the longer one?'], ['s-q2', 'Use the blue variant?']])
    const posts = brain.posts.length
    // A new handoff text with the same question: the journal gets it, the waits stay.
    await r.turnEnded('s-p', `${HANDOFF.replace('Ship the shorter headline?', 'Or the longer one?')}\n- [task] one more`)
    expect(brain.posts).toHaveLength(posts + 1)
    expect(brain.posts.at(-1)!.body).not.toHaveProperty('waits')
  })

  it('ignores a status the session gave before the task was reopened; a newer one still routes', async () => {
    const reopened = (at: string) => [{ kind: 'change', at: '2026-11-01T00:00:00.000Z', text: 'status active → resolved', field: 'closed' }, { kind: 'change', at, text: 'reopened (active)', field: 'reopened' }]
    const stale = setup({ id: 't-ro', status: 'active', properties: {}, entries: reopened(new Date(Date.now() + 60_000).toISOString()) })
    stale.ledger.recordSpawn('s-ro', null, 'bp-eml', 'claude', true, 't-ro')
    stale.ledger.setAttention('s-ro', { kind: 'review', reason: 'Old result' })
    await stale.r.turnEnded('s-ro', 'Reopened it, as asked.')
    expect(stale.brain.posts).toEqual([])
    // A handoff in this turn is new: it goes to the journal, but the old status puts no wait.
    await stale.r.turnEnded('s-ro', '### Handoff\nResult: reopened')
    expect(stale.brain.posts).toEqual([{ path: '/task/t-ro/track', body: { text: 'Result: reopened', kind: 'handoff', data: { result: 'reopened' } } }])

    const fresh = setup({ id: 't-rn', status: 'active', properties: {}, entries: reopened('2026-11-02T00:00:00.000Z') })
    fresh.ledger.recordSpawn('s-rn', null, 'bp-eml', 'claude', true, 't-rn')
    fresh.ledger.setAttention('s-rn', { kind: 'review', reason: 'New result' })
    await fresh.r.turnEnded('s-rn', 'Done.')
    expect(fresh.brain.posts[0].body.waits).toEqual([expect.objectContaining({ kind: 'review', why: 'Review: New result' })])
  })

  it('leaves a quiet reschedule off the user: the handoff goes to the journal, nobody waits', async () => {
    const { ledger, brain, r } = setup({ id: 't-q', status: 'active', properties: {} })
    ledger.recordSpawn('s-q', null, 'bp-eml', 'claude', true, 't-q')
    ledger.setAttention('s-q', { kind: 'done', reason: 'No reply yet; next check tomorrow 10:00' })
    await r.turnEnded('s-q', '### Handoff\nResult: No reply from Kim yet.\nNext: check again tomorrow 10:00 (job)')
    expect(brain.posts[0].body).toMatchObject({ text: 'Result: No reply from Kim yet.\nNext: check again tomorrow 10:00 (job)', kind: 'handoff' })
  })

  it('finishes a session that closed its task and asks nothing, and keeps one that still asks', async () => {
    const finished: string[] = []
    const ledger = new SessionLedger()
    const brain = fakeBrain({ id: 't9', status: 'resolved', properties: {} })
    const r = router.createTaskRouter({
      ledger, spaces: { resolve: () => ({ shared: false }) as never }, brain: () => brain, owner: 'lara',
      finished: (id) => finished.push(id), log: () => {},
    })
    ledger.recordSpawn('s10', null, 'bp-eml', 'claude', true, 't9')
    ledger.recordSpawn('s11', null, 'bp-eml', 'claude', true, 't9')
    await r.turnEnded('s10', '### Handoff\nResult: step done')
    await r.turnEnded('s11', HANDOFF)
    expect(finished).toEqual(['s10'])
    expect(brain.posts).toHaveLength(0)
  })

  it('changes nothing without a handoff or status, or for a closed task, and routes in a shared space too', async () => {
    const plain = setup({ id: 't5', status: 'active', properties: {} })
    plain.ledger.recordSpawn('s6', null, 'bp-eml', 'claude', false, 't5')
    await plain.r.turnEnded('s6', 'Just chatting.')
    expect(plain.brain.posts).toHaveLength(0)

    const closed = setup({ id: 't6', status: 'resolved', properties: {} })
    closed.ledger.recordSpawn('s7', null, 'bp-eml', 'claude', false, 't6')
    await closed.r.turnEnded('s7', HANDOFF)
    expect(closed.brain.posts).toHaveLength(0)

    const shared = setup({ id: 't7', status: 'active', properties: {} }, { shared: true })
    shared.ledger.recordSpawn('s8', null, 'bp-eml', 'claude', false, 't7')
    await shared.r.turnEnded('s8', HANDOFF)
    expect(shared.brain.posts).toHaveLength(1)
  })

  it('keeps only the question, and removes a wait when the user answers the session that set it', async () => {
    const { ledger, brain, r } = setup({ id: 't20', status: 'active', properties: {} })
    ledger.recordSpawn('s20', null, 'bp-eml', 'claude', false, 't20')
    ledger.recordSpawn('s21', null, 'bp-eml', 'claude', false, 't20')
    await r.turnEnded('s20', HANDOFF)
    await r.answered('s21')
    expect(brain.posts).toHaveLength(1)
    await r.answered('s20')
    expect(brain.posts.at(-1)!.body).toEqual({ waits: null })
  })

  it('keeps the user\'s answer to a go in the task\'s journal, and writes nothing more for an answer to a question', async () => {
    const go = { id: 'g1', who: 'kim', kind: 'go', why: 'Send the offer to Acme?', since: '2026-12-01T10:00:00.000Z', session_id: 's40' }
    const { ledger, brain, r } = setup({ id: 't40', status: 'active', properties: { waits: [go] } })
    ledger.recordSpawn('s40', null, 'bp-eml', 'claude', false, 't40')
    await r.answered('s40', '  yes,\n send it today ')
    expect(brain.posts.at(-1)!.body).toMatchObject({ waits: null, text: 'Go answered by kim (asked: Send the offer to Acme?): "yes, send it today"' })
    const question = { ...go, kind: 'question', why: 'Which price?' }
    const other = setup({ id: 't41', status: 'active', properties: { waits: [question] } })
    other.ledger.recordSpawn('s40', null, 'bp-eml', 'claude', false, 't41')
    await other.r.answered('s40', 'the lower one')
    expect(other.brain.posts.at(-1)!.body).toEqual({ waits: null })
  })

  it('every session\'s question is on the task; when one is answered the next is waiting_on (B4)', async () => {
    const SECOND = HANDOFF.replace('Ship the shorter headline?', 'Use the blue variant?')
    const { ledger, brain, r, logs } = setup({ id: 't30', status: 'active', properties: {} })
    ledger.recordSpawn('s30', null, 'bp-eml', 'claude', false, 't30')
    ledger.recordSpawn('s31', null, 'bp-eml', 'claude', false, 't30')
    await r.turnEnded('s30', HANDOFF)
    await r.turnEnded('s31', SECOND)
    expect(waitsOfTask(brain).map((w) => w.id)).toEqual(['s30', 's31'])
    // Same kind: the older one is the most urgent.
    expect(brain.task.properties).toMatchObject({ waiting_on: { session_id: 's30', why: 'Ship the shorter headline?' } })
    expect(logs.at(-1)).toContain('waits behind s30')
    await r.answered('s30')
    expect(brain.task.properties).toMatchObject({ waiting_on: { session_id: 's31', why: 'Use the blue variant?' } })
    expect(logs.at(-1)).toContain("s31's wait up next")
    await r.answered('s31')
    expect(brain.task.properties).not.toHaveProperty('waiting_on')
    expect(brain.task.properties).not.toHaveProperty('waits')
  })

  it('a question is more urgent than a newer review: it blocks the agent (v0.23)', async () => {
    const { ledger, brain, r } = setup({ id: 't-urg', status: 'active', properties: {} })
    ledger.recordSpawn('s-u1', null, 'bp-eml', 'claude', false, 't-urg')
    ledger.recordSpawn('s-u2', null, 'bp-eml', 'claude', true, 't-urg')
    await r.turnEnded('s-u1', HANDOFF)
    ledger.setAttention('s-u2', { kind: 'review', reason: 'done' })
    await r.turnEnded('s-u2', '### Handoff\nResult: step done')
    expect(brain.task.properties).toMatchObject({ waiting_on: { session_id: 's-u1', kind: 'question' } })
  })

  it('a question comes up when the session before it moves on by itself; one put away drops out (B4)', async () => {
    const SECOND = HANDOFF.replace('Ship the shorter headline?', 'Use the blue variant?')
    const { ledger, brain, r } = setup({ id: 't31', status: 'active', properties: {} })
    ledger.recordSpawn('s32', null, 'bp-eml', 'claude', false, 't31')
    ledger.recordSpawn('s33', null, 'bp-eml', 'claude', false, 't31')
    ledger.recordSpawn('s34', null, 'bp-eml', 'claude', false, 't31')
    await r.turnEnded('s32', HANDOFF)
    await r.turnEnded('s33', SECOND)
    await r.turnEnded('s34', HANDOFF.replace('Ship the shorter headline?', 'Third?'))
    await r.turnEnded('s33', '### Handoff\nResult: settled it myself')
    await r.turnEnded('s32', '### Handoff\nResult: answered, going on')
    expect(brain.task.properties).toMatchObject({ waiting_on: { session_id: 's34', why: 'Third?' } })
    await r.answered('s34')
    await r.turnEnded('s32', HANDOFF.replace('Ship the shorter headline?', 'Again?'))
    await r.turnEnded('s33', SECOND.replace('blue', 'red'))
    // s33 is put away without answered() reaching the brain: the next write drops its wait.
    ledger.archive('s33')
    await r.answered('s32')
    expect(brain.task.properties).toMatchObject({ waiting_on: { session_id: 's33' } })
    await r.turnEnded('s34', HANDOFF.replace('Ship the shorter headline?', 'Fourth?'))
    expect(waitsOfTask(brain).map((w) => w.id)).toEqual(['s34'])
  })

  it('a wait answered on another member\'s machine lets the next one up here, without anything held on this host', async () => {
    const { ledger, brain, r } = setup({ id: 't-mm', status: 'active', properties: {} }, { shared: true })
    ledger.recordSpawn('s-here', null, 'bp-eml', 'claude', false, 't-mm')
    // Dominik's session (not in this ledger) asked first.
    brain.write({ waits: [{ id: 's-there', who: 'lara', kind: 'question', why: 'Theirs?', since: '2026-11-17T08:00:00.000Z', session_id: 's-there' }] })
    await r.turnEnded('s-here', HANDOFF)
    expect(brain.task.properties).toMatchObject({ waiting_on: { session_id: 's-there' } })
    // Answered over there: their host removes their wait, as a replicated write.
    brain.write({ waits: waitsOfTask(brain).filter((w) => w.id !== 's-there') })
    expect(brain.task.properties).toMatchObject({ waiting_on: { session_id: 's-here', why: 'Ship the shorter headline?' } })
  })

  it('moves the waits held back in held-waits.json into the tasks\' waits, then removes the file', async () => {
    const file = join(home, 'held-waits.json')
    const { ledger, brain, r } = setup({ id: 't33', status: 'active', properties: { waiting_on: { who: 'lara', kind: 'question', why: 'First?', since: '2026-11-17T08:00:00.000Z', session_id: 's37' } } })
    ledger.recordSpawn('s37', null, 'bp-eml', 'claude', false, 't33')
    ledger.recordSpawn('s38', null, 'bp-eml', 'claude', false, 't33')
    ledger.recordSpawn('s39', null, 'bp-eml', 'claude', false, 't33')
    ledger.archive('s39')
    writeFileSync(file, JSON.stringify({ t33: [
      { who: 'lara', kind: 'question', why: 'Use the blue variant?', since: '2026-11-17T08:30:00.000Z', session_id: 's38' },
      { who: 'lara', kind: 'question', why: 'Gone?', since: '2026-11-17T08:40:00.000Z', session_id: 's39' },
    ], unknown: [{ who: 'lara', session_id: 'nobody-here' }] }))
    await r.adoptHeldWaits(file)
    expect(waitsOfTask(brain).map((w) => [w.id, w.why])).toEqual([['s37', 'First?'], ['s38', 'Use the blue variant?']])
    expect(existsSync(file)).toBe(false)
    await r.answered('s37')
    expect(brain.task.properties).toMatchObject({ waiting_on: { session_id: 's38', why: 'Use the blue variant?' } })
  })

  it('removes a broken held-waits file and ignores a missing one', async () => {
    const { r, brain } = setup({ id: 't1', status: 'active', properties: {} })
    const broken = join(home, 'held-waits-broken.json')
    writeFileSync(broken, '{ not json')
    await r.adoptHeldWaits(broken)
    expect(existsSync(broken)).toBe(false)
    await r.adoptHeldWaits(join(home, 'none.json'))
    expect(brain.posts).toHaveLength(0)
  })

  it('takes over the wait of a session that was put away (B4)', async () => {
    const { ledger, brain, r } = setup({ id: 't32', status: 'active', properties: { waiting_on: { who: 'lara', kind: 'question', why: 'old', since: 'x', session_id: 's35' } } })
    ledger.recordSpawn('s35', null, 'bp-eml', 'claude', false, 't32')
    ledger.recordSpawn('s36', null, 'bp-eml', 'claude', false, 't32')
    ledger.archive('s35')
    await r.turnEnded('s36', HANDOFF)
    expect(waitsOfTask(brain).map((w) => w.id)).toEqual(['s36'])
    expect(brain.task.properties).toMatchObject({ waiting_on: { session_id: 's36' } })
  })

  it('writes a wait from an older waiting_on back in the shape core accepts', async () => {
    const { ledger, brain, r } = setup({ id: 't-old', status: 'active', properties: { waiting_on: { who: 'kim', kind: 'later', why: 'reply', since: 'soon' } } })
    ledger.recordSpawn('s-o', null, 'bp-eml', 'claude', false, 't-old')
    await r.turnEnded('s-o', HANDOFF)
    expect(brain.posts[0].body.waits).toEqual([{ id: 'waiting_on', who: 'kim', why: 'reply' }, expect.objectContaining({ id: 's-o' })])
  })

  it('clears the waits of a task that was closed', async () => {
    const { ledger, brain, r } = setup({ id: 't21', status: 'resolved', properties: { waiting_on: { who: 'lara', why: 'x', since: 's', session_id: 'other' } } })
    ledger.recordSpawn('s22', null, 'bp-eml', 'claude', false, 't21')
    await r.turnEnded('s22', '### Handoff\nResult: done')
    expect(brain.posts).toEqual([{ path: '/task/t21/track', body: { waits: null } }])
  })

  it('writing in the chat of a closed task reopens it first, so the session\'s question reaches the owner instead of being dropped', async () => {
    const { createTaskCommands, TaskCommandStore } = await import('../src/application/task-commands.js')
    const world = (status: string) => {
      const s = setup({ id: 't-run', status, properties: { assignee_ids: ['lara'] } })
      // The reopen's write, as the brain does it: the status changes with the waits.
      const post = s.brain.post
      s.brain.post = async (path, body) => {
        if (typeof body.status === 'string') s.brain.task.status = body.status
        return post(path, body)
      }
      const commands = createTaskCommands({
        store: new TaskCommandStore(join(home, `commands-${status}-${Math.random()}.json`)), viewer: 'lara',
        space: () => ({ id: 'main' }) as never, brain: () => s.brain, agentsOf: async () => [],
        changed: () => {}, now: () => Date.now(), log: () => {},
      })
      s.ledger.recordSpawn('s-run', null, 'bp-eml', 'claude', true, 't-run')
      return { ...s, commands }
    }
    // Without the reopen, a closed task waits on nobody: the question is lost.
    const dropped = world('resolved')
    await dropped.r.turnEnded('s-run', HANDOFF)
    expect(dropped.brain.posts).toEqual([])

    const closed = world('resolved')
    expect(await closed.commands.reopenByWriting('main', 't-run')).toBe('reopened')
    expect(closed.brain.posts[0].body).toEqual({ status: 'active', waits: null, text: 'Reopened by writing in its chat.' })
    await closed.r.turnEnded('s-run', HANDOFF)
    expect(closed.brain.task.status).toBe('active')
    expect(waitsOfTask(closed.brain)).toEqual([expect.objectContaining({ id: 's-run', who: 'lara', kind: 'question', why: 'Ship the shorter headline?' })])

    // A task another one replaced stays closed: its journal says why, and the router still drops the question.
    const replaced = world('superseded')
    expect(await replaced.commands.reopenByWriting('main', 't-run')).toBe('refused')
    await replaced.r.turnEnded('s-run', HANDOFF)
    expect(replaced.brain.posts.map((post) => Object.keys(post.body))).toEqual([['text']])
    expect(replaced.brain.task.status).toBe('superseded')
  })

  it('logs instead of throwing when the brain fails', async () => {
    const { ledger, brain, r, logs } = setup({ id: 't8', status: 'active', properties: {} })
    brain.get = async () => { throw new Error('brain down') }
    ledger.recordSpawn('s9', null, 'bp-eml', 'claude', false, 't8')
    await expect(r.turnEnded('s9', HANDOFF)).resolves.toBeUndefined()
    expect(logs.at(-1)).toContain('brain down')
  })
})
