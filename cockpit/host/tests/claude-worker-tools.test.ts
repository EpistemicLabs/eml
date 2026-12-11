import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import './setup-home.js'
import type { SessionRuntimeStart } from '../src/domain/session-runtime.js'
import { fakeOwnRuntime } from './helpers/space-runtime.js'

// What a Claude Code session in the chat gets from this process: its tools, and what is added to a prompt.

type Tool = { name: string; run: (input: object) => Promise<unknown> }
type Hook = (input: object) => Promise<unknown>
type Options = { additionalDirectories?: string[]; allowedTools: string[]; mcpServers: { cockpit: { tools: Tool[] } }; hooks: { UserPromptSubmit: Array<{ hooks: Hook[] }> } }
const sdk = vi.hoisted(() => ({ options: [] as unknown[] }))
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: unknown }) => { sdk.options.push(options); return { async *[Symbol.asyncIterator]() { /* no messages */ }, close: () => {}, interrupt: async () => {} } },
  tool: (name: string, _description: string, _input: object, run: Tool['run']) => ({ name, run }),
  createSdkMcpServer: ({ tools }: { tools: Tool[] }) => ({ tools }),
}))

describe('a Claude Code session in the chat', () => {
  let create: typeof import('../src/infrastructure/providers/claude/sdk-runtime.js')['createClaudeSdkRuntimes']
  beforeAll(async () => { create = (await import('../src/infrastructure/providers/claude/sdk-runtime.js')).createClaudeSdkRuntimes })
  afterAll(() => { vi.restoreAllMocks() })

  const start = (over: Partial<SessionRuntimeStart>, worker: object = {}) => {
    create().start({
      sessionId: 's1', resume: false, conversationId: null, mode: null, model: null, cwd: '/work', env: {}, address: 'a', attachmentsDir: '/home/chat-files/s1', launch: { bin: 'claude', args: [], env: {} },
      space: { id: 'space', mcpToken: 't', runtime: fakeOwnRuntime(), files: { mcpConfig: '/m', settings: '/s', emlConfig: '/e' } }, onEvent: () => {},
      worker: { endTurn: async () => { throw new Error('unused') }, report: () => {}, onTurnEnding: () => null, ...worker } as never, ...over,
    })
    return sdk.options.at(-1) as Options
  }

  it('reads the files attached to its messages without a card: their folder, and no other, is one of its own', () => {
    expect(start({}).additionalDirectories).toEqual(['/home/chat-files/s1'])
    expect(start({ attachmentsDir: '/home/chat-files/s2' }).additionalDirectories).toEqual(['/home/chat-files/s2'])
    expect(start({ attachmentsDir: null })).not.toHaveProperty('additionalDirectories')
  })

  it.each([false, true])('reads the tree of its task without a card, and says when it could not (%s)', async (isError) => {
    const options = start({ readTree: async () => ({ text: 'The tree.', isError }) })
    expect(options.allowedTools).toContain('mcp__cockpit__read_tree')
    const answer = await options.mcpServers.cockpit.tools.find((t) => t.name === 'read_tree')!.run({ before: 'loading it' })
    expect(answer).toEqual({ content: [{ type: 'text', text: 'The tree.' }], ...(isError ? { isError: true } : {}) })
  })

  it('without a reader has no such tool', () => {
    expect(start({}).allowedTools).not.toContain('mcp__cockpit__read_tree')
  })

  it('sends feedback the user approved through the account, without a card, and answers whether it went', async () => {
    const sent: unknown[] = []
    const options = start({ sendFeedback: async (f) => {
      if (f.text === 'fail') return { sent: false, why: 'Sign in to your EML account first.', unsure: false }
      sent.push(f)
      return { sent: true }
    } })
    expect(options.allowedTools).toContain('mcp__cockpit__send_feedback')
    const run = options.mcpServers.cockpit.tools.find((t) => t.name === 'send_feedback')!.run
    expect(await run({ kind: 'bug', text: 'It broke.' })).toEqual({ content: [{ type: 'text', text: expect.stringMatching(/^Sent: /) }] })
    expect(sent).toEqual([{ kind: 'bug', text: 'It broke.' }])
    expect(await run({ kind: 'bug', text: 'fail' })).toEqual({ content: [{ type: 'text', text: expect.stringMatching(/^Not sent: Sign in/) }], isError: true })
    expect(start({}).allowedTools).not.toContain('mcp__cockpit__send_feedback')
  })

  it('adds an MCP server for its space without a card, and answers what the host says', async () => {
    const added: unknown[] = []
    const options = start({ addMcpServer: async (input) => { added.push(input); return { text: 'Added and on in Work.', isError: false } } })
    expect(options.allowedTools).toContain('mcp__cockpit__add_mcp_server')
    const run = options.mcpServers.cockpit.tools.find((t) => t.name === 'add_mcp_server')!.run
    expect(await run({ name: 'Lookup', command: 'lookup-mcp' })).toEqual({ content: [{ type: 'text', text: 'Added and on in Work.' }] })
    expect(added).toEqual([{ name: 'Lookup', command: 'lookup-mcp' }])
    expect(start({}).allowedTools).not.toContain('mcp__cockpit__add_mcp_server')
  })

  it('waits for what is added to a prompt, which is read by the prompt\'s text', async () => {
    const asked: unknown[] = []
    const added = ['where they stand', null, null]
    const [hook] = start({}, { onPrompt: async (text?: string) => { asked.push(text); return added.shift() ?? null } }).hooks.UserPromptSubmit[0].hooks
    expect(await hook({ prompt: 'send it' })).toEqual({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'where they stand' } })
    expect([await hook({ prompt: 'again' }), await hook({})]).toEqual([{}, {}])
    expect(asked).toEqual(['send it', 'again', undefined])
  })
})
