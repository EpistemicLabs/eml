import { describe, it, expect } from 'vitest'
import { handoffBlock, handoffEntry, handoffEntryOf } from '../src/domain/turn-end.js'
import { parseHandoff } from '../src/domain/handoff.js'
import { latestResultOf } from '../src/domain/step-tree.js'
import { reopenedAt, journalEndsWith } from '../src/application/task-router.js'
import { standingOf } from '../src/application/session-task.js'

// Brain schema 29 (the journal): the cockpit writes a handoff as an entry of kind handoff with its parts, and reads
// changes by their field, not their words.

const ctx = { owner: 'lara', user: 'lara', agent: 'atlas', members: ['lara', 'atlas'] }

describe('the journal of schema 29 in the cockpit', () => {
  it('a call\'s handoff entry: the block\'s lines without the heading, its kind, its parts', () => {
    const call = { result: 'Mail sent', checked: 'the address', claimed: 'it arrived', questions: ['Send it again?'] }
    const entry = handoffEntry(call, ctx)
    expect(entry).toEqual({
      kind: 'handoff',
      text: handoffBlock(call, ctx).split('\n').slice(1).join('\n'),
      data: { result: 'Mail sent', checked: 'the address', claimed: 'it arrived', questions: ['[lara] Send it again?'] },
    })
  })

  it('a block a session wrote: its lines and the parts read from them', () => {
    const entry = handoffEntryOf(parseHandoff('Done.\n\n### Handoff\nResult: Draft ready\nChecked: the build')!)
    expect(entry).toEqual({ kind: 'handoff', text: 'Result: Draft ready\nChecked: the build', data: { result: 'Draft ready', checked: 'the build' } })
  })

  it('the latest result comes from a handoff\'s parts; one from before 29 from its words', () => {
    expect(latestResultOf({ latest_result: { text: 'Result: x', at: 'a', note_kind: 'handoff', data: { result: 'from the parts' } } })).toEqual({ text: 'from the parts', at: 'a' })
    expect(latestResultOf({ latest_result: { text: '### Handoff\nResult: from the words', at: 'b' } })).toEqual({ text: 'from the words', at: 'b' })
    expect(latestResultOf({ latest_result: { text: 'x', at: 'c', note_kind: 'handoff', data: { result: 'r', failed: 'it broke' } } })).toEqual({ text: 'Failed: it broke', at: 'c' })
  })

  it('a reopen and the waits bookkeeping are read by field', () => {
    expect(reopenedAt({ entries: [{ kind: 'change', at: 't1', text: 'reopened (active)', field: 'reopened' } as never] })).toBe('t1')
    expect(reopenedAt({ entries: [{ kind: 'change', at: 't1', text: 'reopened (active)', field: null } as never] })).toBeNull()
    const note = { kind: 'note', at: 't', text: 'a' }
    expect(journalEndsWith({ entries: [note, { kind: 'change', at: 't', text: 'anything', field: 'waits' }, { kind: 'change', at: 't', text: 'x', field: 'waiting_on' }] }, 'a')).toBe(true)
    expect(journalEndsWith({ entries: [note, { kind: 'change', at: 't', text: 'waits → none', field: 'priority' }] }, 'a')).toBe(false)
  })

  it('the task block carries where the task stands: its newest handoff, by its parts; one from before 29 by its words', () => {
    const entries = [
      { kind: 'note', note_kind: 'handoff', at: '2026-12-10T08:00:00.000Z', text: 'old', data: { result: 'older result' } },
      { kind: 'note', note_kind: 'progress', at: '2026-12-11T07:00:00.000Z', text: 'a progress note' },
      { kind: 'note', note_kind: 'handoff', at: '2026-12-11T08:00:00.000Z', text: 'x', data: { result: 'built it', decided: 'keep A', ask: '[lara] review · review', check: 'none', questions: ['[lara] ship?'] } },
    ]
    expect(standingOf({ entries })).toEqual([
      'Where it stands — its newest handoff (2026-12-11 08:00 UTC):',
      '- Result: built it', '- Decided: keep A', '- Ask: [lara] review · review', '- Check: none', '- Questions: [lara] ship?',
    ])
    expect(standingOf({ entries: [{ kind: 'note', note_kind: 'handoff', at: '2026-12-01T08:00:00.000Z', text: 'session-x\n\n## START HERE\n**WHAT:** w', data: null }] }))
      .toEqual(['Where it stands — its newest handoff (2026-12-01 08:00 UTC):', 'session-x\n\n## START HERE\n**WHAT:** w'])
    expect(standingOf({ entries: [{ kind: 'note', note_kind: 'progress', text: 'x' }] })).toEqual([])
  })
})
