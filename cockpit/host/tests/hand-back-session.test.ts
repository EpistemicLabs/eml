import { describe, expect, it } from 'vitest'
import { recordEndTurn } from '../src/application/record-end-turn.js'
import { stepsContext, taskContext } from '../src/application/session-task.js'
import { createTurnContexts } from '../src/application/turn-context.js'
import { deriveTurn } from '../src/domain/turn-end.js'

const ctx = { owner: 'lasse', agent: 'atlas', members: [] }
const step = (id: string, status: string, properties = {}) => ({ id, title: id, content: '', status, properties })
const call = { result: 'x', for_parent: [{ kind: 'fact' as const, text: 'y' }] }

describe('the start context', () => {
  it('lists the open steps, then the closed ones with their outcome', () => {
    const text = stepsContext([step('done', 'resolved', { outcome: 'Shipped.' }), step('open', 'active', { delegate: 'atlas' })]).join('\n')
    const order = ['updates wake nobody', 'open (open): active, atlas works on it', 'done (done): done: Shipped.'].map((part) => text.indexOf(part))
    expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]))).toBe(true)
  })
  it('lists nothing for a task without steps, and says when there are more than fit', () => {
    expect(stepsContext([])).toEqual([])
    expect(stepsContext(Array.from({ length: 32 }, (_, i) => step(`s${i}`, 'active'))).at(-1)).toBe('- and 2 more')
  })
  it('a terminal session is told to read them itself', () => {
    const text = stepsContext([step('open', 'active')], false).join('\n')
    expect(text).toContain('Read where they stand')
    expect(text).not.toContain('with each message you get')
  })
  it('explains for_parent to a step only', () => {
    const of = (parent: ReturnType<typeof step> | null) => taskContext(step('t', 'active') as never, false, { owner: 'lasse', tool: true }, false, parent)
    const text = of(step('p', 'active'))
    expect(text).toContain('## For the main task')
    for (const part of ['read_tree', 'A question is always your user\'s']) expect(text).toContain(part)
    for (const gone of ['blocks_me', 'question (about']) expect(text).not.toContain(gone)
    expect(of(null)).not.toContain('for_parent')
  })
})

describe('an end_turn call with for_parent', () => {
  const deps = (step?: true) => {
    const kept: unknown[] = []
    return { kept, turnOf: async () => ({ ctx: { ...ctx, ...(step ? { step } : {}) }, task: null }), keep: (_id: string, said: unknown) => { kept.push(said) } }
  }
  it('is refused whole on a task that is no step, and recorded on one that is', async () => {
    const none = deps()
    await expect(recordEndTurn(none, 's1', call)).rejects.toThrow('only for a step')
    expect(none.kept).toEqual([])
    await expect(recordEndTurn({ ...none, turnOf: async () => ({ ctx, task: null, unread: true }) }, 's1', call)).rejects.toThrow('could not be read')
    const some = deps(true)
    expect((await recordEndTurn(some, 's1', call)).derived).toEqual(deriveTurn(call, ctx))
  })
})

describe('a step that is closed', () => {
  const closed = (step?: true) => ({ turnOf: async () => ({ ctx: { ...ctx, ...(step ? { step } : {}) }, task: { id: 't', name: 't', open: false } }), keep: () => {} })
  it('cannot ask there, where nobody would see it, and is told what to do; a result alone is taken', async () => {
    for (const asks of [{ questions: ['q?'] }, { failed: 'No access' }, { for_parent: [{ kind: 'question' as const, text: 'q?' }] }]) {
      await expect(recordEndTurn(closed(true), 's1', { result: 'x', ...asks })).rejects.toThrow('reopen it')
    }
    await recordEndTurn(closed(true), 's1', call)
    await recordEndTurn(closed(), 's1', { result: 'x', questions: ['q?'] })
    await recordEndTurn({ ...closed(true), turnOf: async () => ({ ctx: { ...ctx, step: true as const }, task: { id: 't', name: 't', open: true } }) }, 's1', { result: 'x', questions: ['q?'] })
  })
})

describe('whom a step\'s call is read against', () => {
  const of = async (relation: string) => (await createTurnContexts({
    ledger: { get: () => ({ spaceId: null, taskId: 't' }) as never }, spaces: { resolve: () => ({ id: 'main', agent: 'atlas' }) as never },
    brain: () => ({ get: async (path: string) => (path.startsWith('/object') ? { objects: [] } : { id: 't', status: 'active', relations: [{ relation, source_id: 't', target_id: 'p' }] }) }) as never,
    owner: 'lasse',
  }).of('s')).ctx.step
  it('knows a part_of step alone', async () => {
    expect([await of('part_of'), await of('derived_from')]).toEqual([true, undefined])
  })
})

it('a task that is gone is not read as one that could not be read', async () => {
  const of = (status: number) => createTurnContexts({
    ledger: { get: () => ({ spaceId: null, taskId: 't' }) as never }, spaces: { resolve: () => ({ id: 'main', agent: 'atlas' }) as never }, owner: 'lasse',
    brain: () => ({ get: async (path: string) => { if (path.startsWith('/object')) return { objects: [] }; throw Object.assign(new Error('x'), { status }) } }) as never,
  }).of('s')
  expect([(await of(404)).unread, (await of(502)).unread]).toEqual([undefined, true])
})
