import { describe, it, expect } from 'vitest'
import { formatInZone } from '../src/domain/schedule.js'
import { continuedBrief, NEEDS_GOAL, planModeSwitch, planUndo, readScheduleSpec, type ModeTask } from '../src/domain/mode-switch.js'

const NOW = '2026-11-24T10:00:00.000Z'
const ctx = { agents: ['atlas', 'motti'], now: NOW }
// A task ready to be set autonomous has a name and a goal; its agent is atlas, it works with its owner.
const task = (patch: Partial<ModeTask & { requestedAt?: string }> = {}): ModeTask & { requestedAt?: string } => ({ id: 't1', status: 'active', owner: 'lara', title: 'fix-sync', goal: 'Orders sync', agent: 'atlas', mode: 'with_you', ...patch })

describe('planning a mode switch', () => {
  it('autonomous: writes the mode and the checkpoint (core adds the request), keeps the owner, journals it', () => {
    const r = planModeSwitch(task({ status: 'planned' }), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' }, ctx)
    if (!r.ok) throw new Error(r.refusal)
    expect(r.plan.patch).toEqual({ mode: 'autonomous', checkpoint: 'after' })
    expect(r.plan.patch).not.toHaveProperty('assignee_ids')
    expect(r.plan.patch).not.toHaveProperty('requested_at')
    expect(r.plan.journal).toBe('Autonomous: atlas works on it on its own, checkpoint after; the owner stays.')
    expect(r.plan.session).toBeUndefined()
  })

  it('autonomous keeps the task\'s checkpoint when none is given, and takes after when it has none', () => {
    const kept = planModeSwitch(task({ checkpoint: 'before' }), { mode: 'autonomous', agent: 'atlas' }, ctx)
    if (!kept.ok) throw new Error(kept.refusal)
    expect(kept.plan.patch).toEqual({ mode: 'autonomous' })
    const fresh = planModeSwitch(task(), { mode: 'autonomous', agent: 'motti', fresh: true }, ctx)
    if (!fresh.ok) throw new Error(fresh.refusal)
    expect(fresh.plan.patch).toEqual({ agent: 'motti', mode: 'autonomous', checkpoint: 'after' })
    expect(fresh.plan.journal).toBe('Autonomous: motti works on it on its own, checkpoint after; the owner stays. It starts in a new session (Start fresh).')
  })

  it('with you: on a task with its own session, opens that session, needs no desk and journals it as taken over', () => {
    const r = planModeSwitch(task({ mode: 'autonomous', checkpoint: 'after' }), { mode: 'with_you', agent: 'atlas' }, { ...ctx, ownSession: 's1' })
    if (!r.ok) throw new Error(r.refusal)
    expect(r.plan.patch).toEqual({ mode: 'with_you' })
    expect(r.plan.session).toEqual({ sessionId: 's1' })
    expect(r.plan.journal).toBe('With its owner: taken over in its session. atlas no longer works on it on its own; a turn it is in finishes first.')
    const inDesk = planModeSwitch(task(), { mode: 'with_you', agent: 'atlas', desk: 'Main' }, { ...ctx, ownSession: 's1' })
    if (!inDesk.ok) throw new Error(inDesk.refusal)
    expect(inDesk.plan.session).toEqual({ desk: 'Main', sessionId: 's1' })
  })

  it('with you without a session or a desk only switches: nothing starts', () => {
    const r = planModeSwitch(task({ mode: 'autonomous', checkpoint: 'after', status: 'planned' }), { mode: 'with_you', agent: 'atlas' }, ctx)
    if (!r.ok) throw new Error(r.refusal)
    expect(r.plan.patch).toEqual({ mode: 'with_you' })
    expect(r.plan.session).toBeUndefined()
    expect(r.plan.journal).toBe('With its owner. atlas no longer works on it on its own; a turn it is in finishes first.')
  })

  it('with you in a desk: a session there, a planned task moves to active; a task without a goal or a name may', () => {
    const r = planModeSwitch(task({ status: 'planned' }), { mode: 'with_you', agent: 'atlas', desk: 'Customers' }, ctx)
    if (!r.ok) throw new Error(r.refusal)
    expect(r.plan.session).toEqual({ desk: 'Customers' })
    expect(r.plan.patch).toEqual({ status: 'active' })
    expect(r.plan.journal).toBe('With its owner: working on it with atlas in desk Customers.')
    expect(planModeSwitch(task({ goal: undefined, title: 'session-2026-11-25-2ee4035f' }), { mode: 'with_you', agent: 'atlas', desk: 'Main' }, ctx).ok).toBe(true)
  })

  it('a placeholder task the agent named is ready once it has a goal; a goal or name given with the switch is written', () => {
    expect(planModeSwitch(task({ title: 'session-2026-11-25-2ee4035f', displayTitle: 'Fix the sync' }), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' }, ctx).ok).toBe(true)
    const given = planModeSwitch(task({ goal: undefined, title: 'session-2026-11-25-2ee4035f' }), { mode: 'autonomous', agent: 'atlas', goal: 'It syncs', name: 'Fix the sync' }, ctx)
    if (!given.ok) throw new Error(given.refusal)
    expect(given.plan.patch).toMatchObject({ goal: 'It syncs', display_title: 'Fix the sync', mode: 'autonomous' })
  })

  it('a continued session reads that it asked the carried question itself', () => {
    expect(continuedBrief('Count it?')).toBe('Your question was still open when the owner set this task autonomous: "Count it?". Settle it yourself where you can; ask it again only if only the owner can answer it.')
  })

  it('autonomous on an active task leaves its status alone (status moves forward only)', () => {
    for (const status of ['active', 'planned']) {
      const r = planModeSwitch(task({ status }), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' }, ctx)
      if (!r.ok) throw new Error(r.refusal)
      expect(r.plan.patch).not.toHaveProperty('status')
    }
  })

  it('an open question is never dropped: it goes into the journal and the brief before its wait leaves the task', () => {
    const asked = task({ waitingOn: { who: 'lara', kind: 'question', why: 'Count the 07.11. booking as organic?' } })
    const r = planModeSwitch(asked, { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' }, ctx)
    if (!r.ok) throw new Error(r.refusal)
    expect(r.plan.patch.waits).toBeNull()
    expect(r.plan.carriedQuestion).toBe('Count the 07.11. booking as organic?')
    expect(r.plan.journal).toContain('The open question goes along: "Count the 07.11. booking as organic?"')
    expect(r.plan.brief).toBe('The owner had an open question when this task was set autonomous. Answer or settle it first: "Count the 07.11. booking as organic?"')
  })

  it('every plan that clears an open question carries it (the invariant, over all modes)', () => {
    const asked = task({ waitingOn: { who: 'lara', kind: 'question', why: 'Which list?' } })
    const requests = [
      { mode: 'autonomous', agent: 'atlas', checkpoint: 'before' },
      { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { at: '2026-11-25T09:00:00.000Z', timeZone: 'Asia/Singapore' } },
      { mode: 'with_you', agent: 'atlas', desk: 'Main' },
    ] as const
    for (const req of requests) {
      const r = planModeSwitch(asked, req, ctx)
      if (!r.ok) throw new Error(r.refusal)
      expect(r.plan.patch.waits, req.mode).toBeNull()
      expect(r.plan.journal, req.mode).toContain('Which list?')
      expect(r.plan.brief, req.mode).toContain('Which list?')
    }
  })

  it('a review or an outside wait is not a question: it stays', () => {
    const outside = task({ waitingOn: { who: 'kim', kind: 'outside', why: 'reply to the offer' } })
    const r = planModeSwitch(outside, { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' }, ctx)
    if (!r.ok) throw new Error(r.refusal)
    expect(r.plan.patch).not.toHaveProperty('waits')
    expect(r.plan.carriedQuestion).toBeUndefined()
  })

  it('carries every open question of the owner and leaves the other waits on the task', () => {
    const review = { id: 's2', who: 'lara', kind: 'review', why: 'Review: draft', since: '2026-11-19T09:00:00.000Z', session_id: 's2' }
    const outside = { id: 'kim', who: 'kim', kind: 'outside', why: 'reply' }
    const asked = task({ waits: [
      { id: 's1', who: 'lara', kind: 'question', why: 'Which list?', since: '2026-11-19T08:00:00.000Z', session_id: 's1' },
      review,
      { id: 's3', who: 'lara', kind: 'question', why: 'Which day?', since: '2026-11-19T08:30:00.000Z', session_id: 's3' },
      outside,
    ] })
    const r = planModeSwitch(asked, { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' }, ctx)
    if (!r.ok) throw new Error(r.refusal)
    expect(r.plan.patch.waits).toEqual([review, outside])
    expect(r.plan.carriedQuestion).toBe('Which list? · Which day?')
    expect(r.plan.brief).toContain('Which day?')
  })

  it('autonomous at a time: one time is the task\'s wake-up for its agent, a repeat rule one of its repeating times', () => {
    const once = planModeSwitch(task(), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { at: '2026-11-25T01:00:00.000Z', timeZone: 'Asia/Singapore' } }, ctx)
    if (!once.ok) throw new Error(once.refusal)
    expect(once.plan.patch).toMatchObject({ mode: 'autonomous', checkpoint: 'after' })
    // the wake-up is the agent's: its run starts it then (core gives no start request)
    expect(once.plan.patch.schedule).toEqual({ at: '2026-11-25T01:00:00.000Z', by: 'atlas', time_zone: 'Asia/Singapore' })
    // The journal line is the task's status line on the board: the time as people read it, in the zone it was given in.
    expect(once.plan.journal).toBe(`Autonomous, scheduled: atlas works on it on its own from ${formatInZone(Date.parse('2026-11-25T01:00:00.000Z'), 'Asia/Singapore')} (Asia/Singapore), checkpoint after; the owner stays.`)
    expect(once.plan.journal).not.toMatch(/\d{4}-\d{2}-\d{2}T/)
    const weekly = planModeSwitch(task(), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { cron: '0 9 * * 1', timeZone: 'Asia/Singapore' } }, ctx)
    if (!weekly.ok) throw new Error(weekly.refusal)
    expect(weekly.plan.patch.schedule).toEqual({ crons: ['0 9 * * 1'], time_zone: 'Asia/Singapore' })
    expect(weekly.plan.journal).toBe('Autonomous, scheduled: atlas works on it on its own every Monday at 09:00 (Asia/Singapore), checkpoint after; the owner stays.')
    const odd = planModeSwitch(task(), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { cron: '*/20 8,18 * * *', timeZone: 'UTC' } }, ctx)
    expect(odd.ok && odd.plan.journal).toBe('Autonomous, scheduled: atlas works on it on its own on "*/20 8,18 * * *" (UTC), checkpoint after; the owner stays.')
  })

  it('at a time on a task that has a schedule: a wake-up replaces its wake-up (now the agent\'s) and keeps the repeating times; a repeat rule joins them once', () => {
    const has = task({ agent: 'motti', schedule: { crons: ['0 8 * * *'], at: '2026-11-24T12:00:00.000Z', why: 'Check the reply', by: 'motti', by_session: 's1', time_zone: 'Europe/Berlin' } })
    const once = planModeSwitch(has, { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { at: '2026-11-25T01:00:00.000Z', timeZone: 'Asia/Singapore' } }, ctx)
    if (!once.ok) throw new Error(once.refusal)
    expect(once.plan.patch.agent).toBe('atlas')
    expect(once.plan.patch.schedule).toEqual({ crons: ['0 8 * * *'], at: '2026-11-25T01:00:00.000Z', by: 'atlas', time_zone: 'Europe/Berlin' })
    const bare = task({ schedule: { crons: ['0 8 * * *'] } })
    const woken = planModeSwitch(bare, { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { at: '2026-11-25T01:00:00.000Z', timeZone: 'Asia/Singapore' } }, ctx)
    if (!woken.ok) throw new Error(woken.refusal)
    expect(woken.plan.patch.schedule).toEqual({ crons: ['0 8 * * *'], at: '2026-11-25T01:00:00.000Z', by: 'atlas' })
    const more = planModeSwitch(has, { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { cron: '0 18 * * *', timeZone: 'Europe/Berlin' } }, ctx)
    if (!more.ok) throw new Error(more.refusal)
    expect(more.plan.patch.schedule).toEqual({ crons: ['0 8 * * *', '0 18 * * *'], at: '2026-11-24T12:00:00.000Z', why: 'Check the reply', by: 'motti', by_session: 's1', time_zone: 'Europe/Berlin' })
    const full = task({ schedule: { crons: Array.from({ length: 10 }, (_, i) => `0 ${i} * * *`) } })
    expect(planModeSwitch(full, { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { cron: '0 18 * * *', timeZone: 'UTC' } }, ctx)).toEqual({ ok: false, refusal: 'schedule_invalid' })
  })

  it('a repeating time given in another zone than the task\'s repeating times is refused, by the schedule tool\'s rule', () => {
    const berlin = task({ schedule: { crons: ['0 8 * * *'], time_zone: 'Europe/Berlin' } })
    const cron = (t: ModeTask, timeZone: string) => planModeSwitch(t, { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { cron: '0 18 * * *', timeZone } }, ctx)
    expect(cron(berlin, 'Asia/Singapore')).toEqual({ ok: false, refusal: 'schedule_zone', message: 'Times of this task are in Europe/Berlin, and this one was given in Asia/Singapore: give it in Europe/Berlin.' })
    expect(cron(berlin, 'Europe/Berlin').ok).toBe(true)
  })

  it('the schedule is the task\'s: autonomous now and with you leave it untouched, and say it stays', () => {
    const schedule = { crons: ['0 8 * * *'], at: '2026-11-26T09:00:00.000Z', by: 'motti', time_zone: 'Europe/Berlin' }
    const has = task({ agent: 'motti', mode: 'autonomous', checkpoint: 'after', schedule })
    const now = planModeSwitch(has, { mode: 'autonomous', agent: 'atlas', checkpoint: 'none' }, ctx)
    if (!now.ok) throw new Error(now.refusal)
    // autonomous already, and on its repeating times: they start it, so no new start request
    expect(now.plan.patch).toEqual({ agent: 'atlas', checkpoint: 'none' })
    // autonomous already without a schedule: a new start request
    const again = planModeSwitch(task({ mode: 'autonomous', checkpoint: 'after' }), { mode: 'autonomous', agent: 'atlas' }, ctx)
    expect(again.ok && again.plan.patch).toEqual({ start: true })
    const back = planModeSwitch(has, { mode: 'with_you', agent: 'motti', desk: 'Main' }, ctx)
    if (!back.ok) throw new Error(back.refusal)
    expect(back.plan.patch).toEqual({ mode: 'with_you' })
    expect(back.plan.journal).toBe('With its owner: working on it with motti in desk Main. motti no longer works on it on its own; a turn it is in finishes first. Its schedule stays.')
  })

  it.each([
    ['a closed task', task({ status: 'resolved' }), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' }, ctx, 'task_closed', undefined],
    ['an agent of another space', task(), { mode: 'autonomous', agent: 'scout', checkpoint: 'after' }, ctx, 'agent_not_in_space', undefined],
    ['autonomous on a task without a goal', task({ goal: undefined }), { mode: 'autonomous', agent: 'atlas' }, ctx, 'needs_goal', NEEDS_GOAL],
    ['autonomous at a time on a task without a goal', task({ goal: '  ' }), { mode: 'autonomous', agent: 'atlas', schedule: { at: '2026-11-25T09:00:00.000Z', timeZone: 'UTC' } }, ctx, 'needs_goal', NEEDS_GOAL],
    ['autonomous on a placeholder task', task({ title: 'session-2026-11-25-2ee4035f' }), { mode: 'autonomous', agent: 'atlas' }, ctx, 'not_ready', undefined],
    ['autonomous on another member\'s task in a shared space', task({ owner: 'dominik' }), { mode: 'autonomous', agent: 'atlas' }, { ...ctx, me: 'lara', shared: true }, 'not_owner', 'Only dominik sets their task autonomous.'],
  ] as const)('refuses %s', (_label, t, req, c, refusal, message) => {
    expect(planModeSwitch(t, req as never, c)).toEqual({ ok: false, refusal, ...(message ? { message } : {}) })
  })

  it('lets the owner, and anyone in a space that is not shared, set it autonomous; with you is anyone\'s', () => {
    expect(planModeSwitch(task(), { mode: 'autonomous', agent: 'atlas' }, { ...ctx, me: 'lara', shared: true }).ok).toBe(true)
    expect(planModeSwitch(task({ owner: 'dominik' }), { mode: 'autonomous', agent: 'atlas' }, { ...ctx, me: 'lara', shared: false }).ok).toBe(true)
    expect(planModeSwitch(task({ owner: 'dominik', mode: 'autonomous' }), { mode: 'with_you', agent: 'atlas' }, { ...ctx, me: 'lara', shared: true }).ok).toBe(true)
  })
})

describe('planning the undo', () => {
  it('puts the mode, the checkpoint, the schedule, the open question and the status back and journals it', () => {
    const before = task({ checkpoint: 'before', waitingOn: { who: 'lara', kind: 'question', why: 'Which list?' } })
    expect(planUndo(before)).toEqual({
      patch: { mode: 'with_you', agent: 'atlas', checkpoint: 'before', schedule: null, waits: [{ id: 'waiting_on', who: 'lara', kind: 'question', why: 'Which list?' }], status: 'active' },
      journal: 'Mode switch undone; the task is back as it was.',
    })
    // an autonomous task comes back with its request as it was
    expect(planUndo(task({ mode: 'autonomous', checkpoint: 'after', requestedAt: NOW, status: 'planned' })).patch)
      .toEqual({ mode: 'autonomous', agent: 'atlas', checkpoint: 'after', requested_at: NOW, schedule: null, waits: null, status: 'planned' })
  })

  it('undoes autonomous at a time: the wake-up it set goes, the schedule the task had before comes back', () => {
    const before = task({ schedule: { crons: ['0 8 * * *'], time_zone: 'UTC' } })
    expect(planUndo(before).patch).toMatchObject({ mode: 'with_you', schedule: { crons: ['0 8 * * *'], time_zone: 'UTC' } })
    expect(planUndo(task()).patch.schedule).toBeNull()
  })
})

describe('the agent CLI a switch to autonomous names', () => {
  const ok = (t: ModeTask, req: Parameters<typeof planModeSwitch>[1]) => {
    const planned = planModeSwitch(t, req, ctx)
    if (!planned.ok) throw new Error(planned.refusal)
    return planned.plan
  }
  it('writes the provider when the switch changes it, and says so in the journal', () => {
    const plan = ok(task(), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', provider: 'codex' })
    expect(plan.patch.provider).toBe('codex')
    expect(plan.journal).toContain('Its runs use codex.')
  })
  it('clears it with null, and leaves one that does not change or that it does not know', () => {
    expect(ok(task({ provider: 'qwen' }), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', provider: null }).patch.provider).toBeNull()
    expect(ok(task({ provider: 'codex' }), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', provider: 'codex' }).patch).not.toHaveProperty('provider')
    expect(ok(task(), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', provider: 'gpt' }).patch).not.toHaveProperty('provider')
    expect(ok(task(), { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' }).patch).not.toHaveProperty('provider')
  })
  it('the undo puts the provider back; a command stored before schema 26 leaves it', () => {
    expect(planUndo(task({ provider: null })).patch.provider).toBeNull()
    expect(planUndo(task({ provider: 'codex' })).patch.provider).toBe('codex')
    expect(planUndo(task()).patch).not.toHaveProperty('provider')
  })
})

describe('a repeating time too close to another of the task', () => {
  it('is refused, naming the other', () => {
    const t = task({ schedule: { crons: ['*/5 * * * *'], time_zone: 'UTC' } })
    const r = planModeSwitch(t, { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { cron: '2-59/5 * * * *', timeZone: 'UTC' } }, ctx)
    expect(r).toMatchObject({ ok: false, refusal: 'schedule_invalid', message: expect.stringContaining('"*/5 * * * *"') })
  })
})

describe('a switch\'s schedule as the page sends it', () => {
  const now = Date.parse(NOW)
  const limits = { minGapMs: 5 * 60_000, maxAheadMs: 366 * 24 * 60 * 60_000 }
  it('reads one time in its zone as an instant, and a repeat rule as it is; what the page sent before (until the goal, the session choice) is left out', () => {
    expect(readScheduleSpec({ at: '2026-11-25T09:00', timeZone: 'Asia/Singapore' }, now, limits)).toEqual({ at: '2026-11-25T01:00:00.000Z', timeZone: 'Asia/Singapore' })
    expect(readScheduleSpec({ at: '2026-11-25T09:00:00Z', timeZone: 'Asia/Singapore' }, now, limits)).toEqual({ at: '2026-11-25T09:00:00.000Z', timeZone: 'Asia/Singapore' })
    expect(readScheduleSpec({ cron: '0 9 * * 1', timeZone: 'UTC', untilGoal: true, session: 'resume' }, now, limits)).toEqual({ cron: '0 9 * * 1', timeZone: 'UTC' })
  })
  it('is none without a zone or a time, or with both a time and a rule', () => {
    expect(readScheduleSpec(undefined, now, limits)).toBeUndefined()
    expect(readScheduleSpec({ at: '2026-11-25T09:00' }, now, limits)).toBeUndefined()
    expect(readScheduleSpec({ timeZone: 'UTC' }, now, limits)).toBeUndefined()
    expect(readScheduleSpec({ timeZone: 'UTC', at: '2026-11-25T09:00', cron: '0 9 * * 1' }, now, limits)).toBeUndefined()
  })
  it('says what is wrong with a time, a rule or a zone', () => {
    expect(readScheduleSpec({ at: 'tomorrow', timeZone: 'UTC' }, now, limits)).toEqual({ error: 'at: "tomorrow" is not a date and time; write it like 2026-11-13T10:00 (read in UTC)' })
    expect(readScheduleSpec({ at: '2026-11-24T09:00', timeZone: 'UTC' }, now, limits)).toMatchObject({ error: expect.stringContaining('has passed') })
    expect(readScheduleSpec({ at: '2028-11-24T09:00', timeZone: 'UTC' }, now, limits)).toEqual({ error: 'at: at most a year ahead' })
    expect(readScheduleSpec({ cron: '0 9 * *', timeZone: 'UTC' }, now, limits)).toEqual({ error: 'cron: cron needs five fields: minute hour day-of-month month day-of-week' })
    expect(readScheduleSpec({ cron: '*/4 * * * *', timeZone: 'UTC' }, now, limits)).toEqual({ error: 'that cron fires every 4 min; at most every 5 min' })
    expect(readScheduleSpec({ cron: '*/5 * * * *', timeZone: 'UTC' }, now, limits)).toEqual({ cron: '*/5 * * * *', timeZone: 'UTC' })
    expect(readScheduleSpec({ cron: '0 9 * * 1', timeZone: 'Mars/Olympus' }, now, limits)).toMatchObject({ error: expect.stringContaining('unknown time zone') })
  })
})
