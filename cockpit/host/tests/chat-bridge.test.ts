import { tmpdir } from 'node:os'
import { CockpitMessageStore } from '../src/cockpit-message-store.js'
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import './setup-home.js'
import { GREETING_PROMPT } from '../src/session-greeting.js'
import { ChatBridge, HELPERS_BACK_SETTLE_MS, IDLE_STOP, RESTART_NOTICE, liftNotice, parseAnswer, type ChatContext, takePrompt } from '../src/chat-bridge.js'
import { InMemoryEventStore } from '../src/application/session-events.js'
import { createJournalNews } from '../src/application/journal-news.js'
import type { JournalEntry } from '../src/domain/journal-news.js'
import type { JournalSeen } from '../src/session-ledger.js'
import { SessionHandoff } from '../src/application/session-handoff.js'
import { TurnTracker } from '../src/turn-state.js'
import { PASTE_IMAGES_DIR } from '../src/paste-images.js'
import { ChatFileStore } from '../src/chat-files.js'
import { deriveTurn, reminder, type EndTurn } from '../src/domain/turn-end.js'
import type { ImageInput, PermissionAnswer, RunningCommand, RuntimeEvent, SessionRuntime, SessionRuntimeFactory, SessionRuntimeStart, ToolServer, ToolServerSignIn, StoredEvent, WorkflowWait } from '../src/domain/session-runtime.js'
import type { FileRestore, PendingRewind, RewindPoint } from '../src/domain/rewind.js'
import { claudeStartOptions, type ClaudeStartOptions } from '../src/infrastructure/providers/claude/sdk-runtime.js'
import { createCodexChatRuntimes } from '../src/infrastructure/providers/codex/chat-runtime.js'
import { FakeAppServer, fakeSpawn } from './helpers/fake-app-server.js'
import { withRuntime } from './helpers/space-runtime.js'

/**
 * The bridge against a harness that has nothing to do with Claude: no message ids,
 * no blocks, no permission suggestions. If the port were Claude-shaped this adapter
 * could not exist.
 */
class FakeRuntime implements SessionRuntime {
  sent: string[] = []
  images: ImageInput[][] = []
  answers: Array<[string, PermissionAnswer]> = []
  interrupts = 0
  closed = false
  servers: ToolServer[] = [{ name: 'tools', status: 'connected', error: null, scope: 'user', transport: 'web', toolCount: 2 }]
  serverCalls: string[] = []
  /** The request, and over it what Claude Code's runtime makes of its launch and space: the limits and the environment its CLI gets. */
  readonly start: SessionRuntimeStart & ClaudeStartOptions
  constructor(request: SessionRuntimeStart) { this.start = { ...request, ...claudeStartOptions(request) } }
  /** Its process ended: it says nothing more. */
  exited = false
  emit(event: RuntimeEvent): void { if (event.kind === 'runtime_exit') this.exited = true; this.start.onEvent(event) }
  marked: boolean[] = []
  notedAtSend: boolean[] = []
  onSend?: (id: string) => void
  send(id: string, text: string, images: ImageInput[] = [], marked = false): void { this.sent.push(text); this.images.push(images); this.marked.push(marked); this.onSend?.(id) }
  async interrupt(): Promise<void> { this.interrupts += 1; this.emit({ kind: 'turn_end', reason: 'interrupted' }) }
  answerPermission(requestId: string, answer: PermissionAnswer): void { this.answers.push([requestId, answer]) }
  modes: string[] = []
  models: string[] = []
  stopped: string[] = []
  async setMode(mode: string): Promise<void> {
    if (mode === 'refused') throw new Error('not allowed')
    this.modes.push(mode)
    this.emit({ kind: 'settings', mode })
  }
  async setModel(model: string): Promise<void> { this.models.push(model) }
  efforts: string[] = []
  async setEffort(effort: string): Promise<void> {
    if (effort === 'ultra') throw new Error('not for this model')
    this.efforts.push(effort)
  }
  signInCodes: string[] = []
  async signInToolServer(name: string): Promise<ToolServerSignIn | null> {
    if (name === 'tools') throw new Error('OAuth login is only supported for streamable HTTP servers.')
    if (name === 'signed') return null
    return { url: `https://auth.example.com/${name}`, ...(name === 'linear' ? { takesCode: true } : {}) }
  }
  async finishToolServerSignIn(name: string, code: string): Promise<void> {
    if (code !== 'fake-code') throw new Error('Callback URL not accepted.')
    this.signInCodes.push(`${name}:${code}`)
  }
  async stopAgent(taskId: string): Promise<void> { this.stopped.push(taskId) }
  async toolServers(): Promise<ToolServer[]> { return this.servers }
  async setToolServerEnabled(name: string, enabled: boolean): Promise<void> { this.serverCalls.push(`${name}:${enabled}`) }
  async reconnectToolServer(name: string): Promise<void> {
    this.serverCalls.push(`${name}:reconnect`)
    if (name === 'broken') throw new Error('no route')
    if (name === 'locked') throw new Error('Server status: needs-auth')
  }
  /** What restoring the files to before a message would change, and the messages they were restored to before. */
  preview: FileRestore = { state: 'changes', files: ['/work/a.ts'], insertions: 4, deletions: 1 }
  restored: string[] = []
  async previewFileRestore(): Promise<FileRestore> { return this.preview }
  async restoreFiles(messageId: string): Promise<FileRestore> { this.restored.push(messageId); return { state: 'none', files: [], insertions: 0, deletions: 0 } }
  /** Whether a queued message was still waiting, and those taken back. */
  waiting = true
  withdrawn: string[] = []
  async withdraw(messageId: string): Promise<boolean> { this.withdrawn.push(messageId); return this.waiting }
  async close(): Promise<void> { this.closed = true; this.emit({ kind: 'runtime_exit', expected: true }) }
}

class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  bufferedAmount = 0
  frames: Array<Record<string, unknown>> = []
  closes: string[] = []
  send(raw: string): void { this.frames.push(JSON.parse(raw) as Record<string, unknown>) }
  close(_code: number, reason: string): void { this.closes.push(reason); this.readyState = WebSocket.CLOSED }
  client(frame: object): void { this.emit('message', Buffer.from(JSON.stringify(frame)), false) }
  /** What it got of the log, live (`event`) or as history (`history`), in order. */
  stored(): StoredEvent[] {
    return this.frames.flatMap((f) => (f.type === 'event' ? [{ seq: f.seq as number, event: f.event as RuntimeEvent }] : f.type === 'history' ? f.events as StoredEvent[] : []))
  }
  events(): RuntimeEvent[] { return this.stored().map((one) => one.event) }
  seqs(): number[] { return this.stored().map((one) => one.seq) }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))
const REFUSAL_MS = 20
/** Long enough for a rewind to have started its session again and taken it. */
const rewound = () => new Promise((resolve) => setTimeout(resolve, REFUSAL_MS * 3))

function setup(opts: { announce?: boolean; rewindPoint?: (messageId: string) => Promise<RewindPoint | null>; provider?: 'claude' | 'codex'; chatRuntime?: SessionRuntimeFactory; reportsTurns?: boolean; endTurnTool?: ChatContext['endTurnTool']; transcript?: boolean; history?: RuntimeEvent[] | (() => Promise<RuntimeEvent[]>); runtimeOf?: string; terminalRunning?: boolean; busy?: () => 'working' | 'waiting' | null; handoffBeforeStop?: (id: string) => string | null; turnDone?: ChatContext['turnDone']; worksAlone?: ChatContext['worksAlone']; turnContext?: ChatContext['turnContext']; turnWake?: ChatContext['turnWake']; agent?: string | null; tracker?: TurnTracker; zone?: string; modelsOffered?: ChatContext['modelsOffered']; handBacks?: ChatContext['handBacks']; taskReads?: ChatContext['taskReads']; journalNews?: ChatContext['journalNews']; forgetsUnseen?: boolean; stepsRead?: ChatContext['stepsRead']; presence?: ChatContext['presence']; answered?: ChatContext['answered']; sessionTemp?: ChatContext['sessionTemp']; rediscoverProjectServers?: ChatContext['rediscoverProjectServers']; onSessionEvent?: ChatContext['onSessionEvent']; onPlanUsage?: ChatContext['onPlanUsage']; use?: Record<string, string | null>; launchEnv?: Record<string, string>; envOnly?: readonly string[]; sessionEnv?: Record<string, string>; ownRuntime?: false } = {}) {
  const runtimes: FakeRuntime[] = []
  const factory: SessionRuntimeFactory = {
    workerMode: 'auto',
    ...(opts.reportsTurns ? { reportsTurns: true } : {}),
    ...(opts.forgetsUnseen ? { forgetsUnseen: true } : {}),
    start: (request) => {
      const runtime = new FakeRuntime(request)
      runtimes.push(runtime)
      // A moment after the start, as a process says what it offers.
      if (opts.announce) {
        setTimeout(() => {
          if (runtime.exited) return
          runtime.emit({ kind: 'capabilities', models: [], modes: [], features: ['commands', 'rewind'] })
          runtime.emit({ kind: 'commands', commands: [{ name: 'review', description: '', argumentHint: '', aliases: [] }] })
        }, 0)
      }
      return runtime
    },
    history: async () => (typeof opts.history === 'function' ? opts.history() : opts.history ?? [{ kind: 'history_end' }]),
    rewindPoint: async (_session, messageId) => (opts.rewindPoint ? opts.rewindPoint(messageId) : { at: `before-${messageId}` }),
  }
  const ledgerEntries = new Map<string, { runtime: string; chatMode?: string; chatModel?: string; chatEffort?: string; conversation?: string; pendingRewind?: PendingRewind }>()
  if (opts.runtimeOf) ledgerEntries.set('s1', { runtime: opts.runtimeOf })
  const provider = {
    id: opts.provider ?? 'claude',
    chatRuntime: opts.chatRuntime ?? factory,
    capabilities: {
      chat: opts.provider === 'codex' ? { supported: false, reason: 'This agent has no chat.' } : { supported: true },
      messaging: { supported: true },
    },
    runtime: { problem: () => null, problemHint: '' },
    canResume: () => opts.transcript === true,
    trustProject: () => {},
    launch: () => ({ bin: 'x', args: [], env: { PROVIDER_VAR: '1', CLAUDE_CODE_OAUTH_TOKEN: 'fake-setup-token', ...opts.launchEnv }, ...(opts.envOnly ? { envOnly: opts.envOnly } : {}) }),
  }
  // The space's agent runs in its own runtime: a space without one starts no session (ownRuntime: false shows that).
  const agentId = opts.agent ?? 'cleo'
  const ownProblem: { now: string | null } = { now: null }
  const own = { id: agentId, configDirs: { claude: '/c', codex: '/x', qwen: '/q' }, tempDir: '/t', chrome: false, record: null, problem: () => ownProblem.now }
  const space = withRuntime({
    id: 'main', url: 'u', token: 't', ledgerKey: null, agent: opts.ownRuntime === false ? null : agentId,
    files: { mcpConfig: '/m.json', settings: '/s.json', emlConfig: '/e' },
    registry: { get: () => ({ projectId: 'p1', path: '/work' }) },
    projects: { cached: () => [] },
    ...(opts.use ? { use: opts.use } : {}),
  }, opts.ownRuntime === false ? null : own)
  const turns: Array<[string, string] | [string, string, number]> = []
  const helpers: number[] = []
  const workflows: WorkflowWait[][] = []
  const commands: RunningCommand[][] = []
  const cockpitMessages = new CockpitMessageStore(mkdtempSync(join(tmpdir(), 'cockpit-messages-')))
  const chatFiles = new ChatFileStore(join(realpathSync(mkdtempSync(join(tmpdir(), 'chat-files-'))), 'chat-files'))
  const ctx = {
    cockpitMessages,
    chatFiles,
    ledger: {
      has: (id: string) => ledgerEntries.has(id),
      get: (id: string) => ledgerEntries.get(id),
      ref: (id: string, _projectPath: string | null, runtime: object | null = null) => ({ sessionId: 's1', providerSessionId: ledgerEntries.get(id)?.conversation ?? null, projectPath: null, greeted: null, runtime }),
      setChatSettings: (id: string, patch: { mode?: string; model?: string; effort?: string }) => {
        const entry = ledgerEntries.get(id)
        if (!entry) return
        if (patch.mode) entry.chatMode = patch.mode
        if (patch.model) entry.chatModel = patch.model
        if (patch.effort) entry.chatEffort = patch.effort
      },
      bindProviderSession: (id: string, conversation: string) => { (ledgerEntries.get(id) as { conversation?: string }).conversation = conversation },
      setPendingRewind: (id: string, pending: PendingRewind | null) => {
        const entry = ledgerEntries.get(id)
        if (!entry) return
        if (pending) entry.pendingRewind = pending
        else delete entry.pendingRewind
      },
      recordSpawn: (id: string, _pane?: unknown, _project?: unknown, _provider?: unknown, worker?: boolean, task?: string | null, _space?: unknown, greeted?: boolean) => { if (!ledgerEntries.has(id)) ledgerEntries.set(id, { runtime: 'terminal', ...(greeted ? { greeted: true } : {}) } as never); if (worker) (ledgerEntries.get(id) as unknown as { worker: boolean }).worker = true; if (task) (ledgerEntries.get(id) as unknown as { taskId: string }).taskId = task },
      setRuntime: (id: string, runtime: string) => { (ledgerEntries.get(id) as { runtime: string }).runtime = runtime },
      touch: () => {},
      setAgentTitle: () => {},
      setTurnInFlight: (id: string, inFlight: boolean) => { const entry = ledgerEntries.get(id) as unknown as { inFlight?: boolean } | undefined; if (entry) entry.inFlight = inFlight },
      unarchive: () => {},
      setResult: (id: string, waiting: boolean) => { const entry = ledgerEntries.get(id) as unknown as { result?: boolean } | undefined; if (entry) entry.result = waiting },
      setAttention: (id: string, attention: unknown) => { const entry = ledgerEntries.get(id) as unknown as { attention?: unknown } | undefined; if (entry) entry.attention = attention },
      setUnrouted: (id: string, said: unknown) => { const entry = ledgerEntries.get(id) as unknown as { unrouted?: unknown } | undefined; if (entry) entry.unrouted = said },
    },
    providers: { get: () => provider, forSession: () => provider, default: () => provider },
    spaces: { get: () => space, main: space, resolve: () => space, movedAway: (ledgerSpaceId?: string | null) => (ledgerSpaceId ? `This session moved to ${ledgerSpaceId}. Open it there.` : null) },
    sessionEnv: opts.sessionEnv ?? { COCKPIT_URL: 'http://host' },
    events: new InMemoryEventStore(),
    onTurn: (id: string, state: 'working' | 'done' | 'waiting', settleMs?: number) => {
      turns.push(settleMs ? [id, state, settleMs] : [id, state])
      opts.tracker?.apply({ sessionId: id, state, settleMs })
    },
    onHelpers: (id: string, count: number, waits: WorkflowWait[]) => { helpers.push(count); workflows.push(waits); opts.tracker?.waitOn(id, count, waits) },
    onCommands: (id: string, list: RunningCommand[]) => { commands.push(list); opts.tracker?.commandsOn(id, list) },
    terminalBusy: opts.busy,
    handoffBeforeStop: opts.handoffBeforeStop,
    turnDone: opts.turnDone,
    worksAlone: opts.worksAlone,
    turnContext: opts.turnContext,
    turnWake: opts.turnWake,
    endTurnTool: opts.endTurnTool,
    modelsOffered: opts.modelsOffered,
    handBacks: opts.handBacks,
    taskReads: opts.taskReads ?? { forPrompt: async () => ({ steps: null, news: null }), forget: () => {}, tree: async () => ({ text: '', isError: false }) },
    stepsRead: opts.stepsRead ?? { add: () => {}, insert: (_id, events) => events },
    journalNews: opts.journalNews,
    presence: opts.presence,
    answered: opts.answered,
    sessionTemp: opts.sessionTemp,
    rediscoverProjectServers: opts.rediscoverProjectServers,
    onSessionEvent: opts.onSessionEvent,
    onPlanUsage: opts.onPlanUsage,
    readThread: async (id: string) => ({ text: `Answers of ${id}.`, isError: false }),
    // A fixed moment, so the times in these calls stay ahead of it.
    callTime: () => ({ now: Date.parse('2026-11-25T08:00:00Z'), zone: opts.zone ?? 'UTC' }),
    // A start at a rewind point is taken once no refusal came within this.
    rewindRefusalMs: REFUSAL_MS,
  } as unknown as ChatContext
  const terminal = {
    running: opts.terminalRunning === true,
    ended: 0,
    isRunning(): boolean { return this.running },
    async end(): Promise<void> { this.ended += 1; this.running = false },
  }
  let handoff: SessionHandoff
  const bridge = new ChatBridge(ctx, () => handoff)
  handoff = new SessionHandoff({ terminal, sdk: bridge })
  return { bridge, runtimes, ledgerEntries, turns, helpers, workflows, commands, terminal, handoff, cockpitMessages, chatFiles, space, ownProblem }
}

/** A file attached in the session as the upload route stores it; its upload id and path. */
function attached(chatFiles: ChatFileStore, sessionId: string, name: string, body = 'bytes'): { id: string; path: string } {
  const id = randomUUID()
  const dir = join(chatFiles.ensureDir(sessionId), id)
  mkdirSync(dir)
  writeFileSync(join(dir, name), body)
  return { id, path: join(dir, name) }
}

function connect(bridge: ChatBridge, init: object = {}): FakeSocket {
  const ws = new FakeSocket()
  bridge.attach(ws as unknown as WebSocket)
  ws.client({ type: 'init', paneId: 'pane', projectId: 'p1', sessionId: 's1', ...init })
  return ws
}

describe('the events of a running session', () => {
  it('are handed on as they come, with the session they are of', async () => {
    const seen: unknown[] = []
    const { bridge, runtimes } = setup({ runtimeOf: 'sdk', onSessionEvent: (id, event) => { seen.push([id, event.kind]) } })
    connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'tool_result', toolId: 't-1', status: 'completed', output: '{}' })
    expect(seen).toContainEqual(['s1', 'tool_result'])
  })

  it('looks at its space\'s projects\' servers again as it starts, so its files follow a changed .mcp.json', async () => {
    const asked: string[] = []
    const { bridge, runtimes } = setup({ runtimeOf: 'sdk', rediscoverProjectServers: (spaceId) => { asked.push(spaceId) } })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', id: 'u1', text: 'mine' })
    expect(runtimes).toHaveLength(1)
    expect(asked).toEqual(['main'])
  })

  it('looks at them again as a worker or a session from the sidebar starts', () => {
    const asked: string[] = []
    const { bridge, runtimes } = setup({ rediscoverProjectServers: (spaceId) => { asked.push(spaceId) } })
    expect(bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'do it', title: null, fromSessionId: 'r', createdAt: '' })).toBeNull()
    expect(runtimes).toHaveLength(1)
    expect(asked).toEqual(['main'])
  })

  it('looks at them again as a delivered message resumes a stopped session', async () => {
    const asked: string[] = []
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true, runtimeOf: 'terminal', rediscoverProjectServers: (spaceId) => { asked.push(spaceId) } })
    ;(ledgerEntries.get('s1') as { projectId?: string }).projectId = 'p1'
    ;(bridge as unknown as { ctx: { providers: { forSession: () => unknown } } }).ctx.providers.forSession = (bridge as unknown as { ctx: { providers: { get: () => unknown } } }).ctx.providers.get
    expect(await bridge.deliver('s1', 'first', { origin: 'session' })).toBe('resumed')
    expect(runtimes).toHaveLength(1)
    expect(asked).toEqual(['main'])
  })

  it('a message the cockpit wrote is marked for the view and the runtime, and noted before it goes out', async () => {
    const { bridge, runtimes, cockpitMessages } = setup({ runtimeOf: 'sdk' })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', id: 'u1', text: 'mine' })
    runtimes[0].onSend = (id) => { runtimes[0].notedAtSend.push(cockpitMessages.get('s1', id) !== null) }
    await bridge.deliver('s1', 'The notes are ready.', { origin: 'session' })
    const sent = ws.events().filter((e) => e.kind === 'user_message')
    expect(sent.map((e) => e.kind === 'user_message' && e.origin?.kind)).toEqual([undefined, 'session'])
    expect(runtimes[0].marked).toEqual([false, true])
    expect(runtimes[0].notedAtSend).toEqual([true])
  })

  it('is marked again when the chat is read back, and the user\'s is not', async () => {
    const stored = (id: string): RuntimeEvent => ({ kind: 'user_message', id, text: id, queued: false })
    const { bridge, cockpitMessages } = setup({ runtimeOf: 'sdk', transcript: true, history: [stored('c1'), stored('u1'), { kind: 'history_end' }] })
    cockpitMessages.add('s1', 'c1', { kind: 'schedule', at: 7 })
    const ws = connect(bridge)
    await flush()
    expect(ws.events().filter((e) => e.kind === 'user_message')).toEqual([{ ...stored('c1'), origin: { kind: 'schedule', at: 7 } }, stored('u1')])
  })

  it.each([
    [{ prompt: 'fix the import' }, undefined],
    [{ prompt: 'Work on task t1', promptByCockpit: true }, 'brief'],
    [{ greet: true }, 'notice'],
  ])('a new chat opened with %j starts with a message of %s', async (init, kind) => {
    const { bridge } = setup()
    const ws = connect(bridge, init)
    await flush()
    const first = ws.events().find((e) => e.kind === 'user_message')
    expect(first?.kind === 'user_message' && first.origin?.kind).toBe(kind)
  })

  it('a user\'s text is never marked, whatever it says and whatever id its client gives it', async () => {
    const { bridge, cockpitMessages } = setup({ runtimeOf: 'sdk' })
    cockpitMessages.add('s1', 'mine', { kind: 'slack', at: 1 })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', id: 'mine', text: '[From the cockpit, not from your user: Slack bridge] 3 new answers', origin: { kind: 'slack', at: 1 } })
    await flush()
    const sent = ws.events().filter((e) => e.kind === 'user_message')
    expect(sent).toHaveLength(1)
    expect(sent[0]).not.toHaveProperty('origin')
    expect(sent[0]).not.toMatchObject({ id: 'mine' })
    expect(sent[0]).toMatchObject({ replaces: 'mine' })
  })

  it('its thread_read is its own', async () => {
    const { bridge, runtimes } = setup({ runtimeOf: 'sdk' })
    connect(bridge)
    await flush()
    expect((await runtimes[0].start.readThread?.())?.text).toBe('Answers of s1.')
  })
})

describe('the news of the task\'s journal, with a prompt', () => {
  const entry = (id: string, minute: number): JournalEntry => ({ id, kind: 'note', at: new Date(Date.UTC(2026, 10, 25, 7, minute)).toISOString(), author: 'kim', agent: null, session_id: 'other', text: `Note ${id}.` })
  const opened = async (steps: boolean) => {
    const stored = new Map<string, JournalSeen>()
    const journal: JournalEntry[] = [entry('e0', 0)]
    const news = createJournalNews({ seenOf: (id) => stored.get(id), setSeen: (id, seen) => { stored.set(id, seen) }, zoned: (at) => at })
    const marked: unknown[][] = []
    const reading: { wait?: Promise<void> } = {}
    const made = setup({
      runtimeOf: 'sdk',
      taskReads: {
        forget: () => {}, tree: async () => ({ text: '', isError: false }),
        forPrompt: async (id) => {
          await reading.wait
          const found = news.unseen(id, 't1', journal)
          return { steps: steps ? { text: 'where they stand', count: 1, lines: ['- a'], same: false, at: 7 } : null, news: found ? { taskId: 't1', text: found.text, ids: found.ids } : null }
        },
      },
      journalNews: {
        unseen: (...args) => news.unseen(...args),
        seen: (...args) => { marked.push(['seen', ...args]); news.seen(...args) },
        takeBack: (...args) => { marked.push(['takeBack', ...args]); news.takeBack(...args) },
      },
    })
    Object.assign(made.ledgerEntries.get('s1')!, { taskId: 't1' })
    const ws = connect(made.bridge)
    await flush()
    const onPrompt = async (text?: string) => String((await made.runtimes[0].start.worker?.onPrompt?.(text)) ?? '')
    // The first read sees the journal as it is: what comes after it is news.
    ws.client({ type: 'send', id: 'm0', text: 'start' })
    await onPrompt('start')
    made.runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    return { ...made, ws, journal, marked, reading, onPrompt }
  }
  const linesOf = (ws: { events(): unknown[] }) => ws.events().filter((e) => (e as { kind: string }).kind === 'steps_read')

  it('goes after where the steps stand, and is seen then; the chat shows no line for it', async () => {
    const { ws, journal, marked, onPrompt } = await opened(true)
    journal.push(entry('e1', 1))
    ws.client({ type: 'send', id: 'm1', text: 'hello' })
    const text = await onPrompt('hello')
    expect(text.indexOf('where they stand')).toBeLessThan(text.indexOf('note e1: Note e1.'))
    expect(marked).toEqual([['seen', 's1', 't1', ['e1']]])
    expect(String(await onPrompt('again'))).not.toContain('note e1')
    const plain = await opened(false)
    plain.journal.push(entry('e1', 1))
    plain.ws.client({ type: 'send', id: 'm1', text: 'hello' })
    expect(await plain.onPrompt('hello')).toContain('note e1: Note e1.')
    expect(linesOf(plain.ws)).toEqual([])
  })

  it('the news counts as seen on the task it was read of, also when the session moved meanwhile', async () => {
    let ready = () => {}
    const { ws, journal, marked, reading, runtimes, ledgerEntries, onPrompt } = await opened(false)
    journal.push(entry('e1', 1))
    reading.wait = new Promise<void>((r) => { ready = r })
    ws.client({ type: 'send', id: 'm1', text: 'first' })
    const late = onPrompt('first')
    Object.assign(ledgerEntries.get('s1')!, { taskId: 't2' })
    ready()
    await late
    runtimes[0].start.worker?.onDropped?.('first')
    expect(marked).toEqual([['seen', 's1', 't1', ['e1']], ['takeBack', 's1', 't1', ['e1']]])
  })

  it('a read stopped meanwhile marks nothing', async () => {
    let ready = () => {}
    const { ws, journal, marked, reading, runtimes, onPrompt } = await opened(false)
    journal.push(entry('e1', 1))
    reading.wait = new Promise<void>((r) => { ready = r })
    ws.client({ type: 'send', id: 'm1', text: 'send it' })
    const late = onPrompt('send it')
    runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    ready()
    await late
    expect(marked).toEqual([])
  })

  it('a prompt dropped after it was taken gives its news back, and the next prompt carries it', async () => {
    const { ws, journal, marked, runtimes, onPrompt } = await opened(false)
    journal.push(entry('e1', 1))
    ws.client({ type: 'send', id: 'm1', text: 'first' })
    await onPrompt('first')
    runtimes[0].start.worker?.onDropped?.('first')
    runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    expect(marked).toEqual([['seen', 's1', 't1', ['e1']], ['takeBack', 's1', 't1', ['e1']]])
    ws.client({ type: 'send', id: 'm2', text: 'second' })
    expect(await onPrompt('second')).toContain('note e1: Note e1.')
  })

  it('a compaction does not send it again', async () => {
    const { ws, journal, runtimes, onPrompt } = await opened(false)
    journal.push(entry('e1', 1))
    ws.client({ type: 'send', id: 'm1', text: 'first' })
    expect(await onPrompt('first')).toContain('note e1')
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    runtimes[0].emit({ kind: 'compaction' })
    ws.client({ type: 'send', id: 'm2', text: 'second' })
    expect(await onPrompt('second')).not.toContain('note e1')
  })
})

describe('where a task\'s steps stand, with a prompt', () => {
  const opened = async () => {
    const calls: unknown[][] = []
    const forgotten: string[] = []
    const kept: unknown[] = []
    const reading: { count: number; reject: boolean; wait?: Promise<void> } = { count: 4, reject: false }
    const made = setup({
      runtimeOf: 'sdk', handoffBeforeStop: () => 'write your handoff',
      handBacks: { sessionTurnEnded: (id, how) => { calls.push(['ended', how]) } },
      taskReads: {
        forget: (id) => { forgotten.push(id) }, tree: async () => ({ text: 'The tree.', isError: false }),
        forPrompt: async () => { await reading.wait; if (reading.reject) throw new Error('down'); return { steps: { text: 'where they stand', count: reading.count, lines: ['- a'], same: false, at: 7 }, news: null } },
      },
      stepsRead: { add: (...args) => { kept.push(args) }, insert: (_id, events) => [...events, { kind: 'notice', text: 'put back' }] },
      presence: (_id, _client, seen) => { calls.push(['presence', seen]) }, answered: () => { calls.push(['answered']) },
    })
    Object.assign(made.ledgerEntries.get('s1')!, { taskId: 't1' })
    const ws = connect(made.bridge)
    await flush()
    return { ...made, ws, calls, forgotten, kept, reading, onPrompt: async (text?: string) => (await made.runtimes[0].start.worker?.onPrompt?.(text)) ?? null }
  }
  const lines = (ws: { events(): unknown[] }) => ws.events().filter((e) => (e as { kind: string }).kind === 'steps_read')

  it('takes the presence of a client, and that it is gone', async () => {
    const { ws, calls } = await opened()
    ws.client({ type: 'presence', draft: true, input: 'yes' })
    ws.emit('close')
    expect(calls).toEqual([['presence', { draft: true, input: false }], ['presence', null]])
  })

  it('goes with every prompt, as a line after its message, but not with a reminder or the one before an idle stop', async () => {
    const { ws, bridge, runtimes, onPrompt, kept } = await opened()
    ws.client({ type: 'send', id: 'm1', text: 'hello' })
    expect(await onPrompt('hello')).toContain('where they stand')
    expect(lines(ws)).toEqual([{ kind: 'steps_read', id: 'm1', at: 7, count: 4, same: false, lines: ['- a'] }])
    expect(kept).toEqual([['s1', 'm1', { at: 7, count: 4, same: false, lines: ['- a'] }]])
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    for (const origin of ['session', 'schedule', 'slack', 'hand_back', 'restart'] as const) {
      await bridge.deliver('s1', `from ${origin}`, { origin })
      expect(await onPrompt(`from ${origin}`)).toContain('where they stand')
      runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    }
    await bridge.deliver('s1', 'say where it stands', { origin: 'notice', reminder: true })
    expect(String(await onPrompt('say where it stands'))).not.toContain('where they stand')
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    ws.emit('close')
    bridge.sweepIdle(Date.now() + 61 * 60 * 1000)
    expect(runtimes[0].sent.at(-1)).toBe('write your handoff')
    expect(String(await onPrompt('write your handoff'))).not.toContain('where they stand')
  })

  it('a message typed during a turn gets the line at its own message, also when a background task came first', async () => {
    const { ws, onPrompt } = await opened()
    ws.client({ type: 'send', id: 'm1', text: 'hello' })
    await onPrompt('hello')
    ws.client({ type: 'send', id: 'm2', text: 'send it' })
    expect(await onPrompt('<task-notification>')).toContain('where they stand')
    expect(lines(ws)).toHaveLength(1)
    await onPrompt('send it')
    expect(lines(ws).map((l) => (l as { id: string }).id)).toEqual(['m1', 'm2'])
  })

  it('a command goes as it is, and a read that fails takes nothing from the prompt', async () => {
    const { ws, onPrompt, reading } = await opened()
    ws.client({ type: 'send', id: 'm1', text: '/compact' })
    expect(String(await onPrompt('/compact'))).not.toContain('where they stand')
    ws.client({ type: 'send', id: 'm2', text: 'hello' })
    reading.reject = true
    expect(String(await onPrompt('hello'))).not.toContain('where they stand')
    expect(lines(ws)).toEqual([])
  })

  it('without a task nothing is read, and the prompt stays synchronous', async () => {
    const { ws, runtimes, ledgerEntries } = await opened()
    Object.assign(ledgerEntries.get('s1')!, { taskId: null })
    ws.client({ type: 'send', id: 'm1', text: 'hello' })
    expect(runtimes[0].start.worker?.onPrompt?.('hello')).not.toBeInstanceOf(Promise)
  })

  it('a trimmed prompt, and two that the agent took up as one, get the line at their last message', async () => {
    const { ws, onPrompt } = await opened()
    ws.client({ type: 'send', id: 'm1', text: 'one \n\n' })
    ws.client({ type: 'send', id: 'm2', text: 'two' })
    ws.client({ type: 'send', id: 'm3', text: 'three' })
    await onPrompt('one')
    await onPrompt('two\nthree')
    expect(lines(ws).map((l) => (l as { id: string }).id)).toEqual(['m1', 'm3'])
  })

  it('what it read is forgotten after a compaction, a stopped or failed turn, a new conversation and a crash, not after a good one', async () => {
    const { ws, runtimes, forgotten } = await opened()
    ws.client({ type: 'send', id: 'm1', text: 'hello' })
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect(forgotten).toEqual([])
    const happens: RuntimeEvent[] = [{ kind: 'compaction' }, { kind: 'turn_end', reason: 'interrupted' }, { kind: 'turn_end', reason: 'error' }, { kind: 'conversation_reset', conversationId: 'c2' } as RuntimeEvent, { kind: 'runtime_exit', expected: false }]
    happens.forEach((event, i) => { runtimes[0].emit(event); expect(forgotten).toHaveLength(i + 1) })
  })

  it('are put back after the messages of a conversation that is read back', async () => {
    const { bridge } = setup({ runtimeOf: 'sdk', transcript: true, history: [{ kind: 'user_message', id: 'u1', text: 'a', queued: false }, { kind: 'history_end' }], stepsRead: { add: () => {}, insert: (id, events) => [{ kind: 'notice', text: `reads of ${id}` }, ...events] } })
    const ws = connect(bridge)
    await flush()
    expect(ws.events().filter((e) => ['notice', 'user_message'].includes(e.kind))).toEqual([{ kind: 'notice', text: 'reads of s1' }, { kind: 'user_message', id: 'u1', text: 'a', queued: false }])
  })

  it.each(['read', 'nothing to read', 'failed'] as const)('what else goes with the prompt goes beside it: %s', async (how) => {
    const { ws, onPrompt, reading, bridge, runtimes } = await opened()
    ;(bridge as unknown as { ctx: ChatContext }).ctx.taskReads.forPrompt = async () => {
      if (how === 'failed') throw new Error('down')
      return { steps: how === 'read' ? { text: 'where they stand', count: reading.count, lines: [], same: false, at: 7 } : null, news: null }
    }
    ;(bridge as unknown as { entries: Map<string, { ceilingNote: string | null }> }).entries.get('s1')!.ceilingNote = 'A tool was stopped.'
    ws.client({ type: 'send', id: 'm1', text: 'hello' })
    const text = await onPrompt('hello')
    expect([text?.includes('A tool was stopped.'), text?.includes('where they stand')]).toEqual([true, how === 'read'])
    expect(runtimes).toHaveLength(1)
  })

  it('a read in which nothing changed shows no lines again, unless the chat has not shown these', async () => {
    const { ws, onPrompt, bridge, kept } = await opened()
    let read = { text: 'x', count: 4, lines: ['- a'], same: false, at: 8 }
    ;(bridge as unknown as { ctx: ChatContext }).ctx.taskReads.forPrompt = async () => ({ steps: read, news: null })
    const ask = async (id: string) => { ws.client({ type: 'send', id, text: id }); await onPrompt(id) }
    await ask('m1')
    read = { ...read, same: true }
    await ask('m2')
    // A read for a prompt that is none of the messages has no line.
    read = { ...read, same: false, lines: ['- b'] }
    await onPrompt('<task-notification>')
    read = { ...read, same: true }
    await ask('m3')
    await ask('m4')
    expect(lines(ws).map((l) => { const { id, same, lines } = l as { id: string; same: boolean; lines: string[] }; return [id, same, lines] }))
      .toEqual([['m1', false, ['- a']], ['m2', true, []], ['m3', true, ['- b']], ['m4', true, []]])
    expect(kept.map((k) => (k as unknown[])[1])).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect((kept[1] as unknown[])[2]).toEqual({ at: 8, count: 4, same: true, lines: [] })
  })

  it('a prompt that is none of the messages shows no line, and gets none before a stop', async () => {
    const { ws, onPrompt, bridge, runtimes } = await opened()
    ws.client({ type: 'send', id: 'm1', text: 'hello' })
    await onPrompt('hello')
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    await bridge.deliver('s1', 'say where it stands', { origin: 'notice', reminder: true })
    expect(String(await onPrompt('<task-notification>'))).not.toContain('where they stand')
    expect(lines(ws)).toHaveLength(1)
  })

  it('a crash drops the messages the agent never took up, and at most 51 wait', async () => {
    const { ws, runtimes, bridge } = await opened()
    const prompts = () => (bridge as unknown as { entries: Map<string, { prompts: unknown[] }> }).entries.get('s1')!.prompts
    for (let i = 0; i < 60; i++) ws.client({ type: 'send', id: `m${i}`, text: `t${i}` })
    expect(prompts()).toHaveLength(51)
    const before = prompts()
    expect(before.at(-1)).toMatchObject({ text: 't59' })
    const entry = (bridge as unknown as { entries: Map<string, { prompts: unknown[] }> }).entries.get('s1')!
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    expect(entry.prompts).toEqual([])
  })

  it.each([
    ['its text', ['a', 'b', 'c'], 'b', 'b', ['c']], ['a trimmed text', [' a \n', 'b'], 'a', ' a \n', ['b']], ['a text with space around it', ['a', 'b'], 'a \n', 'a', ['b']],
    ['two joined', ['a', 'b', 'c'], 'a\nb', 'b', ['c']], ['joined ones after another', ['a', 'b ', ' c', 'd'], 'b\nc', ' c', ['d']],
    ['the first of two alike', ['a', 'a'], 'a', 'a', ['a']], ['an image alone before it', ['', 'a'], 'a', 'a', []],
    ['not a part of one', ['ab'], 'a', null, ['ab']], ['none of them', ['a', 'b'], 'x', null, ['a', 'b']],
    ['a run that does not go on', ['a', 'b', 'c'], 'a\nc', null, ['a', 'b', 'c']], ['no text: the oldest', ['a', 'b'], undefined, 'a', ['b']], ['nothing sent', [], undefined, null, []],
  ])('takes the message a prompt is: %s', (_what, texts, text, taken, left) => {
    const prompts = texts.map((t) => ({ text: t }))
    expect([takePrompt(prompts, text)?.text ?? null, prompts.map((p) => p.text)]).toEqual([taken, left])
  })

  it('a message stopped before the agent read it goes with the next one, with what the cockpit had added, and shows no read', async () => {
    let ready = () => {}
    const made = await opened()
    Object.assign(made.ledgerEntries.get('s1')!, { taskId: 't1' })
    const { ws, runtimes, reading, onPrompt } = made
    reading.wait = new Promise<void>((r) => { ready = r })
    ws.client({ type: 'send', id: 'm1', text: 'send it' })
    const late = onPrompt('send it')
    // Claude Code: the turn ends while the hook reads.
    runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    ready()
    await late
    reading.wait = undefined
    expect(lines(ws)).toEqual([])
    // A command goes as it is.
    ws.client({ type: 'send', id: 'c', text: '/compact' })
    expect(String(await onPrompt('/compact'))).not.toContain('send it')
    ws.client({ type: 'send', id: 'm2', text: 'and now?' })
    const next = String(await onPrompt('and now?'))
    expect(next).toContain('stopped, probably before you read it')
    expect(next).toContain('"send it"')
    expect(next).toContain('where they stand')
    ws.client({ type: 'send', id: 'm3', text: 'again' })
    expect(String(await onPrompt('again'))).not.toContain('send it')
  })

  it('a runtime says which message it dropped, read for or not; a reminder is not passed on', async () => {
    const { ws, bridge, runtimes, onPrompt, reading } = await opened()
    reading.wait = new Promise<void>(() => {})
    ws.client({ type: 'send', id: 'm1', text: 'first' })
    void onPrompt('first')
    runtimes[0].start.worker?.onDropped?.('first')
    runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    // It goes with the next one, and stays when that is stopped too.
    ws.client({ type: 'send', id: 'm1b', text: 'between' })
    void onPrompt('between')
    runtimes[0].start.worker?.onDropped?.('between')
    runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    reading.wait = undefined
    ws.client({ type: 'send', id: 'm2', text: 'second' })
    runtimes[0].start.worker?.onDropped?.('second')
    runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    await bridge.deliver('s1', 'say where it stands', { origin: 'notice', reminder: true })
    runtimes[0].start.worker?.onDropped?.('say where it stands')
    runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    ws.client({ type: 'send', id: 'm3', text: 'third' })
    const next = String(await onPrompt('third'))
    expect(next.match(/stopped, probably before you read it/g)).toHaveLength(3)
    expect(next.indexOf('"first"')).toBeLessThan(next.indexOf('"second"'))
    expect(next).not.toContain('say where it stands')
  })

  it('of messages the agent took up as one, each is told when that is stopped, and none from before them', async () => {
    const { ws, runtimes, onPrompt, reading } = await opened()
    ws.client({ type: 'send', id: 'm0', text: 'taken up' })
    ws.client({ type: 'send', id: 'm1', text: 'first' })
    ws.client({ type: 'send', id: 'm2', text: 'second' })
    reading.wait = new Promise<void>(() => {})
    void onPrompt('first\nsecond')
    runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    reading.wait = undefined
    ws.client({ type: 'send', id: 'm3', text: 'third' })
    const next = String(await onPrompt('third'))
    expect(next.indexOf('"first"')).toBeGreaterThan(-1)
    expect(next.indexOf('"first"')).toBeLessThan(next.indexOf('"second"'))
    expect(next).not.toContain('"taken up"')
  })

  it('a message the agent takes up after all is not told beside itself, alone or joined with another', async () => {
    for (const [prompt, told] of [['send it', []], ['send it\nand quickly', []], ['something else', ['send it']], ['do not send it yet', ['send it']]] as const) {
      const { ws, runtimes, onPrompt, reading } = await opened()
      reading.wait = new Promise<void>(() => {})
      ws.client({ type: 'send', id: 'm1', text: 'send it' })
      void onPrompt('send it')
      runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
      reading.wait = undefined
      const text = String(await onPrompt(prompt))
      expect([prompt, ['send it'].filter((t) => text.includes(`"${t}"`))]).toEqual([prompt, told])
    }
  })

  it('what had gone with a prompt that is none of the messages is told again when that is stopped', async () => {
    const { ws, bridge, runtimes, onPrompt } = await opened()
    ;(bridge as unknown as { entries: Map<string, { ceilingNote: string | null }> }).entries.get('s1')!.ceilingNote = 'A tool was stopped.'
    expect(String(await onPrompt('not one of them'))).toContain('A tool was stopped.')
    runtimes[0].start.worker!.onDropped!('not one of them')
    ws.client({ type: 'send', id: 'm1', text: 'next' })
    expect(String(await onPrompt('next'))).toContain('A tool was stopped.')
  })

  it('a message a runtime stopped after it was handed over is told too, once, with what had gone with it', async () => {
    const { ws, runtimes, onPrompt } = await opened()
    const drop = runtimes[0].start.worker!.onDropped!
    ws.client({ type: 'send', id: 'm1', text: 'first' })
    await onPrompt('first')
    drop('first')
    drop('first')
    ws.client({ type: 'send', id: 'm2', text: 'second' })
    expect(String(await onPrompt('second')).match(/"first"/g)).toHaveLength(1)
    drop('second')
    ws.client({ type: 'send', id: 'm3', text: 'third' })
    const next = String(await onPrompt('third'))
    expect(next.indexOf('"first"')).toBeGreaterThan(-1)
    expect(next.indexOf('"first"')).toBeLessThan(next.indexOf('"second"'))
  })

  it('a process that went while a message was read for leaves it for the next one', async () => {
    const { ws, runtimes, onPrompt, reading } = await opened()
    reading.wait = new Promise<void>(() => {})
    ws.client({ type: 'send', id: 'm1', text: 'first' })
    void onPrompt('first')
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    reading.wait = undefined
    ws.client({ type: 'send', id: 'm2', text: 'second' })
    await flush()
    expect(String(await runtimes.at(-1)!.start.worker?.onPrompt?.('second'))).toContain('"first"')
  })

  it('a message taken up after the one before it was stopped is under way, for a host that stops now', async () => {
    const { ws, runtimes, onPrompt, ledgerEntries } = await opened()
    const inFlight = () => (ledgerEntries.get('s1') as { inFlight?: boolean }).inFlight
    ws.client({ type: 'send', id: 'm1', text: 'first' })
    ws.client({ type: 'send', id: 'm2', text: 'second' })
    runtimes[0].start.worker!.onDropped!('first')
    runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    expect(inFlight()).toBe(false)
    await onPrompt('second')
    expect(inFlight()).toBe(true)
  })

  it.each(['ceilingNote', 'liftNote'])('the %s that went with a stopped message goes with the next one, once', async (note) => {
    const { ws, bridge, runtimes, onPrompt } = await opened()
    ;(bridge as unknown as { entries: Map<string, Record<string, unknown>> }).entries.get('s1')![note] = 'A tool was stopped.'
    ws.client({ type: 'send', id: 'm1', text: 'first' })
    await onPrompt('first')
    runtimes[0].start.worker!.onDropped!('first')
    ws.client({ type: 'send', id: 'm2', text: 'second' })
    expect(String(await onPrompt('second')).match(/A tool was stopped\./g)).toHaveLength(1)
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    ws.client({ type: 'send', id: 'm3', text: 'third' })
    expect(String(await onPrompt('third'))).not.toContain('A tool was stopped.')
  })

  it.each(['say where it stands', '/compact'])('a reminder or a command stopped after it was handed over is not passed on: %s', async (text) => {
    const { ws, bridge, runtimes, onPrompt } = await opened()
    if (text.startsWith('/')) ws.client({ type: 'send', id: 'm1', text })
    else await bridge.deliver('s1', text, { origin: 'notice', reminder: true })
    await onPrompt(text)
    runtimes[0].start.worker!.onDropped!(text)
    ws.client({ type: 'send', id: 'm2', text: 'next' })
    expect(String(await onPrompt('next'))).not.toContain(text)
  })

  it.each([['error', false], ['interrupted', true]] as const)('a turn that failed (%s) or whose read did is not told as stopped', async (reason, reject) => {
    const { ws, runtimes, onPrompt, reading } = await opened()
    Object.assign(reading, reject ? { reject } : { wait: new Promise<void>(() => {}) })
    ws.client({ type: 'send', id: 'm1', text: 'first' })
    const read = onPrompt('first')
    if (reject) await read
    runtimes[0].emit({ kind: 'turn_end', reason })
    Object.assign(reading, { reject: false, wait: undefined })
    ws.client({ type: 'send', id: 'm2', text: 'second' })
    expect(String(await onPrompt('second'))).not.toContain('"first"')
  })

  it('a long message that was stopped is told by its first 4000 characters', async () => {
    const { ws, runtimes, onPrompt } = await opened()
    const text = 'x'.repeat(5000)
    ws.client({ type: 'send', id: 'm1', text })
    runtimes[0].start.worker!.onDropped!(text)
    ws.client({ type: 'send', id: 'm2', text: 'next' })
    expect(/"(x+)"/.exec(String(await onPrompt('next')))?.[1]).toHaveLength(4000)
  })

  it('a message stopped after a turn with the same words tells nothing of that turn again', async () => {
    const { ws, bridge, runtimes, onPrompt } = await opened()
    ;(bridge as unknown as { entries: Map<string, { ceilingNote: string | null }> }).entries.get('s1')!.ceilingNote = 'A tool was stopped.'
    ws.client({ type: 'send', id: 'm1', text: 'again' })
    await onPrompt('again')
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    ws.client({ type: 'send', id: 'm2', text: 'again' })
    runtimes[0].start.worker!.onDropped!('again')
    runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    ws.client({ type: 'send', id: 'm3', text: 'next' })
    const next = String(await onPrompt('next'))
    expect(next.match(/"again"/g)).toHaveLength(1)
    expect(next).not.toContain('A tool was stopped.')
  })

  it('a runtime that may forget unseen gets all of it each time', async () => {
    const asked: boolean[] = []
    const start = (forgetsUnseen: boolean) => setup({
      runtimeOf: 'sdk', taskReads: { forget: () => {}, tree: async () => ({ text: '', isError: false }), forPrompt: async (_id, whole) => { asked.push(whole); return { steps: null, news: null } } },
      ...(forgetsUnseen ? { forgetsUnseen } : {}),
    })
    for (const forgets of [true, false]) {
      const made = start(forgets)
      Object.assign(made.ledgerEntries.get('s1')!, { taskId: 't1' })
      const ws = connect(made.bridge)
      await flush()
      ws.client({ type: 'send', id: 'm1', text: 'hello' })
      await made.runtimes[0].start.worker?.onPrompt?.('hello')
    }
    expect(asked).toEqual([true, false])
  })

  it('offers the whole tree', async () => {
    const { runtimes } = await opened()
    expect(await runtimes[0].start.readTree?.()).toEqual({ text: 'The tree.', isError: false })
  })

  it('a message that answers nothing leaves what the session asked', async () => {
    const { bridge, calls, ledgerEntries } = await opened()
    Object.assign(ledgerEntries.get('s1')!, { attention: { kind: 'question' } })
    await bridge.deliver('s1', 'from a step', { origin: 'notice', keepAsk: true })
    expect([calls, (ledgerEntries.get('s1') as never as { attention: unknown }).attention]).toEqual([[], { kind: 'question' }])
    await bridge.deliver('s1', 'from a session', { origin: 'session' })
    expect(calls).toEqual([['answered']])
  })

  it('a turn of such a message that failed or said nothing flags nothing and says so to the router', async () => {
    const ends: unknown[] = []
    const made = setup({ runtimeOf: 'sdk', turnDone: (_id, _text, turn) => ends.push(turn.keepAsk ?? false), worksAlone: async () => true })
    const ws = connect(made.bridge)
    await flush()
    ws.emit('close')
    const entry = made.ledgerEntries.get('s1')! as never as { attention: unknown; inFlight: boolean }
    Object.assign(entry, { attention: { kind: 'question' }, worker: true })
    await made.bridge.deliver('s1', 'from a step', { origin: 'notice', keepAsk: true })
    made.runtimes[0].emit({ kind: 'turn_end', reason: 'error' })
    expect([ends, entry.attention]).toEqual([[true], { kind: 'question' }])
    await made.bridge.deliver('s1', 'from a session', { origin: 'session' })
    made.runtimes[0].emit({ kind: 'turn_end', reason: 'error' })
    expect([ends, (entry.attention as { kind: string }).kind]).toEqual([[true, false], 'failed'])
  })

  it('a crash ends the turn for the ledger too', async () => {
    const { bridge, runtimes, ledgerEntries } = await opened()
    await bridge.deliver('s1', 'go', { origin: 'session' })
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    expect((ledgerEntries.get('s1') as never as { inFlight: boolean }).inFlight).toBe(false)
  })

  it('a reminder\'s turn is no reading of what an earlier turn was given', async () => {
    const { bridge, runtimes, calls } = await opened()
    await bridge.deliver('s1', 'say where it stands', { origin: 'notice', reminder: true })
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect(calls.filter((c) => c[0] === 'ended')).toEqual([['ended', 'error']])
  })

  it('says how each turn ended', async () => {
    const { runtimes, calls, ws } = await opened()
    for (const reason of ['success', 'error', 'interrupted'] as const) {
      ws.client({ type: 'send', id: reason, text: 'go' })
      runtimes[0].emit({ kind: 'turn_end', reason })
    }
    expect(calls.filter((c) => c[0] === 'ended').map((c) => c[1])).toEqual(['success', 'error', 'interrupted'])
  })
})

describe('ChatBridge', () => {
  beforeEach(() => { vi.useRealTimers() })

  it('opens a plain new chat with the greeting when it is on, as in the terminal, and records it', async () => {
    const { bridge, runtimes, ledgerEntries } = setup()
    connect(bridge, { readOnly: true, greet: true })
    await flush()
    expect(runtimes).toHaveLength(1)
    expect(runtimes[0].sent).toEqual([GREETING_PROMPT])
    expect(ledgerEntries.get('s1')).toMatchObject({ greeted: true })
    // Told to name itself once by the greeting, not again with every prompt.
    expect(runtimes[0].start.worker?.onPrompt?.() ?? null).toBeNull()
  })

  it('asks a session started by hand to name itself, but not one with a task: it is called by its task', async () => {
    const { bridge, runtimes, ledgerEntries } = setup()
    connect(bridge, { readOnly: true, greet: true, prompt: 'Check the Northwind reply' })
    await flush()
    expect(runtimes[0].start.worker?.onPrompt?.() ?? '').toContain('name it in a few words')
    ;(ledgerEntries.get('s1') as unknown as { taskId: string }).taskId = 'task-1'
    expect(await runtimes[0].start.worker?.onPrompt?.()).toBeNull()
  })

  it('starts a new chat from the launcher with its own first message and model, without the greeting', async () => {
    const { bridge, runtimes, ledgerEntries } = setup()
    connect(bridge, { readOnly: true, greet: true, prompt: 'Check the Northwind reply', model: 'opus' })
    await flush()
    expect(runtimes[0].sent).toEqual(['Check the Northwind reply'])
    expect(runtimes[0].start.model).toBe('opus')
    expect(ledgerEntries.get('s1')).not.toMatchObject({ greeted: true })

    // A known session takes neither: reopening it never sends anything.
    const known = setup({ runtimeOf: 'sdk', transcript: true })
    connect(known.bridge, { readOnly: true, prompt: 'again', model: 'opus' })
    await flush()
    expect(known.runtimes.flatMap((r) => r.sent)).toEqual([])
  })

  it('greets no chat when the greeting is off, nor one the ledger knows (a resume or a worker)', async () => {
    const off = setup()
    connect(off.bridge, { readOnly: true, greet: false })
    await flush()
    expect(off.runtimes).toHaveLength(0)

    const known = setup({ runtimeOf: 'sdk', transcript: true })
    connect(known.bridge, { readOnly: true, greet: true })
    await flush()
    expect(known.runtimes.flatMap((r) => r.sent)).toEqual([])
  })

  it('starts a worker with no client, its prompt as the first message, in auto mode', async () => {
    const { bridge, runtimes, ledgerEntries, turns } = setup()
    const problem = bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'do it', title: 'Job', fromSessionId: 'r', createdAt: '' })
    expect(problem).toBeNull()
    expect(runtimes).toHaveLength(1)
    expect(runtimes[0].start.resume).toBe(false)
    expect(runtimes[0].start.mode).toBe('auto')
    expect(runtimes[0].sent).toEqual(['do it'])
    expect(ledgerEntries.get('s1')?.runtime).toBe('sdk')
    expect(turns).toContainEqual(['s1', 'working'])
    expect(bridge.sessionState('s1')).toBe('detached')
  })

  it('starts a session from the sidebar with the model the picker chose', () => {
    const { bridge, runtimes, ledgerEntries } = setup()
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'do it', title: null, fromSessionId: null, createdAt: '', model: 'opus[1m]' })
    expect(runtimes[0].start.model).toBe('opus[1m]')
    expect(ledgerEntries.get('s1')?.chatModel).toBe('opus[1m]')
  })

  it('passes on the models a chat offers, under its provider, for the launchers\' picker', async () => {
    const offered: Array<[string, string[]]> = []
    const { bridge, runtimes } = setup({ modelsOffered: (provider, models) => { offered.push([provider, models.map((one) => one.id)]) } })
    connect(bridge, { readOnly: true, prompt: 'hi' })
    await flush()
    runtimes[0].emit({ kind: 'capabilities', modes: [], models: [{ id: 'opus', label: 'Opus', description: '', resolved: null }] })
    expect(offered).toEqual([['claude', ['opus']]])
  })

  it('a pane joins a running worker and sees its first message, without a second process', async () => {
    const { bridge, runtimes } = setup()
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'do it', title: null, fromSessionId: 'r', createdAt: '' })
    const ws = connect(bridge)
    await flush()
    expect(runtimes).toHaveLength(1)
    expect(ws.events().some((event) => event.kind === 'user_message' && event.text === 'do it')).toBe(true)
    expect(bridge.sessionState('s1')).toBe('running')
  })

  it('a session whose window closed stops once its time is up, and never mid-turn', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'activity', state: 'working' })
    ws.emit('close')
    expect(bridge.sweepIdle(Date.now() + 3 * 24 * 60 * 60 * 1000)).toBe(0)
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect(bridge.sweepIdle(Date.now() + 59 * 60 * 1000)).toBe(0)
    expect(bridge.sweepIdle(Date.now() + 61 * 60 * 1000)).toBe(1)
    await flush()
    expect(runtimes[0].closed).toBe(true)
  })

  it('task system: an idle session that worked is asked for its handoff first, then stops once that turn is over', async () => {
    const done: string[] = []
    const { bridge, runtimes } = setup({ handoffBeforeStop: () => 'write your handoff', turnDone: (_id, text) => done.push(text) })
    const ws = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'text', blockId: 'b1', text: 'worked on it' })
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    ws.emit('close')
    expect(bridge.sweepIdle(Date.now() + 61 * 60 * 1000)).toBe(0)
    expect(runtimes[0].sent.at(-1)).toBe('write your handoff')
    expect(runtimes[0].closed).toBe(false)
    // Still writing it: no stop.
    expect(bridge.sweepIdle(Date.now() + 3 * 60 * 60 * 1000)).toBe(0)
    runtimes[0].emit({ kind: 'text', blockId: 'b2', text: '### Handoff\nResult: done' })
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    await flush()
    expect(done.at(-1)).toBe('### Handoff\nResult: done')
    expect(runtimes[0].closed).toBe(true)
  })

  it('task system: a session with nothing new to hand off, or none to give, stops without asking', async () => {
    const asked: string[] = []
    const { bridge, runtimes } = setup({ handoffBeforeStop: (id) => { asked.push(id); return null } })
    const ws = connect(bridge)
    await flush()
    ws.emit('close')
    // No turn since it started: nothing to hand off, the rule is not even asked.
    expect(bridge.sweepIdle(Date.now() + 61 * 60 * 1000)).toBe(1)
    expect(asked).toEqual([])
    await flush()
    expect(runtimes[0].closed).toBe(true)
  })

  it('a window open on a quiet session stops it after two hours, and tells the window it sleeps', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    expect(bridge.sweepIdle(Date.now() + 61 * 60 * 1000)).toBe(0)
    expect(bridge.sweepIdle(Date.now() + 121 * 60 * 1000)).toBe(1)
    await flush()
    expect(runtimes[0].closed).toBe(true)
    expect(ws.closes).toEqual([IDLE_STOP])
  })

  it('puts the process under the ceiling and says in the session when the kernel stopped one of its processes', async () => {
    const { bridge, runtimes } = setup()
    let kills = 1
    const placed: Array<[string, number]> = []
    const released: string[] = []
    const ctx = (bridge as unknown as { ctx: ChatContext }).ctx
    ctx.memory = { unavailable: null, place: (id, pid) => { placed.push([id, pid]); return true }, oomKills: () => kills, release: (id) => released.push(id) }
    ctx.limits = () => ({ session: { memoryBytes: 2 * 1024 ** 3, swapBytes: 0 }, idleMs: 60 * 60 * 1000 })
    const ws = connect(bridge)
    await flush()
    runtimes[0].start.onSpawn?.(4242)
    expect(placed).toEqual([['s1', 4242]])
    // Kills from before this process are not news.
    bridge.sweepIdle()
    expect(ws.events().filter((e) => e.kind === 'notice')).toEqual([])
    kills = 2
    bridge.sweepIdle()
    const notices = ws.events().filter((e) => e.kind === 'notice')
    expect(notices).toHaveLength(1)
    expect((notices[0] as { text: string }).text).toContain('2 GB')
    bridge.sweepIdle()
    expect(ws.events().filter((e) => e.kind === 'notice')).toHaveLength(1)
    // The agent itself was the one stopped: the session says it stopped.
    kills = 3
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    expect((ws.events().filter((e) => e.kind === 'notice')[1] as { text: string }).text).toContain('The session stopped')
    expect(released).toEqual(['s1'])
  })

  it('over the cap, a session that starts makes the quietest one at rest stop', async () => {
    const { bridge, runtimes } = setup()
    const ctx = (bridge as unknown as { ctx: ChatContext }).ctx
    let cap = 0
    ctx.overCap = () => cap > 0 && bridge.runningCount() > cap
    bridge.startWorker({ id: 'old', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    ;(bridge as unknown as { entries: Map<string, { lastActivity: number }> }).entries.get('old')!.lastActivity -= 10 * 60 * 1000
    cap = 1
    bridge.startWorker({ id: 'new', projectId: 'p1', prompt: 'y', title: null, fromSessionId: 'r', createdAt: '' })
    await flush()
    expect(runtimes[0].closed).toBe(true)
    expect(runtimes[1].closed).toBe(false)
    expect(bridge.runningCount()).toBe(1)
  })

  it('over the cap, a greeting-only start stops no other session; the user\'s first message does', async () => {
    const { bridge, runtimes } = setup()
    const ctx = (bridge as unknown as { ctx: ChatContext }).ctx
    let cap = 0
    ctx.overCap = () => cap > 0 && bridge.runningCount() > cap
    bridge.startWorker({ id: 'old', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    ;(bridge as unknown as { entries: Map<string, { lastActivity: number }> }).entries.get('old')!.lastActivity -= 10 * 60 * 1000
    cap = 1
    connect(bridge, { readOnly: true, greet: true, sessionId: 'greeted' })
    await flush()
    expect(runtimes[1].sent).toEqual([GREETING_PROMPT])
    expect(runtimes[0].closed).toBe(false)

    connect(bridge, { readOnly: true, greet: true, sessionId: 'asked', prompt: 'Fix the import' })
    await flush()
    expect(runtimes[0].closed).toBe(true)
  })

  it('says whether room could be made, and stops nothing for it', () => {
    const { bridge, runtimes } = setup()
    bridge.startWorker({ id: 'one', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    const entry = (bridge as unknown as { entries: Map<string, { lastActivity: number; active: boolean }> }).entries.get('one')!
    expect(bridge.canStopOneForRoom()).toBe(false)
    runtimes[0].emit({ kind: 'turn_end', outcome: 'success' } as never)
    entry.active = false
    entry.lastActivity -= 10 * 60 * 1000
    expect(bridge.canStopOneForRoom()).toBe(true)
    expect(bridge.runningCount()).toBe(1)
  })

  it('makes no room from a session at work', async () => {
    const { bridge } = setup()
    bridge.startWorker({ id: 'busy', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    ;(bridge as unknown as { entries: Map<string, { lastActivity: number }> }).entries.get('busy')!.lastActivity -= 10 * 60 * 1000
    expect(bridge.stopOneForRoom()).toBe(false)
  })

  it('a crashed session frees its entry and reports it', async () => {
    const exits: string[] = []
    const { bridge, runtimes } = setup()
    ;(bridge as unknown as { ctx: { onExit: (id: string) => void } }).ctx.onExit = (id) => exits.push(id)
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    expect(exits).toEqual(['s1'])
    expect(bridge.sweepIdle()).toBe(1)
  })

  it('a message reaches a running session, and resumes a stopped one', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true, runtimeOf: 'terminal' })
    ;(ledgerEntries.get('s1') as { projectId?: string }).projectId = 'p1'
    ;(bridge as unknown as { ctx: { providers: { forSession: () => unknown } } }).ctx.providers.forSession = (bridge as unknown as { ctx: { providers: { get: () => unknown } } }).ctx.providers.get
    expect(await bridge.deliver('s1', 'first', { origin: 'session' })).toBe('resumed')
    expect(runtimes).toHaveLength(1)
    expect(runtimes[0].start.resume).toBe(true)
    expect(runtimes[0].sent).toEqual(['first'])
    expect(await bridge.deliver('s1', 'second', { origin: 'session' })).toBe('delivered')
    expect(runtimes[0].sent).toEqual(['first', 'second'])
  })

  it('a message for a session being closed is refused for now, not lost', async () => {
    const { bridge, runtimes } = setup()
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    const closing = bridge.end('s1')
    expect(await bridge.deliver('s1', 'late', { origin: 'session' })).toBe('busy')
    await closing
    expect(runtimes[0].sent).toEqual(['x'])
  })

  it('a message for a session it does not know is unknown', async () => {
    const { bridge } = setup()
    expect(await bridge.deliver('nope', 'x', { origin: 'session' })).toBe('unknown')
  })

  it('a worker that ends its turn without saying is asked once, then marked for review', async () => {
    const { bridge, runtimes, ledgerEntries, turns } = setup()
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    const worker = runtimes[0].start.worker
    expect(await worker?.onTurnEnding()).toBe(reminder(['call']))
    expect(await worker?.onTurnEnding()).toBeNull()
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect((ledgerEntries.get('s1') as unknown as { attention: unknown }).attention).toEqual({ kind: 'review', reason: null })
    // Finished work waits to be looked at; it holds no turn open.
    expect(turns).not.toContainEqual(['s1', 'waiting'])
  })

  it('a worker whose task the owner took back is their conversation: not sent back, and a silent turn leaves no review', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ worksAlone: async () => false })
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    expect(await runtimes[0].start.worker?.onTurnEnding()).toBeNull()
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect((ledgerEntries.get('s1') as unknown as { attention?: unknown }).attention ?? null).toBeNull()
  })

  it('a session whose kind cannot be read goes by how it was started', async () => {
    const { bridge, runtimes } = setup({ worksAlone: async () => { throw new Error('brain down') } })
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    expect(await runtimes[0].start.worker?.onTurnEnding()).toBe(reminder(['call']))
  })

  it('a worker that says it needs someone keeps that until a new message comes', async () => {
    const { bridge, runtimes, ledgerEntries } = setup()
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    const attention = () => (ledgerEntries.get('s1') as unknown as { attention: unknown }).attention
    await runtimes[0].start.worker?.endTurn({ result: 'A or B?', questions: ['A or B?'] })
    runtimes[0].emit({ kind: 'text', blockId: 'b1', text: 'Which one: A or B?' })
    expect(await runtimes[0].start.worker?.onTurnEnding()).toBeNull()
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect(attention()).toEqual({ kind: 'question', reason: 'A or B?' })
    void bridge.deliver('s1', 'A', { origin: 'session' })
    expect(attention()).toBeNull()
  })

  it('sends a turn back once when its reply does not ask the questions, or is missing', async () => {
    const { bridge, runtimes } = setup()
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    const worker = runtimes[0].start.worker!
    await worker.endTurn({ result: 'confirm start date, terms, usage', questions: ['confirm start date, terms, usage'] })
    runtimes[0].emit({ kind: 'thinking', blockId: 't1', text: 'Which start date? Which terms?' })
    runtimes[0].emit({ kind: 'text', blockId: 'b1', text: 'I need those three answers before I change anything.' })
    expect(await worker.onTurnEnding()).toBe(reminder(['questions']))
    expect(await worker.onTurnEnding()).toBeNull()
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    void bridge.deliver('s1', 'next', { origin: 'session' })
    await worker.endTurn({ result: 'finished' })
    expect(await worker.onTurnEnding()).toBe(reminder(['reply']))
  })

  describe('end_turn', () => {
    const ctx = { owner: 'lara', agent: 'atlas', members: ['lara', 'dominik', 'atlas', 'motti'] }
    const started = (opts: Parameters<typeof setup>[0] = {}) => {
      const made = setup({ turnContext: async () => ({ ctx, task: { id: 't1', name: 'Refund', open: true } }), ...opts })
      made.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      const attention = () => (made.ledgerEntries.get('s1') as unknown as { attention?: unknown }).attention
      return { ...made, runtime: made.runtimes[0], worker: made.runtimes[0].start.worker!, attention }
    }

    it.each<[string, EndTurn, { kind: string; reason: string }]>([
      ['failed', { result: 'Stuck at the login', failed: 'No access to the shop' }, { kind: 'failed', reason: 'No access to the shop' }],
      ['questions', { result: 'Draft ready', questions: ['Send it today?', 'To whom?'], check: { when: '2026-11-27T10:00', why: 'send' } }, { kind: 'question', reason: 'Send it today?' }],
      ['an ask for the owner', { result: 'Draft ready', ask: { who: 'user', what: 'read the draft' } }, { kind: 'review', reason: 'Draft ready' }],
      ['a do ask for the owner', { result: 'Form ready', ask: { who: 'user', what: 'sign the form', kind: 'do' } }, { kind: 'review', reason: 'Form ready' }],
      ['an ask for another member', { result: 'Draft ready', ask: { who: 'dominik', what: 'sign it' } }, { kind: 'done', reason: 'Draft ready' }],
      ['an ask for someone outside', { result: 'Mail sent', ask: { who: 'outside:Acme', what: 'answer the mail' } }, { kind: 'done', reason: 'Mail sent' }],
      ['a check alone', { result: 'Mail sent', check: { when: '2026-11-27T10:00', why: 'look for the answer' } }, { kind: 'done', reason: 'Mail sent' }],
      ['the older next, itself at a time', { result: 'Mail sent', check: { when: '2026-11-27T10:00', why: '' } }, { kind: 'done', reason: 'Mail sent' }],
      ['nothing next', { result: 'All done' }, { kind: 'done', reason: 'All done' }],
    ])('a call with %s sets the session\'s attention', async (_row, call, expected) => {
      const { worker, attention } = started()
      const recorded = await worker.endTurn(call)
      expect(attention()).toEqual(expected)
      expect(recorded.derived.status).toBe(expected.kind)
    })

    it('a hand-over while the task\'s journal has news is refused once a turn, and the news is seen then', async () => {
      const note = (id: string): JournalEntry => ({ id, kind: 'note', at: '2026-11-25T07:00:00.000Z', author: 'kim', agent: null, session_id: 'other', text: `Note ${id}.` })
      const stored = new Map<string, JournalSeen>()
      const news = createJournalNews({ seenOf: (id) => stored.get(id), setSeen: (id, seen) => { stored.set(id, seen) }, zoned: (at) => at })
      const journal: JournalEntry[] = []
      news.unseen('s1', 't1', journal)
      const { worker, bridge } = started({ turnContext: async () => ({ ctx, task: { id: 't1', name: 'Refund', open: true }, journal: [...journal] }), journalNews: news })
      const call: EndTurn = { result: 'Draft ready', ask: { who: 'user', what: 'read the draft' } }
      journal.push(note('e1'))
      await expect(worker.endTurn(call)).rejects.toThrow('note e1: Note e1.')
      expect(news.unseen('s1', 't1', journal)).toBeNull()
      journal.push(note('e2'))
      expect((await worker.endTurn(call)).derived.status).toBe('review')
      // The next turn is checked again.
      void bridge.deliver('s1', 'go on', { origin: 'session' })
      await worker.onPrompt?.('go on')
      await expect(worker.endTurn(call)).rejects.toThrow('note e2: Note e2.')
    })

    it('keeps the call and its context in the ledger until the router wrote it into the task', async () => {
      const { worker, ledgerEntries } = started()
      const call: EndTurn = { result: 'Draft ready', questions: ['Send it today?'] }
      await worker.endTurn(call)
      expect((ledgerEntries.get('s1') as unknown as { unrouted?: unknown }).unrouted).toEqual({ call, ctx })
    })

    it('answers with what the call lacks', async () => {
      const { worker } = started()
      expect(await worker.endTurn({ result: 'Half way' })).toMatchObject({ missing: ['next'] })
      // An ask for anyone but the owner needs a check.
      for (const who of ['dominik', 'outside:Acme']) expect(await worker.endTurn({ result: 'Half way', ask: { who, what: 'go on' } }), who).toMatchObject({ missing: ['when'] })
      expect(await worker.endTurn({ result: 'Half way', ask: { who: 'dominik', what: 'go on' }, check: { when: '2026-11-27T10:00', why: 'see' } })).toMatchObject({ missing: [] })
      expect(await worker.endTurn({ result: 'Half way', ask: { who: 'user', what: 'decide' } })).toMatchObject({ missing: [] })
      expect(await worker.endTurn({ result: 'Half way', check: { when: '2026-11-27T10:00', why: 'see' } })).toMatchObject({ missing: [] })
      // The older next for itself without a time names nothing: the open task lacks who moves next.
      expect(await worker.endTurn({ result: 'Half way', ask: { who: 'dominik', what: 'go on' } })).toMatchObject({ missing: ['when'] })
    })

    it('refuses a call whose time has passed: nothing is recorded, no wake-up is asked for', async () => {
      const checks: unknown[] = []
      const { worker, attention } = started({ turnWake: async (_id, wake) => { checks.push(wake.edit); return { problem: null, saved: null, nextRun: false } } })
      await expect(worker.endTurn({ result: 'Sent', check: { when: '2026-11-25T07:59', why: 'look again' } }))
        .rejects.toThrow('check.when "2026-11-25T07:59" has passed (read in UTC); name a time that is still to come')
      await expect(worker.endTurn({ result: 'Sent', check: { when: '2026-11-25T07:59', why: '' } }))
        .rejects.toThrow('check.when "2026-11-25T07:59" has passed (read in UTC); name a time that is still to come')
      // The older next for the owner with a time stands for an ask and a check: a passed time refuses it too.
      await expect(worker.endTurn({ result: 'Sent', ask: { who: 'user', what: 'sign it' }, check: { when: '2026-11-25T07:59', why: '' } })).rejects.toThrow('has passed')
      expect(attention() ?? null).toBeNull()
      expect(checks).toEqual([])
      // The turn then counts as one without a call.
      expect(await worker.onTurnEnding()).toBe(reminder(['call']))
      // A hand-over to the user without a check refuses nothing, and keeps the task's wake-up, whoever set it.
      expect(await worker.endTurn({ result: 'Sent', ask: { who: 'user', what: 'read it' } })).toMatchObject({ derived: { status: 'review', wake: { kind: 'keep' } }, missing: [] })
      expect(checks).toEqual([{ kind: 'keep' }])
    })

    it('reads a call against the space\'s agent and nobody else when the host gives no context, or its context fails', async () => {
      const call = { result: 'Draft ready', check: { when: '2026-11-27T10:00', why: 'look again' } }
      for (const turnContext of [undefined, async () => { throw new Error('the brain does not answer') }]) {
        const ends: Array<{ ctx: unknown }> = []
        const made = setup({ agent: 'nova', turnContext, turnDone: (_id, _text, turn) => ends.push(turn) })
        made.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
        const worker = made.runtimes[0].start.worker!
        // Its own handle is known; no task is: an open one cannot be missing a next step.
        expect(await worker.endTurn(call)).toMatchObject({ derived: { status: 'done', wait: null, wake: { kind: 'set', when: '2026-11-27T10:00', why: 'look again' } }, missing: [] })
        // The older next for its own handle is read as a check.
        expect((await worker.endTurn({ result: 'Draft ready', check: { when: '2026-11-27T10:00', why: '' } })).derived.wake).toMatchObject({ kind: 'set', when: '2026-11-27T10:00' })
        expect((await worker.endTurn({ result: 'Draft ready' })).missing).toEqual([])
        // "user" names the owner whatever their handle; any other handle is someone outside.
        expect((await worker.endTurn({ result: 'Draft ready', ask: { who: 'user', what: 'read it' } })).derived).toMatchObject({ status: 'review', wait: { who: 'user', kind: 'review' } })
        expect((await worker.endTurn({ result: 'Draft ready', ask: { who: 'sam', what: 'sign it' }, check: { when: '2026-11-27T10:00', why: 'signed?' } })).derived.wait).toMatchObject({ who: 'sam', kind: 'outside' })
        made.runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
        // The router gets the same context the answer was read against.
        expect(ends[0].ctx).toEqual({ owner: 'user', agent: 'nova', members: [] })
      }
      // No agent bound: the session goes by a word that names itself.
      const bare = setup()
      bare.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      expect((await bare.runtimes[0].start.worker!.endTurn({ result: 'x', check: { when: '2026-11-27T10:00', why: '' } })).derived.wait).toBeNull()
    })

    it('a closed task asks for no next step', async () => {
      const { worker } = started({ turnContext: async () => ({ ctx, task: { id: 't1', name: 'Refund', open: false } }) })
      expect((await worker.endTurn({ result: 'Closed it' })).missing).toEqual([])
    })

    it('hands the wake-up to the host and tells the agent when it could not be set', async () => {
      const edits: unknown[] = []
      const { worker } = started({ turnWake: async (_id, wake) => {
        edits.push(wake.edit)
        return wake.edit.kind === 'set' && wake.edit.when === '2028-01-01T10:00' ? { problem: 'at most a year ahead', fix: 'time', saved: null, nextRun: false } : { problem: null, saved: null, nextRun: false }
      } })
      expect((await worker.endTurn({ result: 'Sent', check: { when: '2026-11-27T10:00', why: 'look again' } })).checkProblem).toBeUndefined()
      const far = await worker.endTurn({ result: 'Sent', check: { when: '2028-01-01T10:00', why: 'look again' } })
      expect(far).toMatchObject({ checkProblem: 'at most a year ahead', checkFix: 'time' })
      await worker.endTurn({ result: 'Sent' })
      await worker.endTurn({ result: 'Sent', check: 'none' })
      // A call without a check goes there too, and keeps the wake-up; check "none" removes it.
      expect(edits).toEqual([
        { kind: 'set', when: '2026-11-27T10:00', why: 'look again' }, { kind: 'set', when: '2028-01-01T10:00', why: 'look again' }, { kind: 'keep' }, { kind: 'remove' },
      ])
    })

    it('asks for no time, and records the wait, when the task has a next run from its schedule', async () => {
      const { worker } = started({ turnWake: async () => ({ problem: null, saved: null, nextRun: true }) })
      // A call without an ask on a task with a next run (a wake-up it kept counts) lacks nothing.
      expect(await worker.endTurn({ result: 'Sent' })).toMatchObject({ derived: { status: 'done', wait: null, wake: { kind: 'keep' } }, missing: [], nextRun: true })
      expect(await worker.endTurn({ result: 'Sent', ask: { who: 'outside:Acme', what: 'answers' } }))
        .toMatchObject({ derived: { wait: { who: 'Acme', kind: 'outside', why: 'answers' } }, missing: [], nextRun: true })
      // Without a next run the same calls lack who moves next, and the check.
      const bare = started({ turnWake: async () => ({ problem: null, saved: null, nextRun: false }) })
      expect((await bare.worker.endTurn({ result: 'Sent' })).missing).toEqual(['next'])
      expect((await bare.worker.endTurn({ result: 'Sent', ask: { who: 'outside:Acme', what: 'answers' } })).missing).toEqual(['when'])
    })

    it('reads check.when in the user\'s time zone, names the instant the schedule saved, and tells the session the zone (the process runs in UTC)', async () => {
      const made = setup({ zone: 'Asia/Bangkok', turnWake: async () => ({ problem: null, saved: { at: Date.parse('2026-11-25T13:15:00Z'), zone: 'Asia/Bangkok' }, nextRun: true }) })
      made.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      expect(made.runtimes[0].start.timeZone).toBe('Asia/Bangkok (UTC+7)')
      const worker = made.runtimes[0].start.worker!
      // 20:15 in Bangkok is 13:15 UTC, not 20:15 UTC.
      expect((await worker.endTurn({ result: 'Sent', check: { when: '2026-11-25T20:15', why: '' } })).checkTime)
        .toEqual({ at: Date.parse('2026-11-25T13:15:00Z'), zone: 'Asia/Bangkok' })
      // 14:59 in Bangkok was 07:59 UTC: passed, although 14:59 UTC is still to come.
      await expect(worker.endTurn({ result: 'Sent', check: { when: '2026-11-25T14:59', why: '' } }))
        .rejects.toThrow('check.when "2026-11-25T14:59" has passed (read in Asia/Bangkok)')
    })

    it('names no saved instant for a check that could not be set', async () => {
      const made = setup({ zone: 'Asia/Bangkok', turnWake: async () => ({ problem: 'the task\'s schedule could not be written (the brain does not answer)', fix: 'again', saved: null, nextRun: false }) })
      made.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      expect((await made.runtimes[0].start.worker!.endTurn({ result: 'Sent', check: { when: '2026-11-25T20:15', why: '' } })).checkTime).toBeUndefined()
    })

    it('reminds a worker that stops without a call, once', async () => {
      const { worker, runtime } = started()
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'Did it.' })
      expect(await worker.onTurnEnding()).toBe(reminder(['call']))
      expect(await worker.onTurnEnding()).toBeNull()
    })

    it('reminds for the reply when nothing visible follows the call, also when the reply was written before it', async () => {
      const { worker, runtime } = started()
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'The files are fine.' })
      runtime.emit({ kind: 'tool_call', toolId: 'c2', name: 'mcp__cockpit__end_turn', toolKind: 'other', title: 'end_turn', input: {} })
      await worker.endTurn({ result: 'Read them', ask: { who: 'lara', what: 'read it' } })
      expect(await worker.onTurnEnding()).toBe(reminder(['reply']))
      expect(await worker.onTurnEnding()).toBeNull()
    })

    it('takes the reply written after the call', async () => {
      const { worker, runtime } = started()
      runtime.emit({ kind: 'tool_call', toolId: 'c2', name: 'mcp__cockpit__end_turn', toolKind: 'other', title: 'end_turn', input: {} })
      await worker.endTurn({ result: 'Checked the files', ask: { who: 'lara', what: 'read it' } })
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'The files are fine.' })
      // Work after the reply (a note to the brain) does not take it back.
      runtime.emit({ kind: 'tool_call', toolId: 'c3', name: 'mcp__eml_brain__eml_log', toolKind: 'other', title: 'eml_log', input: {} })
      expect(await worker.onTurnEnding()).toBeNull()
    })

    it('a second call in the turn starts the reply over: what stood between the calls is not it', async () => {
      const { worker, runtime } = started()
      await worker.endTurn({ result: 'Half way' })
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'One more call.' })
      runtime.emit({ kind: 'tool_call', toolId: 'c2', name: 'mcp__cockpit__end_turn', toolKind: 'other', title: 'end_turn', input: {} })
      await worker.endTurn({ result: 'Half way', ask: { who: 'lara', what: 'read it' } })
      expect(await worker.onTurnEnding()).toBe(reminder(['reply']))
    })

    it('reminds when the call has questions the reply does not ask', async () => {
      const { worker, runtime } = started()
      await worker.endTurn({ result: 'Draft ready', questions: ['Send it today?'] })
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'The draft is ready and waits for your word.' })
      expect(await worker.onTurnEnding()).toBe(reminder(['questions']))
      expect(await worker.onTurnEnding()).toBeNull()
    })

    it('while someone has a session without a task open, reminds only for a missing reply, not for unasked questions or a missing call', async () => {
      const made = setup({ turnContext: async () => ({ ctx, task: { id: 't1', name: 'Refund', open: true } }) })
      connect(made.bridge, { prompt: 'Draft the mail' })
      await flush()
      const runtime = made.runtimes[0]
      const worker = runtime.start.worker!
      expect(await worker.onTurnEnding()).toBeNull()
      await worker.endTurn({ result: 'Draft ready', questions: ['Send it today?'] })
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'The draft is ready and waits for your word.' })
      expect(await worker.onTurnEnding()).toBeNull()
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      void made.bridge.deliver('s1', 'next', { origin: 'session' })
      await worker.endTurn({ result: 'Draft ready', questions: ['Send it today?'] })
      // An empty answer helps nobody, watched or not; the questions are theirs to ask back.
      expect(await worker.onTurnEnding()).toBe(reminder(['reply']))
      expect(await worker.onTurnEnding()).toBeNull()
    })

    describe('a session on a task that ends its turn without a call', () => {
      const onTask = async (opts: Parameters<typeof setup>[0] & { watched?: boolean } = {}) => {
        const { watched = true, ...rest } = opts
        const made = setup({ turnContext: async () => ({ ctx, task: { id: 't1', name: 'Refund', open: true } }), ...rest })
        const ws = connect(made.bridge, { prompt: 'Draft the mail', taskId: 't1' })
        await flush()
        if (!watched) ws.emit('close')
        const runtime = made.runtimes[0]
        return { ...made, runtime, worker: runtime.start.worker!, ws }
      }

      it('reminds a desk session once, watched or not', async () => {
        for (const watched of [true, false]) {
          const { worker, runtime } = await onTask({ watched })
          runtime.emit({ kind: 'text', blockId: 'b1', text: 'Here is the draft.' })
          expect(await worker.onTurnEnding(), `watched: ${watched}`).toBe(reminder(['call']))
          expect(await worker.onTurnEnding()).toBeNull()
        }
      })

      it('reminds a session on an autonomous task whatever the task holds, watched or not', async () => {
        for (const watched of [true, false]) {
          const { worker, runtime } = await onTask({ watched, worksAlone: async () => true })
          runtime.emit({ kind: 'text', blockId: 'b1', text: 'Did it.' })
          expect(await worker.onTurnEnding(), `watched: ${watched}`).toBe(reminder(['call']))
          expect(await worker.onTurnEnding()).toBeNull()
        }
      })

      it('names the tool by its MCP name for a session that gets it there', async () => {
        const { worker } = await onTask({ endTurnTool: () => ({ mcpServer: 'cockpit' }) })
        expect(await worker.onTurnEnding()).toBe(reminder(['call'], { tool: { mcpServer: 'cockpit' } }))
      })

      it('leaves a turn alone that said how it stands, except for its reply', async () => {
        const { worker, runtime } = await onTask()
        await worker.endTurn({ result: 'Draft ready', ask: { who: 'lara', what: 'read it' } })
        runtime.emit({ kind: 'text', blockId: 'b1', text: 'The draft is ready.' })
        expect(await worker.onTurnEnding()).toBeNull()
      })

      it('does not remind a project lead\'s session', async () => {
        const { worker, ledgerEntries } = await onTask()
        Object.assign(ledgerEntries.get('s1')!, { leadOf: { projectId: 'p1', day: '2026-12-09' } })
        expect(await worker.onTurnEnding()).toBeNull()
      })

      it('does not remind a session without the end_turn tool', async () => {
        const { worker } = await onTask({ endTurnTool: () => false })
        expect(await worker.onTurnEnding()).toBeNull()
      })

      it('does not remind a turn whose helpers still run: the turn they wake says how it stands', async () => {
        const { worker, runtime } = await onTask()
        runtime.emit({ kind: 'agent_task', taskId: 'a1', toolId: null, description: 'grade batch 1', agentType: null, status: 'running', background: true })
        expect(await worker.onTurnEnding()).toBeNull()
      })

      it('does not send back a turn the cockpit started that answers nothing the user asked: the open question stays', async () => {
        const ends: unknown[] = []
        const { worker, runtime, bridge, ledgerEntries } = await onTask({ turnDone: (_id, _text, turn) => ends.push(turn) })
        runtime.emit({ kind: 'turn_end', reason: 'success' })
        const question = { kind: 'question', reason: 'Send it today?' }
        Object.assign(ledgerEntries.get('s1')!, { attention: question })
        await bridge.deliver('s1', '3 new answers in Slack', { origin: 'slack', keepAsk: true })
        runtime.emit({ kind: 'text', blockId: 'b1', text: 'Nothing for this task.' })
        expect(await worker.onTurnEnding()).toBeNull()
        runtime.emit({ kind: 'turn_end', reason: 'success' })
        expect(ends.at(-1)).toEqual({ call: null, ctx: null, reminded: false, said: false, keepAsk: true })
        expect((ledgerEntries.get('s1') as unknown as { attention: unknown }).attention).toEqual(question)
      })

      it('does not send back a turn that called because a message came in while it ran; the turn that message starts is clean', async () => {
        const ends: unknown[] = []
        const { worker, runtime, ws } = await onTask({ turnDone: (_id, _text, turn) => ends.push(turn) })
        const call = { result: 'Draft ready', ask: { who: 'lara', what: 'read it' } }
        await worker.endTurn(call)
        runtime.emit({ kind: 'text', blockId: 'b1', text: 'The draft is ready.' })
        ws.client({ type: 'send', id: 'm2', text: 'And the other one?' })
        expect(await worker.onTurnEnding()).toBeNull()
        runtime.emit({ kind: 'turn_end', reason: 'success' })
        expect(ends).toEqual([{ call, ctx, reminded: false, said: true }])
        await worker.onPrompt?.('And the other one?')
        runtime.emit({ kind: 'text', blockId: 'b2', text: 'Looking at it.' })
        expect(await worker.onTurnEnding()).toBe(reminder(['call']))
      })

      it('a reminder delivered while a turn runs counts for the turn it starts, not for the one that runs', async () => {
        const { worker, runtime, bridge } = await onTask()
        void bridge.deliver('s1', reminder(['next']), { origin: 'notice', reminder: true })
        expect(await worker.onTurnEnding()).toBe(reminder(['call']))
        runtime.emit({ kind: 'turn_end', reason: 'success' })
        await worker.onPrompt?.(reminder(['next']))
        expect(await worker.onTurnEnding()).toBeNull()
      })

      it('does not send back the turn before an idle stop', async () => {
        const { worker, runtime, bridge } = await onTask({ watched: false, handoffBeforeStop: () => 'write your handoff' })
        runtime.emit({ kind: 'text', blockId: 'b1', text: 'worked on it' })
        runtime.emit({ kind: 'turn_end', reason: 'success' })
        expect(bridge.sweepIdle(Date.now() + 61 * 60 * 1000)).toBe(0)
        expect(runtime.sent.at(-1)).toBe('write your handoff')
        expect(await worker.onTurnEnding()).toBeNull()
      })
    })

    it('never reminds twice in one turn: the call it was asked for is not sent back for its reply', async () => {
      const { worker } = started()
      expect(await worker.onTurnEnding()).toBe(reminder(['call']))
      await worker.endTurn({ result: 'Draft ready', questions: ['Send it today?'] })
      expect(await worker.onTurnEnding()).toBeNull()
    })

    it('names a missing reply and its unasked questions in the one reminder', async () => {
      const { worker } = started()
      await worker.endTurn({ result: 'Draft ready', questions: ['Send it today?'] })
      expect(await worker.onTurnEnding()).toBe(reminder(['reply', 'questions']))
    })

    it('passes the call and the reminder on with the turn\'s end, and starts the next turn clean', async () => {
      const ends: Array<[string, unknown]> = []
      const { worker, runtime, bridge } = started({ turnDone: (_id, text, turn) => ends.push([text, turn]) })
      const call = { result: 'Draft ready', ask: { who: 'lara', what: 'read it' } }
      expect(await worker.onTurnEnding()).toBe(reminder(['call']))
      await worker.endTurn(call)
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'The draft is ready.' })
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      void bridge.deliver('s1', 'thanks', { origin: 'session' })
      runtime.emit({ kind: 'text', blockId: 'b2', text: 'Welcome.' })
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      expect(ends).toEqual([
        ['The draft is ready.', { call, ctx, reminded: true, said: true }],
        ['Welcome.', { call: null, ctx: null, reminded: false, said: false }],
      ])
    })

    it('keeps a call that arrives over the cockpit MCP endpoint like its own: the reply is what follows the call', async () => {
      const ends: Array<[string, unknown]> = []
      const { worker, runtime, bridge, attention } = started({ turnDone: (_id, text, turn) => ends.push([text, turn]) })
      const call: EndTurn = { result: 'Draft ready', questions: ['Send it today?'] }
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'Let me write the draft.' })
      // The agent CLI calls the tool on the host's endpoint: the chat shows the call, the endpoint hands it on (cockpit-mcp.ts).
      runtime.emit({ kind: 'tool_call', toolId: 't1', name: 'mcp__cockpit__end_turn', toolKind: 'other', title: 'mcp__cockpit__end_turn', input: { ...call } })
      expect(bridge.said('s1', { call, ctx, derived: deriveTurn(call, ctx) })).toBe(true)
      expect(attention()).toEqual({ kind: 'question', reason: 'Send it today?' })
      // Nothing written after the call yet: the reply and its question are missing.
      expect(await worker.onTurnEnding()).toBe(reminder(['reply', 'questions']))
      runtime.emit({ kind: 'text', blockId: 'b2', text: 'The draft is ready. Send it today?' })
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      expect(ends).toEqual([['Let me write the draft.The draft is ready. Send it today?', { call, ctx, reminded: true, said: true }]])
    })

    it('keeps nothing for a session it does not run', () => {
      const { bridge, ledgerEntries } = setup()
      const call: EndTurn = { result: 'Done' }
      expect(bridge.said('nobody', { call, ctx, derived: deriveTurn(call, ctx) })).toBe(false)
      expect(ledgerEntries.size).toBe(0)
    })

    it('does not send back the turn a delivered reminder starts: the stop had its one reminder', async () => {
      const ends: unknown[] = []
      const { worker, runtime, bridge } = started({ turnDone: (_id, _text, turn) => ends.push(turn) })
      await worker.endTurn({ result: 'Half done' })
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'Half of it is done.' })
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      // The next-step check's reminder (application/next-step.ts) arrives as a message.
      void bridge.deliver('s1', reminder(['next']), { origin: 'notice', reminder: true })
      runtime.emit({ kind: 'text', blockId: 'b2', text: 'OK' })
      expect(await worker.onTurnEnding()).toBeNull()
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      expect(ends).toEqual([{ call: { result: 'Half done' }, ctx, reminded: false, said: true }, { call: null, ctx: null, reminded: true, said: false }])
      // Any other message starts a turn that can be reminded.
      void bridge.deliver('s1', 'and now?', { origin: 'session' })
      expect(await worker.onTurnEnding()).toBe(reminder(['call']))
    })
  })

  it('a worker whose turn ends while its subagents run is not asked, flagged or handed off until they are back', async () => {
    const done: string[] = []
    const { bridge, runtimes, ledgerEntries } = setup({ turnDone: (_id, text) => done.push(text) })
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    const runtime = runtimes[0]
    const worker = runtime.start.worker!
    const attention = () => (ledgerEntries.get('s1') as unknown as { attention?: unknown }).attention
    runtime.emit({ kind: 'agent_task', taskId: 'a1', toolId: null, description: 'grade batch 1', agentType: null, status: 'running', background: true })
    runtime.emit({ kind: 'agent_task', taskId: 'a2', toolId: null, description: 'grade batch 2', agentType: null, status: 'running', background: true })
    runtime.emit({ kind: 'agent_task', taskId: 'a1', status: 'completed' })
    // A background shell alone would not hold it: only subagents do.
    runtime.emit({ kind: 'shell_task', taskId: 'sh1', status: 'running' })
    runtime.emit({ kind: 'text', blockId: 'b1', text: 'Waiting on batch 2.' })
    expect(await worker.onTurnEnding()).toBeNull()
    runtime.emit({ kind: 'turn_end', reason: 'success' })
    expect(attention()).toBeFalsy()
    expect(done).toEqual([])

    // The subagent wakes it: that turn is judged on its own and handed off.
    runtime.emit({ kind: 'agent_task', taskId: 'a2', status: 'completed' })
    expect(await worker.onTurnEnding()).toBe(reminder(['call']))
    await worker.endTurn({ result: 'Report ready', ask: { who: 'user', what: 'Report ready' } })
    runtime.emit({ kind: 'text', blockId: 'b2', text: 'Report is ready to check.' })
    expect(await worker.onTurnEnding()).toBeNull()
    runtime.emit({ kind: 'turn_end', reason: 'success' })
    expect(attention()).toEqual({ kind: 'review', reason: 'Report ready' })
    expect(done).toEqual(['Report is ready to check.'])
  })

  describe('a background shell', () => {
    const shell = (taskId: string, description = 'Run the tests'): RuntimeEvent => ({ kind: 'shell_task', taskId, toolId: null, description, status: 'running' })

    it('shows as a running command from its start until it ends, without holding the turn open', async () => {
      const done: string[] = []
      const tracker = new TurnTracker()
      const { bridge, runtimes, commands, helpers, turns } = setup({ tracker, turnDone: (_id, text) => done.push(text) })
      bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      const runtime = runtimes[0]
      const before = Date.now()
      runtime.emit(shell('sh1'))
      // Said again by the runtime: nothing new.
      runtime.emit(shell('sh1'))
      expect(commands).toHaveLength(1)
      expect(commands[0]).toEqual([{ description: 'Run the tests', since: expect.any(String) }])
      expect(Date.parse(commands[0][0].since)).toBeGreaterThanOrEqual(before - 1000)
      runtime.emit(shell('sh2', 'Build the app'))
      expect(commands[1].map((c) => c.description)).toEqual(['Run the tests', 'Build the app'])

      // The turn ends while both run: done as usual, handed off, nothing held.
      await runtime.start.worker!.endTurn({ result: 'Done' })
      expect(bridge.holdTurnOpen('s1')).toBe(false)
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'Tests are running.' })
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      expect(done).toEqual(['Tests are running.'])
      expect(helpers).toEqual([])
      tracker.apply({ sessionId: 's1', state: 'done' })
      expect(tracker.get('s1')).toMatchObject({ state: 'done', commands: [{ description: 'Run the tests' }, { description: 'Build the app' }] })
      expect(turns.at(-1)).toEqual(['s1', 'working'])

      runtime.emit({ kind: 'shell_task', taskId: 'sh1', status: 'completed' })
      expect(commands.at(-1)?.map((c) => c.description)).toEqual(['Build the app'])
      // An end it never saw start says nothing.
      runtime.emit({ kind: 'shell_task', taskId: 'other', status: 'completed' })
      expect(commands).toHaveLength(3)
      runtime.emit({ kind: 'shell_task', taskId: 'sh2', status: 'stopped' })
      expect(commands.at(-1)).toEqual([])
      expect(tracker.get('s1')?.commands).toBeUndefined()
    })

    it('ends with the process: its commands are cleared on an exit, and when the session ends without one', async () => {
      const crashed = setup()
      crashed.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      crashed.runtimes[0].emit(shell('sh1'))
      crashed.runtimes[0].emit({ kind: 'runtime_exit', expected: false })
      expect(crashed.commands.at(-1)).toEqual([])

      const { bridge, runtimes, commands } = setup()
      bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      // A runtime that closes without saying its process exited.
      runtimes[0].close = async () => { runtimes[0].closed = true }
      runtimes[0].emit(shell('sh1'))
      await bridge.end('s1', 'archived')
      expect(commands).toEqual([[{ description: 'Run the tests', since: expect.any(String) }], []])
    })
  })

  it('keeps a call unrouted, and a turn that ends while the session closes leaves it for after the restart', async () => {
    const done: string[] = []
    const { bridge, runtimes, ledgerEntries } = setup({ turnDone: (_id, text) => done.push(text) })
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    const runtime = runtimes[0]
    await runtime.start.worker!.endTurn({ result: 'Install alpha.15?', questions: ['Install alpha.15?'] })
    expect((ledgerEntries.get('s1') as unknown as { unrouted?: unknown }).unrouted).toMatchObject({ call: { result: 'Install alpha.15?', questions: ['Install alpha.15?'] } })
    runtime.emit({ kind: 'text', blockId: 'b1', text: 'Please install alpha.15.' })
    // The host goes down: the session closes, and its turn ends meanwhile.
    const closing = bridge.end('s1', 'host shutdown')
    runtime.emit({ kind: 'turn_end', reason: 'success' })
    await closing
    expect(done).toEqual([])
    expect((ledgerEntries.get('s1') as unknown as { unrouted?: unknown }).unrouted).toMatchObject({ call: { result: 'Install alpha.15?', questions: ['Install alpha.15?'] } })
  })

  it('a worker that asks the user while its subagents run stops as usual', async () => {
    const done: string[] = []
    const { bridge, runtimes, ledgerEntries } = setup({ turnDone: (_id, text) => done.push(text) })
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    const runtime = runtimes[0]
    runtime.emit({ kind: 'agent_task', taskId: 'a1', toolId: null, description: 'research', agentType: null, status: 'running', background: true })
    await runtime.start.worker!.endTurn({ result: 'A or B?', questions: ['A or B?'] })
    runtime.emit({ kind: 'text', blockId: 'b1', text: 'Which one: A or B?' })
    runtime.emit({ kind: 'turn_end', reason: 'success' })
    expect((ledgerEntries.get('s1') as unknown as { attention?: unknown }).attention).toEqual({ kind: 'question', reason: 'A or B?' })
    expect(done).toEqual(['Which one: A or B?'])
  })

  describe('a session whose turn ended while its subagents run', () => {
    const agent = (taskId: string, status: 'running' | 'completed' | 'stopped' = 'running'): RuntimeEvent =>
      status === 'running'
        ? { kind: 'agent_task', taskId, toolId: null, description: taskId, agentType: null, status, background: true }
        : { kind: 'agent_task', taskId, status }
    /** A worker with these subagents running whose Stop hook came and whose turn then ended. */
    const parked = (agents: string[], opts: Parameters<typeof setup>[0] = {}) => {
      const s = setup(opts)
      s.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      const runtime = s.runtimes[0]
      for (const id of agents) runtime.emit(agent(id))
      const held = s.bridge.holdTurnOpen('s1')
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      s.turns.length = 0
      return { ...s, runtime, held }
    }

    it('waits on its helpers while they run and it asks nobody, not otherwise', async () => {
      const { bridge, runtimes } = setup()
      expect(bridge.waitsOnHelpers('unknown')).toBe(false)
      expect(bridge.holdTurnOpen('unknown')).toBe(false)
      bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      const runtime = runtimes[0]
      expect(bridge.waitsOnHelpers('s1')).toBe(false)
      // A background shell is not a helper.
      runtime.emit({ kind: 'shell_task', taskId: 'sh1', status: 'running' })
      expect(bridge.waitsOnHelpers('s1')).toBe(false)
      runtime.emit(agent('a1'))
      expect(bridge.waitsOnHelpers('s1')).toBe(true)
      await runtime.start.worker!.endTurn({ result: 'Done' })
      expect(bridge.waitsOnHelpers('s1')).toBe(true)
      await runtime.start.worker!.endTurn({ result: 'A or B?', questions: ['A or B?'] })
      expect(bridge.waitsOnHelpers('s1')).toBe(false)
      expect(bridge.holdTurnOpen('s1')).toBe(false)
    })

    it('says how many it waits for, and each one that comes back', async () => {
      const { runtime, held, helpers, turns } = parked(['a1', 'a2'])
      expect(held).toBe(true)
      expect(helpers).toEqual([2])
      runtime.emit(agent('a1', 'completed'))
      expect(helpers).toEqual([2, 1])
      expect(turns).toEqual([])
    })

    it('is done a moment after the last one came back, when no turn follows', async () => {
      const { runtime, helpers, turns } = parked(['a1'])
      runtime.emit(agent('a1', 'stopped'))
      expect(helpers).toEqual([1, 0])
      expect(turns).toEqual([['s1', 'done', HELPERS_BACK_SETTLE_MS]])
      // The same end, said twice by the runtime: one done.
      runtime.emit(agent('a1', 'stopped'))
      expect(turns).toHaveLength(1)
    })

    it('stays working through the turn its helpers wake, and is done after it', async () => {
      vi.useFakeTimers()
      try {
        const tracker = new TurnTracker()
        const states: string[] = []
        tracker.on('turn', (event: { state: string; helpers?: number }) => states.push(event.helpers ? `${event.state}:${event.helpers}` : event.state))
        const { runtime, bridge } = parked(['a1'], { tracker })
        expect(tracker.get('s1')).toMatchObject({ state: 'working', helpers: 1 })
        runtime.emit(agent('a1', 'completed'))
        vi.advanceTimersByTime(HELPERS_BACK_SETTLE_MS - 1)
        // The turn the helper woke: the done about to show is taken back.
        runtime.emit({ kind: 'activity', state: 'working' })
        vi.advanceTimersByTime(HELPERS_BACK_SETTLE_MS * 2)
        expect(tracker.get('s1')).toMatchObject({ state: 'working' })
        expect(tracker.get('s1')?.helpers).toBeUndefined()
        expect(states).not.toContain('done')
        // Its Stop hook is applied now: nothing holds it.
        expect(bridge.holdTurnOpen('s1')).toBe(false)
        runtime.emit({ kind: 'turn_end', reason: 'success' })
        expect(states).toEqual(['working', 'working:1', 'working', 'working'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('is done on its own when the woken turn never comes', async () => {
      vi.useFakeTimers()
      try {
        const tracker = new TurnTracker()
        const { runtime } = parked(['a1'], { tracker })
        runtime.emit(agent('a1', 'completed'))
        expect(tracker.get('s1')?.state).toBe('working')
        vi.advanceTimersByTime(HELPERS_BACK_SETTLE_MS)
        expect(tracker.get('s1')?.state).toBe('done')
      } finally {
        vi.useRealTimers()
      }
    })

    it('a turn woken by text alone counts as working again', async () => {
      const { runtime, turns } = parked(['a1', 'a2'])
      runtime.emit(agent('a1', 'completed'))
      runtime.emit({ kind: 'text_delta', blockId: 'b1', delta: 'Batch 1 is back.' })
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'Batch 1 is back.' })
      expect(turns).toEqual([['s1', 'working']])
    })

    it('a message from the user starts a turn: working, and the wait is over', async () => {
      const { bridge, turns } = parked(['a1'])
      void bridge.deliver('s1', 'How far are you?', { origin: 'session' })
      expect(turns).toEqual([['s1', 'working']])
    })

    it('is done when the last helper came back between its Stop hook and its turn end', async () => {
      const { bridge, runtimes, turns, helpers } = setup()
      bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      const runtime = runtimes[0]
      runtime.emit(agent('a1'))
      expect(bridge.holdTurnOpen('s1')).toBe(true)
      runtime.emit(agent('a1', 'completed'))
      turns.length = 0
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      expect(turns).toEqual([['s1', 'done']])
      expect(helpers).toEqual([])
    })

    it('is done when the user stops it, not left working', async () => {
      const { runtime, turns } = parked(['a1'])
      await runtime.interrupt()
      expect(turns).toEqual([['s1', 'done']])
      // Its helper ending later tells nothing new.
      runtime.emit(agent('a1', 'completed'))
      expect(turns).toEqual([['s1', 'done']])
    })

    it('is done when its process is closed: nothing wakes it any more', async () => {
      const { bridge, turns } = parked(['a1'])
      await bridge.end('s1', IDLE_STOP)
      expect(turns).toEqual([['s1', 'done']])
    })

    it('a crash leaves the turn state to the exit, with nothing held', async () => {
      const { bridge, runtime, turns } = parked(['a1'])
      runtime.emit({ kind: 'runtime_exit', expected: false })
      expect(turns).toEqual([])
      expect(bridge.waitsOnHelpers('s1')).toBe(false)
    })

    it('a turn that asks the user while helpers run is not held', async () => {
      const { bridge, runtimes, turns, helpers } = setup()
      bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      const runtime = runtimes[0]
      runtime.emit(agent('a1'))
      await runtime.start.worker!.endTurn({ result: 'A or B?', questions: ['A or B?'] })
      expect(bridge.holdTurnOpen('s1')).toBe(false)
      turns.length = 0
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      runtime.emit(agent('a1', 'completed'))
      expect(turns).toEqual([])
      expect(helpers).toEqual([])
    })
  })

  describe('a session whose turn ended while a workflow run goes on', () => {
    const workflow = (taskId: string, status?: 'running' | 'completed' | 'failed' | 'stopped', progress: { running?: number; done?: number; phase?: string } = {}): RuntimeEvent =>
      status === 'running'
        ? { kind: 'workflow_task', taskId, toolId: 't1', name: 'review-changes', status }
        : { kind: 'workflow_task', taskId, ...(status ? { status } : {}), ...progress }
    const start = (opts: Parameters<typeof setup>[0] = {}) => {
      const s = setup(opts)
      s.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      return { ...s, runtime: s.runtimes[0] }
    }

    it('waits on a running workflow like on a subagent, and counts it as running in the background', () => {
      const { bridge, runtime } = start()
      runtime.emit(workflow('w1', 'running'))
      expect(bridge.waitsOnHelpers('s1')).toBe(true)
      expect(bridge.backgroundTasks('s1')).toBe(1)
      // How far it is changes nothing about that.
      runtime.emit(workflow('w1', undefined, { running: 2, done: 1, phase: 'Review' }))
      expect(bridge.waitsOnHelpers('s1')).toBe(true)
      runtime.emit(workflow('w1', 'completed'))
      expect(bridge.waitsOnHelpers('s1')).toBe(false)
      expect(bridge.backgroundTasks('s1')).toBe(0)
    })

    it('is not asked, flagged or handed off while the run goes on, and says how far its agents are', async () => {
      const done: string[] = []
      const { bridge, runtime, ledgerEntries, turns, helpers, workflows } = start({ turnDone: (_id, text) => done.push(text) })
      const worker = runtime.start.worker!
      runtime.emit(workflow('w1', 'running'))
      runtime.emit(workflow('w1', undefined, { running: 3, done: 0, phase: 'Review' }))
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'The review runs.' })
      expect(await worker.onTurnEnding()).toBeNull()
      expect(bridge.holdTurnOpen('s1')).toBe(true)
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      expect((ledgerEntries.get('s1') as unknown as { attention?: unknown }).attention).toBeFalsy()
      expect(done).toEqual([])
      expect(helpers).toEqual([0])
      expect(workflows).toEqual([[{ name: 'review-changes', running: 3, done: 0 }]])
      turns.length = 0
      runtime.emit(workflow('w1', undefined, { running: 2, done: 1, phase: 'Review' }))
      expect(workflows.at(-1)).toEqual([{ name: 'review-changes', running: 2, done: 1 }])
      // Its end: done a moment later, unless the turn it wakes starts.
      runtime.emit(workflow('w1', 'completed'))
      expect(workflows.at(-1)).toEqual([])
      expect(turns).toEqual([['s1', 'done', HELPERS_BACK_SETTLE_MS]])
    })

    it('waits for the subagents and the workflow together, until the last of them is back', () => {
      const { runtime, turns, helpers, workflows, bridge } = start()
      runtime.emit(workflow('w1', 'running'))
      runtime.emit({ kind: 'agent_task', taskId: 'a1', toolId: null, description: 'research', agentType: null, status: 'running', background: true })
      bridge.holdTurnOpen('s1')
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      turns.length = 0
      expect(helpers).toEqual([1])
      runtime.emit({ kind: 'agent_task', taskId: 'a1', status: 'completed' })
      expect(helpers.at(-1)).toBe(0)
      expect(workflows.at(-1)).toHaveLength(1)
      expect(turns).toEqual([])
      runtime.emit(workflow('w1', 'stopped'))
      expect(turns).toEqual([['s1', 'done', HELPERS_BACK_SETTLE_MS]])
    })

    it('shows the wait in the turn state, and ends it with the run', () => {
      vi.useFakeTimers()
      try {
        const tracker = new TurnTracker()
        const { runtime, bridge } = start({ tracker })
        runtime.emit(workflow('w1', 'running'))
        bridge.holdTurnOpen('s1')
        tracker.apply({ sessionId: 's1', state: 'working' })
        runtime.emit({ kind: 'turn_end', reason: 'success' })
        expect(tracker.get('s1')).toMatchObject({ state: 'working', workflows: [{ name: 'review-changes', running: 0, done: 0 }] })
        expect(tracker.get('s1')?.helpers).toBeUndefined()
        runtime.emit(workflow('w1', undefined, { running: 4, done: 2 }))
        expect(tracker.get('s1')?.workflows).toEqual([{ name: 'review-changes', running: 4, done: 2 }])
        runtime.emit(workflow('w1', 'completed'))
        expect(tracker.get('s1')?.workflows).toBeUndefined()
        vi.advanceTimersByTime(HELPERS_BACK_SETTLE_MS)
        expect(tracker.get('s1')?.state).toBe('done')
      } finally {
        vi.useRealTimers()
      }
    })

    it('progress of a run it does not know, or before the turn ended, says nothing', () => {
      const { runtime, helpers } = start()
      runtime.emit(workflow('w9', undefined, { running: 1, done: 0 }))
      runtime.emit(workflow('w1', 'running'))
      runtime.emit(workflow('w1', undefined, { running: 1, done: 0 }))
      expect(helpers).toEqual([])
    })

    it('a turn that asks the user while the run goes on is a stop', async () => {
      const done: string[] = []
      const { runtime, bridge, ledgerEntries } = start({ turnDone: (_id, text) => done.push(text) })
      runtime.emit(workflow('w1', 'running'))
      await runtime.start.worker!.endTurn({ result: 'A or B?', questions: ['A or B?'] })
      expect(bridge.holdTurnOpen('s1')).toBe(false)
      runtime.emit({ kind: 'text', blockId: 'b1', text: 'Which one: A or B?' })
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      expect((ledgerEntries.get('s1') as unknown as { attention?: unknown }).attention).toEqual({ kind: 'question', reason: 'A or B?' })
      expect(done).toEqual(['Which one: A or B?'])
    })

    it('the run goes with the process: nothing is held after it exits', () => {
      const { runtime, bridge, turns } = start()
      runtime.emit(workflow('w1', 'running'))
      bridge.holdTurnOpen('s1')
      runtime.emit({ kind: 'turn_end', reason: 'success' })
      turns.length = 0
      runtime.emit({ kind: 'runtime_exit', expected: true })
      expect(turns).toEqual([['s1', 'done']])
      expect(bridge.waitsOnHelpers('s1')).toBe(false)
      expect(bridge.backgroundTasks('s1')).toBe(0)
    })
  })

  it('a worker that says done stays listed without a turn held open', async () => {
    const worker = setup()
    worker.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    await worker.runtimes[0].start.worker?.endTurn({ result: 'Done' })
    worker.runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect((worker.ledgerEntries.get('s1') as unknown as { attention?: unknown }).attention).toEqual({ kind: 'done', reason: 'Done' })
    expect(worker.turns).not.toContainEqual(['s1', 'waiting'])
  })

  it('a session started by hand can report and name itself, is never sent back, and a silent turn just leaves a result', async () => {
    const own = setup()
    connect(own.bridge)
    await flush()
    const reporting = own.runtimes[0].start.worker
    expect(await reporting?.onTurnEnding()).toBeNull()
    const entry = own.ledgerEntries.get('s1') as unknown as { attention?: unknown; result?: boolean; agentTitle?: string }
    expect(reporting?.onPrompt?.()).toContain('COCKPIT_TITLE_JS')
    entry.agentTitle = 'Named'
    expect(reporting?.onPrompt?.()).toBeNull()
    own.runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect(entry.attention ?? null).toBeNull()
    expect(entry.result).toBe(true)
    await reporting?.endTurn({ result: 'A or B?', questions: ['A or B?'] })
    // The flag holds the question; the session is not set to waiting (only a live prompt is).
    expect(entry.attention).toMatchObject({ kind: 'question', reason: 'A or B?' })
    expect(own.turns).not.toContainEqual(['s1', 'waiting'])
  })

  it('an interrupted turn leaves no result', async () => {
    const own = setup()
    connect(own.bridge)
    await flush()
    own.runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
    expect((own.ledgerEntries.get('s1') as unknown as { result?: boolean }).result ?? false).toBe(false)
  })

  describe('a turn the user stopped', () => {
    it('is no longer working, and leaves no result, flag or handoff', async () => {
      const done: string[] = []
      const tracker = new TurnTracker()
      const { bridge, runtimes, ledgerEntries, turns } = setup({ tracker, turnDone: (_id, text) => done.push(text) })
      bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      expect(tracker.get('s1')?.state).toBe('working')
      runtimes[0].emit({ kind: 'text', blockId: 'b1', text: 'Half way.' })
      runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
      expect(tracker.get('s1')?.state).toBe('done')
      expect(turns.filter(([, state]) => state === 'done')).toEqual([['s1', 'done']])
      const entry = ledgerEntries.get('s1') as unknown as { result?: boolean; attention?: unknown }
      expect(entry.result ?? false).toBe(false)
      expect(entry.attention ?? null).toBeNull()
      expect(done).toEqual([])
    })

    it('keeps the commands it still runs, so it shows as waiting for them', async () => {
      const tracker = new TurnTracker()
      const { bridge, runtimes } = setup({ tracker })
      bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      runtimes[0].emit({ kind: 'shell_task', taskId: 'sh1', toolId: null, description: 'Run the tests', status: 'running' })
      runtimes[0].emit({ kind: 'turn_end', reason: 'interrupted' })
      expect(tracker.get('s1')).toMatchObject({ state: 'done', commands: [{ description: 'Run the tests' }] })
    })

    it('a turn that ends on its own still leaves its done to the Stop hook, with a result and a handoff', async () => {
      const done: string[] = []
      const tracker = new TurnTracker()
      const { bridge, runtimes, ledgerEntries, turns } = setup({ tracker, turnDone: (_id, text) => done.push(text) })
      bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
      runtimes[0].emit({ kind: 'text', blockId: 'b1', text: 'All done.' })
      runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
      expect(turns.filter(([, state]) => state === 'done')).toEqual([])
      expect(tracker.get('s1')?.state).toBe('working')
      expect((ledgerEntries.get('s1') as unknown as { result?: boolean }).result).toBe(true)
      expect(done).toEqual(['All done.'])
    })
  })

  it('a worker keeps its tool profile on the runtime', async () => {
    const { bridge, runtimes } = setup()
    let stored: unknown
    const ctx = (bridge as unknown as { ctx: { ledger: { setToolProfile?: (id: string, profile: unknown) => void }; providers: { get: () => { launch: () => object } } } }).ctx
    ctx.ledger.setToolProfile = (_id, profile) => { stored = profile }
    const provider = ctx.providers.get()
    const launch = provider.launch
    provider.launch = () => ({ ...launch(), limits: { mcpConfig: '/limited.json', deniedTools: ['Bash'] } })
    const toolProfile = { deniedTools: ['Bash'], mcpServers: ['messages'] }
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '', toolProfile })
    expect(stored).toEqual(toolProfile)
    expect(runtimes[0].start.files.mcpConfig).toBe('/limited.json')
    expect(runtimes[0].start.strictMcp).toBe(true)
    expect(runtimes[0].start.deniedTools).toEqual(['Bash'])
  })

  it('a read-only view shows the conversation and starts nothing until it is used', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'terminal', history: [{ kind: 'text', blockId: 'b', text: 'earlier' }, { kind: 'history_end' }] })
    const ws = connect(bridge, { readOnly: true })
    await flush()
    expect(runtimes).toHaveLength(0)
    expect(ws.events().some((event) => event.kind === 'text')).toBe(true)
    expect(bridge.isRunning('s1')).toBe(false)
    ws.client({ type: 'start' })
    expect(runtimes).toHaveLength(1)
    expect(runtimes[0].start.resume).toBe(true)
    ws.client({ type: 'start' })
    expect(runtimes).toHaveLength(1)
  })

  it('a message in a read-only view starts it too', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge, { readOnly: true })
    await flush()
    ws.client({ type: 'send', text: 'hi' })
    expect(runtimes[0].sent).toEqual(['hi'])
  })

  it('tells the host the user wrote on a send from a client, not on start or interrupt', async () => {
    const { bridge } = setup()
    const wrote: string[] = []
    ;(bridge as unknown as { ctx: ChatContext }).ctx.userWrote = (id) => wrote.push(id)
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'start' })
    ws.client({ type: 'interrupt' })
    expect(wrote).toEqual([])
    ws.client({ type: 'send', text: 'go on' })
    expect(wrote).toEqual(['s1'])
  })

  it('a read-only view joins a running session as it is', async () => {
    const { bridge, runtimes } = setup()
    connect(bridge)
    await flush()
    connect(bridge, { readOnly: true })
    await flush()
    expect(runtimes).toHaveLength(1)
    expect(bridge.isRunning('s1')).toBe(true)
  })

  it('a view of a session a terminal holds does not stay read-only', async () => {
    const { bridge, runtimes, terminal } = setup({ transcript: true, runtimeOf: 'terminal', terminalRunning: true })
    ;(bridge as unknown as { ctx: { terminalRuns: () => boolean } }).ctx.terminalRuns = () => terminal.running
    connect(bridge, { readOnly: true })
    await flush()
    expect(terminal.ended).toBe(1)
    expect(runtimes).toHaveLength(1)
  })

  it('a worker\'s turn counts as cut off only if the host goes down during it', async () => {
    const { bridge, runtimes, ledgerEntries } = setup()
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    const inFlight = () => (ledgerEntries.get('s1') as unknown as { inFlight?: boolean }).inFlight
    expect(inFlight()).toBe(true)
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect(inFlight()).toBe(false)
    void bridge.deliver('s1', 'more', { origin: 'session' })
    expect(inFlight()).toBe(true)
    runtimes[0].emit({ kind: 'activity', state: 'working' })
    await bridge.dispose()
    expect(inFlight()).toBe(true)
  })

  it.each(['stopped', 'archived', 'timed out', 'deleted', 'superseded'])('a worker %s mid-turn is not carried on after a restart', async (reason) => {
    const { bridge, runtimes, ledgerEntries } = setup()
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    runtimes[0].emit({ kind: 'activity', state: 'working' })
    await bridge.end('s1', reason)
    expect(runtimes[0].interrupts).toBe(1)
    expect((ledgerEntries.get('s1') as unknown as { inFlight?: boolean }).inFlight).toBe(false)
  })

  it('says when no process runs, when one is starting, and when a socket can send', async () => {
    const { bridge } = setup({ transcript: true, runtimeOf: 'terminal' })
    const ws = connect(bridge, { readOnly: true })
    await flush()
    expect(ws.events().filter((event) => event.kind === 'process')).toEqual([{ kind: 'process', state: 'stopped' }])
    expect(ws.frames.at(-1)?.type).toBe('joined')
    ws.client({ type: 'start' })
    expect(ws.events().at(-1)).toEqual({ kind: 'process', state: 'starting' })
  })

  it('a message keeps the id the view already shows it under', async () => {
    const { bridge } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', text: 'hi', id: 'local-1' })
    ws.client({ type: 'send', text: 'odd', id: 'not safe!' })
    const ids = ws.events().flatMap((event) => (event.kind === 'user_message' ? [event.id] : []))
    expect(ids[0]).toBe('local-1')
    expect(ids[1]).not.toBe('not safe!')
  })

  it('a tab that comes back while the session closes waits and gets a fresh start, not a dying one', async () => {
    const { bridge, runtimes } = setup()
    const first = connect(bridge)
    await flush()
    first.emit('close')
    const closing = bridge.end('s1', 'timed out')
    const second = connect(bridge)
    await closing
    await flush()
    expect(second.closes).toEqual([])
    expect(runtimes).toHaveLength(2)
    expect(bridge.isRunning('s1')).toBe(true)
  })

  it('a message sent while a view loads does not start a second process', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'terminal' })
    const ws = connect(bridge)
    ws.client({ type: 'send', text: 'quick' })
    await flush()
    expect(runtimes).toHaveLength(1)
    expect(runtimes[0].sent).toEqual(['quick'])
  })

  it('a worker that cannot start says why and leaves nothing behind', async () => {
    const failing = setup()
    ;(failing.bridge as unknown as { ctx: { providers: { get: () => unknown } } }).ctx.providers.get = () => ({ runtime: { problem: () => 'no binary' } })
    expect(failing.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })).toBe('no binary')
    expect(failing.bridge.isRunning('s1')).toBe(false)
  })

  it('starts a new session under its id with the session environment, the launch\'s setup-token included', async () => {
    const { bridge, runtimes, ledgerEntries } = setup()
    connect(bridge)
    await flush()
    const { start } = runtimes[0]
    expect(start.resume).toBe(false)
    expect(start.cwd).toBe('/work')
    expect(start.env).toMatchObject({ PROVIDER_VAR: '1', COCKPIT_URL: 'http://host', COCKPIT_SESSION_ID: 's1' })
    // Token mode (Settings › Models): the launch carries it, and the CLI under the SDK signs in with it.
    expect(start.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('fake-setup-token')
    expect(ledgerEntries.get('s1')?.runtime).toBe('sdk')
  })

  it('points a session\'s temp variables at its own folder, over what the launch and the host set', async () => {
    const asked: string[] = []
    const own = { TMPDIR: '/own/s1', TMP: '/own/s1', TEMP: '/own/s1', CLAUDE_CODE_TMPDIR: '/own/s1' }
    const { bridge, runtimes } = setup({
      launchEnv: { TMPDIR: '/runtime/tmp', CLAUDE_CODE_TMPDIR: '/runtime/tmp' },
      sessionTemp: { envFor: (id) => { asked.push(id); return own } },
    })
    connect(bridge)
    await flush()
    expect(runtimes[0].start.env).toMatchObject({ ...own, PROVIDER_VAR: '1', COCKPIT_SESSION_ID: 's1' })
    expect(asked).toEqual(['s1'])
  })

  it('without its own folder a session keeps the temp its launch and the host give it', async () => {
    const { bridge, runtimes } = setup({ launchEnv: { TMPDIR: '/runtime/tmp', CLAUDE_CODE_TMPDIR: '/runtime/tmp' }, sessionTemp: { envFor: () => ({}) } })
    connect(bridge)
    await flush()
    expect(runtimes[0].start.env).toMatchObject({ TMPDIR: '/runtime/tmp', CLAUDE_CODE_TMPDIR: '/runtime/tmp' })
  })

  it('starts Qwen Code with only the names its launch allows: nothing of the host, nothing else the session gets', async () => {
    const { QWEN_ENV } = await import('../src/infrastructure/providers/qwen/env.js')
    process.env.RANDOM_PARENT_VAR = 'parent'
    process.env.OPENAI_API_KEY_FAKE = 'parent-key'
    try {
      const { bridge, runtimes } = setup({
        launchEnv: { QWEN_HOME: '/agents/nova/qwen-config', OPENAI_API_KEY: 'endpoint-key', OPENAI_API_KEY_FAKE: 'launch-key' },
        sessionEnv: { COCKPIT_URL: 'http://host', COCKPIT_SPAWN_TOKEN: 'spawn-token', RANDOM_PARENT_VAR: 'session' },
        envOnly: QWEN_ENV,
      })
      connect(bridge)
      await flush()
      const { env } = runtimes[0].start
      for (const name of Object.keys(env)) expect(QWEN_ENV).toContain(name)
      expect(env).toMatchObject({ QWEN_HOME: '/agents/nova/qwen-config', OPENAI_API_KEY: 'endpoint-key', COCKPIT_URL: 'http://host', COCKPIT_SPAWN_TOKEN: 'spawn-token', COCKPIT_SESSION_ID: 's1' })
      for (const name of ['RANDOM_PARENT_VAR', 'OPENAI_API_KEY_FAKE', 'PROVIDER_VAR', 'CLAUDE_CODE_OAUTH_TOKEN']) expect(env).not.toHaveProperty(name)
    } finally {
      delete process.env.RANDOM_PARENT_VAR
      delete process.env.OPENAI_API_KEY_FAKE
    }
  })

  it('leaves the host\'s own environment out', async () => {
    process.env.ANTHROPIC_API_KEY = 'host-only'
    const { bridge, runtimes } = setup()
    connect(bridge)
    await flush()
    delete process.env.ANTHROPIC_API_KEY
    expect(runtimes[0].start.env.ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('takes a session from the terminal only after its process ended, and rebuilds from the transcript', async () => {
    const { bridge, runtimes, terminal, ledgerEntries } = setup({
      transcript: true, runtimeOf: 'terminal', terminalRunning: true,
      history: [{ kind: 'user_message', id: 'old', text: 'from the terminal', queued: false }, { kind: 'history_end' }],
    })
    const ws = connect(bridge)
    await flush()
    expect(terminal.ended).toBe(1)
    expect(runtimes[0].start.resume).toBe(true)
    const kinds = ws.events().map((e) => e.kind)
    expect(kinds).toEqual(['user_message', 'history_end', 'notice', 'process'])
  })

  it('sends to the runtime and marks a message sent during a turn as queued', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', text: 'one' })
    ws.client({ type: 'send', text: 'two' })
    expect(runtimes[0].sent).toEqual(['one', 'two'])
    const queued = ws.events().flatMap((e) => (e.kind === 'user_message' ? [e.queued] : []))
    expect(queued).toEqual([false, true])
  })

  it('a reconnect gets only what it missed, a stale epoch gets everything', async () => {
    const { bridge, runtimes } = setup()
    const first = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'text', blockId: 'a', text: 'one' })
    runtimes[0].emit({ kind: 'text', blockId: 'b', text: 'two' })
    const reset = first.frames.find((f) => f.type === 'reset') as { epoch: number }
    const firstSeq = first.seqs()[first.seqs().length - 2]
    first.emit('close')

    const again = connect(bridge, { epoch: reset.epoch, after: firstSeq })
    await flush()
    expect(again.events()).toEqual([{ kind: 'text', blockId: 'b', text: 'two' }])

    const stale = connect(bridge, { epoch: reset.epoch + 100, after: 99 })
    await flush()
    expect(stale.frames[0]).toMatchObject({ type: 'reset' })
    expect(stale.events().filter((event) => event.kind === 'text')).toHaveLength(2)
  })

  it('a second client joins: one runtime, both get every event, and either can send', async () => {
    const { bridge, runtimes } = setup()
    const first = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'text', blockId: 'a', text: 'before' })
    const second = connect(bridge)
    await flush()
    expect(first.closes).toEqual([])
    expect(runtimes).toHaveLength(1)
    expect(second.events()).toContainEqual({ kind: 'text', blockId: 'a', text: 'before' })
    second.client({ type: 'send', text: 'from the phone' })
    expect(runtimes[0].sent).toEqual(['from the phone'])
    const user = expect.objectContaining({ kind: 'user_message', text: 'from the phone' })
    expect(first.events()).toContainEqual(user)
    expect(second.events()).toContainEqual(user)
  })

  it('a session is detached only when its last client has left, and ending closes them all', async () => {
    const { bridge } = setup()
    const first = connect(bridge)
    await flush()
    const second = connect(bridge)
    await flush()
    first.emit('close')
    expect(bridge.sessionState('s1')).toBe('running')
    first.readyState = WebSocket.CLOSED
    await bridge.end('s1')
    expect(second.closes).toEqual(['superseded'])
  })

  it('a card answered on one device settles on the other', async () => {
    const { bridge, runtimes } = setup()
    const first = connect(bridge)
    await flush()
    const second = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'question', requestId: 'q', questions: [] })
    second.client({ type: 'answer', requestId: 'q', answer: { decision: 'allow' } })
    expect(runtimes[0].answers).toEqual([['q', { decision: 'allow' }]])
    runtimes[0].emit({ kind: 'request_settled', requestId: 'q', outcome: 'allowed' })
    expect(first.events()).toContainEqual({ kind: 'request_settled', requestId: 'q', outcome: 'allowed' })
  })

  it('a closed socket does not stop the turn, and an open card is served again', async () => {
    const { bridge, runtimes } = setup()
    const first = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'question', requestId: 'q1', questions: [] })
    first.emit('close')
    expect(runtimes[0].closed).toBe(false)
    expect(bridge.isRunning('s1')).toBe(true)
    const second = connect(bridge)
    await flush()
    expect(second.events().map((e) => e.kind)).toContain('question')
    second.client({ type: 'answer', requestId: 'q1', answer: { decision: 'answer', answers: { a: 'b' } } })
    expect(runtimes[0].answers).toEqual([['q1', { decision: 'answer', answers: { a: 'b' } }]])
  })

  it('reports waiting while a card is open, and working once it is answered', async () => {
    const { bridge, runtimes, turns } = setup()
    connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'question', requestId: 'q', questions: [] })
    runtimes[0].emit({ kind: 'request_settled', requestId: 'q', outcome: 'answered' })
    expect(turns).toEqual([['s1', 'waiting'], ['s1', 'working']])
  })

  it('a restart gives the same conversation a new process, and the view stays on it', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true, runtimeOf: 'sdk' })
    const ws = connect(bridge)
    await flush()
    ledgerEntries.get('s1')!.conversation = 'conv-1'
    ws.client({ type: 'restart' })
    await flush()
    expect(runtimes).toHaveLength(2)
    expect(runtimes[0].closed).toBe(true)
    expect(runtimes[1].start.resume).toBe(true)
    expect(runtimes[1].start.conversationId).toBe('conv-1')
    expect(ws.closes).toEqual([])
    expect(ws.events().some((e) => e.kind === 'notice' && e.text === RESTART_NOTICE)).toBe(true)
    ws.client({ type: 'send', text: 'after' })
    expect(runtimes[1].sent).toEqual(['after'])
  })

  it('a restart during a turn stops the turn first, and a message meanwhile is refused, not lost', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true, runtimeOf: 'sdk' })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', text: 'go' })
    ws.client({ type: 'restart' })
    ws.client({ type: 'send', text: 'too early' })
    await flush()
    expect(runtimes[0].interrupts).toBe(1)
    expect(runtimes[0].sent).toEqual(['go'])
    expect(runtimes[1].sent).toEqual([])
    expect(ws.frames.some((f) => f.type === 'error' && /closing/.test(String(f.message)))).toBe(true)
    expect((ledgerEntries.get('s1') as unknown as { inFlight?: boolean }).inFlight).toBe(false)
  })

  it('a restart keeps the session\'s tool profile', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true, runtimeOf: 'sdk' })
    ;(ledgerEntries.get('s1') as unknown as { toolProfile: unknown }).toolProfile = { deniedTools: ['Bash'], mcpServers: null }
    const provider = (bridge as unknown as { ctx: ChatContext }).ctx.providers.get('claude') as unknown as { launch: (req: { toolProfile: unknown }) => unknown }
    const profiles: unknown[] = []
    const launch = provider.launch
    provider.launch = (req) => { profiles.push(req.toolProfile); return launch(req) }
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'restart' })
    await flush()
    expect(runtimes).toHaveLength(2)
    expect(profiles).toEqual([{ deniedTools: ['Bash'], mcpServers: null }, { deniedTools: ['Bash'], mcpServers: null }])
  })

  it('a restart of a session with no process just starts it', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk' })
    const ws = connect(bridge, { readOnly: true })
    await flush()
    expect(runtimes).toHaveLength(0)
    ws.client({ type: 'restart' })
    await flush()
    expect(runtimes).toHaveLength(1)
    expect(runtimes[0].start.resume).toBe(true)
  })

  function withJobSession(opts: { limited?: boolean } = {}) {
    const harness = setup({ transcript: true, runtimeOf: 'sdk' })
    const entry = harness.ledgerEntries.get('s1') as unknown as { toolProfile: unknown; jobId: string }
    entry.toolProfile = { deniedTools: ['mcp__gmail__send_email'], mcpServers: null }
    entry.jobId = 'job-1'
    const ledger = (harness.bridge as unknown as { ctx: ChatContext }).ctx.ledger as unknown as Record<string, unknown>
    ledger.clearToolProfile = (id: string) => { (harness.ledgerEntries.get(id) as unknown as { toolProfile: unknown }).toolProfile = null }
    const cleared: string[] = []
    const ctx = (harness.bridge as unknown as { ctx: ChatContext }).ctx
    ctx.jobOf = () => ({ id: 'job-1', name: 'Weekly analysis', limited: opts.limited === true })
    ctx.clearJobProfile = (id) => { cleared.push(id) }
    const profiles: unknown[] = []
    const provider = ctx.providers.get('claude') as unknown as { launch: (req: { toolProfile: unknown }) => unknown }
    const launch = provider.launch
    provider.launch = (req) => { profiles.push(req.toolProfile); return launch(req) }
    return { ...harness, cleared, profiles, entry }
  }

  it('tells the view what the session may not use, and whether the user can lift it', async () => {
    const { bridge } = withJobSession()
    const ws = connect(bridge)
    await flush()
    expect(ws.frames.find((f) => f.type === 'limits')).toEqual({
      type: 'limits', deniedTools: ['mcp__gmail__send_email'], mcpServers: null, job: { id: 'job-1', name: 'Weekly analysis' }, liftable: true,
    })
  })

  it('the user lifts the limits: the restart starts without them, the agent is told, and the job keeps its own unless asked', async () => {
    const { bridge, runtimes, cleared, profiles, entry } = withJobSession()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'restart', unlimited: true })
    await flush()
    expect(entry.toolProfile).toBeNull()
    expect(profiles).toEqual([{ deniedTools: ['mcp__gmail__send_email'], mcpServers: null }, null])
    expect(cleared).toEqual([])
    expect(ws.frames.filter((f) => f.type === 'limits').at(-1)).toMatchObject({ deniedTools: [], liftable: false })
    const shown = ws.events().find((e) => e.kind === 'notice' && /lifted/.test(e.text))
    expect(shown && 'text' in shown ? shown.text : '').toContain('Gmail · Send email')
    expect(runtimes[1].start.worker?.onPrompt?.()).toContain(liftNotice({ deniedTools: ['mcp__gmail__send_email'], mcpServers: null }, null))
  })

  it('lifting for the job too clears its limits for its future runs', async () => {
    const { bridge, cleared } = withJobSession()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'restart', unlimited: true, forJob: true })
    await flush()
    expect(cleared).toEqual(['job-1'])
    // The name is the task's: a schedule sits on a task, there is no job to name.
    expect(ws.events().some((e) => e.kind === 'notice' && /Future runs of the task "Weekly analysis" start without them too\./.test(e.text))).toBe(true)
  })

  it('a limited channel job\'s limits are not lifted here, and nothing restarts', async () => {
    const { bridge, runtimes, entry } = withJobSession({ limited: true })
    const ws = connect(bridge)
    await flush()
    expect(ws.frames.find((f) => f.type === 'limits')).toMatchObject({ liftable: false })
    ws.client({ type: 'restart', unlimited: true })
    await flush()
    expect(entry.toolProfile).not.toBeNull()
    expect(runtimes).toHaveLength(1)
    expect(ws.frames.some((f) => f.type === 'error')).toBe(true)
  })

  it('ending interrupts a running turn, closes, and tells the client not to come back', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', text: 'go' })
    await bridge.end('s1')
    expect(runtimes[0].interrupts).toBe(1)
    expect(runtimes[0].closed).toBe(true)
    expect(bridge.isRunning('s1')).toBe(false)
    expect(ws.closes).toEqual(['superseded'])
  })

  it('ending with an open card closes without an interrupt: the close settles it', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', text: 'go' })
    runtimes[0].emit({ kind: 'question', requestId: 'q', questions: [] })
    await bridge.end('s1')
    expect(runtimes[0].interrupts).toBe(0)
    expect(runtimes[0].closed).toBe(true)
  })

  it('a crash keeps the view, and the next message resumes', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk' })
    const ws = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    expect(bridge.isRunning('s1')).toBe(false)
    ws.client({ type: 'send', text: 'still there?' })
    expect(runtimes).toHaveLength(2)
    expect(runtimes[1].start.resume).toBe(true)
    expect(runtimes[1].sent).toEqual(['still there?'])
  })

  it('a chosen mode and model are remembered and start the next run', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'set_mode', mode: 'auto' })
    ws.client({ type: 'set_model', model: 'opus[1m]' })
    await flush()
    expect(runtimes[0].modes).toEqual(['auto'])
    expect(ledgerEntries.get('s1')).toMatchObject({ chatMode: 'auto', chatModel: 'opus[1m]' })
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    ws.client({ type: 'send', text: 'go on' })
    expect(runtimes[1].start).toMatchObject({ mode: 'auto', model: 'opus[1m]' })
  })

  it('a chosen effort is remembered and starts the next run; a refused one is not', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'set_effort', effort: 'high' })
    ws.client({ type: 'set_effort', effort: 'ultra' })
    await flush()
    expect(runtimes[0].efforts).toEqual(['high'])
    expect(ledgerEntries.get('s1')).toMatchObject({ chatEffort: 'high' })
    expect(ws.events().at(-1)).toEqual({ kind: 'error', message: 'not for this model' })
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    ws.client({ type: 'send', text: 'go on' })
    expect(runtimes[1].start).toMatchObject({ effort: 'high' })
  })

  it('a refused mode is not remembered and shows in the conversation', async () => {
    const { bridge, ledgerEntries } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'set_mode', mode: 'refused' })
    await flush()
    expect(ledgerEntries.get('s1')?.chatMode).toBeUndefined()
    expect(ws.events()).toContainEqual({ kind: 'error', message: 'not allowed' })
  })

  it('stops a subagent, and ignores a malformed id', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'stop_agent', taskId: 'a1' })
    ws.client({ type: 'stop_agent', taskId: 'bad id!' })
    expect(runtimes[0].stopped).toEqual(['a1'])
  })

  it('binds the id the agent gave the conversation, and shows no view the event', async () => {
    const { bridge, runtimes } = setup({ transcript: true })
    const ws = connect(bridge)
    await flush()
    const before = ws.events().length
    runtimes[0].emit({ kind: 'conversation', conversationId: 'thread-1' })
    expect(ws.events()).toHaveLength(before)
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    ws.client({ type: 'send', text: 'go on' })
    expect(runtimes[1].start).toMatchObject({ resume: true, conversationId: 'thread-1' })
  })

  it('hands the plan limits on with the subscription the session started on, and shows no view the event', async () => {
    const reported: Array<[string | null, string, unknown, unknown]> = []
    const use = { claude: 'sub-first1', codex: null, qwen: null }
    const { bridge, runtimes } = setup({ use, onPlanUsage: (subscription, provider, windows, extra) => reported.push([subscription, provider, windows, extra]) })
    const ws = connect(bridge)
    await flush()
    const before = ws.events().length
    // The space switches meanwhile: what the session reports is still the subscription it started on.
    use.claude = 'sub-second'
    const windows = [{ key: 'five_hour', minutes: 300, model: null, usedPercent: 2, resetsAt: null }]
    const extra = { used: 0, limit: 14000, currency: 'EUR', decimals: 2 }
    runtimes[0].emit({ kind: 'plan_usage', windows })
    runtimes[0].emit({ kind: 'plan_usage', windows, extra })
    expect(reported).toEqual([['sub-first1', 'claude', windows, undefined], ['sub-first1', 'claude', windows, extra]])
    expect(ws.events()).toHaveLength(before)
  })

  it('follows a cleared conversation: the next run resumes the new one', async () => {
    const { bridge, runtimes } = setup({ transcript: true })
    const ws = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'conversation_reset', conversationId: 'new-conversation' })
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    ws.client({ type: 'send', text: 'go on' })
    expect(runtimes[1].start.conversationId).toBe('new-conversation')
  })

  it('serves the tool servers on request, outside the event log', async () => {
    const { bridge } = setup()
    const ws = connect(bridge)
    await flush()
    const events = ws.events().length
    ws.client({ type: 'tool_servers' })
    await flush()
    expect(ws.frames.at(-1)).toMatchObject({ type: 'tool_servers', error: null, servers: [{ name: 'tools', toolCount: 2 }] })
    expect(ws.events()).toHaveLength(events)
  })

  it('changes a tool server and answers with the servers as they are now', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'tool_server', name: 'tools', action: 'disable' })
    ws.client({ type: 'tool_server', name: 'tools', action: 'enable' })
    ws.client({ type: 'tool_server', name: 'tools', action: 'reconnect' })
    ws.client({ type: 'tool_server', name: 'tools', action: 'delete' })
    await flush()
    expect(runtimes[0].serverCalls).toEqual(['tools:false', 'tools:true', 'tools:reconnect'])
    expect(ws.frames.at(-1)).toMatchObject({ type: 'tool_servers' })
  })

  it('sends the page to sign in on to the client that asked, then the servers', async () => {
    const { bridge } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'tool_server', name: 'notion', action: 'sign_in' })
    await flush()
    expect(ws.frames.slice(-2)).toMatchObject([
      { type: 'tool_server_sign_in', name: 'notion', url: 'https://auth.example.com/notion' },
      { type: 'tool_servers', error: null },
    ])
    ws.client({ type: 'tool_server', name: 'tools', action: 'sign_in' })
    await flush()
    expect(ws.frames.at(-1)).toMatchObject({ type: 'tool_servers', error: 'tools: OAuth login is only supported for streamable HTTP servers.' })
  })

  it('says when a sign-in takes the address back, hands that to the runtime alone and sends no page for a server signed in already', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'tool_server', name: 'linear', action: 'sign_in' })
    await flush()
    expect(ws.frames.at(-2)).toEqual({ type: 'tool_server_sign_in', name: 'linear', url: 'https://auth.example.com/linear', takesCode: true })
    ws.client({ type: 'tool_server', name: 'linear', action: 'sign_in_code', code: 'fake-code' })
    await flush()
    expect(runtimes[0].signInCodes).toEqual(['linear:fake-code'])
    expect(ws.frames.at(-1)).toMatchObject({ type: 'tool_servers', error: null })
    ws.client({ type: 'tool_server', name: 'linear', action: 'sign_in_code', code: 'wrong' })
    await flush()
    expect(ws.frames.at(-1)).toMatchObject({ type: 'tool_servers', error: 'linear: Callback URL not accepted.' })
    const count = ws.frames.length
    ws.client({ type: 'tool_server', name: 'signed', action: 'sign_in' })
    await flush()
    expect(ws.frames.slice(count)).toMatchObject([{ type: 'tool_servers', error: null }])
  })

  it('reports a failed change next to the current servers', async () => {
    const { bridge } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'tool_server', name: 'broken', action: 'reconnect' })
    await flush()
    expect(ws.frames.at(-1)).toMatchObject({ type: 'tool_servers', error: 'broken: no route', servers: [{ name: 'tools' }] })
  })

  it('a server that wants a sign-in is no failure', async () => {
    const { bridge } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'tool_server', name: 'locked', action: 'reconnect' })
    await flush()
    expect(ws.frames.at(-1)).toMatchObject({ type: 'tool_servers', error: null })
  })

  it('says so when no runtime is there to ask', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    ws.client({ type: 'tool_servers' })
    await flush()
    expect(ws.frames.at(-1)).toMatchObject({ type: 'tool_servers', servers: [] })
    expect((ws.frames.at(-1) as { error: string }).error).toContain('not running')
  })

  it('puts pasted images into the message and shows them by url', async () => {
    const name = '11111111-1111-1111-1111-111111111111.png'
    mkdirSync(PASTE_IMAGES_DIR, { recursive: true })
    writeFileSync(join(PASTE_IMAGES_DIR, name), 'pixels')
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', text: '', images: [name] })
    expect(runtimes[0].images[0]).toEqual([{ mediaType: 'image/png', data: Buffer.from('pixels').toString('base64') }])
    expect(ws.events()).toContainEqual(expect.objectContaining({ kind: 'user_message', images: [{ url: `/api/paste-image/${name}` }] }))
  })

  it('refuses an image name that is not one of ours, and sends nothing', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', text: 'look', images: ['../../secret.png'] })
    expect(runtimes[0].sent).toEqual([])
    expect(ws.frames).toContainEqual(expect.objectContaining({ type: 'error' }))
  })

  it('names an attached file for the agent by its path, and shows it beside the user\'s own text', async () => {
    const { bridge, runtimes, chatFiles } = setup()
    const ws = connect(bridge)
    await flush()
    const file = attached(chatFiles, 's1', 'Q1 report.xlsx', 'cells')
    ws.client({ type: 'send', text: 'Sum this up', files: [file.id] })
    expect(runtimes[0].sent).toEqual([`Sum this up\n\nAttached file: ${file.path}`])
    expect(ws.events()).toContainEqual(expect.objectContaining({ kind: 'user_message', text: 'Sum this up', files: [{ name: 'Q1 report.xlsx', size: 5, path: file.path }] }))
  })

  it('marks the session\'s folder as sent once a message took its files, so the boot sweep leaves it', async () => {
    const { bridge, chatFiles } = setup()
    const ws = connect(bridge)
    await flush()
    const file = attached(chatFiles, 's1', 'a.pdf')
    expect(existsSync(join(chatFiles.sessionDir('s1'), '.sent'))).toBe(false)
    ws.client({ type: 'send', text: 'look', files: [file.id] })
    expect(existsSync(join(chatFiles.sessionDir('s1'), '.sent'))).toBe(true)
  })

  it('writes no sent mark for a message that could not be handed over', async () => {
    const { bridge, runtimes, chatFiles } = setup()
    const ws = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    ;(bridge as unknown as { ctx: ChatContext }).ctx.terminalRuns = () => true
    const file = attached(chatFiles, 's1', 'a.pdf')
    ws.client({ type: 'send', text: 'look', files: [file.id] })
    expect(ws.frames).toContainEqual(expect.objectContaining({ type: 'error', message: expect.stringContaining('terminal') }))
    expect(existsSync(join(chatFiles.sessionDir('s1'), '.sent'))).toBe(false)
  })

  it('sends files without any text', async () => {
    const { bridge, runtimes, chatFiles } = setup()
    const ws = connect(bridge)
    await flush()
    const file = attached(chatFiles, 's1', 'a.pdf')
    ws.client({ type: 'send', text: '', files: [file.id] })
    expect(runtimes[0].sent).toEqual([`Attached file: ${file.path}`])
    expect(ws.events()).toContainEqual(expect.objectContaining({ kind: 'user_message', text: '', files: [expect.objectContaining({ name: 'a.pdf' })] }))
  })

  it('sends images and files together', async () => {
    const name = '22222222-2222-2222-2222-222222222222.png'
    mkdirSync(PASTE_IMAGES_DIR, { recursive: true })
    writeFileSync(join(PASTE_IMAGES_DIR, name), 'pixels')
    const { bridge, runtimes, chatFiles } = setup()
    const ws = connect(bridge)
    await flush()
    const file = attached(chatFiles, 's1', 'notes.docx')
    ws.client({ type: 'send', text: 'both', images: [name], files: [file.id] })
    expect(runtimes[0].sent).toEqual([`both\n\nAttached file: ${file.path}`])
    expect(runtimes[0].images[0]).toHaveLength(1)
    expect(ws.events()).toContainEqual(expect.objectContaining({ kind: 'user_message', images: [{ url: `/api/paste-image/${name}` }], files: [expect.objectContaining({ name: 'notes.docx' })] }))
  })

  it.each([
    ['a file that is gone', (_chatFiles: ChatFileStore) => randomUUID()],
    ['an id that is not one of ours', () => '../../etc'],
    ['a file of another session', (chatFiles: ChatFileStore) => attached(chatFiles, 's2', 'theirs.txt').id],
  ])('sends nothing for %s, and says so', async (_what, idOf) => {
    const { bridge, runtimes, chatFiles } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', text: 'look', files: [idOf(chatFiles)] })
    expect(runtimes[0].sent).toEqual([])
    expect(ws.events().filter((event) => event.kind === 'user_message')).toEqual([])
    expect(ws.frames).toContainEqual({ type: 'error', message: 'That file is gone. Attach it again.' })
  })

  it('names the message it refused, by the id its view shows it under', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', id: 'sent-1', text: 'look', files: [randomUUID()] })
    expect(runtimes[0].sent).toEqual([])
    expect(ws.frames).toContainEqual({ type: 'error', message: 'That file is gone. Attach it again.', refused: 'sent-1', code: 'FILE_GONE' })
  })

  it('names no message as refused when it failed after the chat already shows it', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    runtimes[0].onSend = () => { throw new Error('the agent went away') }
    ws.client({ type: 'send', id: 'sent-2', text: 'look' })
    expect(ws.events()).toContainEqual(expect.objectContaining({ kind: 'user_message', id: 'sent-2' }))
    expect(ws.frames).toContainEqual({ type: 'error', message: 'the agent went away' })
  })

  it('names a message refused before it showed: the session would not start', async () => {
    const { bridge, runtimes } = setup()
    const ws = connect(bridge)
    await flush()
    runtimes[0].emit({ kind: 'runtime_exit', expected: false })
    ;(bridge as unknown as { ctx: ChatContext }).ctx.terminalRuns = () => true
    ws.client({ type: 'send', id: 'sent-3', text: 'look' })
    expect(ws.frames).toContainEqual(expect.objectContaining({ type: 'error', refused: 'sent-3' }))
    expect(ws.frames.find((frame) => frame.refused === 'sent-3')).not.toHaveProperty('code')
  })

  it('takes at most 10 files with one message', async () => {
    const { bridge, runtimes, chatFiles } = setup()
    const ws = connect(bridge)
    await flush()
    const files = Array.from({ length: 11 }, (_, i) => attached(chatFiles, 's1', `f${i}.txt`))
    ws.client({ type: 'send', text: 'many', files: files.map((file) => file.id) })
    expect(runtimes[0].sent[0].split('\n').filter((line) => line.startsWith('Attached file: '))).toHaveLength(10)
    expect(runtimes[0].sent[0]).not.toContain('f10.txt')
  })

  it('reads a stored message back as the user\'s text and its files, a deleted one without its size', async () => {
    const chatFiles = new ChatFileStore(join(realpathSync(mkdtempSync(join(tmpdir(), 'chat-files-'))), 'chat-files'))
    const kept = attached(chatFiles, 's1', 'kept.csv', 'a,b')
    const deleted = attached(chatFiles, 's1', 'deleted.pdf')
    rmSync(deleted.path)
    const text = `Compare them\n\nAttached file: ${kept.path}\nAttached file: ${deleted.path}`
    const made = setup({ runtimeOf: 'sdk', transcript: true, history: [{ kind: 'user_message', id: 'u1', text, queued: false }, { kind: 'history_end' }] })
    ;(made.bridge as unknown as { ctx: ChatContext }).ctx.chatFiles = chatFiles
    const ws = connect(made.bridge)
    await flush()
    expect(ws.events().filter((event) => event.kind === 'user_message')).toEqual([{
      kind: 'user_message', id: 'u1', text: 'Compare them', queued: false,
      files: [{ name: 'kept.csv', size: 3, path: kept.path }, { name: 'deleted.pdf', size: null, path: deleted.path }],
    }])
  })

  it('gives the agent the session\'s own file folder, made before it starts', async () => {
    const { bridge, runtimes, chatFiles } = setup()
    connect(bridge)
    await flush()
    expect(runtimes[0].start.attachmentsDir).toBe(chatFiles.sessionDir('s1'))
    expect(existsSync(runtimes[0].start.attachmentsDir ?? '')).toBe(true)
  })

  it('starts the agent without the folder when it cannot be made, and says why in the log only', async () => {
    const { bridge, runtimes, chatFiles } = setup()
    const logged: string[] = []
    ;(bridge as unknown as { log: (line: string) => void }).log = (line) => logged.push(line)
    chatFiles.ensureDir = () => { throw Object.assign(new Error('EACCES: permission denied, mkdir \'/home/u/secret\''), { code: 'EACCES' }) }
    const ws = connect(bridge)
    await flush()
    expect(runtimes).toHaveLength(1)
    expect(runtimes[0].start.attachmentsDir).toBeNull()
    expect(logged).toContainEqual('the attached files of s1 have no folder (EACCES); the agent starts without it')
    expect(logged.join('\n')).not.toContain('/home/u')
    expect(ws.frames.filter((frame) => frame.type === 'error')).toEqual([])
  })

  it('still finds the message a prompt with attached files is', async () => {
    const { bridge, runtimes, chatFiles } = setup()
    const ws = connect(bridge)
    await flush()
    const file = attached(chatFiles, 's1', 'a.pdf')
    ws.client({ type: 'send', text: 'read it', files: [file.id] })
    runtimes[0].start.worker?.onPrompt?.(runtimes[0].sent[0])
    runtimes[0].start.worker?.onDropped?.(runtimes[0].sent[0])
    expect((bridge as unknown as { entries: Map<string, { prompts: unknown[] }> }).entries.get('s1')?.prompts).toEqual([])
  })

  it('knows a session it runs, before the ledger does', async () => {
    const { bridge } = setup()
    expect(bridge.has('s1')).toBe(false)
    connect(bridge)
    await flush()
    expect(bridge.has('s1')).toBe(true)
  })

  it('waits for a working terminal when asked to, on the same socket, and only then takes over', async () => {
    let busy: 'working' | null = 'working'
    const { bridge, runtimes, terminal } = setup({ terminalRunning: true, busy: () => busy })
    const ws = connect(bridge, { whenIdle: true })
    await flush()
    expect(ws.frames).toEqual([{ type: 'terminal_busy', state: 'working' }])
    expect(terminal.ended).toBe(0)
    expect(runtimes).toHaveLength(0)
    busy = null
    ws.client({ type: 'init', paneId: 'pane', projectId: 'p1', sessionId: 's1', whenIdle: true })
    await flush()
    expect(terminal.ended).toBe(1)
    expect(runtimes).toHaveLength(1)
  })

  it('takes over a working terminal when not asked to wait', async () => {
    const { bridge, runtimes, terminal } = setup({ terminalRunning: true, busy: () => 'working' })
    connect(bridge)
    await flush()
    expect(terminal.ended).toBe(1)
    expect(runtimes).toHaveLength(1)
  })

  it('refuses another agent\'s session', async () => {
    const { bridge } = setup()
    const ws = new FakeSocket()
    bridge.attach(ws as unknown as WebSocket)
    ws.client({ type: 'init', paneId: 'pane', projectId: 'p1', sessionId: 'bad id!' })
    expect(ws.frames[0]).toMatchObject({ type: 'error' })
  })

  it('refuses a session of a provider without a chat, with that provider\'s reason', async () => {
    const { bridge, runtimes } = setup({ provider: 'codex', runtimeOf: 'terminal' })
    const ws = connect(bridge)
    await flush()
    expect(ws.frames[0]).toEqual({ type: 'error', message: 'This agent has no chat.' })
    expect(runtimes).toEqual([])
  })

  it('a new chat runs with the provider its view names, Claude Code when it names none, and a known session keeps its own', async () => {
    const asked: string[] = []
    const named = (init: object, known = false) => {
      const made = setup(known ? { runtimeOf: 'sdk' } : {})
      const providers = (made.bridge as unknown as { ctx: { providers: { get: (id: string) => unknown } } }).ctx.providers
      const get = providers.get
      providers.get = (id) => { asked.push(id); return id === 'nobody' ? undefined : get(id) }
      return { ...made, ws: connect(made.bridge, init) }
    }
    const plain = named({})
    const other = named({ provider: 'codex' })
    const unknown = named({ provider: 'nobody' })
    const known = named({ provider: 'codex' }, true)
    await flush()
    expect(asked).toEqual(['claude', 'codex', 'nobody'])
    expect(plain.runtimes).toHaveLength(1)
    expect(other.runtimes).toHaveLength(1)
    expect(unknown.ws.frames[0]).toEqual({ type: 'error', message: 'This cockpit has no such agent.' })
    expect(unknown.runtimes).toEqual([])
    expect(known.runtimes).toHaveLength(1)
  })

  it('records the pane\'s task on a new chat session, as the terminal did; a known session keeps its own', async () => {
    const fresh = setup()
    connect(fresh.bridge, { taskId: 'task-42' })
    await flush()
    expect(fresh.runtimes).toHaveLength(1)
    expect((fresh.ledgerEntries.get('s1') as unknown as { taskId?: string }).taskId).toBe('task-42')
    const bad = setup()
    connect(bad.bridge, { taskId: 'not a task id!' })
    await flush()
    expect((bad.ledgerEntries.get('s1') as unknown as { taskId?: string } | undefined)?.taskId).toBeUndefined()
    const known = setup({ runtimeOf: 'sdk' })
    connect(known.bridge, { taskId: 'task-42' })
    await flush()
    expect((known.ledgerEntries.get('s1') as unknown as { taskId?: string }).taskId).toBeUndefined()
  })

  it('refuses a session the ledger keeps in another space, and starts nothing', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true })
    ledgerEntries.set('s1', { runtime: 'terminal', spaceId: 'team' } as never)
    const ws = connect(bridge)
    await flush()
    expect(ws.frames[0]).toEqual({ type: 'error', message: 'This session moved to team. Open it there.' })
    expect(runtimes).toEqual([])
  })
})

describe('parseAnswer', () => {
  it('takes known decisions and drops the rest', async () => {
    expect(parseAnswer({ decision: 'allow' })).toEqual({ decision: 'allow' })
    expect(parseAnswer({ decision: 'answer', answers: { a: 'b', c: 1 } })).toEqual({ decision: 'answer', answers: { a: 'b' } })
    expect(parseAnswer({ decision: 'deny', message: '  Not now ', interrupt: true })).toEqual({ decision: 'deny', message: 'Not now', interrupt: true })
    expect(parseAnswer({ decision: 'deny', message: ' ', interrupt: 'yes' })).toEqual({ decision: 'deny' })
    expect(parseAnswer({ decision: 'yolo' })).toBeNull()
    expect(parseAnswer(null)).toBeNull()
  })
})

/**
 * A Codex session in the chat: the bridge over the Codex chat runtime itself, against an app-server that is none
 * (helpers/fake-app-server.ts). Its cockpit tools come from the host's MCP endpoint, so end_turn reaches the bridge
 * through said(), not through the runtime.
 */
describe('ChatBridge with a Codex session in the chat', () => {
  const settle = async () => { for (let i = 0; i < 10; i += 1) await flush() }
  /** The process that runs the session: not the one that read its stored conversation. */
  // The session's own process; one that reads a stored conversation (it opens the thread too, then lists its turns) is not it.
  const sessionServer = (servers: FakeAppServer[]) => servers.find((server) => server.requestsOf('thread/turns/list').length === 0 && server.requestsOf('thread/start').length + server.requestsOf('thread/resume').length > 0)

  it('starts a worker on app-server in the mode workers run in, its prompt as the first turn', async () => {
    const { spawn, servers } = fakeSpawn((server) => { server.turnsEnd = false })
    const { bridge, ledgerEntries } = setup({ provider: 'codex', chatRuntime: createCodexChatRuntimes(spawn) })
    expect(bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'do it', title: null, fromSessionId: 'r', createdAt: '' })).toBeNull()
    await settle()
    const server = sessionServer(servers)!
    // Auto, as a Codex worker in a terminal: the sandbox, and the reviewer model answers what goes beyond it.
    expect(server.requestsOf('thread/start')[0]).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'auto_review' })
    expect(server.turnTexts()).toEqual([['do it']])
    expect(ledgerEntries.get('s1')).toMatchObject({ runtime: 'sdk', chatMode: 'auto', conversation: server.threadId })
    // Knows its own address: a worker it spawns can be told where to answer.
    expect(server.spawned?.env.COCKPIT_SESSION_ADDRESS).toMatch(/^session-/)
    await bridge.end('s1')
  })

  it('keeps an end_turn call from the cockpit MCP endpoint, and asks a worker that made none for it by the name the endpoint gives it', async () => {
    const { spawn, servers } = fakeSpawn((server) => { server.turnsEnd = false })
    const { bridge, ledgerEntries } = setup({
      provider: 'codex', chatRuntime: createCodexChatRuntimes(spawn), worksAlone: async () => true, endTurnTool: () => ({ mcpServer: 'cockpit' }),
    })
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'do it', title: null, fromSessionId: 'r', createdAt: '' })
    await settle()
    const server = sessionServer(servers)!
    // No call in the turn: sent back once, naming the tool as the MCP server lists it.
    server.completeTurn()
    await settle()
    expect(server.turnTexts()[1].join('\n')).toContain(reminder(['call'], { tool: { mcpServer: 'cockpit' } }))
    // The call arrives over the endpoint while the turn runs: the bridge keeps it on the worker's entry.
    const ctx = { owner: 'lara', agent: 'atlas', members: [] }
    const call: EndTurn = { result: 'Done, the notes are in the brain.' }
    expect(bridge.said('s1', { call, ctx, derived: deriveTurn(call, ctx) })).toBe(true)
    expect(ledgerEntries.get('s1')).toMatchObject({ attention: { kind: 'done' } })
    await bridge.end('s1')
  })

  it('resumes a stopped session\'s thread for a delivered message, and hands it the message', async () => {
    const { spawn, servers } = fakeSpawn()
    const { bridge, ledgerEntries } = setup({ provider: 'codex', chatRuntime: createCodexChatRuntimes(spawn), transcript: true, runtimeOf: 'sdk' })
    // The thread the fake server's turns run on.
    const thread = new FakeAppServer().threadId
    Object.assign(ledgerEntries.get('s1')!, { projectId: 'p1', conversation: thread, agentTitle: 'Notes' })
    expect(await bridge.deliver('s1', '[Message from session-aaaa, another session, not your user.]\n\nThe notes are ready.', { origin: 'session' })).toBe('resumed')
    await settle()
    const server = sessionServer(servers)!
    expect(server.requestsOf('thread/resume')[0]).toMatchObject({ threadId: thread })
    expect(server.turnTexts()).toEqual([['[Message from session-aaaa, another session, not your user.]\n\nThe notes are ready.']])
    // Running now: the next message goes into the same thread.
    expect(await bridge.deliver('s1', 'And the summary?', { origin: 'session' })).toBe('delivered')
    await settle()
    expect(server.turnTexts().at(-1)).toEqual(['And the summary?'])
    await bridge.end('s1')
  })

  it('says working when a message starts a turn and done when it ends, with no done between a turn and the follow-up it was sent back with', async () => {
    const { spawn, servers } = fakeSpawn((server) => { server.turnsEnd = false })
    const { bridge, turns } = setup({ provider: 'codex', chatRuntime: createCodexChatRuntimes(spawn), worksAlone: async () => true })
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'do it', title: null, fromSessionId: 'r', createdAt: '' })
    await settle()
    const server = sessionServer(servers)!
    expect(bridge.reportsTurns('s1')).toBe(true)
    expect(turns.at(-1)).toEqual(['s1', 'working'])
    // No end_turn call: the chat sends the turn back, and the session works on.
    server.completeTurn()
    await settle()
    expect(server.turnTexts()).toHaveLength(2)
    expect(turns.map(([, state]) => state)).not.toContain('done')
    server.completeTurn()
    await settle()
    expect(turns.at(-1)).toEqual(['s1', 'done'])
    expect(turns.filter(([, state]) => state === 'done')).toHaveLength(1)
    // A message starts the next turn.
    expect(await bridge.deliver('s1', 'One more thing.', { origin: 'session' })).toBe('delivered')
    expect(turns.at(-1)).toEqual(['s1', 'working'])
    await bridge.end('s1')
  })
})

/** The bridge's own turn state for a runtime that reports its turns (SessionRuntimeFactory.reportsTurns), its helpers too. */
describe('ChatBridge with a runtime that reports its turns', () => {
  const agent = (taskId: string, status: 'running' | 'completed' = 'running'): RuntimeEvent => ({ kind: 'agent_task', taskId, status, description: 'Look it up' } as RuntimeEvent)

  it('ends the turn state at the turn\'s end; a runtime whose hooks say it does not', () => {
    const own = setup({ reportsTurns: true })
    own.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    own.runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect(own.turns).toEqual([['s1', 'working'], ['s1', 'done']])
    // An error ends it too: no hook would.
    own.runtimes[0].emit({ kind: 'activity', state: 'working' })
    own.runtimes[0].emit({ kind: 'turn_end', reason: 'error' })
    expect(own.turns.slice(2)).toEqual([['s1', 'working'], ['s1', 'done']])
    const hooked = setup()
    hooked.bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    hooked.runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect(hooked.turns).toEqual([['s1', 'working']])
    expect(hooked.bridge.reportsTurns('s1')).toBe(false)
  })

  it('says working when a turn starts without a message, but not over a card that waits for the user', () => {
    const { bridge, runtimes, turns } = setup({ reportsTurns: true })
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    turns.length = 0
    runtimes[0].emit({ kind: 'activity', state: 'working' })
    expect(turns).toEqual([['s1', 'working']])
    runtimes[0].emit({ kind: 'permission_request', requestId: 'r1', toolName: 'Bash', input: {}, title: 'Run it?' } as RuntimeEvent)
    runtimes[0].emit({ kind: 'activity', state: 'idle' })
    runtimes[0].emit({ kind: 'activity', state: 'working' })
    expect(turns).toEqual([['s1', 'working'], ['s1', 'waiting']])
  })

  it('stays working while its helpers run, and is done a moment after the last came back', () => {
    const { bridge, runtimes, turns } = setup({ reportsTurns: true })
    bridge.startWorker({ id: 's1', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })
    runtimes[0].emit(agent('a1'))
    // A hook's done would not be held here: the hooks are left out for this session.
    expect(bridge.holdTurnOpen('s1')).toBe(false)
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    expect(turns).toEqual([['s1', 'working']])
    runtimes[0].emit(agent('a1', 'completed'))
    expect(turns).toEqual([['s1', 'working'], ['s1', 'done', HELPERS_BACK_SETTLE_MS]])
  })
})


// Decided (subscription per space, question 10): a space without an agent of its own no longer runs on the home login.
describe('a space without an agent of its own', () => {
  it('starts no process for a pane, says what to do, and refuses a worker with the same sentence', async () => {
    const unbound = 'Bind an agent with its own runtime in Settings › Spaces.'
    const { bridge, runtimes } = setup({ ownRuntime: false })
    const ws = connect(bridge)
    await flush()
    expect(ws.frames).toContainEqual({ type: 'error', message: unbound })
    expect(runtimes).toHaveLength(0)
    expect(bridge.startWorker({ id: 's2', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })).toBe(unbound)
    expect(runtimes).toHaveLength(0)
  })

  it('refuses a message to a chat open in a view', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ ownRuntime: false, runtimeOf: 'sdk', transcript: true })
    ;(ledgerEntries.get('s1') as { projectId?: string }).projectId = 'p1'
    connect(bridge)
    await flush()
    const outcome = await bridge.deliver('s1', 'go on', { origin: 'session' })
    await flush()
    expect(runtimes).toHaveLength(0)
    expect(outcome).toBe('refused')
  })

  it('refuses a message to a stored chat', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ ownRuntime: false, runtimeOf: 'sdk', transcript: true })
    ;(ledgerEntries.get('s1') as { projectId?: string }).projectId = 'p1'
    expect(await bridge.deliver('s1', 'go on', { origin: 'session' })).toBe('refused')
    expect(runtimes).toHaveLength(0)
  })
})

describe('a space whose agent\'s own runtime has a problem', () => {
  it('starts no process for a pane, says why, and refuses a worker with the same reason', async () => {
    const problem = 'Agent "cleo": its config folder /c is missing. The session did not start; it never falls back to the shared config.'
    const { bridge, runtimes, ownProblem } = setup()
    ownProblem.now = problem
    const ws = connect(bridge)
    await flush()
    expect(ws.frames).toContainEqual({ type: 'error', message: problem })
    expect(runtimes).toHaveLength(0)
    expect(bridge.startWorker({ id: 's2', projectId: 'p1', prompt: 'x', title: null, fromSessionId: 'r', createdAt: '' })).toBe(problem)
    expect(runtimes).toHaveLength(0)
  })
  it('a read-only view whose space can no longer start says why on start or on a message, and starts nothing', async () => {
    const problem = 'Sign in to Lasse rpvibat for this space in Settings › Subscriptions & APIs.'
    const { bridge, runtimes, ownProblem } = setup()
    const ws = connect(bridge, { readOnly: true })
    await flush()
    ownProblem.now = problem
    ws.client({ type: 'start' })
    ws.client({ type: 'send', text: 'hi' })
    expect(runtimes).toHaveLength(0)
    expect(ws.frames.filter((f) => JSON.stringify(f).includes(problem)).length).toBeGreaterThan(0)
  })
})

// Sessions run in the agent's own folders, not on a login: the login a session's ledger entry names stops nothing.
describe('a session whose ledger entry says it started on another login', () => {
  it('shows its conversation, starts in the agent\'s runtime, and takes a message', async () => {
    const stored = (id: string): RuntimeEvent => ({ kind: 'user_message', id, text: id, queued: false })
    const { bridge, runtimes, ledgerEntries } = setup({ runtimeOf: 'sdk', transcript: true, history: [stored('u1'), { kind: 'history_end' }] })
    ;(ledgerEntries.get('s1') as { loginId?: string }).loginId = 'work'
    const ws = connect(bridge)
    await flush()
    expect(ws.events().filter((e) => e.kind === 'user_message')).toEqual([stored('u1')])
    expect(ws.events()).not.toContainEqual({ kind: 'error', message: expect.stringContaining('another login') })
    expect(runtimes).toHaveLength(1)
    expect(await bridge.deliver('s1', 'go on', { origin: 'session' })).toBe('delivered')
    expect(runtimes[0].sent).toContain('go on')
  })

  it('is started again by a restart', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ runtimeOf: 'sdk', transcript: true })
    const ws = connect(bridge)
    await flush()
    expect(runtimes).toHaveLength(1)
    ;(ledgerEntries.get('s1') as { loginId?: string }).loginId = 'work'
    ws.client({ type: 'restart' })
    for (let i = 0; i < 5; i += 1) await flush()
    expect(runtimes[0].closed).toBe(true)
    expect(runtimes).toHaveLength(2)
    expect(ws.events()).not.toContainEqual({ kind: 'error', message: expect.stringContaining('another login') })
  })
})

describe('rewinding a chat', () => {
  const U1 = '11111111-1111-4111-8111-111111111111'
  const U2 = '22222222-2222-4222-8222-222222222222'
  const mine = (id: string, text: string): RuntimeEvent => ({ kind: 'user_message', id, text, queued: false })
  const reply = (blockId: string): RuntimeEvent => ({ kind: 'text', blockId, text: 'Done.' })
  const history: RuntimeEvent[] = [mine(U1, 'first'), reply('a1'), mine(U2, 'second'), reply('a2'), { kind: 'history_end' }]
  const framesOf = (ws: FakeSocket, type: string) => ws.frames.filter((frame) => frame.type === type)
  /** What a view shows after its last reset. */
  const shown = (ws: FakeSocket) => {
    const last = ws.frames.map((frame) => frame.type).lastIndexOf('reset')
    return ws.frames.slice(last + 1).filter((frame) => frame.type === 'event').map((frame) => frame.event as RuntimeEvent)
  }

  it('every view gets the conversation cut before the message; only the one who asked gets the answer', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true, runtimeOf: 'sdk', history })
    const asker = connect(bridge)
    await flush()
    const other = connect(bridge)
    await flush()
    asker.client({ type: 'rewind', opId: 'op-1', messageId: U2, conversation: true, code: true })
    await rewound()
    expect(runtimes[0].restored).toEqual([U2])
    expect(runtimes[0].closed).toBe(true)
    expect(runtimes[1].start.rewind).toEqual({ at: `before-${U2}` })
    expect(ledgerEntries.get('s1')!.pendingRewind).toEqual({ messageId: U2, point: { at: `before-${U2}` } })
    for (const ws of [asker, other]) {
      expect(shown(ws)).toEqual([mine(U1, 'first'), reply('a1'), { kind: 'history_end' }, { kind: 'process', state: 'starting' }, { kind: 'notice', text: 'Rewound to before your message · 1 file restored' }])
    }
    expect(framesOf(asker, 'rewind_result')).toEqual([{
      type: 'rewind_result', opId: 'op-1', ok: true, restored: { text: 'second', files: [], images: 0 },
      code: { state: 'changes', files: ['/work/a.ts'], insertions: 4, deletions: 1 },
    }])
    expect(framesOf(other, 'rewind_result')).toEqual([])
  })

  it('the views still know what the session\'s new process offers, after a rewind and after a refused one', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk', history, announce: true })
    const ws = connect(bridge)
    await rewound()
    const offers = () => shown(ws).filter((event) => event.kind === 'capabilities' || event.kind === 'commands').map((event) => event.kind)
    ws.client({ type: 'rewind', opId: 'op-1', messageId: U2, conversation: true, code: false })
    await rewound()
    expect(offers()).toEqual(['capabilities', 'commands'])
    ws.client({ type: 'rewind', opId: 'op-2', messageId: U1, conversation: true, code: false })
    await flush()
    runtimes.at(-1)!.emit({ kind: 'rewind_refused', detail: 'no' })
    runtimes.at(-1)!.emit({ kind: 'runtime_exit', expected: true })
    await rewound()
    expect(framesOf(ws, 'rewind_result').at(-1)).toMatchObject({ ok: false, reason: 'refused' })
    expect(offers()).toEqual(['capabilities', 'commands'])
  })

  it('a rewind asked again under the same id, from a view that reconnected, gets the first answer and runs once', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk', history })
    const first = connect(bridge)
    await flush()
    first.client({ type: 'rewind', opId: 'op-once', messageId: U2, conversation: true, code: false })
    await flush()
    first.emit('close')
    await rewound()
    const again = connect(bridge)
    await flush()
    again.client({ type: 'rewind', opId: 'op-once', messageId: U2, conversation: true, code: false })
    await flush()
    expect(runtimes).toHaveLength(2)
    expect(framesOf(again, 'rewind_result')).toEqual([{ type: 'rewind_result', opId: 'op-once', ok: true, restored: { text: 'second', files: [], images: 0 } }])
  })

  it('lists a sleeping session\'s points without waking it, and wakes it for the files of the one picked', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk', history })
    const ws = connect(bridge, { readOnly: true })
    await flush()
    ws.client({ type: 'rewind_points', opId: 'op-1' })
    await flush()
    expect(runtimes).toHaveLength(0)
    expect(framesOf(ws, 'rewind_points')[0]).toMatchObject({ points: [{ id: U2, code: null }, { id: U1, code: null }] })
    ws.client({ type: 'rewind_points', opId: 'op-2', preview: U2 })
    await flush()
    expect(runtimes).toHaveLength(1)
    expect(framesOf(ws, 'rewind_points')[1]).toEqual({ type: 'rewind_points', opId: 'op-2', more: false, points: [{ id: U2, text: 'second', time: null, code: { state: 'changes', files: ['/work/a.ts'], insertions: 4, deletions: 1 } }] })
  })

  it('the views keep the model and mode the session runs with after a rewind', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk', history })
    const ws = connect(bridge)
    await flush()
    // As Claude Code's init says it, once a message ran: the new process says it again only at its next message.
    runtimes[0].emit({ kind: 'settings', model: 'claude-opus-5-5', mode: 'acceptEdits' })
    ws.client({ type: 'rewind', opId: 'op-1', messageId: U2, conversation: true, code: false })
    await rewound()
    expect(shown(ws).filter((event) => event.kind === 'settings')).toEqual([{ kind: 'settings', model: 'claude-opus-5-5', mode: 'acceptEdits' }])
  })

  it('names when a message sent here was sent', async () => {
    const { bridge } = setup({ transcript: true, runtimeOf: 'sdk', history: [{ kind: 'history_end' }], zone: 'Asia/Bangkok' })
    const ws = connect(bridge)
    await flush()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-12-07T01:21:00Z'))
    ws.client({ type: 'send', id: U1, text: 'first' })
    vi.useRealTimers()
    ws.client({ type: 'rewind_points', opId: 'op-1' })
    await flush()
    expect(framesOf(ws, 'rewind_points')).toEqual([{
      type: 'rewind_points', opId: 'op-1', more: false,
      points: [{ id: U1, text: 'first', time: '2026-12-07T01:21:00.000Z', code: { state: 'changes', files: ['/work/a.ts'], insertions: 4, deletions: 1 } }],
    }])
    ws.client({ type: 'rewind', opId: 'op-2', messageId: U1, conversation: true, code: false })
    await rewound()
    expect(shown(ws).at(-1)).toEqual({ kind: 'notice', text: 'Rewound to before 08:21' })
  })

  it('refuses a message sent while the rewind runs, so its text goes back into the box', async () => {
    let point: (value: RewindPoint) => void = () => {}
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk', history, rewindPoint: () => new Promise((resolve) => { point = resolve }) })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'rewind', opId: 'op-1', messageId: U2, conversation: true, code: false })
    await flush()
    ws.client({ type: 'send', id: 'm-9', text: 'too early' })
    expect(ws.frames).toContainEqual(expect.objectContaining({ type: 'error', refused: 'm-9' }))
    expect(runtimes[0].sent).toEqual([])
    point({ at: 'a1' })
    await rewound()
    expect(framesOf(ws, 'rewind_result')).toMatchObject([{ ok: true }])
  })

  it('a refused rewind point brings the whole conversation back, plainly resumed', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true, runtimeOf: 'sdk', history })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'rewind', opId: 'op-1', messageId: U2, conversation: true, code: false })
    await flush()
    runtimes[1].emit({ kind: 'rewind_refused', detail: 'entry 7 is a queued user message' })
    runtimes[1].emit({ kind: 'runtime_exit', expected: true })
    await rewound()
    expect(runtimes[2].start.rewind).toBeUndefined()
    expect(ledgerEntries.get('s1')!.pendingRewind).toBeUndefined()
    expect(shown(ws)).toEqual([...history, { kind: 'process', state: 'starting' }])
    expect(ws.events().map((event) => event.kind)).not.toContain('rewind_refused')
    expect(framesOf(ws, 'rewind_result')).toMatchObject([{ ok: false, reason: 'refused', retryable: false }])
  })

  it('the pending rewind outlives a host restart: the next start goes on from it and the history is cut, until the agent answers the next message', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true, runtimeOf: 'sdk', history })
    ledgerEntries.get('s1')!.pendingRewind = { messageId: U2, point: { at: 'a1' } }
    const ws = connect(bridge)
    await flush()
    expect(runtimes[0].start.rewind).toEqual({ at: 'a1' })
    expect(shown(ws).filter((event) => event.kind !== 'process')).toEqual([mine(U1, 'first'), reply('a1'), { kind: 'history_end' }])
    ws.client({ type: 'send', text: 'second, better' })
    runtimes[0].emit({ kind: 'activity', state: 'working' })
    expect(ledgerEntries.get('s1')!.pendingRewind).toBeDefined()
    runtimes[0].emit({ kind: 'text_delta', blockId: 'b1', delta: 'On it' })
    expect(ledgerEntries.get('s1')!.pendingRewind).toBeUndefined()
  })

  it('a refusal at a later start, with no rewind waiting for it, brings the whole conversation back and says so', async () => {
    const { bridge, runtimes, ledgerEntries } = setup({ transcript: true, runtimeOf: 'sdk', history })
    ledgerEntries.get('s1')!.pendingRewind = { messageId: U2, point: { at: 'a1' } }
    const ws = connect(bridge)
    await flush()
    expect(runtimes[0].start.rewind).toEqual({ at: 'a1' })
    runtimes[0].emit({ kind: 'rewind_refused', detail: 'entry 7 is a queued user message' })
    runtimes[0].emit({ kind: 'runtime_exit', expected: true })
    await flush()
    expect(ledgerEntries.get('s1')!.pendingRewind).toBeUndefined()
    // The process ending lands while the conversation is read in again.
    const after = shown(ws).filter((event) => event.kind !== 'runtime_exit')
    expect(after.slice(0, history.length)).toEqual(history)
    expect(after.at(-1)).toMatchObject({ kind: 'error', message: expect.stringContaining('couldn\'t be kept') })
    expect(ws.events().map((event) => event.kind)).not.toContain('rewind_refused')
  })

  it('a message from elsewhere while the rewind runs is busy, and the idle sweep leaves the session alone', async () => {
    let point: (value: RewindPoint) => void = () => {}
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk', history, rewindPoint: () => new Promise((resolve) => { point = resolve }) })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'rewind', opId: 'op-1', messageId: U2, conversation: true, code: false })
    await flush()
    expect(await bridge.deliver('s1', 'The notes are ready.', { origin: 'session' })).toBe('busy')
    ws.emit('close')
    expect(bridge.sweepIdle(Date.now() + 24 * 3_600_000)).toBe(0)
    expect(runtimes[0].closed).toBe(false)
    point({ at: 'a1' })
    await rewound()
    expect(runtimes[0].sent).toEqual([])
  })

  it('takes back a queued message: it leaves every view, and its text goes to the one who asked', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk', history })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', id: U1, text: 'running' })
    ws.client({ type: 'send', id: 'q-1', text: 'and the customer number' })
    ws.client({ type: 'withdraw', opId: 'op-1', messageId: 'q-1' })
    await flush()
    expect(runtimes[0].withdrawn).toEqual(['q-1'])
    expect(ws.events().at(-1)).toEqual({ kind: 'message_withdrawn', id: 'q-1' })
    expect(framesOf(ws, 'rewind_result')).toEqual([{ type: 'rewind_result', opId: 'op-1', ok: true, restored: { text: 'and the customer number', files: [], images: 0 } }])
  })

  it('messages the agent took up as one are one point, and go back together', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk', history: [{ kind: 'history_end' }] })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', id: U1, text: 'check December' })
    ws.client({ type: 'send', id: U2, text: 'and November' })
    // The agent CLI joined the two that waited together into one prompt.
    await runtimes[0].start.worker!.onPrompt!('check December\nand November')
    runtimes[0].emit({ kind: 'text', blockId: 'a1', text: 'Done.' })
    runtimes[0].emit({ kind: 'turn_end', reason: 'success' })
    ws.client({ type: 'rewind_points', opId: 'op-1' })
    await flush()
    expect(framesOf(ws, 'rewind_points')[0]).toMatchObject({ points: [{ id: U2, text: 'check December\n\nand November' }] })
    ws.client({ type: 'rewind', opId: 'op-2', messageId: U1, conversation: true, code: false })
    await rewound()
    expect(runtimes.at(-1)!.start.rewind).toEqual({ at: `before-${U2}` })
    expect(framesOf(ws, 'rewind_result')).toMatchObject([{ ok: true, restored: { text: 'check December\n\nand November' } }])
  })

  it('takes back a message the agent has not started on without a stop or a restart, and the session is at rest', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk', history: [{ kind: 'history_end' }] })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', id: U1, text: 'check December too' })
    ws.client({ type: 'rewind', opId: 'op-1', messageId: U1, conversation: true, code: false, onlyUnanswered: true })
    await flush()
    expect(runtimes[0].withdrawn).toEqual([U1])
    expect(runtimes[0].interrupts).toBe(0)
    expect(runtimes).toHaveLength(1)
    expect(ws.events().slice(-2)).toEqual([{ kind: 'message_withdrawn', id: U1 }, { kind: 'activity', state: 'idle' }])
    expect(framesOf(ws, 'rewind_result')).toMatchObject([{ ok: true, restored: { text: 'check December too' } }])
  })

  it('a take-back gives back the messages that waited behind it too, after its own', async () => {
    const { bridge, runtimes } = setup({ transcript: true, runtimeOf: 'sdk', history: [{ kind: 'history_end' }] })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'send', id: U1, text: 'check December too' })
    await runtimes[0].start.worker!.onPrompt!('check December too')
    ws.client({ type: 'send', id: U2, text: 'and the date' })
    ws.client({ type: 'rewind', opId: 'op-1', messageId: U1, conversation: true, code: false, onlyUnanswered: true })
    await rewound()
    expect(runtimes[0].withdrawn).toEqual([U2])
    expect(runtimes[0].interrupts).toBe(1)
    expect(framesOf(ws, 'rewind_result')).toMatchObject([{ ok: true, restored: { text: 'check December too\n\nand the date' } }])
  })

  it('a session whose runtime cannot rewind answers that it cannot', async () => {
    const { spawn } = fakeSpawn((server) => { server.turnsEnd = false })
    const { bridge } = setup({ chatRuntime: createCodexChatRuntimes(spawn), transcript: true, runtimeOf: 'sdk', history })
    const ws = connect(bridge)
    await flush()
    ws.client({ type: 'rewind', opId: 'op-1', messageId: U2, conversation: true, code: false })
    ws.client({ type: 'rewind_points', opId: 'op-2' })
    await flush()
    expect(framesOf(ws, 'rewind_result')).toMatchObject([{ opId: 'op-1', ok: false, reason: 'unsupported' }])
    expect(framesOf(ws, 'rewind_points')).toEqual([{ type: 'rewind_points', opId: 'op-2', points: [], more: false }])
    await bridge.end('s1')
  })
})

describe('history for a view that takes it in batches', () => {
  const U1 = '11111111-1111-4111-8111-111111111111'
  const U2 = '22222222-2222-4222-8222-222222222222'
  const mine = (id: string, text: string): RuntimeEvent => ({ kind: 'user_message', id, text, queued: false })
  const reply = (blockId: string): RuntimeEvent => ({ kind: 'text', blockId, text: 'Done.' })
  const history: RuntimeEvent[] = [mine(U1, 'first'), reply('a1'), mine(U2, 'second'), reply('a2'), { kind: 'history_end' }]
  const types = (ws: FakeSocket) => ws.frames.map((frame) => frame.type).filter((type) => type === 'reset' || type === 'history' || type === 'event')
  const batches = (ws: FakeSocket) => ws.frames.filter((frame) => frame.type === 'history') as Array<{ epoch: number; events: StoredEvent[]; last: boolean }>
  const resets = (ws: FakeSocket) => ws.frames.filter((frame) => frame.type === 'reset')
  const stored = () => setup({ transcript: true, runtimeOf: 'sdk', history })

  it('opening a stored session: a reset that announces it, then the conversation in history frames', async () => {
    const { bridge } = stored()
    const ws = connect(bridge, { batch: true })
    await flush()
    expect(resets(ws)).toEqual([{ type: 'reset', epoch: expect.any(Number), history: true }])
    expect(batches(ws)).toHaveLength(1)
    expect(batches(ws)[0]).toMatchObject({ epoch: resets(ws)[0].epoch, last: true })
    expect(batches(ws)[0].events.map((one) => one.event)).toEqual(history)
    expect(batches(ws)[0].events.map((one) => one.seq)).toEqual([1, 2, 3, 4, 5])
    // What came after the history is live.
    expect(types(ws).slice(0, 3)).toEqual(['reset', 'history', 'event'])
    expect(ws.frames.filter((frame) => frame.type === 'event').map((frame) => (frame.event as RuntimeEvent).kind)).toEqual(['process'])
  })

  it('a view that does not ask for batches gets one frame per event, as before', async () => {
    const { bridge } = stored()
    const ws = connect(bridge)
    await flush()
    expect(resets(ws)).toEqual([{ type: 'reset', epoch: expect.any(Number) }])
    expect(batches(ws)).toEqual([])
    expect(ws.events().slice(0, history.length)).toEqual(history)
  })

  it('a session with nothing stored gets a plain reset and no history frame', async () => {
    const { bridge } = setup()
    const ws = connect(bridge, { batch: true })
    await flush()
    expect(resets(ws)).toEqual([{ type: 'reset', epoch: expect.any(Number) }])
    expect(batches(ws)).toEqual([])
  })

  it('a rewind: every batching view gets a reset and the cut history; settings and the notice follow live', async () => {
    const { bridge } = stored()
    const asker = connect(bridge, { batch: true })
    await flush()
    const other = connect(bridge, { batch: true })
    const old = connect(bridge)
    await flush()
    asker.client({ type: 'set_mode', mode: 'plan' })
    await flush()
    for (const ws of [asker, other, old]) ws.frames.length = 0
    asker.client({ type: 'rewind', opId: 'op-1', messageId: U2, conversation: true, code: false })
    await rewound()
    for (const ws of [asker, other]) {
      expect(resets(ws)).toEqual([{ type: 'reset', epoch: expect.any(Number), history: true }])
      expect(batches(ws).flatMap((frame) => frame.events.map((one) => one.event))).toEqual([mine(U1, 'first'), reply('a1'), { kind: 'history_end' }])
      const after = ws.frames.slice(ws.frames.findIndex((frame) => frame.type === 'history') + 1)
      const live = after.filter((frame) => frame.type === 'event').map((frame) => (frame.event as RuntimeEvent).kind)
      expect(live).toEqual(expect.arrayContaining(['settings', 'notice']))
    }
    expect(resets(old)).toEqual([{ type: 'reset', epoch: expect.any(Number) }])
    expect(batches(old)).toEqual([])
    expect(old.events()).toEqual(asker.events())
    expect(old.seqs()).toEqual(asker.seqs())
  })

  it('a stale epoch gets a reset and the history; a current one only what it missed; nothing missed, nothing', async () => {
    const { bridge, runtimes } = setup()
    const first = connect(bridge, { batch: true })
    await flush()
    runtimes[0].emit({ kind: 'text', blockId: 'a', text: 'one' })
    runtimes[0].emit({ kind: 'text', blockId: 'b', text: 'two' })
    const epoch = resets(first)[0].epoch as number
    const seqs = first.seqs()
    first.emit('close')

    const stale = connect(bridge, { batch: true, epoch: epoch + 100, after: 99 })
    await flush()
    expect(types(stale)).toEqual(['reset', 'history'])
    expect(resets(stale)[0]).toEqual({ type: 'reset', epoch, history: true })
    expect(stale.seqs()).toEqual(seqs)

    const behind = connect(bridge, { batch: true, epoch, after: seqs.at(-2) })
    await flush()
    expect(types(behind)).toEqual(['history'])
    expect(behind.events()).toEqual([{ kind: 'text', blockId: 'b', text: 'two' }])

    const current = connect(bridge, { batch: true, epoch, after: seqs.at(-1) })
    await flush()
    expect(types(current)).toEqual([])
    expect(current.frames.map((frame) => frame.type)).toContain('joined')
  })

  /** A session whose history, once `hold` is set, is read only when the test lets each read finish. */
  const slow = () => {
    const reads: Array<() => void> = []
    const read = { held: false }
    const made = setup({ transcript: true, runtimeOf: 'sdk', history: () => (read.held ? new Promise((resolve) => { reads.push(() => resolve(history)) }) : Promise.resolve(history)) })
    return { ...made, reads, read }
  }

  it('a view that joins while a rewind reads the history gets no batch before it is read, then one', async () => {
    const { bridge, reads, read } = slow()
    const asker = connect(bridge, { batch: true })
    await flush()
    read.held = true
    asker.client({ type: 'rewind', opId: 'op-1', messageId: U2, conversation: true, code: false })
    await rewound()
    const joiner = connect(bridge, { batch: true })
    await flush()
    expect(types(joiner)).toEqual(['reset'])
    expect(resets(joiner)[0]).toMatchObject({ history: true })
    reads.shift()!()
    await rewound()
    expect(batches(joiner)).toHaveLength(1)
    expect(batches(joiner)[0]).toMatchObject({ epoch: resets(joiner)[0].epoch, last: true })
    expect(batches(joiner)[0].events.map((one) => one.event)).toEqual([mine(U1, 'first'), reply('a1'), { kind: 'history_end' }])
  })

  it('a join while the history is still read again gets live events as events, also after an overlapping read ended', async () => {
    const { bridge, runtimes, reads, read } = slow()
    connect(bridge, { batch: true })
    await flush()
    read.held = true
    runtimes[0].emit({ kind: 'rewind_refused', detail: 'no' })
    runtimes[0].emit({ kind: 'rewind_refused', detail: 'no' })
    await flush()
    expect(reads).toHaveLength(2)
    reads.shift()!()
    await flush()
    runtimes[0].emit({ kind: 'text', blockId: 'live', text: 'meanwhile' })
    const joiner = connect(bridge, { batch: true })
    await flush()
    expect(batches(joiner)).toEqual([])
    expect(joiner.events()).toContainEqual({ kind: 'text', blockId: 'live', text: 'meanwhile' })
    reads.shift()!()
    await flush()
    expect(batches(joiner)).toHaveLength(1)
    expect(batches(joiner)[0].events.map((one) => one.event)).toEqual(history)
    // Once nothing is read any more, a join gets its batch itself.
    const later = connect(bridge, { batch: true })
    await flush()
    expect(types(later)).toEqual(['reset', 'history'])
  })

  it('a history that cannot be read still closes the batch, so the view does not wait for it', async () => {
    const failing: SessionRuntimeFactory = { workerMode: 'auto', start: (request) => new FakeRuntime(request), history: async () => { throw new Error('transcript unreadable') }, rewindPoint: async () => null }
    const { bridge } = setup({ transcript: true, runtimeOf: 'sdk', chatRuntime: failing })
    const ws = connect(bridge, { batch: true })
    await flush()
    expect(types(ws)).toEqual(['reset', 'history'])
    expect(batches(ws)[0]).toMatchObject({ events: [], last: true })
    expect(ws.frames).toContainEqual({ type: 'error', message: 'Could not open this session: transcript unreadable' })
  })

  it('a live event stays one event frame', async () => {
    const { bridge, runtimes } = stored()
    const ws = connect(bridge, { batch: true })
    await flush()
    ws.frames.length = 0
    runtimes[0].emit({ kind: 'text_delta', blockId: 'live', delta: 'Hi' })
    expect(ws.frames).toEqual([{ type: 'event', seq: expect.any(Number), event: { kind: 'text_delta', blockId: 'live', delta: 'Hi' } }])
  })
})
