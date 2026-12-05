import { describe, expect, it } from 'vitest'
import { FEEDBACK_KINDS, readFeedback } from '../src/domain/feedback.js'
import { SEND_FEEDBACK_KINDS } from '../src/domain/session-tools.js'

// Feedback as the account service takes it, read the same way from the page's route and the send_feedback tool.
describe('reading feedback', () => {
  it('keeps a known kind, and text and diagnostics only when they say something', () => {
    expect(readFeedback({ kind: 'like', text: '  ', diagnostics: 3 }, FEEDBACK_KINDS)).toEqual({ ok: true, feedback: { kind: 'like' } })
    expect(readFeedback({ kind: 'bug', text: 'It broke', diagnostics: '## Diagnostics' }, FEEDBACK_KINDS))
      .toEqual({ ok: true, feedback: { kind: 'bug', text: 'It broke', diagnostics: '## Diagnostics' } })
  })

  it('refuses a kind outside the ones asked for, and more than 63 KiB', () => {
    expect(readFeedback({ kind: 'rant' }, FEEDBACK_KINDS)).toMatchObject({ ok: false, code: 'INVALID_INPUT' })
    expect(readFeedback({ kind: 'like' }, SEND_FEEDBACK_KINDS)).toEqual({ ok: false, code: 'INVALID_INPUT', message: 'kind is one of bug, feature, feedback.' })
    expect(readFeedback({ kind: 'bug', text: 'x'.repeat(64 * 1024) }, FEEDBACK_KINDS)).toMatchObject({ ok: false, code: 'TOO_LONG' })
  })
})
