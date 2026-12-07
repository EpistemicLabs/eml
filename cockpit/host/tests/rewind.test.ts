import { describe, expect, it } from 'vitest'
import type { RuntimeEvent } from '../src/domain/session-runtime.js'
import { answeredSince, cutBefore, refusalMessage, restoredOf, restoreNote, retryable, rewindTargets, rewoundNotice, type SentMessage } from '../src/domain/rewind.js'

// What a rewind of a chat goes by (domain/rewind.ts): which messages it can go back to, the conversation without
// them, whether the agent answered one already, and how the agent CLI refuses a truncating resume.

const mine = (id: string, text = id): RuntimeEvent => ({ kind: 'user_message', id, text, queued: false })
const reply = (blockId: string): RuntimeEvent => ({ kind: 'text', blockId, text: 'Done.' })

describe('rewindTargets', () => {
  it('are the user\'s own messages, newest first, without what the cockpit wrote', () => {
    const events: RuntimeEvent[] = [
      mine('u1'), reply('a1'),
      { kind: 'user_message', id: 'c1', text: 'The notes are ready.', queued: false, origin: { kind: 'session', at: 1 } },
      mine('u2'), reply('a2'), mine('u3'),
      { kind: 'history_end' },
    ]
    expect(rewindTargets(events).map((message) => message.id)).toEqual(['u3', 'u2', 'u1'])
  })

  it('names a message once, as the host showed it last', () => {
    expect(rewindTargets([mine('u1', 'first'), mine('u1', 'first, again')])).toEqual([mine('u1', 'first, again')])
  })
})

describe('cutBefore', () => {
  const events: RuntimeEvent[] = [mine('u1'), reply('a1'), mine('u2'), reply('a2'), mine('u3'), { kind: 'history_end' }]

  it('leaves out the message and everything after it, and keeps the end of the history', () => {
    expect(cutBefore(events, 'u2')).toEqual([mine('u1'), reply('a1'), { kind: 'history_end' }])
  })

  it('cuts a live log the same way, without an end of history to keep', () => {
    expect(cutBefore([mine('u1'), reply('a1'), mine('u2')], 'u2')).toEqual([mine('u1'), reply('a1')])
  })

  it('changes nothing for a message it does not hold', () => {
    expect(cutBefore(events, 'gone')).toBe(events)
  })
})

describe('answeredSince', () => {
  it('is false while only the cockpit\'s lines came after the message', () => {
    const events: RuntimeEvent[] = [
      reply('before'), mine('u1'),
      { kind: 'steps_read', id: 'u1', at: 1, count: 2, same: false, lines: ['a'] },
      { kind: 'notice', text: 'Restarted.' },
      { kind: 'activity', state: 'working' },
    ]
    expect(answeredSince(events, 'u1')).toBe(false)
  })

  it.each<[string, RuntimeEvent]>([
    ['a text delta', { kind: 'text_delta', blockId: 'b', delta: 'O' }],
    ['thinking', { kind: 'thinking_delta', blockId: 'b', delta: 'hm' }],
    ['a tool call', { kind: 'tool_call', toolId: 't', name: 'Read', toolKind: 'read', title: 'Read a', input: {} }],
  ])('is true once %s came after it', (_what, event) => {
    expect(answeredSince([mine('u1'), event], 'u1')).toBe(true)
  })

  it('is false for a message it does not hold', () => {
    expect(answeredSince([reply('a1')], 'gone')).toBe(false)
  })
})

describe('restoreNote', () => {
  it('tells the agent that files went back, and to read them again', () => {
    expect(restoreNote(1)).toBe('The user restored 1 file to how it was before an earlier message. Re-read files before relying on them.')
    expect(restoreNote(3)).toBe('The user restored 3 files to how they were before an earlier message. Re-read files before relying on them.')
  })
})

describe('restoredOf', () => {
  it('gives back the text, the files by their upload ids and how many images it had', () => {
    const upload = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const message: RuntimeEvent = {
      kind: 'user_message', id: 'u1', text: 'see', queued: false, images: [{ url: null }, { url: 'x' }],
      files: [
        { name: 'Q1.xlsx', size: 5120, path: `/chat-files/s1/${upload}/Q1.xlsx` },
        { name: 'gone.txt', size: null, path: `/chat-files/s1/${upload}/gone.txt` },
        { name: 'odd.txt', size: 3, path: '/elsewhere/odd.txt' },
      ],
    }
    expect(restoredOf(message)).toEqual({ text: 'see', files: [{ id: upload, name: 'Q1.xlsx', size: 5120 }], images: 2 })
  })
})


describe('restoredOf several messages', () => {
  it('gives them back in order, a blank line apart, with all their files and images', () => {
    const a: SentMessage = { kind: 'user_message', id: 'a', text: 'check December', queued: false, images: [{ url: null }] }
    const b: SentMessage = { kind: 'user_message', id: 'b', text: 'and November', queued: false, images: [{ url: null }] }
    expect(restoredOf(a, b)).toEqual({ text: 'check December\n\nand November', files: [], images: 2 })
  })
})

describe('rewoundNotice', () => {
  it('says where the chat went back to, and how many files came with it', () => {
    expect(rewoundNotice('08:21', true, 0)).toBe('Rewound to before 08:21')
    expect(rewoundNotice('08:21', true, 2)).toBe('Rewound to before 08:21 · 2 files restored')
    expect(rewoundNotice(null, true, 1)).toBe('Rewound to before your message · 1 file restored')
    expect(rewoundNotice('08:21', false, 3)).toBe('Restored 3 files to before 08:21')
  })
})

describe('refusalMessage', () => {
  it('says what happened and what to do', () => {
    expect(refusalMessage('refused')).toBe('Couldn\'t rewind: the agent took in another message during that turn. Nothing changed. Pick an earlier message.')
  })

  it('says the files went back where they did', () => {
    expect(refusalMessage('refused', true)).toBe('Couldn\'t rewind: the agent took in another message during that turn. Pick an earlier message. The files were restored.')
  })

  it('does not claim nothing changed when it can\'t tell', () => {
    expect(refusalMessage('failed')).toBe('Something went wrong during the rewind. Check the chat before you try again.')
    expect(retryable('failed')).toBe(false)
  })

  it('names what can be tried again', () => {
    expect(['busy', 'start_failed', 'refused', 'no_checkpoint'].map((reason) => retryable(reason as Parameters<typeof retryable>[0]))).toEqual([true, true, false, false])
  })
})
