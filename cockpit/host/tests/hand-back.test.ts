import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { batchMessage, DEFAULT_SETTINGS, journalEntry, planOf, settingsOf, type HandBack, type ParentFacts } from '../src/domain/hand-back.js'
import { deriveTurn, handoffBlock, missingOf, readEndTurn, type TurnContext } from '../src/domain/turn-end.js'
import { parseHandoff } from '../src/domain/handoff.js'
import { newestSessionOf } from '../src/domain/own-session.js'
import { HandBackStore } from '../src/hand-back-store.js'

const NOW = Date.parse('2026-11-29T10:00:00Z')
const ago = (s: number) => new Date(NOW - s * 1000).toISOString()
const row = (over: Partial<HandBack> = {}): HandBack => ({
  id: 'h1', spaceId: 'main', parentId: 'p', stepId: 's', stepName: 'Repair links', stepSessionId: 'sess', trigger: 'closed', urgency: 'normal', result: 'Repaired.',
  items: [], lastStep: true, createdAt: ago(60), journaledAt: null, state: 'pending', heldSince: null,
  deliveredAt: null, deliveredTo: null, attempts: 0, ...over,
})
const session = (over: Partial<NonNullable<ParentFacts['session']>> = {}): ParentFacts => ({ session: { running: false, draft: false, inputAt: null, messageAt: null, ...over } })
const plan = (rows: HandBack[], facts: ParentFacts) => planOf(rows, facts, DEFAULT_SETTINGS, NOW)
const ctx: TurnContext = { owner: 'lasse', agent: 'atlas', members: [] }
const step: TurnContext = { ...ctx, step: true }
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
  it('a question that blocks the step is its owner\'s, also beside another ask, and is a next trigger', () => {
    for (const asked of [question, { ...question, for_parent: [{ kind: 'question' as const, text: 'Rewrite the mail?' }] }]) {
      expect(deriveTurn(asked, step)).toMatchObject({ status: 'question', wait: { who: 'lasse', kind: 'question', why: 'Rewrite the mail?' } })
      expect(missingOf(asked, { taskOpen: true, ctx: step })).toEqual([])
    }
    expect(deriveTurn({ ...question, ask: { who: 'lasse', what: 'Sign', kind: 'do', due: '2026-12-03' } }, step).wait).toEqual({ who: 'lasse', kind: 'question', why: 'Rewrite the mail? · lasse: Sign', due: '2026-12-03' })
    expect(missingOf(question, { taskOpen: true, ctx: step })).toEqual([])
    expect(deriveTurn({ ...question, questions: ['Mine?'] }, step).wait).toMatchObject({ who: 'lasse', kind: 'question', why: 'Mine?' })
  })
  it('a step that failed is its owner\'s, whatever else it says', () => {
    expect(deriveTurn({ ...question, failed: 'The host is down' }, step)).toMatchObject({ status: 'failed', wait: { who: 'lasse', kind: 'stopped', why: 'The host is down' } })
  })
  it('is in the step\'s own journal block, which still reads as it did', () => {
    const block = handoffBlock(question, ctx)
    expect(block).toContain('For the main task: question (blocks the step): Rewrite the mail?')
    expect(parseHandoff(block)).toMatchObject({ result: 'Half done.', forUser: [] })
  })
})

describe('when it goes out', () => {
  it('wakes an idle session after the settle, and leaves one in a turn alone', () => {
    expect(plan([row()], session())).toEqual({ kind: 'send', limit: false })
    expect(plan([row({ createdAt: ago(4) })], session())).toEqual({ kind: 'wait', hold: false })
    expect(plan([row()], session({ running: true }))).toEqual({ kind: 'wait', hold: false })
    expect(plan([row()], { session: null })).toEqual({ kind: 'start' })
    expect(plan([row({ urgency: 'fyi' })], session())).toEqual({ kind: 'none' })
  })
  it('holds while the owner is in the chat: a draft, input in the last minute, their message in the last two', () => {
    for (const facts of [session({ draft: true }), session({ inputAt: NOW - 59_000 }), session({ messageAt: NOW - 119_000 })]) expect(plan([row()], facts)).toEqual({ kind: 'wait', hold: true })
    expect(plan([row()], session({ inputAt: NOW - 61_000, messageAt: NOW - 121_000 }))).toEqual({ kind: 'send', limit: false })
  })
  it('at most 5 minutes, and never over a draft', () => {
    const here = session({ inputAt: NOW })
    expect(plan([row({ heldSince: ago(299) })], here)).toEqual({ kind: 'wait', hold: true })
    expect(plan([row({ heldSince: ago(300) })], here)).toEqual({ kind: 'send', limit: true })
    expect(plan([row({ heldSince: ago(9000) })], session({ draft: true }))).toEqual({ kind: 'wait', hold: true })
    // A turn that ran long does not use up the limit: it counts from when it was held back.
    expect(plan([row({ createdAt: ago(900) })], here)).toEqual({ kind: 'wait', hold: true })
  })
  it('the thresholds are settings; one that makes no sense keeps its default', () => {
    expect(settingsOf({ holdSeconds: 10, inputSeconds: -1, settleSeconds: 'x' })).toEqual({ ...DEFAULT_SETTINGS, holdSeconds: 10 })
    expect(settingsOf(null)).toEqual(DEFAULT_SETTINGS)
  })
})

describe('what the main task reads', () => {
  it('says it is not the user, can arrive twice, and asks for the goal check', () => {
    const text = batchMessage({ rows: [row()], openAsk: 'Send it?' })
    for (const part of [/not from your user/, /can arrive twice/, /hand-back h1/, /check its goal/, /not answered: "Send it\?"/]) expect(text).toMatch(part)
    expect(text).not.toContain('you do not become it')
    expect(batchMessage({ rows: [row()], goalOnly: true })).toContain('you do not become it')
  })
  it('its journal entry is the step\'s outcome in one line', () => {
    expect(journalEntry(row({ result: 'All\nrepaired.' }))).toBe('From step Repair links (s): closed: All repaired. [hand-back h1]')
    expect(journalEntry(row({ result: 'x'.repeat(600) }))).toContain(`: ${'x'.repeat(499)}… [hand-back h1]`)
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
  it('rows of an older version that were on their way start nothing: kept on their step, the file before beside it, once', () => {
    const dir = home(), file = join(dir, 'hand-backs.json')
    const older = (id: string, over: object) => ({ ...row({ id, lastStep: false, trigger: 'update', ...over }), laterSince: null, wanted: true })
    const before = JSON.stringify({ since: ago(9), rows: [
      older('unread', {}), older('shown', { state: 'shown', trigger: 'closed', urgency: 'fyi' }), older('given', { state: 'delivered', trigger: 'failed', deliveredTo: 'm', deliveredAt: ago(5) }),
      older('done', { state: 'acked' }), row({ id: 'last' }), row({ id: 'last-given', state: 'delivered' }),
    ] })
    writeFileSync(file, before)
    for (let i = 0; i < 2; i++) {
      expect(new HandBackStore(file, NOW + i).rows().map((r) => [r.id, r.state, r.journaledAt !== null])).toEqual([
        ['unread', 'acked', false], ['shown', 'acked', false], ['given', 'acked', false], ['done', 'acked', false], ['last', 'pending', false], ['last-given', 'delivered', false],
      ])
    }
    expect(readdirSync(dir).sort()).toEqual(['hand-backs.json', 'hand-backs.json.before-steps'])
    expect(readFileSync(join(dir, 'hand-backs.json.before-steps'), 'utf8')).toBe(before)
    rmSync(dir, { recursive: true })
  })
  it('a disk that takes nothing starts the host all the same, and nothing old goes out; the file before goes after two weeks', () => {
    const dir = home(), file = join(dir, 'hand-backs.json')
    writeFileSync(file, JSON.stringify({ since: ago(9), rows: [row({ lastStep: false, trigger: 'update' })] }))
    // A folder in its place: the copy cannot be written there.
    mkdirSync(`${file}.before-steps.tmp`)
    expect(new HandBackStore(file, NOW).rows().map((r) => r.state)).toEqual(['acked'])
    rmSync(`${file}.before-steps.tmp`, { recursive: true })
    new HandBackStore(file, NOW)
    expect(readdirSync(dir)).toContain('hand-backs.json.before-steps')
    new HandBackStore(file, Date.now() + 15 * 24 * 3600_000)
    expect(readdirSync(dir)).not.toContain('hand-backs.json.before-steps')
    rmSync(dir, { recursive: true })
  })
  it('the file before is owner-only, written once, and stays while it is young; the rows of a disk that was full are put away at the next start', () => {
    const dir = home(), file = join(dir, 'hand-backs.json'), kept = `${file}.before-steps`
    const older = (id: string) => JSON.stringify({ since: ago(9), rows: [row({ id, lastStep: false, trigger: 'update' })] })
    writeFileSync(file, older('a'))
    mkdirSync(`${file}.tmp`)
    expect(new HandBackStore(file, NOW).rows()[0].state).toBe('acked')
    expect(readFileSync(file, 'utf8')).toBe(older('a'))
    rmSync(`${file}.tmp`, { recursive: true })
    new HandBackStore(file, NOW)
    expect(JSON.parse(readFileSync(file, 'utf8')).rows[0].state).toBe('acked')
    if (process.platform !== 'win32') expect(statSync(kept).mode & 0o777).toBe(0o600)
    writeFileSync(file, older('b'))
    new HandBackStore(file, Date.now() + 13 * 24 * 3600_000)
    expect(readFileSync(kept, 'utf8')).toBe(older('a'))
    rmSync(dir, { recursive: true })
  })
  it('of a recorded day\'s 58 rows only the last steps\' closes stay, and only they start a turn', () => {
    const day = JSON.parse(readFileSync(new URL('./fixtures/hand-backs-one-day.json', import.meta.url), 'utf8')) as Array<{ main: string; step: string; trigger: HandBack['trigger']; urgency: HandBack['urgency']; lastStep: boolean }>
    const rows = day.map((d, i) => row({ id: `r${i}`, parentId: d.main, stepId: d.step, trigger: d.trigger, urgency: d.urgency, lastStep: d.lastStep }))
    const dir = home(), file = join(dir, 'hand-backs.json')
    writeFileSync(file, JSON.stringify({ since: ago(9), rows }))
    const unread = new HandBackStore(file, NOW).rows().filter((r) => r.state === 'pending')
    const mains = [...new Set(rows.map((r) => r.parentId))]
    const sends = mains.map((m) => plan(unread.filter((r) => r.parentId === m), session())).filter((x) => x.kind === 'send')
    expect([rows.length, unread.length, unread.every((r) => r.lastStep)]).toEqual([58, 5, true])
    expect(sends).toHaveLength(new Set(unread.map((r) => r.parentId)).size)
    rmSync(dir, { recursive: true })
  })
})
