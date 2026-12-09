import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { moveSessionChats, moveSpaceSessions, type SpaceSession } from '../src/application/agents.js'
import { diskTranscripts } from '../src/infrastructure/session-transcripts.js'

// A space's chat transcripts follow it to another agent: the ledger says which sessions are the space's, each one's
// CLI files are renamed from one folder set into the same place in the other, nothing else moves, nothing is copied.

const root = mkdtempSync(join(tmpdir(), 'cockpit-space-sessions-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const juno = { claude: join(root, 'juno', 'claude-config'), codex: join(root, 'juno', 'codex-config'), qwen: join(root, 'juno', 'qwen-config') }
const kira = { claude: join(root, 'kira', 'claude-config'), codex: join(root, 'kira', 'codex-config'), qwen: join(root, 'kira', 'qwen-config') }

const put = (file: string, text = 'x') => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }

describe('moving a space\'s sessions between agents', () => {
  let sessions: Array<SpaceSession & { space: string | null }>
  const logins: Array<[string, string | null]> = []
  const deps = () => ({
    sessions: (ledgerKey: string | null) => sessions.filter((s) => s.space === ledgerKey),
    setLogin: (sessionId: string, loginId: string | null) => { logins.push([sessionId, loginId]) },
    transcripts: diskTranscripts,
  })

  beforeEach(() => {
    rmSync(join(root, 'juno'), { recursive: true, force: true })
    rmSync(join(root, 'kira'), { recursive: true, force: true })
    logins.length = 0
    sessions = [
      { sessionId: 's-claude', provider: 'claude', providerSessionId: null, loginId: null, space: 'life' },
      { sessionId: 's-codex', provider: 'codex', providerSessionId: 'c-1', loginId: null, space: 'life' },
      { sessionId: 's-qwen', provider: 'qwen', providerSessionId: 'q-1', loginId: null, space: 'life' },
      { sessionId: 's-other', provider: 'claude', providerSessionId: null, loginId: null, space: 'work' },
    ]
    put(join(juno.claude, 'projects', '-p-life', 's-claude.jsonl'), 'claude chat')
    put(join(juno.claude, 'projects', '-p-life', 's-claude', 'subagents', 'a.jsonl'))
    put(join(juno.claude, 'projects', '-p-work', 's-other.jsonl'), 'other space')
    put(join(juno.codex, 'sessions', '2026', '12', '06', 'rollout-2026-12-06T10-00-00-c-1.jsonl'), 'codex chat')
    put(join(juno.qwen, 'projects', 'abc', 'chats', 'q-1.jsonl'), 'qwen chat')
    put(join(juno.claude, '.credentials.json'), 'secret')
  })

  const own = (configDirs: typeof juno) => () => ({ configDirs, loginId: null })

  it('renames only that space\'s transcripts into the other agent\'s folders, at the same place', () => {
    const result = moveSpaceSessions(deps(), { ledgerKey: 'life' }, own(juno), own(kira))
    expect(result).toEqual({ moved: 4, kept: [] })
    expect(readFileSync(join(kira.claude, 'projects', '-p-life', 's-claude.jsonl'), 'utf8')).toBe('claude chat')
    expect(existsSync(join(kira.claude, 'projects', '-p-life', 's-claude', 'subagents', 'a.jsonl'))).toBe(true)
    expect(readFileSync(join(kira.codex, 'sessions', '2026', '12', '06', 'rollout-2026-12-06T10-00-00-c-1.jsonl'), 'utf8')).toBe('codex chat')
    expect(readFileSync(join(kira.qwen, 'projects', 'abc', 'chats', 'q-1.jsonl'), 'utf8')).toBe('qwen chat')
    expect(existsSync(join(juno.claude, 'projects', '-p-life', 's-claude.jsonl'))).toBe(false)
    // The other space's chat and the sign-in stay where they are; the credentials are never copied.
    expect(existsSync(join(juno.claude, 'projects', '-p-work', 's-other.jsonl'))).toBe(true)
    expect(existsSync(join(juno.claude, '.credentials.json'))).toBe(true)
    expect(existsSync(join(kira.claude, '.credentials.json'))).toBe(false)
    expect(logins).toEqual([])
  })

  it('never overwrites a file the other folder has, and keeps it where it was', () => {
    put(join(kira.claude, 'projects', '-p-life', 's-claude.jsonl'), 'already there')
    const result = moveSpaceSessions(deps(), { ledgerKey: 'life' }, own(juno), own(kira))
    expect(result.kept).toEqual([join(juno.claude, 'projects', '-p-life', 's-claude.jsonl')])
    expect(readFileSync(join(kira.claude, 'projects', '-p-life', 's-claude.jsonl'), 'utf8')).toBe('already there')
    expect(existsSync(join(juno.claude, 'projects', '-p-life', 's-claude.jsonl'))).toBe(true)
  })

  it('records the login whose folders keep a session now: none for an own runtime, the space\'s for a login', () => {
    sessions[0].loginId = 'work'
    put(join(root, 'logins', 'work', 'claude-config', 'projects', '-p-life', 's-claude.jsonl'))
    const work = { claude: join(root, 'logins', 'work', 'claude-config'), codex: '', qwen: '' }
    moveSpaceSessions(deps(), { ledgerKey: 'life' }, (s) => (s.loginId === 'work' ? { configDirs: work, loginId: 'work' } : { configDirs: juno, loginId: null }), own(kira))
    expect(logins).toEqual([['s-claude', null]])
    expect(existsSync(join(kira.claude, 'projects', '-p-life', 's-claude.jsonl'))).toBe(true)
    logins.length = 0
    moveSpaceSessions(deps(), { ledgerKey: 'life' }, own(kira), () => ({ configDirs: juno, loginId: 'home' }))
    expect(logins.map(([id, login]) => [id, login])).toEqual([['s-claude', 'home'], ['s-codex', 'home'], ['s-qwen', 'home']])
  })

  it('leaves a session whose CLI the other agent has no folder for where it is', () => {
    const claudeOnly = () => ({ configDirs: { claude: kira.claude }, loginId: null })
    const result = moveSpaceSessions(deps(), { ledgerKey: 'life' }, own(juno), claudeOnly)
    expect(result.moved).toBe(2)
    expect(result.kept).toEqual([
      join(juno.codex, 'sessions', '2026', '12', '06', 'rollout-2026-12-06T10-00-00-c-1.jsonl'),
      join(juno.qwen, 'projects', 'abc', 'chats', 'q-1.jsonl'),
    ])
  })
})

describe("one session's chats (moveSessionChats, shared by the move to another agent and the space switch)", () => {
  const session: SpaceSession = { sessionId: 's-1', provider: 'claude', providerSessionId: null, loginId: null }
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
