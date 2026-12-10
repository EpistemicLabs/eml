import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the host modules.
process.env.EML_COCKPIT_HOME = mkdtempSync(join(tmpdir(), 'cockpit-task-rules-'))

/** Who ends the session's turns, where a test does not care. */
const WHO = { owner: 'kim', agent: 'atlas', tool: true }

describe('what a session reads about its task', () => {
  it('names the agent and the mode and says the owner stays a person', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const text = taskContext({ id: 't1', title: 'acme-rescue', content: 'Keep Acme.', status: 'active', properties: { checkpoint: 'after', agent: 'atlas', mode: 'autonomous' } } as never, false, WHO)
    expect(text).toContain('[active · autonomy level 2 (checkpoint after) · agent atlas · autonomous]')
    expect(taskContext({ id: 't1', title: 'acme-rescue', content: 'Keep Acme.', status: 'active', properties: { agent: 'atlas' } } as never, false, WHO)).toContain('[active · agent atlas · with you]')
    expect(text).toContain('Never put an agent into assignee_ids.')
    expect(text).toContain('Only the owner, or their agent, sets autonomous.')
    expect(text).toContain('gets mode autonomous, a goal and a checkpoint (default after; before when the owner should see the plan before anything is done): the runner starts it at once')
  })

  it('tells the session to hand finished work over for review and close only on the owner\'s word', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const text = taskContext({ id: 't1', title: 'acme-rescue', content: 'Keep Acme.', status: 'active', properties: { checkpoint: 'before', agent: 'atlas', mode: 'autonomous' } } as never, false, WHO)
    expect(text).toContain('a task with autonomy level 1 or 2 (checkpoint before or after) you never close on your own')
    expect(text).toContain('tells you explicitly in the chat to close it')
    expect(text).toContain('not when its PR is open or merged')
    expect(text).not.toContain('A task with checkpoint after you only close once')
    expect(text).toContain('Hand the result over for review (an ask for the owner, kind review); its owner closes it')
  })

  it('names the user\'s time zone and its offset, in a chat and in the terminal fallback', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const task = { id: 't1', title: 'acme-rescue', content: 'Keep Acme.', status: 'active', properties: {} } as never
    for (const tool of [true, false]) {
      expect(taskContext(task, false, { ...WHO, tool, zone: 'Asia/Bangkok (UTC+7)' })).toContain("Times: the user's time zone is Asia/Bangkok (UTC+7).")
    }
  })

  it('says how a turn ends once, by what the session can do, with the handles a who can name', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const { turnEndRules } = await import('../src/domain/turn-end.js')
    const task = { id: 't1', title: 'acme-rescue', content: 'Keep Acme.', status: 'active', properties: {} } as never
    const chat = taskContext(task, false, { owner: 'kim', agent: 'atlas', tool: true })
    expect(chat.endsWith(turnEndRules({ owner: 'kim', agent: 'atlas', tool: true }))).toBe(true)
    expect(chat).toContain('## Ending a turn\nThe end_turn tool\'s description is the whole rule for ending a turn.\nHandles for who: the user is kim, you are atlas.')
    expect(chat).not.toContain('### Handoff')
    // A session without the tool (Claude Code in the terminal fallback) has no turn routing: no section at all.
    const terminal = taskContext(task, false, { owner: 'kim', agent: 'atlas', tool: false })
    expect(terminal).not.toContain('## Ending a turn')
    expect(terminal).not.toContain('### Handoff')
    // A terminal session that gets the tool from the cockpit's MCP server: the tool by its name there, with its rule.
    const served = taskContext(task, false, { owner: 'kim', agent: 'atlas', tool: { mcpServer: 'cockpit' } })
    expect(served.endsWith(turnEndRules({ owner: 'kim', agent: 'atlas', tool: { mcpServer: 'cockpit' } }))).toBe(true)
    expect(served).toContain('End a turn with the end_turn tool: mcp__cockpit__end_turn, from the MCP server cockpit.')
    expect(served).not.toContain('### Handoff')
    for (const text of [chat, served]) {
      expect(text.match(/## Ending a turn/g)).toHaveLength(1)
      expect(text).not.toContain('session_status')
      expect(text).not.toMatch(/^## Handoff/m)
    }
  })

  it('tells a session on a task handed to an agent what to do until it is done, whoever started it', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const handed = { id: 't1', title: 'acme-rescue', content: 'Keep Acme.', status: 'active', properties: { checkpoint: 'after', agent: 'atlas', mode: 'autonomous' } } as never
    const own = { id: 't2', title: 'acme-notes', content: 'Notes.', status: 'active', properties: {} } as never
    for (const worker of [false, true]) {
      const text = taskContext(handed, false, WHO, worker)
      expect(text).toContain('## Until it is done')
      expect(text).toContain('- Reached: hand the result over for review (an ask for the owner, kind review); a task with repeating times ends them first (see Closing). Do not close it yourself.')
      // Only autonomy level 1 (before) holds back what goes out.
      expect(text).toContain('- At every wake-up, check the task against its goal first.\n')
      expect(text).not.toContain('read-only')
      expect(text).toContain('- Not reached: set a check with the time you look again (check.when); a task that keeps a wake-up, or has a next run from its schedule, needs none. The cockpit wakes you then: a simple check needs no schedule tool call.')
      // The owner's own step is an ask of kind do, and the check stays next to it.
      expect(text).toContain('ask them for it (kind do) and keep your check: it shows as their move, and their Done wakes you.')
      expect(taskContext(own, false, WHO, worker)).not.toContain('## Until it is done')
    }
  })

  it('holds back what goes out until the owner\'s go only on an autonomous task at autonomy level 1 (checkpoint before)', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const text = taskContext({ id: 't1', title: 'acme-offer', content: 'Offer.', status: 'active', properties: { checkpoint: 'before', agent: 'atlas', mode: 'autonomous' } } as never, false, WHO, true)
    expect(text).toContain('- At every wake-up, check the task against its goal first. Nothing goes out before the owner\'s go.')
  })

  it('says every step starts once its depends_on are done, and what each autonomy level means', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const text = taskContext({ id: 't1', title: 'x', content: 'X.', status: 'active', properties: {} } as never, false, WHO)
    expect(text).toContain('The runner starts every sub-task once the sub-tasks in its depends_on are done; a sub-task with autonomy level 3 (checkpoint none) also runs to its end without anyone')
    expect(text).toContain('level 1 = before: plan first, ask before acting (it prepares, asks for the go as a question and stops until it has it) · level 2 = after: act, then ask for review · level 3 = none: run on its own.')
    expect(text).not.toContain('OK first')
    expect(text).not.toContain('starts on its own')
  })

  it('a task handed over with checkpoint none is closed by its agent once its goal is reached, not handed over for review', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const text = taskContext({ id: 't1', title: 'acme-sync', content: 'Sync.', status: 'active', properties: { checkpoint: 'none', agent: 'atlas', mode: 'autonomous' } } as never, false, WHO, true)
    expect(text).toContain('- Reached: close it yourself (eml_track_task with status resolved and the outcome), unless it has repeating times (see Closing).')
    expect(text).not.toContain('Do not close it yourself.')
  })

  it('tells every session that no run closes a task whose schedule is still on, also one without a checkpoint', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    for (const checkpoint of ['after', 'none']) {
      const text = taskContext({ id: 't1', title: 'daily-brief', content: 'Write it.', status: 'active', properties: { checkpoint, agent: 'atlas', mode: 'autonomous' } } as never, false, WHO, true)
      const closing = text.split('\n').find((line) => line.startsWith('- Closing:'))!
      expect(closing).toContain('A task with autonomy level 3 (checkpoint none) you close yourself when it is done.')
      expect(closing).toContain('A task with repeating times (a routine) no run closes, whatever its autonomy level: once its goal is reached, end its repeating times first with the schedule tool (action finish), then hand the result over for review (an ask for the owner, kind review); a wake-up needs no step of yours: it ends when the task closes; its owner closes it.')
      // A wake-up alone keeps no task open; a hand-over does not clear it, the task's end does.
      expect(closing.endsWith('A wake-up (a check-back) keeps no task open: it ends when the task closes.')).toBe(true)
      expect(closing).not.toContain('clears with the hand-over')
    }
  })

  it('tells every session, workers included, when to split work and what a sub-task holds', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const { MAX_RUNNING, MAX_STANDALONE } = await import('../src/domain/runner-gate.js')
    const task = { id: 't1', title: 'acme-rescue', content: 'Keep Acme.', status: 'active', properties: {} } as never
    for (const worker of [false, true]) {
      const text = taskContext(task, false, WHO, worker)
      expect(text).toContain('## Splitting work')
      expect(text).toContain('One session does this task from start to end.')
      expect(text).toContain('only for truly separate work')
      expect(text).toContain('do not run in parallel: chain them (depends_on) or make them one sub-task')
      expect(text).toContain(`At most ${MAX_RUNNING} sub-tasks of one task run at the same time, and ${MAX_STANDALONE} tasks without a parent per space`)
    }
  })

  it('has a worker name new work as a [task] question instead of offering a split', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const task = { id: 't1', title: 'acme-rescue', content: 'Keep Acme.', status: 'active', properties: {} } as never
    const worker = taskContext(task, false, WHO, true)
    expect(worker).toContain('do not create a task for it. Name it when you end the turn, as a question for the user.')
    expect(worker).not.toContain('offer_split')
    const attended = taskContext(task, false, WHO, false)
    expect(attended).toContain('offer_split')
    expect(attended).not.toContain('Name it when you end the turn')
  })

  it('names the parent and its goal for a step', async () => {
    const { taskContext } = await import('../src/application/session-task.js')
    const task = { id: 's1', title: 'acme-step', content: 'Do a part.', status: 'planned', properties: {} } as never
    const parent = { id: 'p1', title: 'acme-rescue', properties: { display_title: 'Keep Acme as a customer', goal: 'Acme renewed.' } }
    expect(taskContext(task, false, WHO, true, parent)).toContain('Sub-task of **Keep Acme as a customer** (p1). Parent goal: Acme renewed.')
    expect(taskContext(task, false, WHO, true)).not.toContain('Step of')
  })
})
