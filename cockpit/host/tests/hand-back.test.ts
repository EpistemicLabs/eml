import { describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { batchMessage, DEFAULT_SETTINGS, journalEntry, planOf, ridingAlong, settingsOf, urgencyOf, type HandBack, type ParentFacts } from '../src/domain/hand-back.js'
import { deriveTurn, handoffBlock, MAIN_TASK, missingOf, readEndTurn, type TurnContext } from '../src/domain/turn-end.js'
import { parseHandoff } from '../src/domain/handoff.js'
import { newestSessionOf } from '../src/domain/own-session.js'
import { HandBackStore } from '../src/hand-back-store.js'

const NOW = Date.parse('2026-11-29T10:00:00Z')
const ago = (s: number) => new Date(NOW - s * 1000).toISOString()
const row = (over: Partial<HandBack> = {}): HandBack => ({
  id: 'h1', spaceId: 'main', parentId: 'p', stepId: 's', stepName: 'Repair links', stepSessionId: 'sess', trigger: 'update', urgency: 'normal', result: 'Repaired.',
  items: [{ kind: 'fact', text: 'The links work again.' }], lastStep: false, createdAt: ago(60), journaledAt: null, state: 'pending', heldSince: null, laterSince: null,
  deliveredAt: null, deliveredTo: null, attempts: 0, ...over,
})
const session = (over: Partial<NonNullable<ParentFacts['session']>> = {}): ParentFacts => ({ session: { running: false, draft: false, inputAt: null, messageAt: null, ...over } })
const plan = (rows: HandBack[], facts: ParentFacts) => planOf(rows, facts, DEFAULT_SETTINGS, NOW)
const ctx: TurnContext = { owner: 'lasse', agent: 'atlas', members: [] }
const step: TurnContext = { ...ctx, parent: { answers: true } }
const read = (for_parent: unknown) => readEndTurn({ result: 'Half done.', for_parent })
const question = { result: 'Half done.', for_parent: [{ kind: 'question' as const, text: 'Rewrite the mail?', blocks_me: true }] }

describe('for_parent', () => {
  it('keeps the typed items, and blocks_me on questions only', () => {
    expect(read([{ kind: 'FACT', text: ' a\n b ', ref: 'x', blocks_me: true }, { kind: 'question', text: 'q?', blocks_me: true }, {}])).toEqual({ ok: true, call: { result: 'Half done.', for_parent: [{ kind: 'fact', text: 'a b', ref: 'x' }, { kind: 'question', text: 'q?', blocks_me: true }] } })
  })
  it('refuses an unknown kind, no text, a long text and too many items', () => {
    const item = { kind: 'fact', text: 'x' }
    for (const bad of [[{ kind: 'idea', text: 'x' }], [{ kind: 'fact' }], [{ kind: 'fact', text: 'x'.repeat(201) }], Array(6).fill(item)]) expect(read(bad).ok).toBe(false)
  })
  it('a question that blocks the step waits on the main task, not on the owner, and is a next trigger', () => {
    expect(deriveTurn(question, step)).toMatchObject({ status: 'done', wait: { who: MAIN_TASK, kind: 'outside', why: 'Rewrite the mail?' } })
    expect(missingOf(question, { taskOpen: true, ctx: step })).toEqual([])
  })
  it('is the owner\'s when nobody there can answer, and beside an ask for them the ask counts', () => {
    expect(deriveTurn(question, { ...ctx, parent: { answers: false } })).toMatchObject({ status: 'question', wait: { who: 'lasse', kind: 'question' } })
    expect(deriveTurn({ ...question, ask: { who: 'lasse', what: 'Sign', kind: 'do' } }, step).wait).toMatchObject({ who: 'lasse', kind: 'do' })
    expect(deriveTurn({ ...question, questions: ['Mine?'] }, step).wait).toMatchObject({ who: 'lasse', kind: 'question' })
  })
  it('is in the step\'s own journal block, which still reads as it did', () => {
    const block = handoffBlock(question, ctx)
    expect(block).toContain('For the main task: question (blocks the step): Rewrite the mail?')
    expect(parseHandoff(block)).toMatchObject({ result: 'Half done.', forUser: [] })
  })
})

describe('how urgent a hand-back is', () => {
  it('follows from what it holds', () => {
    expect(urgencyOf({ trigger: 'failed', items: [] })).toBe('blocking')
    expect(urgencyOf({ trigger: 'update', items: question.for_parent })).toBe('blocking')
    expect(urgencyOf({ trigger: 'update', items: [{ kind: 'question', text: 'q?' }] })).toBe('normal')
    expect(urgencyOf({ trigger: 'closed', items: [], lastStep: true })).toBe('normal')
    expect(urgencyOf({ trigger: 'closed', items: [], dropped: true })).toBe('normal')
    expect(urgencyOf({ trigger: 'closed', items: [] })).toBe('fyi')
  })
})

describe('when it goes out', () => {
  it('wakes an idle session after the settle, and leaves one in a turn alone', () => {
    expect(plan([row()], session())).toEqual({ kind: 'send', limit: false })
    expect(plan([row({ createdAt: ago(4) })], session())).toEqual({ kind: 'wait' })
    expect(plan([row()], session({ running: true }))).toEqual({ kind: 'card', hold: false })
  })
  it('holds while the owner is in the chat: a draft, input in the last minute, their message in the last two', () => {
    for (const facts of [session({ draft: true }), session({ inputAt: NOW - 59_000 }), session({ messageAt: NOW - 119_000 })]) expect(plan([row()], facts)).toEqual({ kind: 'card', hold: true })
    expect(plan([row()], session({ inputAt: NOW - 61_000, messageAt: NOW - 121_000 }))).toEqual({ kind: 'send', limit: false })
  })
  it('at most 5 minutes, a blocking one 90 seconds, and never over a draft', () => {
    const here = session({ inputAt: NOW })
    const blocking = (s: number) => row({ urgency: 'blocking', heldSince: ago(s) })
    expect(plan([row({ heldSince: ago(299) })], here)).toEqual({ kind: 'card', hold: true })
    expect(plan([row({ heldSince: ago(300) })], here)).toEqual({ kind: 'send', limit: true })
    expect(plan([blocking(89)], here)).toEqual({ kind: 'card', hold: true })
    expect(plan([blocking(90)], here)).toEqual({ kind: 'send', limit: true })
    expect(plan([blocking(9000)], session({ draft: true }))).toEqual({ kind: 'card', hold: true })
    // A turn that ran long does not use up the limit: it counts from when it was held back.
    expect(plan([row({ createdAt: ago(900) })], here)).toEqual({ kind: 'card', hold: true })
  })
  it('a plain done starts nothing, with or without a session', () => {
    expect(plan([row({ urgency: 'fyi' })], session())).toEqual({ kind: 'card', hold: false })
    expect(plan([row({ urgency: 'fyi' })], { session: null })).toEqual({ kind: 'none' })
    expect(plan([row()], { session: null })).toEqual({ kind: 'start' })
  })
  it('Later holds it, for half an hour at most', () => {
    expect(plan([row({ laterSince: ago(60) })], session())).toEqual({ kind: 'card', hold: false })
    expect(plan([row({ laterSince: ago(1801) })], session())).toEqual({ kind: 'send', limit: false })
  })
  it('the thresholds are settings; one that makes no sense keeps its default', () => {
    expect(settingsOf({ holdSeconds: 10, inputSeconds: -1, settleSeconds: 'x' })).toEqual({ ...DEFAULT_SETTINGS, holdSeconds: 10 })
    expect(settingsOf(null)).toEqual(DEFAULT_SETTINGS)
  })
})

describe('what the main task reads', () => {
  it('says it is not the user, can arrive twice and how to answer, blocking first', () => {
    const text = batchMessage({ rows: [row(), row({ id: 'h2', urgency: 'blocking', items: question.for_parent })], replyTo: () => 'eml-12345678', openAsk: 'Send it?' })
    expect(text).toMatch(/not from your user/)
    expect(text).toMatch(/can arrive twice/)
    expect(text).toContain('- Question (the step waits on your answer): ')
    expect(text).toContain('To answer, send a message to the step\'s session: eml-12345678')
    expect(text.indexOf('h2')).toBeLessThan(text.indexOf('hand-back h1'))
    expect(text).toContain('You had asked your user this, and they have not answered: "Send it?"')
    expect(text).not.toContain('check its goal')
  })
  it('asks for the goal check once no step is open, and names the task when the step\'s session cannot be messaged', () => {
    const text = ridingAlong({ rows: [row({ lastStep: true, items: question.for_parent })], replyTo: () => null })
    expect(text).toContain('check its goal')
    expect(text).toContain('answer with a note on the step\'s task (s)')
  })
  it('its journal entry is the step\'s result in one line, with every point below it', () => {
    expect(journalEntry(row())).toBe('From step Repair links (s): Repaired. [hand-back h1]\n- Fact: The links work again.')
    expect(journalEntry(row({ trigger: 'closed', result: 'All\nrepaired.', items: [] }))).toBe('From step Repair links (s): closed: All repaired. [hand-back h1]')
    expect(journalEntry(row({ result: 'x'.repeat(600), items: [] }))).toContain(`: ${'x'.repeat(499)}… [hand-back h1]`)
  })
  it('its journal entry keeps each point\'s kind, ref and wait', () => {
    const items: HandBack['items'] = [...row().items, { kind: 'proposal', text: 'Rewrite the mail.', ref: 'draft-2' }, { kind: 'open_point', text: 'b' }, ...question.for_parent]
    expect(journalEntry(row({ trigger: 'failed', items }))).toBe([
      'From step Repair links (s): failed: Repaired. [hand-back h1]',
      '- Fact: The links work again.',
      '- Proposal: Rewrite the mail. (draft-2)',
      '- Open point: b',
      '- Question (the step waits on an answer): Rewrite the mail?',
    ].join('\n'))
  })
})

it('a main task\'s session is its newest open one, a helper\'s too', () => {
  const s = (id: string, createdAt: string, over = {}) => ({ id, taskId: 'p', archived: false, createdAt, parentSessionId: 'mail-job', ...over })
  expect(newestSessionOf([s('old', ago(9)), s('helper', ago(5)), s('away', ago(1), { archived: true }), s('other', ago(1), { taskId: 'x' })], 'p')?.id).toBe('helper')
  expect(newestSessionOf([], 'p')).toBeNull()
})

describe('the store', () => {
  const home = () => mkdtempSync(join(tmpdir(), 'cockpit-hand-backs-'))
  it('keeps its rows over a restart, records one hand-back once, and keeps the settings', () => {
    const dir = home(), file = join(dir, 'hand-backs.json')
    writeFileSync(file, JSON.stringify({ since: ago(9), rows: [], settings: { holdSeconds: 7 } }))
    const a = new HandBackStore(file, NOW)
    expect([a.add(row(), NOW), a.add(row(), NOW)]).toEqual([true, false])
    a.update(['h1'], { state: 'delivered' })
    const b = new HandBackStore(file, NOW)
    expect([b.since, b.settings().holdSeconds, b.rows().map((r) => r.state)]).toEqual([ago(9), 7, ['delivered']])
    rmSync(dir, { recursive: true })
  })
  it('sets an unreadable file aside instead of writing over it', () => {
    const dir = home(), file = join(dir, 'hand-backs.json')
    writeFileSync(file, '{ broken')
    expect(new HandBackStore(file, NOW).rows()).toEqual([])
    expect(readdirSync(dir).sort()).toEqual(['hand-backs.json', `hand-backs.json.unreadable-${NOW}`])
    rmSync(dir, { recursive: true })
  })
})
