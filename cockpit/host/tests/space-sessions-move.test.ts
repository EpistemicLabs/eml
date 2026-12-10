import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { moveSessionChats, type SpaceSession } from '../src/application/agents.js'
import { diskTranscripts } from '../src/infrastructure/session-transcripts.js'

// One session's chat files renamed from one folder into the same place in another (moveSessionChats): what settles a
// switch alpha.1 left half done (application/space-use.ts). Nothing else moves, nothing is copied.

const root = mkdtempSync(join(tmpdir(), 'cockpit-space-sessions-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const put = (file: string, text = 'x') => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }

describe("one session's chats (moveSessionChats)", () => {
  const session: SpaceSession = { sessionId: 's-1', provider: 'claude', providerSessionId: null }
  const from = join(root, 'one', 'from')
  const to = join(root, 'one', 'to')
  beforeEach(() => rmSync(join(root, 'one'), { recursive: true, force: true }))

  it('renames its files and names each move, so it can be taken back; a file the target has stays', () => {
    put(join(from, 'projects', 'p', 's-1.jsonl'), 'chat')
    put(join(from, 'projects', 'q', 's-1.jsonl'), 'chat in q')
    put(join(to, 'projects', 'q', 's-1.jsonl'), 'there already')
    const result = moveSessionChats(diskTranscripts, session, from, to)
    expect(result.moved).toEqual([{ file: join(from, 'projects', 'p', 's-1.jsonl'), from, to }])
    expect(result.kept).toEqual([join(from, 'projects', 'q', 's-1.jsonl')])
    expect(readFileSync(join(to, 'projects', 'p', 's-1.jsonl'), 'utf8')).toBe('chat')
  })

  it('moves nothing without a source, into the same folder, or without a target', () => {
    put(join(from, 'projects', 'p', 's-1.jsonl'), 'chat')
    expect(moveSessionChats(diskTranscripts, session, undefined, to)).toEqual({ moved: [], kept: [] })
    expect(moveSessionChats(diskTranscripts, session, from, from)).toEqual({ moved: [], kept: [] })
    expect(moveSessionChats(diskTranscripts, session, from, undefined)).toEqual({ moved: [], kept: [join(from, 'projects', 'p', 's-1.jsonl')] })
  })
})
