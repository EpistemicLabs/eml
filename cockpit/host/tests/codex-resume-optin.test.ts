import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Opt-in, with the real Codex (not a CI gate): a thread started in one subscription's Codex home resumes in another
// through the shared sessions folder, and its history reads there (codex/chat-runtime.ts readTurns). It needs:
//   EML_OPTIN_CODEX_RUNTIME  the cockpit's Codex runtime folder (<cockpit home>/codex), only run from
//   EML_OPTIN_CODEX_AUTH     an auth.json signed in to ChatGPT, copied into two temp homes and deleted with them
// Run it with an environment free of COCKPIT_*, CLAUDE* and EML_* otherwise, so no hook reaches a running cockpit.

const runtime = process.env.EML_OPTIN_CODEX_RUNTIME
const auth = process.env.EML_OPTIN_CODEX_AUTH

describe.runIf(Boolean(runtime && auth))('Codex resumes a thread of another subscription folder (opt-in)', () => {
  let home: string
  let codex: typeof import('../src/infrastructure/providers/codex/runtime.js')['codexRuntime']
  let client: typeof import('../src/infrastructure/providers/codex/app-server-client.js')['AppServerClient']

  beforeAll(async () => {
    home = fs.mkdtempSync(join(tmpdir(), 'cockpit-codex-optin-'))
    // The binary as the provider finds it, under this home: its runtime folder linked in, never written.
    fs.symlinkSync(runtime!, join(home, 'codex'))
    process.env.EML_COCKPIT_HOME = home
    codex = (await import('../src/infrastructure/providers/codex/runtime.js')).codexRuntime
    client = (await import('../src/infrastructure/providers/codex/app-server-client.js')).AppServerClient
  })
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

  const server = (codexHome: string) => {
    const app = new client(() => spawn(codex.bin, ['app-server', '--config', 'features.memories=false'], {
      cwd: home, env: { HOME: process.env.HOME ?? home, PATH: process.env.PATH ?? '', CODEX_HOME: codexHome }, stdio: ['pipe', 'pipe', 'pipe'],
    }))
    return app
  }
  const opened = async (app: InstanceType<typeof client>) => {
    await app.request('initialize', { clientInfo: { name: 'eml_cockpit_optin', title: 'EML Cockpit opt-in', version: '1' } })
    app.notify('initialized')
    return app
  }
  const turn = (app: InstanceType<typeof client>, threadId: string, text: string) => new Promise<string>((resolve, reject) => {
    let answer = ''
    app.onNotification((method, params) => {
      const p = params as { threadId?: string; item?: { type?: string; text?: string }; turn?: { status?: string } }
      if (method === 'item/completed' && p.item?.type === 'agentMessage') answer = p.item.text ?? ''
      if (method === 'turn/completed' && p.threadId === threadId) resolve(answer)
    })
    app.request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] }).catch(reject)
  })

  it('starts in A, resumes in B with its context; B and then A again show the whole history', async () => {
    const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
    const { createCodexChatRuntimes } = await import('../src/infrastructure/providers/codex/chat-runtime.js')
    const folders = subscriptionFolders(home)
    const a = folders.ensureSubscriptionFolder('sub-optinaaaaaaa', 'codex')
    const b = folders.ensureSubscriptionFolder('sub-optinbbbbbbb', 'codex')
    for (const dir of [a, b]) { fs.copyFileSync(auth!, join(dir, 'auth.json')); fs.chmodSync(join(dir, 'auth.json'), 0o600) }

    const inA = await opened(server(a))
    const started = await inA.request('thread/start', { cwd: home, approvalPolicy: 'never', sandbox: 'read-only' }) as { thread: { id: string } }
    const threadId = started.thread.id
    await turn(inA, threadId, 'Reply with the single word: pong')
    await inA.close()

    // The history as the cockpit reads it in B, which never ran the thread.
    const runtimeOn = (dir: string) => ({ id: 'ada', configDirs: { codex: dir }, tempDir: '', chrome: false, problem: () => null, setProblem: () => {} })
    const history = await createCodexChatRuntimes().history({ sessionId: 's', providerSessionId: threadId, projectPath: null, greeted: null, runtime: runtimeOn(b) })
    expect(history.filter((event) => event.kind === 'user_message')).toHaveLength(1)

    const inB = await opened(server(b))
    const resumed = await inB.request('thread/resume', { threadId, cwd: home, approvalPolicy: 'never', sandbox: 'read-only', excludeTurns: true }) as { thread: { id: string } }
    expect(resumed.thread.id).toBe(threadId)
    expect((await turn(inB, threadId, 'What single word did you reply last time? Answer with it only.')).toLowerCase()).toContain('pong')
    await inB.close()

    // Back on A: its database knew the thread with one turn; the history shows both, the one B added too.
    const back = await createCodexChatRuntimes().history({ sessionId: 's', providerSessionId: threadId, projectPath: null, greeted: null, runtime: runtimeOn(a) })
    expect(back.filter((event) => event.kind === 'user_message')).toHaveLength(2)
    // And a session there opens it after the read: the read let it go.
    const again = await opened(server(a))
    const resumedA = await again.request('thread/resume', { threadId, cwd: home, approvalPolicy: 'never', sandbox: 'read-only', excludeTurns: true }) as { thread: { id: string } }
    expect(resumedA.thread.id).toBe(threadId)
    await again.close()
  }, 300_000)

  it('a history read opens the thread without running the home\'s hooks or starting its MCP servers', async () => {
    const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
    const { createCodexChatRuntimes } = await import('../src/infrastructure/providers/codex/chat-runtime.js')
    const { hooksSourcePath, trustOwnHooks } = await import('../src/infrastructure/providers/codex/hook-trust.js')
    const folders = subscriptionFolders(home)
    const a = folders.ensureSubscriptionFolder('sub-probeaaaaaaa', 'codex')
    const b = folders.ensureSubscriptionFolder('sub-probebbbbbbb', 'codex')
    for (const dir of [a, b]) { fs.copyFileSync(auth!, join(dir, 'auth.json')); fs.chmodSync(join(dir, 'auth.json'), 0o600) }
    const inA = await opened(server(a))
    const started = await inA.request('thread/start', { cwd: home, approvalPolicy: 'never', sandbox: 'read-only' }) as { thread: { id: string } }
    await turn(inA, started.thread.id, 'Reply with the single word: pong')
    await inA.close()

    // B as the cockpit sets a home up: an MCP server in config.toml, a SessionStart hook in hooks.json, trusted.
    const mcpMarker = join(home, 'mcp-started')
    const hookMarker = join(home, 'hook-ran')
    const hooks = { SessionStart: [{ hooks: [{ type: 'command', command: `touch ${hookMarker}` }] }] }
    fs.writeFileSync(join(b, 'hooks.json'), JSON.stringify({ hooks }, null, 2))
    const config = `[mcp_servers.probe]\ncommand = "sh"\nargs = ["-c", "touch ${mcpMarker}; sleep 30"]\n`
    fs.writeFileSync(join(b, 'config.toml'), trustOwnHooks(config, hooksSourcePath(b), hooks))

    const runtimeOn = (dir: string) => ({ id: 'ada', configDirs: { codex: dir }, tempDir: '', chrome: false, problem: () => null, setProblem: () => {} })
    const history = await createCodexChatRuntimes().history({ sessionId: 's', providerSessionId: started.thread.id, projectPath: null, greeted: null, runtime: runtimeOn(b) })
    expect(history.filter((event) => event.kind === 'user_message')).toHaveLength(1)
    await new Promise((resolve) => setTimeout(resolve, 2000))
    expect({ mcp: fs.existsSync(mcpMarker), hook: fs.existsSync(hookMarker) }).toEqual({ mcp: false, hook: false })
    // The probe sees them: a session there runs the hook and starts the server.
    const inB = await opened(server(b))
    const own = await inB.request('thread/start', { cwd: home, approvalPolicy: 'never', sandbox: 'read-only' }) as { thread: { id: string } }
    await turn(inB, own.thread.id, 'Reply with the single word: pong')
    await inB.close()
    expect({ mcp: fs.existsSync(mcpMarker), hook: fs.existsSync(hookMarker) }).toEqual({ mcp: true, hook: true })
  }, 300_000)
})
