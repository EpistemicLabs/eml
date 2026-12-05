import { createHash } from 'node:crypto'

/**
 * Feedback to the makers of EML, as the account service takes it (POST /v1/feedback): the like prompt's two
 * answers from the page, and what a session sends with the send_feedback tool. One reading for both ways in.
 */

export const FEEDBACK_KINDS = ['like', 'dislike', 'bug', 'feature', 'feedback'] as const
export type FeedbackKind = typeof FEEDBACK_KINDS[number]

export interface Feedback {
  kind: FeedbackKind
  text?: string
  diagnostics?: string
}

/** The service takes at most 64 KiB of feedback; a little stays free for the field names and the op_id. */
export const FEEDBACK_MAX_BYTES = 63 * 1024

export type FeedbackRead<K extends FeedbackKind> =
  | { ok: true, feedback: Feedback & { kind: K } }
  | { ok: false, code: 'INVALID_INPUT' | 'TOO_LONG', message: string }

/** Reads feedback: one of `kinds`, text and diagnostics only as strings that say something, within FEEDBACK_MAX_BYTES. */
export function readFeedback<K extends FeedbackKind>(input: Record<string, unknown>, kinds: readonly K[]): FeedbackRead<K> {
  const kind = kinds.find((k) => k === input.kind)
  if (!kind) return { ok: false, code: 'INVALID_INPUT', message: `kind is one of ${kinds.join(', ')}.` }
  const text = typeof input.text === 'string' && input.text.trim() ? input.text : undefined
  const diagnostics = typeof input.diagnostics === 'string' && input.diagnostics.trim() ? input.diagnostics : undefined
  const feedback = { kind, ...(text ? { text } : {}), ...(diagnostics ? { diagnostics } : {}) }
  if (Buffer.byteLength(JSON.stringify(feedback)) > FEEDBACK_MAX_BYTES) {
    return { ok: false, code: 'TOO_LONG', message: 'The feedback is longer than 63 KiB: shorten the text or the diagnostics.' }
  }
  return { ok: true, feedback }
}

/** The namespace of feedback op ids (a UUID of its own, so they never meet another kind of name-based id). */
const FEEDBACK_OP_NAMESPACE = '6f1d3c2e-8a4b-5c7d-9e0f-1a2b3c4d5e6f'

/**
 * The op_id of one approved draft from one session: a name-based UUID (v5) of the session and the draft, so sending
 * the same draft again after a lost answer is the same send, and the service keeps it once.
 */
export function feedbackOpId(sessionId: string, feedback: Feedback): string {
  const name = JSON.stringify([sessionId, feedback.kind, feedback.text ?? '', feedback.diagnostics ?? ''])
  const hash = createHash('sha1').update(Buffer.from(FEEDBACK_OP_NAMESPACE.replace(/-/g, ''), 'hex')).update(name).digest()
  hash[6] = (hash[6] & 0x0f) | 0x50
  hash[8] = (hash[8] & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
