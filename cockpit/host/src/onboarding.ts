import * as fs from 'node:fs'
import * as path from 'node:path'
import { COCKPIT_HOME } from './paths.js'
import { updateCockpitConfig } from './config.js'
import type { ProjectRegistry } from './project-registry.js'
import type { SpawnQueue } from './spawn-queue.js'
import { agentSignInTarget } from './agent-runtime.js'
import { ownRuntimeOf, signedInFor, type BrainSpace } from './brain-space.js'
import { createFirstRunSignIn, type FirstRunSignIn } from './application/first-run-sign-in.js'
import type { SubscriptionStore, Subscriptions } from './application/subscriptions.js'
import type { AgentProvider } from './domain/agent-provider.js'
import { parseSpaceUse, type SpaceUse } from './domain/space-use.js'

/**
 * The first session of a fresh brain: after the first-run setup the host opens
 * a session that starts with the getting-started skill. It runs in a
 * cockpit-made folder project ("Getting started") — the user's real first
 * project is one the skill creates with them.
 *
 * A fresh home is not signed in to Claude yet, and a first message would land
 * on "Not logged in". So the page first shows its sign-in card (GET
 * /api/setup → signIn), which signs the agent in without a session for a
 * browser subscription of its own (hostFirstRunSignIn below); the
 * getting-started session is queued only once Claude Code is installed and the
 * main space runs on that subscription, signed in. It runs in the chat like every
 * session (application/start-worker.ts). Onboarding counts as done once a tab
 * has opened that session; until then (no tab yet, host restarted) it starts
 * over on the next start.
 */

export const ONBOARDING_DIR = path.join(COCKPIT_HOME, 'getting-started')
export const ONBOARDING_PROMPT = '/getting-started'
const READY_POLL_MS = 3000

export interface OnboardingDeps {
  projects: ProjectRegistry
  spawns: SpawnQueue
  /** Whether the agent CLI is installed and signed in (the default provider's auth; a stub in tests). */
  isClaudeReady: () => Promise<boolean>
  pollMs?: number
}

/** The cockpit-made "Getting started" folder project (created on first use). */
export function ensureOnboardingProject(projects: ProjectRegistry): string {
  fs.mkdirSync(ONBOARDING_DIR, { recursive: true })
  return projects.create(ONBOARDING_DIR, 'Getting started').project.projectId
}

/**
 * Queue the session once Claude is ready. The project is registered only then:
 * until it exists the desk's first pane stays
 * empty, so the session can take its place. Returns a stop function.
 */
export function startOnboarding(deps: OnboardingDeps): () => void {
  const isReady = deps.isClaudeReady
  let stopped = false
  let timer: NodeJS.Timeout | null = null

  const queue = () => {
    const request = deps.spawns.add({
      projectId: ensureOnboardingProject(deps.projects),
      prompt: ONBOARDING_PROMPT,
      title: 'Getting started',
      // The first run is a Claude Code one: its readiness check asks Claude Code.
      provider: 'claude',
      fromSessionId: null,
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
    const ready = await isReady().catch(() => false)
    if (stopped) return
    if (ready) queue()
    else timer = setTimeout(() => void check(), deps.pollMs ?? READY_POLL_MS)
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
  main: () => Pick<BrainSpace, 'agent' | 'use' | 'login' | 'runtime'>
  claude: () => AgentProvider | undefined
  store: SubscriptionStore
  subscriptions: Subscriptions
  /** BrainSpaces.setUse of the main space, with its plugins' files and its sessions. */
  setMainUse: (use: SpaceUse) => Promise<void>
  log: (line: string) => void
}

/**
 * The first run's sign-in (application/first-run-sign-in.ts) on this home: the agent's account folder for a browser
 * subscription is the one Settings signs in for (agentSignInTarget), and the main space's sign-in is read as for any
 * session (signedInFor).
 */
export function hostFirstRunSignIn(deps: HostFirstRunDeps): FirstRunSignIn {
  const account = (agentId: string, id: string, create: boolean) => agentSignInTarget(agentId, { provider: 'claude', id, create })
  return createFirstRunSignIn({
    store: deps.store,
    subscriptions: deps.subscriptions,
    accounts: {
      has: (agentId, id) => Boolean(account(agentId, id, false).runtime?.configDirs.claude),
      open: (agentId, id) => { account(agentId, id, true) },
      async signedIn(agentId, id) {
        const claude = deps.claude()
        const target = account(agentId, id, false)
        const folder = target.runtime?.configDirs.claude
        if (!claude || !folder) return null
        const login = { ...target.login, configDirs: { ...target.login.configDirs, claude: folder } }
        if (!await claude.auth.signedIn(login).catch(() => false)) return null
        return { account: await claude.auth.account(login).catch(() => null) }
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
      setUse: deps.setMainUse,
    },
    log: deps.log,
  })
}
