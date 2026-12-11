import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { SessionRef } from '../src/domain/agent-provider.js'
import type { RuntimeEvent, SessionRuntime, SessionRuntimeStart } from '../src/domain/session-runtime.js'
import { fakeOwnRuntime } from './helpers/space-runtime.js'

// Rewinding a Claude chat session (sdk-runtime.ts, rewind-point.ts) against a fake of the SDK's Query: the options a
// start at a rewind point gets, the files' restore as rewindFiles answers it, taking back a queued message
// (cancelAsyncMessage, which the SDK has but does not type), and the CLI refusing a truncating resume.

// paths.ts reads the home at import time — set it before loading the modules.
process.env.EML_COCKPIT_HOME = mkdtempSync(join(tmpdir(), 'cockpit-claude-rewind-test-'))

const sdk = vi.hoisted(() => ({
  options: [] as Array<Record<string, unknown>>,
  /** What the CLI says in the query started next, and what it ends with: nothing (it runs until closed) or an error. */
  messages: [] as unknown[],
  fail: null as string | null,
  rewinds: [] as Array<[string, unknown]>,
  rewindAnswer: { canRewind: true } as Record<string, unknown>,
  cancelled: [] as string[],
  /** What cancelAsyncMessage answers; `missing`: a CLI whose Query has no such call. */
  cancel: true as boolean | 'missing',
}))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Record<string, unknown> }) => {
    sdk.options.push(options)
    let end: () => void = () => {}
    const ended = new Promise<void>((resolve) => { end = resolve })
    const { messages, fail } = sdk
    const query: Record<string, unknown> = {
      async *[Symbol.asyncIterator]() {
        for (const message of messages) yield message
        if (fail) throw new Error(fail)
        await ended
      },
      initializationResult: () => new Promise(() => {}),
      close: () => end(),
      interrupt: async () => {},
      rewindFiles: async (id: string, opts: unknown) => { sdk.rewinds.push([id, opts]); return sdk.rewindAnswer },
    }
    if (sdk.cancel !== 'missing') {
      const answer = sdk.cancel
      query.cancelAsyncMessage = async (id: string) => { sdk.cancelled.push(id); return answer }
    }
    return query
  },
  getSessionMessages: async () => [],
  createSdkMcpServer: () => ({}),
  tool: () => ({}),
}))

let createClaudeSdkRuntimes: typeof import('../src/infrastructure/providers/claude/sdk-runtime.js')['createClaudeSdkRuntimes']
let refusalOf: typeof import('../src/infrastructure/providers/claude/sdk-runtime.js')['refusalOf']
let isUuid: typeof import('../src/infrastructure/providers/claude/sdk-runtime.js')['isUuid']
let transcriptPathFor: typeof import('../src/infrastructure/providers/claude/session-summary.js')['transcriptPathFor']

beforeAll(async () => {
  ;({ createClaudeSdkRuntimes, refusalOf, isUuid } = await import('../src/infrastructure/providers/claude/sdk-runtime.js'))
  ;({ transcriptPathFor } = await import('../src/infrastructure/providers/claude/session-summary.js'))
})

const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const runtimes: SessionRuntime[] = []
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)) }

function start(over: Partial<SessionRuntimeStart> = {}): { runtime: SessionRuntime; events: RuntimeEvent[]; options: Record<string, unknown> } {
  const events: RuntimeEvent[] = []
  const runtime = createClaudeSdkRuntimes().start({
    sessionId: 's1', resume: false, conversationId: null, mode: null, model: null, cwd: '/work', env: {}, address: 'test', attachmentsDir: null,
    launch: { bin: 'claude', args: [], env: {} },
    space: { id: 'space', mcpToken: 't', runtime: fakeOwnRuntime(), files: { mcpConfig: '/m', settings: '/s', emlConfig: '/e' } },
    onEvent: (event) => events.push(event),
    ...over,
  })
  runtimes.push(runtime)
  return { runtime, events, options: sdk.options.at(-1)! }
}

const ids = (options: Record<string, unknown>) => ({
  sessionId: options.sessionId, resume: options.resume, resumeSessionAt: options.resumeSessionAt, resumeDropsTurn: options.resumeDropsTurn,
})

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()))
  Object.assign(sdk, { options: [], messages: [], fail: null, rewinds: [], rewindAnswer: { canRewind: true }, cancelled: [], cancel: true })
})

describe('a start, as the CLI gets it', () => {
  it('always keeps file checkpoints', () => {
    expect(start().options.enableFileCheckpointing).toBe(true)
    expect(start({ resume: true }).options.enableFileCheckpointing).toBe(true)
  })

  it('starts a new conversation under its id, or resumes the stored one at its end', () => {
    expect(ids(start().options)).toEqual({ sessionId: 's1', resume: undefined, resumeSessionAt: undefined, resumeDropsTurn: undefined })
    expect(ids(start({ resume: true, conversationId: 'c1' }).options)).toEqual({ sessionId: undefined, resume: 'c1', resumeSessionAt: undefined, resumeDropsTurn: undefined })
  })

  it('resumes at a rewind point, and names the turn it drops only by a UUID', () => {
    expect(ids(start({ resume: true, rewind: { at: 'a1' } }).options)).toEqual({ sessionId: undefined, resume: 's1', resumeSessionAt: 'a1', resumeDropsTurn: undefined })
    expect(ids(start({ resume: true, rewind: { at: 'a1', dropsTurn: UUID } }).options)).toEqual({ sessionId: undefined, resume: 's1', resumeSessionAt: 'a1', resumeDropsTurn: UUID })
    expect(ids(start({ resume: true, rewind: { at: 'a1', dropsTurn: 'sent-1765000000000-ab12cd34' } }).options).resumeDropsTurn).toBeUndefined()
  })

  it('goes back to before the first message as a new conversation under a new id', () => {
    const { sessionId, resume } = ids(start({ resume: true, conversationId: 'c1', rewind: { at: null } }).options)
    expect(resume).toBeUndefined()
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/)
    expect(sessionId).not.toBe('s1')
    expect(sessionId).not.toBe('c1')
  })

  it('binds the conversation the CLI runs when it is not the one asked for', async () => {
    sdk.messages = [{ type: 'system', subtype: 'init', session_id: 'fresh-1', model: 'm', permissionMode: 'default' }]
    const { events } = start({ resume: true, conversationId: 'c1', rewind: { at: null } })
    await flush()
    expect(events).toContainEqual({ kind: 'conversation', conversationId: 'fresh-1' })
  })

  it('binds nothing when the CLI runs the conversation it was asked for', async () => {
    sdk.messages = [{ type: 'system', subtype: 'init', session_id: 'c1', model: 'm', permissionMode: 'default' }]
    const { events } = start({ resume: true, conversationId: 'c1', rewind: { at: 'a1' } })
    await flush()
    expect(events.filter((event) => event.kind === 'conversation')).toEqual([])
  })

  it('follows a workflow run in the new conversation\'s folder after a rewind to before the first message', async () => {
    sdk.messages = [{
      type: 'user', parent_tool_use_id: null, session_id: '', message: { role: 'user', content: [] },
      tool_use_result: { taskId: 'w1', taskType: 'local_workflow', runId: 'run-1' },
    }]
    const located: Array<() => unknown> = []
    const runtime = createClaudeSdkRuntimes(({ locate }) => { located.push(locate); return { stop: () => {} } }).start({
      sessionId: 's1', resume: true, conversationId: 'c1', rewind: { at: null }, mode: null, model: null, cwd: '/work', env: { CLAUDE_CONFIG_DIR: '/cfg' }, address: 'test', attachmentsDir: null,
      launch: { bin: 'claude', args: [], env: {} },
      space: { id: 'space', mcpToken: 't', runtime: fakeOwnRuntime(), files: { mcpConfig: '/m', settings: '/s', emlConfig: '/e' } },
      onEvent: () => {},
    })
    runtimes.push(runtime)
    await flush()
    const fresh = sdk.options.at(-1)!.sessionId as string
    expect(located).toHaveLength(1)
    expect(String(located[0]())).toContain(join(fresh, 'subagents', 'workflows', 'run-1'))
  })

  it('offers rewind', async () => {
    const { runtime } = start()
    expect(createClaudeSdkRuntimes().rewindPoint).toBeTypeOf('function')
    await runtime.close()
  })
})

describe('the CLI refusing a truncating resume', () => {
  it('is read by its prefix, and nothing that only mentions it', () => {
    expect(refusalOf('Resume rejected by --resume-drops-turn: entry 7 is a queued user message')).toBe('entry 7 is a queued user message')
    expect(refusalOf('Claude Code returned an error result: Resume rejected by --resume-drops-turn: x')).toBeNull()
    expect(refusalOf(undefined)).toBeNull()
    expect(refusalOf('Overloaded')).toBeNull()
  })

  it('names the turn it drops by a UUID only', () => {
    expect(isUuid(UUID)).toBe(true)
    expect(isUuid('sent-1765000000000-ab12cd34')).toBe(false)
  })

  it('is a refusal for the bridge, not an error of the chat, and the process ends as expected', async () => {
    const reason = 'Resume rejected by --resume-drops-turn: entry 7 is a queued user message'
    sdk.messages = [{
      type: 'result', subtype: 'error_during_execution', is_error: true, errors: [reason],
      usage: { input_tokens: 0, output_tokens: 0 },
    }]
    sdk.fail = `Claude Code returned an error result: ${reason}`
    const { events } = start({ resume: true, rewind: { at: 'a1', dropsTurn: UUID } })
    await flush()
    expect(events).toEqual([
      { kind: 'rewind_refused', detail: 'entry 7 is a queued user message' },
      { kind: 'runtime_exit', expected: true },
    ])
  })

  it('leaves any other failed result an error', async () => {
    sdk.messages = [{ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Overloaded'], usage: { input_tokens: 0, output_tokens: 0 } }]
    const { events } = start()
    await flush()
    expect(events).toContainEqual({ kind: 'error', message: 'Overloaded' })
    expect(events.map((event) => event.kind)).not.toContain('rewind_refused')
  })
})

describe('restoring the files', () => {
  it('previews what goes back, without changing anything', async () => {
    sdk.rewindAnswer = { canRewind: true, filesChanged: ['/work/a.ts', '/work/b.ts'], insertions: 12, deletions: 3 }
    const { runtime } = start()
    expect(await runtime.previewFileRestore(UUID)).toEqual({ state: 'changes', files: ['/work/a.ts', '/work/b.ts'], insertions: 12, deletions: 3 })
    expect(sdk.rewinds).toEqual([[UUID, { dryRun: true }]])
  })

  it('says when nothing changed since', async () => {
    sdk.rewindAnswer = { canRewind: true, filesChanged: [], insertions: 0, deletions: 0 }
    const { runtime } = start()
    expect(await runtime.previewFileRestore('sent-1')).toEqual({ state: 'none', files: [], insertions: 0, deletions: 0 })
  })

  it.each(['No file checkpoint found for this message.', 'File rewinding is not enabled.'])('says there is no checkpoint when the CLI answers "%s"', async (error) => {
    sdk.rewindAnswer = { canRewind: false, error }
    const { runtime } = start()
    expect(await runtime.previewFileRestore(UUID)).toEqual({ state: 'unavailable', files: [], insertions: 0, deletions: 0 })
    expect(await runtime.restoreFiles(UUID)).toEqual({ state: 'unavailable', files: [], insertions: 0, deletions: 0 })
  })

  it('restores them for real, and fails with the CLI\'s words', async () => {
    const { runtime } = start()
    sdk.rewindAnswer = { canRewind: true, skippedLinks: 0 }
    expect(await runtime.restoreFiles(UUID)).toEqual({ state: 'none', files: [], insertions: 0, deletions: 0 })
    expect(sdk.rewinds).toEqual([[UUID, undefined]])
    sdk.rewindAnswer = { canRewind: false, error: 'Every file failed to restore.' }
    await expect(runtime.restoreFiles(UUID)).rejects.toThrow('Every file failed to restore.')
  })
})

describe('taking back a queued message', () => {
  it('is the CLI\'s answer whether it was still waiting', async () => {
    const { runtime } = start()
    expect(await runtime.withdraw(UUID)).toBe(true)
    expect(sdk.cancelled).toEqual([UUID])
    sdk.cancel = false
    expect(await start().runtime.withdraw(UUID)).toBe(false)
  })

  it('asks for an update where the CLI cannot do it', async () => {
    sdk.cancel = 'missing'
    const { runtime } = start()
    await expect(runtime.withdraw(UUID)).rejects.toThrow(/Update it/)
  })
})

describe('where a conversation goes on from after a rewind', () => {
  const configDir = mkdtempSync(join(tmpdir(), 'claude-config-'))
  const session = (providerSessionId: string | null): SessionRef => ({
    sessionId: 's1', providerSessionId, projectPath: '/work/project', greeted: null,
    runtime: fakeOwnRuntime({ configDirs: { claude: configDir } }),
  })
  const write = (id: string, entries: object[]) => {
    const file = transcriptPathFor('/work/project', id, configDir)
    mkdirSync(join(file, '..'), { recursive: true })
    // A line that is no JSON is skipped, as a half-written one would be.
    writeFileSync(file, [...entries.map((entry) => JSON.stringify(entry)), '{"type":"user","uuid":'].join('\n') + '\n')
  }
  beforeAll(() => write('c1', [
    { type: 'attachment', uuid: 'x0', parentUuid: null },
    { type: 'user', uuid: 'u1', parentUuid: 'x0', message: { role: 'user', content: 'first' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { role: 'assistant', content: [] } },
    { type: 'user', uuid: 'u2', parentUuid: 'a1', message: { role: 'user', content: 'second' } },
    { type: 'assistant', uuid: 'a2', parentUuid: 'u2', message: { role: 'assistant', content: [] } },
    { type: 'attachment', uuid: 'x2', parentUuid: 'a2' },
    { type: 'user', uuid: 'u3', parentUuid: 'x2', message: { role: 'user', content: 'third' } },
  ]))

  it('is the entry before the message, also when that is an attachment', async () => {
    const runtimes = createClaudeSdkRuntimes()
    expect(await runtimes.rewindPoint!(session('c1'), 'u2')).toEqual({ at: 'a1' })
    expect(await runtimes.rewindPoint!(session('c1'), 'u3')).toEqual({ at: 'x2' })
  })

  it('is a new conversation before the first message, also when what the CLI wrote at the start comes before it', async () => {
    expect(await createClaudeSdkRuntimes().rewindPoint!(session('c1'), 'u1')).toEqual({ at: null })
  })

  it('is a new conversation before a first message that hangs on nothing', async () => {
    write('c2', [{ type: 'user', uuid: 'v1', parentUuid: null, message: { role: 'user', content: 'first' } }])
    expect(await createClaudeSdkRuntimes().rewindPoint!(session('c2'), 'v1')).toEqual({ at: null })
  })

  it('keeps the entry before the message when the transcript does not hold the chain down to its start', async () => {
    // What came before was compacted away or lives in another file: it still came before.
    write('c3', [
      { type: 'attachment', uuid: 'y1', parentUuid: 'gone' },
      { type: 'user', uuid: 'w1', parentUuid: 'y1', message: { role: 'user', content: 'later' } },
    ])
    expect(await createClaudeSdkRuntimes().rewindPoint!(session('c3'), 'w1')).toEqual({ at: 'y1' })
  })

  it('is unknown for a message the conversation does not hold, or a conversation not stored', async () => {
    const runtimes = createClaudeSdkRuntimes()
    expect(await runtimes.rewindPoint!(session('c1'), 'a1')).toBeNull()
    expect(await runtimes.rewindPoint!(session('c1'), 'gone')).toBeNull()
    expect(await runtimes.rewindPoint!(session('never'), 'u1')).toBeNull()
  })
})
