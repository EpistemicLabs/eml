import { describe, expect, it } from 'vitest'
import { recordEndTurn } from '../src/application/record-end-turn.js'
import { stepsContext, taskContext } from '../src/application/session-task.js'
import { createTurnContexts } from '../src/application/turn-context.js'
import { deriveTurn, MAIN_TASK } from '../src/domain/turn-end.js'
import type { HandBack } from '../src/domain/hand-back.js'

const ctx = { owner: 'lasse', agent: 'atlas', members: [] }
const step = (id: string, status: string, properties = {}) => ({ id, title: id, content: '', status, properties })
const row = { id: 'h1', stepId: 'a', stepName: 'Repair links', stepSessionId: 'x', trigger: 'update', urgency: 'normal', result: 'Repaired.', items: [{ kind: 'fact', text: 'They work again.' }], createdAt: '' } as unknown as HandBack
const call = { result: 'x', for_parent: [{ kind: 'fact' as const, text: 'y' }] }

describe('the start context', () => {
  it('lists unread hand-backs, then the steps that wait on the agent, open ones and closed ones with their outcome', () => {
    const text = stepsContext([
      step('done', 'resolved', { outcome: 'Shipped.' }), step('open', 'active', { delegate: 'atlas' }),
      step('asks', 'active', { waits: [{ id: 's', who: MAIN_TASK, kind: 'outside', why: 'Which one?' }] }),
    ], [row]).join('\n')
    const order = ['hand-back h1', 'asks (asks): waits on you: Which one?', 'open (open): active, atlas works on it', 'done (done): done: Shipped.'].map((part) => text.indexOf(part))
    expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]))).toBe(true)
  })
  it('lists nothing for a task without steps, and says when there are more than fit', () => {
    expect(stepsContext([], [])).toEqual([])
    expect(stepsContext(Array.from({ length: 32 }, (_, i) => step(`s${i}`, 'active')), []).at(-1)).toBe('- and 2 more')
  })
  it('explains for_parent to a step only', () => {
    const of = (parent: ReturnType<typeof step> | null) => taskContext(step('t', 'active') as never, false, { owner: 'lasse', tool: true }, false, parent)
    expect(of(step('p', 'active'))).toContain('## For the main task')
    expect(of(null)).not.toContain('for_parent')
  })
})

describe('an end_turn call with for_parent', () => {
  const deps = (parent?: { id: string; answers: boolean }) => {
    const kept: unknown[] = []
    return { kept, turnOf: async () => ({ ctx: { ...ctx, ...(parent ? { parent } : {}) }, task: null }), keep: (_id: string, said: unknown) => { kept.push(said) } }
  }
  it('is refused whole on a task that is no step, and recorded on one that is', async () => {
    const none = deps()
    await expect(recordEndTurn(none, 's1', call)).rejects.toThrow('only for a step')
    expect(none.kept).toEqual([])
    await expect(recordEndTurn({ ...none, turnOf: async () => ({ ctx, task: null, unread: true }) }, 's1', call)).rejects.toThrow('could not be read')
    const some = deps({ id: 'p', answers: true })
    expect((await recordEndTurn(some, 's1', call)).derived).toEqual(deriveTurn(call, ctx))
  })
})

describe('whom a step\'s call is read against', () => {
  const of = async (relation: string, answers: () => Promise<boolean>) => (await createTurnContexts({
    ledger: { get: () => ({ spaceId: null, taskId: 't' }) as never }, spaces: { resolve: () => ({ id: 'main', agent: 'atlas' }) as never },
    brain: () => ({ get: async (path: string) => (path.startsWith('/object') ? { objects: [] } : { id: 't', status: 'active', relations: [{ relation, source_id: 't', target_id: 'p' }] }) }) as never,
    owner: 'lasse', parentAnswers: answers,
  }).of('s')).ctx.parent
  it('names the main task of a part_of step alone; a main task that cannot be read answers nothing', async () => {
    expect(await of('part_of', async () => true)).toEqual({ id: 'p', answers: true })
    expect(await of('part_of', async () => { throw new Error('down') })).toEqual({ id: 'p', answers: false })
    expect(await of('derived_from', async () => true)).toBeUndefined()
  })
})

it('a task that is gone is not read as one that could not be read', async () => {
  const of = (status: number) => createTurnContexts({
    ledger: { get: () => ({ spaceId: null, taskId: 't' }) as never }, spaces: { resolve: () => ({ id: 'main', agent: 'atlas' }) as never }, owner: 'lasse',
    brain: () => ({ get: async (path: string) => { if (path.startsWith('/object')) return { objects: [] }; throw Object.assign(new Error('x'), { status }) } }) as never,
  }).of('s')
  expect([(await of(404)).unread, (await of(502)).unread]).toEqual([undefined, true])
})
