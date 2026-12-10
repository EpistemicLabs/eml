import { updateCockpitConfig } from './config.js'
import type { ProjectRegistry } from './project-registry.js'
import type { SpawnQueue } from './spawn-queue.js'
import type { EmlApi } from '@engramprotocol/mcp-server'
import { openTasks } from './application/task-read.js'
import { agentSignInTarget } from './agent-runtime.js'
import { ownRuntimeOf, signedInFor, type BrainSpace } from './brain-space.js'
import { createFirstRunSignIn, type FirstRunSignIn } from './application/first-run-sign-in.js'
import type { SubscriptionStore, Subscriptions } from './application/subscriptions.js'
import type { AgentProvider } from './domain/agent-provider.js'
import { parseSpaceUse, type SpaceUse } from './domain/space-use.js'

/**
 * The first session of a fresh brain: after the first-run setup the host opens
 * a session that starts with the getting-started skill. It works on a task of
 * the space (scope global, decision space-level-tasks-allowed): the user owns
 * it, their agent works on it with them (with_you), and it shows under Tasks
 * like any other work. Its session runs in the space's own folder; the user's
 * first mission is one the skill creates with them.
 *
 * A fresh home is not signed in to Claude yet, and a first message would land
 * on "Not logged in". So the page first shows its sign-in card (GET
 * /api/setup → signIn), which signs the agent in without a session for a
 * browser subscription of its own (hostFirstRunSignIn below); the task and its
 * session come only once Claude Code is installed and the main space runs on
 * that subscription, signed in. It runs in the chat like every session
 * (application/start-worker.ts). Onboarding counts as done once a tab has
 * opened that session; until then (no tab yet, host restarted) it starts over
 * on the next start, on the same task (ensureTask finds it by its title).
 */

export const ONBOARDING_PROMPT = '/getting-started'
export const ONBOARDING_TASK_NAME = 'Get started with EML'
const READY_POLL_MS = 3000

/** The onboarding task as the host writes it into the main space's brain; its title finds it again after a restart. */
export const ONBOARDING_TASK = {
  title: 'getting-started',
  display_title: ONBOARDING_TASK_NAME,
  content: 'First-run onboarding with the getting-started skill: get to know the user, set up their first mission ' +
    'with its first tasks, run one task autonomously into the Inbox, and show how the brain and the cockpit work.',
  goal: 'The user has their first mission with open tasks, has reviewed one autonomous run in the Inbox, and knows where to go on.',
  scope: 'global',
  status: 'active',
} as const

/**
 * The onboarding task's id: the open one made before (a start after a restart), else a new one, owned by the user
 * and worked on by their agent with them.
 */
export async function ensureOnboardingTask(brain: Pick<EmlApi, 'get' | 'post'>, owner: string, agent: string | null): Promise<string> {
  const open = await openTasks<{ id: string; title?: string | null; scope?: string }>(brain)
  const made = open.find((t) => t.title === ONBOARDING_TASK.title && t.scope === ONBOARDING_TASK.scope)
  if (made) return made.id
  const created = await brain.post('/engram/task', { ...ONBOARDING_TASK, assignee_ids: [owner], ...(agent ? { agent } : {}) }) as { id: string }
  return created.id
}

export interface OnboardingDeps {
  projects: ProjectRegistry
  spawns: SpawnQueue
  /** The main space's name: the space's own folder is listed under it. */
  spaceName: string
  /** Whether the agent CLI is installed and signed in (the default provider's auth; a stub in tests). */
  isClaudeReady: () => Promise<boolean>
  /** The onboarding task's id: the one made before, else a new one (ONBOARDING_TASK, owned by the user, with their agent). */
  ensureTask: () => Promise<string>
  log?: (line: string) => void
  pollMs?: number
}

/**
 * Make the task and queue its session once Claude is ready. The space's folder
 * is made only then: until the session is queued the desk's first pane stays
 * empty, so the session can take its place. Returns a stop function.
 */
export function startOnboarding(deps: OnboardingDeps): () => void {
  const pollMs = deps.pollMs ?? READY_POLL_MS
  let stopped = false
  let timer: NodeJS.Timeout | null = null
  const later = () => { timer = setTimeout(() => void check(), pollMs) }

  const queue = (taskId: string) => {
    const request = deps.spawns.add({
      projectId: deps.projects.ensureSpaceFolder(deps.spaceName).projectId,
      prompt: ONBOARDING_PROMPT,
      title: ONBOARDING_TASK_NAME,
      // The first run is a Claude Code one: its readiness check asks Claude Code.
      provider: 'claude',
      fromSessionId: null,
      // A session of the user's own on the task.
      origin: 'task',
      taskId,
      // Instead of an empty desk.
      placement: 'replace-empty-desk',
    })
    const onClaimed = (id: string) => {
      if (id !== request.id) return
      deps.spawns.off('claimed', onClaimed)
      void markOnboardingDone()
    }
    deps.spawns.on('claimed', onClaimed)
  }

  const check = async () => {
    if (stopped) return
    const ready = await deps.isClaudeReady().catch(() => false)
    if (stopped) return
    if (!ready) return later()
    deps.log?.('first run: Claude Code is signed in, the getting-started task and its session open')
    let taskId: string
    try {
      taskId = await deps.ensureTask()
    } catch (err) {
      deps.log?.(`first run: the getting-started task could not be made yet: ${(err as Error).message}`)
      return later()
    }
    if (!stopped) queue(taskId)
  }
  void check()

  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}

async function markOnboardingDone(): Promise<void> {
  await updateCockpitConfig((config) => (config && config.onboarding !== 'done' ? { ...config, onboarding: 'done' } : null))
}

export interface HostFirstRunDeps {
  main: () => Pick<BrainSpace, 'agent' | 'use' | 'runtime'>
  claude: () => AgentProvider | undefined
  store: SubscriptionStore
  subscriptions: Subscriptions
  /** The space switch (application/space-use.ts) of the main space. */
  setMainUse: (use: SpaceUse) => Promise<void>
  log: (line: string) => void
}

/**
 * The first run's sign-in (application/first-run-sign-in.ts) on this home: a browser subscription's folder is the one
 * Settings signs in for (agentSignInTarget, on the main space's agent), and the main space's sign-in is read as for any
 * session (signedInFor).
 */
export function hostFirstRunSignIn(deps: HostFirstRunDeps): FirstRunSignIn {
  const account = (id: string, create: boolean) => agentSignInTarget(deps.main().agent ?? '', { provider: 'claude', id, create })
  return createFirstRunSignIn({
    store: deps.store,
    subscriptions: deps.subscriptions,
    folders: {
      has: (id) => Boolean(account(id, false).runtime?.configDirs.claude),
      open: (id) => { account(id, true) },
      async signedIn(id) {
        const claude = deps.claude()
        const target = account(id, false)
        const folder = target.runtime?.configDirs.claude
        if (!claude || !folder) return null
        const folders = { configDirs: { claude: folder } }
        if (!await claude.auth.signedIn(folders).catch(() => false)) return null
        return { account: await claude.auth.account(folders).catch(() => null) }
      },
    },
    main: {
      agent: () => deps.main().agent,
      signedIn: async () => {
        const claude = deps.claude()
        return claude ? signedInFor(deps.main(), claude) : false
      },
      use: () => {
        const main = deps.main()
        const record = ownRuntimeOf(main)?.record
        return main.use ?? parseSpaceUse(record?.version === 2 ? record.use : null) ?? { claude: null, codex: null, qwen: null }
      },
      chosen: () => deps.main().use !== undefined,
      setUse: deps.setMainUse,
    },
    log: deps.log,
  })
}
