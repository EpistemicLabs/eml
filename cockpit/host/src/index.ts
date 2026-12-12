#!/usr/bin/env node
// First: a host without a console sends its output to its log file from here on (log-file.ts).
import { registerWhenLive } from './workspace-registration.js'
import './log-file.js'
import { timeLogLines } from './log-times.js'
import { randomBytes, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { AGENT_TEMP_LOG_FILE, CLAUDE_TURN_HOOK_CONFIG, COCKPIT_HOME, DIAGNOSE_CLI_JS, SCHEDULE_CLI_JS, SESSION_DIRECTORY_CLI_JS, SESSION_MESSAGE_CLI_JS, MESSAGE_TOKEN_FILE, SESSION_TITLE_CLI_JS, SPAWN_INBOX_DIR, TASKS_DIR } from './paths.js'
import { watchSpawnInbox } from './spawn-inbox.js'
import { fillHumanName, loadBrain } from './provision.js'
import { readCockpitConfig, writeCockpitConfig } from './config.js'
import { runFirstRunSetup } from './setup.js'
import { ensureOnboardingTask, hostFirstRunSignIn, startOnboarding } from './onboarding.js'
import { BrainHygiene } from './brain-hygiene.js'
import { launchBrainServer } from './server-launch.js'
import { ProviderRegistry, defaultProviders } from './infrastructure/providers/registry.js'
import { createSubscriptions } from './application/subscriptions.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { subscriptionFolders } from './infrastructure/subscription-folders.js'
import type { FolderSet } from './domain/folder-set.js'
import { hostSpaceUse, settleHostSpaceSwitch } from './space-use-host.js'
import { SetupTokenSignIn } from './infrastructure/providers/claude/setup-token.js'
import { createPlanUsage } from './application/plan-usage.js'
import { subscriptionFolderOf } from './domain/subscription-folders.js'
import { readClaudePlanUsage } from './infrastructure/providers/claude/plan-usage-reader.js'
import { readCodexRateLimits, spawnAccountServer } from './infrastructure/providers/codex/account.js'
import { claudeTokenProfile } from './infrastructure/providers/claude/login.js'
import { SessionLedger } from './session-ledger.js'
import { readDefaultProvider } from './provider-settings.js'
import { readTerminalFallback } from './terminal-fallback.js'
import { ReportedModels } from './reported-models.js'
import { PtyBridge, baseAgentEnv } from './pty-bridge.js'
import { chatCaller, pluginCaller, sessionInSpace } from './plugin-caller.js'
import { addMcpForSession, refusedAdd } from './application/add-mcp-for-session.js'
import { callerSigner, mcpRelay, onSignInRefused, pluginKeys, pluginRegistry, pluginStates, pluginStore, spacePlugins } from './plugins-api.js'
import { importBridgeAccounts, ownsBridgeAccounts, writeBridgeAccounts } from './infrastructure/plugins/bridge-accounts.js'
import { bridgeAccountsFor, localServersOf } from './domain/space-plugins.js'
import { whenSignedIn, type ClaudeSignIn } from './application/space-plugins.js'
import { SpaceSkillService } from './application/space-skills.js'
import { SkillStore } from './infrastructure/plugins/skill-store.js'
import { foundInLibrary, librarySkills } from './infrastructure/plugins/skill-library.js'
import { readClaudeFolderSkills } from './infrastructure/plugins/claude-plugin-skills.js'
import { foundProjectSkills } from './infrastructure/plugins/project-skills.js'
import { readAgentMcpDefinitions, readAgentRuntime } from './infrastructure/agent-records.js'
import { writeCodexPluginServers } from './infrastructure/providers/codex/index.js'
import { onQwenDisabledSkills, qwenDisabledCarried, writeQwenPluginServers } from './infrastructure/providers/qwen/index.js'
import { readRemoteAccess } from './remote-access.js'
import { ChatBridge, IDLE_STOP, type TurnEndFacts } from './chat-bridge.js'
import { terminalBusyState } from './domain/session-lifecycle.js'
import { sessionsBlockRunner } from './domain/runner-busy.js'
import { taskLeaseHookups } from './application/task-lease.js'
import { createRecentOperations, RECENT_OPERATIONS } from './application/recent-operations.js'
import { StartWorker, workerInChat } from './application/start-worker.js'
import type { MessageOrigin } from './domain/message-origin.js'
import { CockpitMessageStore } from './cockpit-message-store.js'
import { ChatFileStore } from './chat-files.js'
import { deliverMessage, type MessageRequest } from './application/deliver-message.js'
import { giveUpTurn, interruptedWorkers, recoverWorkers } from './application/recover-workers.js'
import { shutDownOnSignal } from './application/shut-down.js'
import type { SpawnRequest } from './domain/spawn-request.js'
import type { RuntimeEvent } from './domain/session-runtime.js'
import { loadMessageToken } from './message-token.js'
import { sessionAddress } from './session-address.js'
import { InMemoryEventStore } from './application/session-events.js'
import { SessionHandoff } from './application/session-handoff.js'
import { ABOUT, createHostServer, directoryEntries, linkMissionFolder, type HostDeps } from './http.js'
import { getFreePort } from './ports.js'
import { TurnTracker, type TurnEvent } from './turn-state.js'
import { TimeTracker } from './time-tracking.js'
import { brainForLocalToken } from './brain-info.js'
import { BrainSpaces, openBrainSpace, ownRuntimeOf, preferredStart, refreshSignIns, sessionSpaceOf, signedInFor, watchSignIns, type BrainSpace } from './brain-space.js'
import { folderFor } from './domain/folder-set.js'
import { HOOKS_PATH, MCP_PATH, boundAgent, createBrainMcpHandler, sessionClient, sessionWriter } from './brain-mcp.js'
import { COCKPIT_MCP_PATH, COCKPIT_MCP_SERVER, createCockpitMcpHandler, notServed } from './cockpit-mcp.js'
import type { RecordEndTurnDeps } from './application/record-end-turn.js'
import { createSessionTask } from './application/session-task.js'
import { brainIdFromProjectId, SPACE_PROJECT_ID, taskProjectId } from './project-registry.js'
import { createHandBacks, type HandBacks } from './application/hand-backs.js'
import { createTaskReads } from './application/task-reads.js'
import { createJournalNews } from './application/journal-news.js'
import { createStepQuestions } from './application/step-questions.js'
import { StepsReadStore } from './steps-read-store.js'
import type { ScheduleFields } from './domain/task-mode.js'
import { JOB_LIMITS } from './domain/job.js'
import { runComingAt } from './domain/task-schedule.js'
import { HandBackStore } from './hand-back-store.js'
import { newestSessionOf } from './domain/own-session.js'
import { createTaskRouter } from './application/task-router.js'
import { createFollowReplacement } from './application/follow-replacement.js'
import { createTurnContexts, endTurnAccess } from './application/turn-context.js'
import { createStepsDone } from './application/steps-done.js'
import { createSignInGate } from './application/sign-in-gate.js'
import { createTurnWake } from './application/turn-wake.js'
import { resultOfTurn } from './domain/turn-end.js'
import { createTaskRunner, stepPrompt } from './application/task-runner.js'
import { createContinueSession } from './application/continue-session.js'
import { createWorkerTaskHolds } from './application/worker-task.js'
import { createNextStepCheck, type JobFacts } from './application/next-step.js'
import { createSessionKind } from './application/session-kind.js'
import { createCycles } from './application/cycles.js'
import { loadAgentBrains } from './agents.js'
import { followRebinds, hostAgentPorts, hostAgents, prepareSpaceRuntime, type HostAgentPorts, type HostAgentsDeps } from './host-agents.js'
import { upgradeAtStart } from './agent-upgrade.js'
import { runUpgradeAgentsCommand } from './agent-upgrade-cli.js'
import { hostRuntimeMigration } from './runtime-migration-host.js'
import { carrySpaceRuns } from './space-run-host.js'
import { restoreAtBoot } from './skill-restore-host.js'
import { unboundReasonOf } from './application/runtime-migration.js'
import { runMigrateRuntimesCommand } from './runtime-migration-cli.js'
import { WAITING_STARTS_FILE, BACKUPS_DIR, CHANNEL_BRIDGE_ACCOUNTS_FILE, CHAT_MODELS_FILE, CONFIG_DIR, DATA_DIR, JOBS_MIGRATION_REPORT_FILE, LIBRARY_DIR, PLUGINS_HOME, SKILLS_FILE } from './paths.js'
import type { UpgradeState } from './brain-space.js'
import { loadSharedFlags, sweepOrphanBrains } from './team-space.js'
import { SpawnQueue } from './spawn-queue.js'
import { StartLine, type Place } from './application/start-line.js'
import { WaitingAnswers } from './application/waiting-answers.js'
import { WaitingMessages } from './application/waiting-messages.js'
import { WaitingMessageStore } from './waiting-message-store.js'
import { LineView } from './application/line-view.js'
import { inLine } from './domain/waiting-line.js'
import { unattended } from './domain/spawn-request.js'
import { WorkerStarter } from './worker-start.js'
import { refreshServiceUnit, runServiceCommand } from './service.js'
import { SERVICE_ENV } from './domain/autostart.js'
import { idleMs, readLimits, sessionLimits } from './session-limits.js'
import { readAgentTempSettings, writeAgentTempSettings } from './infrastructure/agent-temp-settings.js'
import { TempFolderStore } from './infrastructure/temp-folder-store.js'
import { appendTempLog } from './infrastructure/temp-log.js'
import { unsavedWork } from './infrastructure/temp-git.js'
import { createTempCleanup } from './application/temp-cleanup.js'
import type { TempLogEntry } from './domain/temp-cleanup.js'
import { createSessionTemp } from './application/session-temp.js'
import { runRemoteCommand } from './remote.js'
import { runAgentCommand } from './agent-command.js'
import { isManaged, scheduleUpdateChecks } from './app-update.js'
import { CHECK_INTERVAL_MS as ACCOUNT_CHECK_INTERVAL_MS, createAccountGate } from './account-gate.js'
import { platform } from './infrastructure/platform/index.js'
import { JobStore, jobsSetAsideNotice } from './job-store.js'
import { JobRunner, KEY_MEMORY_MS, runProjectOf, type RunnerSpace, type RunnerTask } from './application/job-runner.js'
import { isInTurn, sessionsOnTask } from './domain/firing-order.js'
import { createTaskRecords } from './application/task-record.js'
import { editTaskSchedule } from './application/task-schedule-write.js'
import { fireReminder } from './application/reminder.js'
import { Jobs, type JobAnswer, type JobCaller } from './application/jobs.js'
import { resolveProject } from './spawn-api.js'
import { ensureJobTokens, jobSpaceIdsOf } from './job-contract-api.js'
import { channelJobFacts, isChannelJob, withChannelTools } from './application/channel-job-launch.js'
import { lendJobTool, type JobSessions } from './application/lend-job-tool.js'
import { clearJobProfile } from './application/clear-job-profile.js'
import { takeBackJobTools } from './application/take-back-job-tools.js'
import { recordOfSession, sessionJobFacts } from './application/limited-job-scope.js'
import { repairSessionJobIds } from './application/session-job-repair.js'
import { sessionMessaging, type ProviderId } from './domain/agent-provider.js'
import { replyTool } from './domain/session-tools.js'
import { isOpenTask } from './domain/schedule-tool.js'
import { isHeld, newRecord, scheduleFactsOf, type GrantTool, type Job } from './domain/job.js'
import type { ScheduleFacts } from './domain/task-schedule.js'
import { createJobMigration, membersOf } from './application/job-migration.js'
import { openTasks, taskById } from './application/task-read.js'
import { createMigrationWatch, pendingSpaces } from './application/job-migration-watch.js'
import { brainSchemaVersion } from './update-status.js'
import { endRunCount, endTaskRecord } from './application/end-task-record.js'
import { keepRecord } from './application/record-profile.js'
import { hasSchedule } from './domain/task-schedule.js'
import { bridgeServerFor, startChannelBridge } from './infrastructure/channel-bridge/channel-bridge.js'
import { CaptureThreads } from './application/capture-threads.js'
import { ReadThread } from './application/read-thread.js'
import { answerSession, answerSessions, closedTasks, heldForAnswer, linkTarget } from './application/answer-session.js'
import { wakeForAnswer, type AnswerWake } from './application/wake-for-answer.js'
import { ThreadClient } from './infrastructure/channel-bridge/thread-client.js'
import { ChatClient } from './infrastructure/channel-bridge/chat-client.js'
import { ContactInbox } from './application/contact-inbox.js'
import type { ContactsApiDeps } from './contacts-api.js'
import { ChatTools } from './application/chat-tools.js'
import { DeviceLinks } from './application/device-links.js'
import { bridgeFiles, renameBridgeJob } from './channel-bridge-api.js'
import { createClaudeProvider } from './infrastructure/providers/claude/index.js'
import { asOutsideOn, isCockpitOwn, type OutsideServer } from './infrastructure/plugins/outside-servers.js'
import { claudeSideOf, outsideOfFolder } from './outside-host.js'
import { foundInProject } from './infrastructure/plugins/project-servers.js'
import type { Notifier } from './notifications.js'
import { PushStore } from './push-store.js'
import { PushNotifier, notifySessions } from './application/push-notifier.js'
import { askedAt } from './domain/session-attention.js'
import { routeUnrouted, unroutedOf } from './application/unrouted-turns.js'
import { sessionFacts, withProject } from './application/session-facts.js'
import { sendPush, vapidSubject } from './infrastructure/push/web-push.js'
import { createTaskCommands, TaskCommandStore, type TaskCommands } from './application/task-commands.js'
import { createStartGate } from './application/start-gate.js'
import { createSplitSession } from './application/split-session.js'
import { createSplitBrief } from './application/split-brief.js'
import { createSortSession } from './application/sort-session.js'
import { claudeOneShot } from './infrastructure/providers/claude/one-shot.js'
import { HttpClient, verifyCaller } from '@engramprotocol/mcp-server'
import { SeenAssertions } from './plugin-callback.js'
import { createTaskBoard } from './application/task-board.js'
import { createRunRecords, type RunRecords } from './application/run-records.js'
import { formatInZone, zoneLabel } from './domain/schedule.js'
import { liveFactsOf, runsBlockRunner, runsOf, type RunFacts } from './domain/runs.js'
import { parseHandoff } from './domain/handoff.js'
import { AccountApiError, sendFeedback as sendAccountFeedback } from './account.js'
import { feedbackOpId } from './domain/feedback.js'
import { TASK_HOLD_REFUSALS as HOLD_REFUSALS, type FeedbackDraft, type FeedbackOutcome, type LinkFolderRequest, type TaskHoldRequest } from './domain/session-tools.js'

/**
 * Cockpit host entrypoint: set up the cockpit's own Claude Code → load the local
 * brain (a fresh home first runs the first-run setup, setup.ts) → launch the bundled loopback server → write isolation files →
 * start the http+ws host → open the tab.
 *
 * `eml-cockpit service …` (autostart install/uninstall/status) and
 * `eml-cockpit diagnose` (redacted diagnostics for an issue) and
 * `eml-cockpit agent …` (a space's own agent, agent-command.ts) are handled first
 * and exit; with no subcommand the host boots normally.
 */

const log = (s: string) => process.stderr.write(s + '\n')

function openBrowser(url: string): void {
  if (process.env.COCKPIT_NO_OPEN) return
  platform.openUrl(url)
}

// A port already taken (usually a host left over from an earlier start) must
// be a loud failure, not a silent exit that leaves the old process serving old code.
function portError(err: NodeJS.ErrnoException, port: number): Error {
  if (err.code !== 'EADDRINUSE') return err
  return new Error(
    `port ${port} is already in use — another cockpit host is still running. ` +
    `Find it with: lsof -nP -iTCP:${port} -sTCP:LISTEN — stop it, then start again.`,
  )
}

async function main() {
  // Every line the host prints from here on starts with its time (log-times.ts).
  timeLogLines()
  log('== EML Cockpit host ====================================================')
  // The home holds the brain, tokens and transcripts: owner-only.
  fs.mkdirSync(COCKPIT_HOME, { recursive: true, mode: 0o700 })
  fs.chmodSync(COCKPIT_HOME, 0o700)
  log(`home: ${COCKPIT_HOME}`)
  // Run by the service: its unit first, then a memory ceiling per session (session-memory.ts).
  const service = process.env[SERVICE_ENV] === '1'
  if (service) refreshServiceUnit(log)
  const memory = platform.sessionMemory({ service, log })
  log(memory.unavailable ? `memory: sessions run without a ceiling (${memory.unavailable})` : 'memory: every session gets its own memory ceiling')

  // The cockpit's own agent CLIs (for Claude Code: providers/claude/runtime.ts).
  // Downloads only when this home has none yet. Not awaited: the first download
  // can take minutes, and the brain server, the migration and the UI must not
  // wait for it. Until it is done, or if it fails, sessions say what's missing
  // (Settings › About retries).
  const ledger = new SessionLedger()
  const cockpitMessages = new CockpitMessageStore(undefined, log)
  const stepsRead = new StepsReadStore(undefined, log)
  const chatFiles = new ChatFileStore(undefined, log)
  ledger.onRemoved = (sessionId) => { cockpitMessages.remove(sessionId); stepsRead.remove(sessionId); chatFiles.remove(sessionId) }
  // The files of chats that never sent them and that the ledger does not know, a day after they were uploaded.
  chatFiles.sweep((sessionId) => ledger.has(sessionId))
  // A channel job's session gets the bridge's tools and its limits at every launch (channel-job-launch.ts).
  const channelJobOf = (sessionId: string) => {
    const entry = ledger.get(sessionId)
    const job = entry ? recordOfSession(entry, jobStore) : undefined
    return job && isChannelJob(job) ? channelJobFacts(job, Date.now()) : null
  }
  let spacesOpen: BrainSpaces | null = null
  const providers = new ProviderRegistry({
    providerOf: (sessionId) => ledger.get(sessionId)?.provider,
    // The space's agent's "Starts with" (its record), else the cockpit-wide choice of before; the spaces open later.
    preferred: (spaceId) => preferredStart(spacesOpen, spaceId, readDefaultProvider),
    providers: defaultProviders(platform.os, withChannelTools(createClaudeProvider(), { channelJobOf, bridgeServer: bridgeServerFor })),
  })
  for (const provider of providers.all()) {
    const name = provider.label.toLowerCase()
    void provider.runtime.install().finally(() => {
      const runtime = provider.runtime.version()
      const error = provider.runtime.lastError()
      log(runtime
        ? `${name}: ${runtime} (cockpit-owned)`
        // Without an error nothing went wrong: the CLI is installed when the user asks (Settings › About).
        : `${name}: not set up${error ? ` — ${error}` : ' (installed on request)'}`)
    })
    provider.runtime.scheduleUpdates()
  }
  scheduleUpdateChecks()
  // An installed cockpit runs only with an EML account login (account-gate.ts).
  const accountGate = createAccountGate({ managed: isManaged(), log })
  void accountGate.check()
  setInterval(() => { void accountGate.check() }, ACCOUNT_CHECK_INTERVAL_MS).unref()

  // The host port is needed before the brain (a fresh home serves the setup
  // on it) and before the isolation files: the session hooks report turn
  // state to POST /api/hook.
  const hostPort = Number(process.env.COCKPIT_PORT) || (await getFreePort())
  const url = `http://127.0.0.1:${hostPort}`
  const origins = [url, `http://localhost:${hostPort}`]

  let brain = await loadBrain()
  if (!brain) {
    brain = await runFirstRunSetup({
      port: hostPort,
      allowedOrigins: origins,
      accountGate,
      onListening: (setupUrl) => {
        log(`first run: setup at ${setupUrl}`)
        openBrowser(setupUrl)
      },
    }).catch((err: NodeJS.ErrnoException) => { throw portError(err, hostPort) })
  }
  log(`brain: ${brain.reused ? 'loaded existing' : 'provisioned fresh'} (token in-process)`)

  const server = await launchBrainServer()
  log(`brain server: ${server.baseUrl} (healthy)`)

  // The per-boot token keeps other local processes from spoofing session state.
  const hookToken = randomBytes(16).toString('hex')
  const hookUrl = `http://127.0.0.1:${hostPort}/api/hook`
  // The brain MCP endpoint every session reaches its brains through, and the
  // hook routes the session hooks read from (brain-mcp.ts).
  const mcpUrl = `http://127.0.0.1:${hostPort}${MCP_PATH}`
  // The cockpit's own session tools for a session that runs in a terminal (cockpit-mcp.ts).
  const cockpitMcpUrl = `http://127.0.0.1:${hostPort}${COCKPIT_MCP_PATH}`
  const hooksUrl = `http://127.0.0.1:${hostPort}${HOOKS_PATH}`

  // The spaces, once open (4).
  let openSpaces: BrainSpaces | null = null
  // The agents' ports (host-agents.ts), made once the agent brains are loaded (4).
  let agentPorts: HostAgentPorts | null = null

  // The boot runs in this order: (1) the agent upgrade, (2) the agent runtime
  // migration, (3) each agent CLI writes the files its sessions share, (4) the
  // spaces open. From (1) on, each step finds the home as the one before left it.

  // (1) The agent upgrade. A home from before agent brains gets them now
  // (agent-upgrade.ts): a dry run on copies, the real run only when every
  // check passed, the config last. When it cannot (no handle to tell, a check
  // failed), the spaces stay unbound and carry the reason for the banner and
  // the boot refusal.
  // The config as the file has it after the upgrade, whatever its outcome, and why a space stayed unbound.
  const { config: upgradedConfig, upgrade, states: upgradeStates } = await upgradeAtStart({
    dataDir: DATA_DIR, backupsDir: BACKUPS_DIR, readConfig: readCockpitConfig, writeConfig: (next) => writeCockpitConfig(next), log,
  })
  const upgradeStateOf = (brainId: string, bound: string | null | undefined): UpgradeState | null => (bound ? null : upgrade ?? upgradeStates.get(brainId) ?? null)

  // (2) The agent runtime migration (runtime-migration-host.ts): every agent
  // onto its own runtime before the spaces open (4), which write the runtimes'
  // folders, and before the plugins' one-time carry reads the Claude folders,
  // which then reads the renamed ones. It resumes an interrupted run; the
  // Claude memory files become notes once the spaces are open (below).
  // A space it holds for an answer opens with its sessions refused (below).
  // A space switch a crash cut off is settled before anything moves chats or the spaces open (application/space-use.ts).
  await settleHostSpaceSwitch({ ledger, log }).catch((err: Error) => { log(`space switch: not settled — ${err.message}`) })
  const runtimeMigration = hostRuntimeMigration({
    ledger,
    log,
    brainUrl: server.baseUrl,
    running: (spaceId) => {
      const mainId = openSpaces?.main.id ?? null
      return ledger.list().some((s) => (spaceId === undefined || (s.spaceId ?? mainId) === spaceId) && sessionRuns(s.sessionId))
    },
  })
  const migrated = await runtimeMigration.atStart().catch((err: Error) => { log(`runtime migration: ${err.message}`); return null })
  if (migrated && migrated.state !== 'none') {
    log(`runtime migration: ${migrated.state}${migrated.agents.length ? ` (${migrated.agents.map((a) => `${a.id} ${a.kind}`).join(', ')})` : ''}`)
    for (const problem of migrated.problems) log(`runtime migration: ${problem}`)
  }
  // A base run that failed leaves the agents without a runtime of their own: their spaces open unbound and say why.
  const unboundReason = migrated ? unboundReasonOf(migrated) : undefined
  // What each space's sessions start with and may do was its agent's until 0.28.0-alpha.4: a space without its own
  // takes its agent's values, once the runtime migration is done, before the spaces open (space-run-host.ts).
  await carrySpaceRuns(log, migrated).catch((err: Error) => { log(`spaces: session settings not carried — ${err.message}`) })
  // The skills an older cockpit kept in the agents' old folders and in copies in subscription folders go into the
  // library once, with their switches per space, and the Claude Code plugins of those old folders into the Claude
  // subscription folders once, before the folders are linked (3) and the spaces open (4), so before any session starts
  // (skill-restore-host.ts). One that stops is taken up again at the next start.
  const skillStore = new SkillStore(SKILLS_FILE)
  await restoreAtBoot(log, migrated, skillStore).catch((err: Error) => { log(`skills: not restored yet, again at the next start — ${err.message}`) })
  // The config as (1) and (2) left it.
  const config = (await readCockpitConfig()) ?? upgradedConfig

  // (3) Every subscription's folder (one per subscription and CLI, with its chat
  // links; infrastructure/subscription-folders.ts), and each agent CLI writes the
  // files its sessions share across spaces into those folders (for Claude Code:
  // the turn-hook config, the skills, .claude.json; for Codex: config.toml and
  // hooks.json). A space's own files follow below.
  const subscriptionSets: FolderSet[] = subscriptionStore.list().flatMap((sub) => {
    try {
      return [{ configDirs: { [sub.cli]: subscriptionFolders(COCKPIT_HOME).ensureSubscriptionFolder(sub.id, sub.cli) } }]
    } catch (err) {
      log(`subscription ${sub.id}: its folder could not be made — ${(err as Error).message}`)
      return []
    }
  })
  // The skills per space (application/space-skills.ts): each space opens with the skills off in it (below). The
  // skills.disabled a Qwen home kept for every space on it is carried in as skills off everywhere before it leaves
  // the home's settings.json; at boot before the spaces open, so they open with it.
  const spaceSkills = new SpaceSkillService(skillStore, () => foundInLibrary(LIBRARY_DIR), {
    spaces: () => openSpaces?.list().map((space) => ({
      id: space.id,
      name: space.name,
      claudeFolder: folderFor(sessionSpaceOf(space), 'claude'),
      projects: space.registry.list().map((project) => ({ projectId: project.projectId, name: project.customName ?? project.displayName, path: project.path })),
    })) ?? [],
    library: () => librarySkills(LIBRARY_DIR),
    claudeFolder: readClaudeFolderSkills,
    projectSkills: foundProjectSkills,
  })
  onQwenDisabledSkills((qwenHome, names) => spaceSkills.carryQwenDisabled(qwenHome, names, openSpaces?.list().map((space) => space.id) ?? []))
  for (const provider of providers.all()) {
    provider.prepare({ hookUrl, hookToken, mcpUrl, cockpitMcpUrl, writableDirs: [SPAWN_INBOX_DIR, TASKS_DIR] }, subscriptionSets)
  }
  await qwenDisabledCarried()
  log('isolation files written (CLAUDE_CONFIG_DIR, CODEX_HOME, QWEN_HOME)')

  // (4) The agent brains (agents.ts) and the brain spaces (brain-space.ts): the
  // local brain this home was provisioned with (main) plus the further local
  // brains of the config, each bound to one agent. Each space writes its own
  // session files. A space without a bound agent (a home from before agent
  // brains, until the agent upgrade) gets no brain in its sessions.
  const agents = loadAgentBrains(config, server.baseUrl, log)
  // The agents' use cases on this cockpit (host-agents.ts): a new agent opens live, a space moves with its chats.
  const hostAgentDeps: HostAgentsDeps = {
    agents,
    spaces: () => {
      if (!openSpaces) throw new Error('the spaces are not open yet')
      return openSpaces
    },
    ledger,
    isRunning: (sessionId) => sessionRuns(sessionId),
    plugins: async (spaceId) => (await spacePlugins.snapshot()).filesFor(spaceId),
    brainUrl: server.baseUrl,
  }
  agentPorts = hostAgentPorts(hostAgentDeps)
  const agentAdmin = hostAgents(hostAgentDeps, agentPorts)
  // Settings › Subscriptions & APIs: the subscriptions agents run on, and a Claude Code one signed in once.
  const subscriptions = createSubscriptions({
    store: subscriptionStore,
    profile: (token) => claudeTokenProfile(token),
    spacesUsing: (id) => openSpaces?.list().filter((space) => Object.values(space.use ?? {}).includes(id)).map((space) => space.name) ?? [],
    folders: subscriptionFolders(COCKPIT_HOME),
  })
  const setupToken = new SetupTokenSignIn({ nameFor: (token) => subscriptions.nameFor(token) })
  const row = brainForLocalToken(config?.token ?? brain.token)
  // The plugins per space (application/space-plugins.ts): once per home the cockpit-wide switches
  // carry over and the MCP servers configured outside the plugins are imported; then every space
  // opens with the servers and the connector switches it has. The outside servers each space loads today are
  // switched on there once the spaces are open (below).
  const extraRows = (config?.spaces ?? []).flatMap((extra) => {
    const extraRow = brainForLocalToken(extra.token)
    return extraRow ? [{ id: extraRow.id, agent: extra.agent ?? null }] : []
  })
  // An agent the runtime migration took off a login's folders (kinds A and B) carries what its spaces load today: for
  // the one-time import and carry its spaces count as on that login, read where its folders are now (the renamed ones).
  const fromLogin = new Map(runtimeMigration.migrated().filter((a) => a.connectors).map((a) => [a.id, a.login]))
  const renamedClaudeOf = (loginId: string) => runtimeMigration.migrated().find((a) => a.connectors && a.login === loginId && a.claude.after)?.claude.after ?? null
  // The Claude folder of the main space's agent where the migration left it: its config is the one carried over.
  const mainClaude = config?.agent && fromLogin.has(config.agent) ? renamedClaudeOf(fromLogin.get(config.agent)!) : null
  const importSpaces = [{ id: row?.id ?? 'main', agent: config?.agent ?? null }, ...extraRows]
    .map((space) => ({ ...space, ownRuntime: agents.expectsRuntime(space.agent) && !(space.agent && fromLogin.has(space.agent)) }))
  const runtimeAgents = [...new Set(importSpaces.filter((space) => space.ownRuntime && space.agent).map((space) => space.agent as string))]
  try {
    const imported = await spacePlugins.setup(importSpaces, config?.plugins ?? {}, {
      claudeJson: path.join(mainClaude ?? CONFIG_DIR, '.claude.json'),
      agents: runtimeAgents.map((id) => {
        let allowed: string[] = []
        let definitions: Record<string, unknown> | null = null
        // A v2 record lists none: its tools are the space's plugins already.
        // A v1 record the runtime migration made v2 keeps its list for this import.
        const v1 = runtimeMigration.migrated().find((a) => a.id === id)?.v1McpServers
        try { const record = readAgentRuntime(id); allowed = record.version === 1 ? record.mcpServers : v1 ?? [] } catch { /* the runtime reports its own problem */ }
        try { definitions = readAgentMcpDefinitions(id) } catch { /* likewise */ }
        return { id, allowed, definitions }
      }),
    }, path.join(PLUGINS_HOME, 'backups'))
    const accounts = await importBridgeAccounts(CHANNEL_BRIDGE_ACCOUNTS_FILE, pluginStore, path.join(PLUGINS_HOME, 'backups'))
    if (accounts.imported.length > 0) log(`plugins: the channel bridge's accounts ${accounts.imported.join(', ')} became connections of their plugin`)
    if (accounts.problem) log(`plugins: ${accounts.problem}`)
    if (imported.imported.length > 0) log(`plugins: imported ${imported.imported.map((i) => i.serverName).join(', ')} as custom MCP plugins${imported.backup ? ` (backup ${imported.backup})` : ''}`)
    for (const skipped of imported.skipped) log(`plugins: ${skipped.serverName} not imported — ${skipped.reason}`)
    // Sign-ins stored before the relay served static secrets get a relay key: their secret leaves the spaces' mcp.json.
    const keyed = await spacePlugins.ensureRelayKeys()
    if (keyed.length > 0) log(`plugins: ${keyed.join(', ')} now reached through the relay`)
  } catch (err) {
    log(`plugins: setup failed — ${(err as Error).message}`)
  }
  const pluginSnapshot = await spacePlugins.snapshot().catch((err: Error) => { log(`plugins: ${err.message}`); return null })
  const pluginFiles = (spaceId: string) => {
    const files = pluginSnapshot?.filesFor(spaceId)
    for (const problem of files?.problems ?? []) log(`plugins: space ${spaceId} — ${problem}`)
    return files
  }
  // A skills.json that cannot be read stays as it is, and the spaces start with every skill on until it can.
  const skillsOf = (spaceId: string) => spaceSkills.filesFor(spaceId)
    .catch((err: Error) => { log(`skills: space ${spaceId} — ${err.message}; its sessions start with every skill on`); return undefined })
  const main = openBrainSpace({
    use: config?.mainUse,
    run: config?.mainRun,
    id: row?.id ?? 'main',
    name: config?.mainName ?? 'Main',
    agent: config?.agent ?? null,
    ownRuntime: agents.expectsRuntime(config?.agent),
    upgrade: upgradeStateOf(row?.id ?? 'main', config?.agent),
    ...(unboundReason && config?.agent ? { unboundReason } : {}),
    main: true,
    color: config?.mainColor,
    url: server.baseUrl,
    token: config?.token ?? brain.token,
    turnHookConfig: CLAUDE_TURN_HOOK_CONFIG,
    mcpUrl,
    hooksUrl,
    plugins: pluginFiles(row?.id ?? 'main'),
    skills: await skillsOf(row?.id ?? 'main'),
  })
  const spaces = new BrainSpaces(main, config?.spaceOrder)
  spacesOpen = spaces
  openSpaces = spaces
  for (const extra of config?.spaces ?? []) {
    const extraRow = brainForLocalToken(extra.token)
    if (!extraRow) { log('space: a configured token matches no brain — skipped'); continue }
    spaces.add(openBrainSpace({
      use: extra.use,
      run: extra.run,
      id: extraRow.id, name: extra.name ?? extraRow.name, agent: extra.agent ?? null, upgrade: upgradeStateOf(extraRow.id, extra.agent), ...(unboundReason && extra.agent ? { unboundReason } : {}), main: false, color: extra.color,
      url: server.baseUrl, token: extra.token, turnHookConfig: CLAUDE_TURN_HOOK_CONFIG, mcpUrl, hooksUrl, ownRuntime: agents.expectsRuntime(extra.agent),
      plugins: pluginFiles(extraRow.id),
      skills: await skillsOf(extraRow.id),
    }))
    const added = spaces.get(extraRow.id)
    const runtime = added ? ownRuntimeOf(added) : null
    const problem = runtime?.problem('claude')
    if (runtime) log(`space ${extra.name ?? extraRow.name}: runtime of ${runtime.id}${problem ? ` — ${problem}` : ''}`)
  }
  for (const space of spaces.list()) if (space.runtime.kind === 'unbound') log(`space ${space.name}: ${space.runtime.problem('claude')}`)
  // An agent's own runtime gets each CLI's shared files in each of its folders for that CLI
  // (3): Codex's config.toml and hooks, Qwen Code's settings.json (Claude Code's are written per space above).
  const prepareRuntime = (space: BrainSpace) => prepareSpaceRuntime(space, providers.all(), log)
  for (const space of spaces.list()) prepareRuntime(space)
  // Whether each space's agent is signed in to the browser sign-in it runs on: asked now, in the background; a start
  // is refused only once a CLI definitely said "not signed in" (brain-space.ts launchProblem).
  watchSignIns(providers)
  void refreshSignIns(spaces.list(), providers)
  spaces.onAdd((space) => { prepareRuntime(space); void refreshSignIns([space], providers) })
  // Brain schema 28: the folders the spaces' missions run in become workspaces in the brain, once each
  // (workspace-registration.ts) — after the update that brought it, and for a space added later. A space whose
  // brain takes no write yet (a shared one not live) is tried again at the next start.
  // A shared brain takes writes once its relay is connected, a little after the start: tried again until then.
  const register = (space: BrainSpace) => registerWhenLive(space, log)
  for (const space of spaces.list()) register(space)
  spaces.onAdd(register)
  // A space opened on another agent's runtime (application/agents.ts) gets them as a space added does.
  spaces.onRebind((space) => { prepareRuntime(space); void refreshSignIns([space], providers) })

  // A new session keeps its temp files in a folder of its own while the switch is on, for its whole life
  // (domain/session-temp.ts); the switch is read at its first spawn.
  ledger.ownTemp = () => readAgentTempSettings().enabled
  const sessionTempRoot = platform.sessionTempRoot(COCKPIT_HOME)
  // The folders and the temp cleanup's trash beside them, and its log (application/temp-cleanup.ts).
  const tempStore = new TempFolderStore(sessionTempRoot)
  const tempLog = (entry: TempLogEntry) => appendTempLog(AGENT_TEMP_LOG_FILE, entry)
  // The cleanup of the sessions' own temp folders (application/temp-cleanup.ts). Made here, as a session's start may
  // take its folder back from the trash; what it asks of the sessions, the brains and the notifier is wired below and
  // first used by its timers and routes, once the host is up.
  const tempCleanup = createTempCleanup({
    settings: () => readAgentTempSettings(),
    ledger: { get: (sessionId) => ledger.get(sessionId), list: () => ledger.list() },
    isRunning: (sessionId) => sessionRuns(sessionId),
    taskStatus: (spaceId, taskId) => taskStatus(spaceId ? spaces.get(spaceId) : spaces.resolve(null), taskId),
    store: tempStore,
    os: platform.tempCleanup,
    unsaved: (folder, scan) => unsavedWork(path.join(sessionTempRoot, folder), scan.gitDirs, scan.keptFiles),
    notify: (input) => notifier.notify(input),
    log: { op: tempLog, line: log },
    now: () => Date.now(),
  })
  const sessionTemp = createSessionTemp({
    entry: (sessionId) => ledger.get(sessionId),
    enabled: () => readAgentTempSettings().enabled,
    root: sessionTempRoot,
    makeFolder: (dir, mode) => { fs.mkdirSync(dir, { recursive: true, mode }) },
    restore: (sessionId, folder) => tempCleanup.restoreAtStart(sessionId, folder),
    log,
  })
  log(`temp: new sessions keep their temp files in ${sessionTempRoot}${readAgentTempSettings().enabled ? '' : ' (switched off)'}`)
  // Codex reads one config for every space of a login (or of an agent with its own runtime): each space's plugin
  // servers are written there, off, and its sessions switch on their own (codex/plugin-servers.ts).
  // Qwen Code likewise, in its settings.json (qwen/plugin-servers.ts). An agent's own folder holds its spaces' only.
  const writeCodexServers = async () => {
    const snapshot = await spacePlugins.snapshot()
    const bySpace = Object.fromEntries(spaces.list().map((space) => [space.id, snapshot.filesFor(space.id).mcpServers]))
    const runtimes = Object.fromEntries(spaces.list().flatMap((space) => { const own = ownRuntimeOf(space); return own ? [[space.id, own]] : [] }))
    writeCodexPluginServers(bySpace, runtimes)
    writeQwenPluginServers(bySpace, runtimes)
  }
  await writeCodexServers().catch((err: Error) => log(`plugins: Codex and Qwen config — ${err.message}`))
  // A space opened on another runtime (a switch, another agent): its servers in the home it runs in now.
  followRebinds(spaces, writeCodexServers, log)
  // Set once the channel bridge runs: a switch may change its accounts.
  let channelsChanged: () => void = () => {}
  // A switch changed later rewrites that space's session files (its next session starts with it).
  spacePlugins.onRewrite((spaceId, files) => {
    const space = spaces.get(spaceId)
    if (!space?.rewriteFiles) return false
    space.rewriteFiles(files)
    for (const problem of files.problems) log(`plugins: space ${space.name} — ${problem}`)
    void writeCodexServers().catch((err: Error) => log(`plugins: Codex and Qwen config — ${err.message}`))
    channelsChanged()
    return true
  })
  // A skill switched later rewrites that space's session files (its next session starts with it).
  spaceSkills.onRewrite((spaceId, off) => {
    const space = spaces.get(spaceId)
    if (!space?.rewriteSkills) return false
    space.rewriteSkills(off)
    return true
  })
  // The spaces' projects' skills are read now, so their off lists name a project skill by its SKILL.md name too before
  // any session starts; a skills.json that cannot be read leaves the files as they were written.
  await spaceSkills.spacesOpened().catch((err: Error) => { log(`skills: the projects' skills not read — ${err.message}`) })
  // The servers the projects of a space define in their own .mcp.json: on in the space until it switches them off. Its
  // files are made again when a project's file changed since (rediscover), also once now: they were first written
  // before the spaces were open, so without the projects' servers.
  spacePlugins.onProjectServers((spaceId) => spaces.get(spaceId)?.registry.list().flatMap((project) => foundInProject({ projectId: project.projectId, name: project.customName ?? project.displayName, path: project.path })) ?? [])
  for (const space of spaces.list()) void spacePlugins.rediscover(space.id).catch((err: Error) => log(`plugins: project servers of ${space.name} — ${err.message}`))
  // Once per space, apart from the boot: the servers of Claude Code's own config its sessions load today are
  // switched on there (application/space-plugins.ts carryOutside): what `claude mcp list` reports for its agent's
  // Claude folder (claude.ai connectors, Claude Code plugins' servers, `claude mcp add` ones in user scope) and the
  // folder's local-scope servers of the projects it works in (domain/space-plugins.ts localServersOf), never the
  // cockpit's own. `claude mcp list` is asked once per Claude folder, the folders side by side; a space whose folder
  // gave no answer keeps loading what it loads today and is carried at a later try. So does a space that runs on its
  // folder's own sign-in while that folder is signed out: Claude Code lists no claude.ai connector there.
  const hostOrigin = new URL(mcpUrl).origin
  // A space of an agent the runtime migration took off a login reads that agent's Claude folder where the migration
  // left it; a space that picked its subscription, the folder it runs on.
  const fromLoginOf = (space: BrainSpace) => (space.agent ? fromLogin.get(space.agent) : undefined)
  const claudeFolderOf = (space: BrainSpace): string | null => {
    const own = ownRuntimeOf(space)
    const chosen = space.use ? own?.configDirs.claude : undefined
    const migrated = fromLoginOf(space) ? renamedClaudeOf(fromLoginOf(space)!) : null
    return chosen ?? migrated ?? own?.configDirs.claude ?? null
  }
  const carryFolder = (space: BrainSpace) => {
    const claude = claudeFolderOf(space)
    return outsideOfFolder({ runtime: claude ? { configDirs: { claude } } : null })
  }
  const carried = (space: BrainSpace) => fromLoginOf(space) !== undefined
  // On a token or an API (the subscription the space runs on) or on none, the folder is read as it is; on the
  // folder's own sign-in only once it is signed in. Claude Code is asked in the folder the space runs in, never in an
  // old folder (it would write its own files there).
  const claudeSignInOf = async (known: { id: string }): Promise<ClaudeSignIn> => {
    const space = spaces.get(known.id)
    if (!space) return { kind: 'other' }
    const side = await claudeSideOf(space)
    return side.kind === 'account' ? { kind: 'folder', signedIn: side.signedIn } : { kind: 'other' }
  }
  const outsideKnown = whenSignedIn(async (known) => {
    const space = spaces.get(known.id)
    if (!space) return null
    const folder = carryFolder(space)
    if (!folder) return null
    const listed = await folder.known()
    if (!listed) return null
    const onFolder = spaces.list().filter((other) => carried(other) && carryFolder(other) === folder).map((other) => other.id)
    const projectsOf = Object.fromEntries(onFolder.map((id) => [id, spaces.get(id)?.registry.list().flatMap((project) => (project.path ? [project.path] : [])) ?? []]))
    const outside = (servers: OutsideServer[]) => servers.filter((server) => !isCockpitOwn(server, hostOrigin)).map(asOutsideOn)
    const local = localServersOf(space.id, Object.fromEntries(Object.entries(folder.local()).map(([project, servers]) => [project, outside(servers)])), projectsOf, onFolder)
    const seen = new Set<string>()
    return [...outside(listed), ...local].filter((server) => {
      const key = `${server.name}\n${server.url ?? ''}`
      return !seen.has(key) && seen.add(key)
    })
  }, claudeSignInOf)
  // Once per space, the repair of a carry an older version made from a signed-out folder (application/space-plugins.ts
  // repairOutside): the spaces of the agents the runtime migration left to sign in to Claude Code again.
  const repairSet = new Set(runtimeMigration.migrated().filter((a) => a.signInNeeded.includes('claude')).flatMap((a) => a.spaces))
  const outsideSpaces = (only?: Set<string>) => spaces.list()
    .filter((space) => !only || only.has(space.id))
    .map((space) => ({ id: space.id, agent: space.agent, ownRuntime: !carried(space) }))
  let outsideRetry: NodeJS.Timeout | null = null
  // At the boot, at a try every OUTSIDE_CARRY_RETRY_MS while a space waits, and at once after a Claude Code sign-in.
  const carryOutside = (): void => {
    if (outsideRetry) clearTimeout(outsideRetry)
    outsideRetry = null
    void (async () => {
      const carriedAll = await spacePlugins.carryOutside(outsideSpaces(), outsideKnown)
        .catch((err: Error) => { log(`plugins: outside servers not carried over — ${err.message}`); return false })
      const repairedAll = await spacePlugins.repairOutside(outsideSpaces(repairSet), outsideKnown).then(({ done, repaired }) => {
        for (const { spaceId, servers } of repaired) log(`plugins: space ${spaceId} — the repair switched on ${servers.length} outside server${servers.length === 1 ? '' : 's'} left off while its Claude folder was signed out`)
        return done
      }, (err: Error) => { log(`plugins: outside servers not repaired — ${err.message}`); return false })
      if ((!carriedAll || !repairedAll) && !outsideRetry) outsideRetry = setTimeout(carryOutside, OUTSIDE_CARRY_RETRY_MS).unref()
    })()
  }
  carryOutside()
  // The runtime migration's Claude memory files become notes in the background, never holding up the start.
  void runtimeMigration.importMemory().catch((err: Error) => log(`runtime migration: memory notes — ${err.message}`))
  // v0.21: which spaces are shared brains, from the brain server (team-space.ts).
  await loadSharedFlags(spaces.list())
  // The human's name moves into the config once (after the agent upgrade, which sets the handle).
  await fillHumanName(log).catch((err: Error) => log(`human: ${err.message}`))
  log(`agents: ${agents.list().map((a) => a.id).join(', ') || 'none'}${config?.handle ? ` (handle ${config.handle})` : ''}`)
  log(`spaces: ${spaces.list().map((s) => `${s.name}${s.shared ? ' (shared)' : s.shared === null ? ' (shared?)' : ''} → ${s.agent ?? 'no agent'} (${s.registry.list().length} local projects)`).join(', ')}`)
  // A brain no token of the config belongs to is one a shared-space creation
  // or join left behind (a crash before the config was written): discarded
  // when it has no log, logged otherwise (team-space.ts). Runs after the agent
  // upgrade at host start (it writes its agent brains into the config last),
  // so a fresh agent brain never looks like an orphan — keep that order.
  await sweepOrphanBrains({
    // the main token as the config has it now: the agent upgrade may have re-issued it under the handle
    tokens: [config?.token ?? brain.token, ...(config?.spaces ?? []).map((s) => s.token), ...(config?.agents ?? []).map((a) => a.token)],
    url: server.baseUrl,
    log,
  }).catch((err: Error) => log(`sweep: ${err.message}`))

  // What the cockpit starts on its own waits here (spawn-queue.ts). The per-boot token is what a session's CLIs send
  // the host (session title, messages, schedules); it keeps other local processes out.
  const spawns = new SpawnQueue(WAITING_STARTS_FILE, log)
  const spawnToken = randomBytes(24).toString('hex')
  const sessionEnv = {
    COCKPIT_URL: `http://127.0.0.1:${hostPort}`,
    COCKPIT_SPAWN_TOKEN: spawnToken,
    // A greeted session names itself once it knows what it is about (session-greeting.ts).
    COCKPIT_TITLE_JS: SESSION_TITLE_CLI_JS,
    // A message that also reaches a stopped session (session-message-cli.ts).
    COCKPIT_MESSAGE_JS: SESSION_MESSAGE_CLI_JS,
    // Find a session by what the user calls it (session-directory-cli.ts).
    COCKPIT_SESSIONS_JS: SESSION_DIRECTORY_CLI_JS,
    // The schedule tool for sessions without it (schedule-cli.ts, skill schedule).
    COCKPIT_SCHEDULE_JS: SCHEDULE_CLI_JS,
    // Redacted diagnostics for an issue (skill report-issue, diagnose-cli.ts).
    COCKPIT_DIAGNOSE_JS: DIAGNOSE_CLI_JS,
    COCKPIT_HOME,
    // Where a session without network leaves its worker request (spawn-inbox.ts).
    COCKPIT_SPAWN_DIR: SPAWN_INBOX_DIR,
    // v0.17 task runs (skill task-run): the home of a task's files when its
    // project has no folder of its own (<home>/tasks/<title>).
    COCKPIT_TASKS_DIR: TASKS_DIR,
  }
  fs.mkdirSync(TASKS_DIR, { recursive: true })
  let line: StartLine
  let waitingMessages: WaitingMessages
  const deliver = (request: MessageRequest) => deliverMessage({
    find: (target) => {
      const found = ledger.list().find((entry) => entry.sessionId === target || sessionAddress(entry.sessionId, entry.projectId) === target)
      return found ? { sessionId: found.sessionId, wakeable: found.wakeable } : null
    },
    canReceive: (sessionId) => sessionMessaging(providers.forSession(sessionId), ledger.get(sessionId)).supported,
    terminalRuns: (sessionId) => bridge.isRunning(sessionId),
    chatRuns: (sessionId) => chat.isRunning(sessionId),
    // A session that gets the cockpit's tools from its MCP server (Codex) answers with send_message from there.
    replyTool: (sessionId) => replyTool(providers.forSession(sessionId).capabilities.terminalTools.supported ? COCKPIT_MCP_SERVER : null),
    sameReach: (fromSessionId, sessionId) => {
      const agentOf = (id: string) => spaces.resolve(ledger.get(id)?.spaceId ?? null).agent
      return ledger.get(fromSessionId) !== undefined && agentOf(fromSessionId) === agentOf(sessionId)
    },
    deliver: (sessionId, text, opts) => chat.deliver(sessionId, text, opts),
    place: (sessionId, how) => (how === 'keep' ? waitingMessages.place(sessionId) : line.takeOrHold(`resume:${sessionId}`, () => !chat.isRunning(sessionId) && ledger.get(sessionId)?.archivedAt === null, ledger.get(sessionId)?.taskId ?? null)),
    keep: (sessionId, message) => waitingMessages.keep(sessionId, message),
  }, request)
  // The host's own message for a session (no sender), and whether the session has it now.
  const delivered = (sessionId: string, text: string, origin: MessageOrigin, reminder = false) =>
    deliver({ target: sessionId, text, origin, from: null, caller: 'session', ...(reminder ? { reminder: true } : {}) }).then((outcome) => outcome === 'delivered' || outcome === 'resumed')
  // Task system: every session works on a brain task (application/session-task.ts).
  const taskBrain = (space: BrainSpace) => {
    const agent = boundAgent({ agents }, space)
    return 'refused' in agent ? null : sessionClient(space, agent)
  }
  // The brain as a session writes to it: what the cockpit writes for a session carries its id, so it is no news to it
  // (domain/journal-news.ts).
  const sessionBrain = (space: BrainSpace, sessionId: string) => sessionWriter({ agents, spaces, ledger, providers }, space, sessionId)
  const owner = config?.handle ?? 'user'
  // Whether a session has the end_turn tool is its provider's to say (domain/agent-provider.ts): built in for a chat
  // session, from the cockpit MCP endpoint for a terminal session of a provider with terminalTools.
  const endTurnTool = (sessionId: string) => endTurnAccess(ledger.get(sessionId), providers.forSession(sessionId), COCKPIT_MCP_SERVER)
  // A task the cockpit creates for a spawned worker is the agent's alone; the runner is held off it until the worker is on it.
  const workerHolds = createWorkerTaskHolds(Date.now, () => spawns.list())
  const sessionTask = createSessionTask({
    ledger, spaces, brain: taskBrain, writer: sessionBrain, jobTask: (jobId) => jobStore.get(jobId)?.taskId ?? null, me: owner, endTurnTool,
    spaceAgent: (spaceId) => spaces.resolve(spaceId).agent ?? null, workerHolds, zone: () => zoneLabel(userTimeZone()),
  })
  /** The task's newest open session, a helper's too. */
  const openSessionOn = (taskId: string): string | null =>
    newestSessionOf(ledger.list().map((e) => ({ sessionId: e.sessionId, taskId: e.taskId, createdAt: e.createdAt, archived: Boolean(e.archivedAt) })), taskId)?.sessionId ?? null
  /** The registry project a session on a task of this scope runs in, made when it is not there yet; or why there is none. */
  const projectToRunIn = (space: BrainSpace, scope: string): { projectId: string } | { problem: string } => {
    const projectId = taskProjectId(scope)
    if (!projectId) return { problem: 'the task has no project to run in' }
    const problem = ensureTaskProject(space, projectId)
    return problem ? { problem } : { projectId }
  }
  // Whether the task's schedule has a run coming (domain/task-schedule.ts runComingAt).
  const runComing = (task: { id: string; properties?: object }): boolean =>
    runComingAt((task.properties as { schedule?: ScheduleFields | null } | undefined)?.schedule, scheduleFacts(task.id), Date.now(), JOB_LIMITS.lateLimitMs) !== null
  // A main task's agent checks the goal once its last step closed (application/hand-backs.ts).
  const handBacks: HandBacks = createHandBacks({
    store: new HandBackStore(), me: owner, log, now: () => Date.now(), brain: taskBrain,
    space: (spaceId) => spaces.get(spaceId),
    sessionOn: (taskId) => openSessionOn(taskId),
    sessionState: (sessionId) => (spawns.list().some((r) => r.id === sessionId) ? 'pending' : ledger.get(sessionId) && !ledger.get(sessionId)!.archivedAt ? 'open' : 'gone'),
    existed: (sessionId) => ledger.has(sessionId),
    reachable: (sessionId) => sessionMessaging(providers.forSession(sessionId), ledger.get(sessionId)).supported && !bridge.isRunning(sessionId),
    running: (sessionId) => turns.get(sessionId)?.state === 'working' || chat.inTurn(sessionId) || taskRouter.routing(sessionId)
      // A turn a restart cut off carries on by itself (application/recover-workers.ts); one not routed yet may hold a question.
      || Boolean(ledger.get(sessionId)?.turnInFlight || ledger.get(sessionId)?.unrouted),
    starting: (taskId) => spawns.pendingFor(taskId) !== null || runnerHeld(taskId)
      // The owner is closing it, or approving it: the undo window is not over.
      || Boolean(taskCommands?.ending(taskId)),
    runComing,
    cancel: (sessionId) => { spawns.revoke(sessionId, 'the owner is asked instead') },
    deliver: (sessionId, text) => deliver({ target: sessionId, text, origin: 'hand_back', from: null, caller: 'session', keepAsk: true, line: 'retry' }),
    start: (space, task, sessionId, prompt) => {
      const project = projectToRunIn(space, task.scope)
      if ('problem' in project) return project.problem
      const { projectId } = project
      const request = spawns.add({ id: sessionId, projectId, prompt, promptBy: 'hand_back', title: task.title.slice(0, 60), fromSessionId: null, origin: 'runner', taskId: task.id, ...(space.main ? {} : { spaceId: space.id }) })
      return request.id === sessionId ? null : 'a session is starting on it already'
    },
  })
  // What each session has seen of its task's journal, kept in the ledger (application/journal-news.ts).
  const journalNews = createJournalNews({
    seenOf: (sessionId) => ledger.get(sessionId)?.journalSeen,
    setSeen: (sessionId, seen) => ledger.setJournalSeen(sessionId, seen),
    zoned: (at) => formatInZone(Date.parse(at), userTimeZone()),
  })
  // Where a task's steps stand and what is new in its journal, read for each prompt to its sessions, and the whole tree
  // for a step (application/task-reads.ts).
  const unroutedTurns = () => unroutedOf(ledger.list())
  const taskReads = createTaskReads({
    taskOf: (sessionId) => { const entry = ledger.get(sessionId); return entry?.taskId ? { taskId: entry.taskId, space: spaces.resolve(entry.spaceId) } : null },
    brain: taskBrain, log, now: () => Date.now(),
    hasSteps: (taskId) => taskBoard.hasSteps(taskId),
    unrouted: unroutedTurns,
    zoned: (at) => formatInZone(Date.parse(at), userTimeZone()),
    news: journalNews,
  })
  const stepQuestions = createStepQuestions({ me: owner, log })
  // The router: whose turn it is after a session's turn, written into its task (application/task-router.ts).
  // Whom an end_turn call is read against: this member, the space's agent, its users and agents (application/turn-context.ts).
  // Covered open steps count in place of a check: the board last read them (application/task-board.ts stepsOf).
  const turnContexts = createTurnContexts({ ledger, spaces, brain: taskBrain, owner, stepsOf: (taskId) => taskBoard.stepsOf(taskId) })
  // A session whose task another task replaced goes on there (application/follow-replacement.ts). The turns, the
  // context reads and the lease are made further down; these are only called once sessions run.
  const followReplacement = createFollowReplacement({
    ledger, spaces, brain: taskBrain, log, deliver,
    pending: () => spawns.list(),
    working: (sessionId) => turns.get(sessionId)?.state === 'working',
    contextTokensOf: (sessionId) => contextTokensOf(sessionId),
    putAway: (sessionId) => taskLease.spawn.putAway(sessionId),
  })
  const taskRouter = createTaskRouter({
    ledger, spaces, owner, log, follow: followReplacement,
    brain: (space, sessionId) => (sessionId ? sessionBrain(space, sessionId) : taskBrain(space)),
    handles: (space) => turnContexts.handles(space),
    // A worker that closed its step leaves the lists; one the user started or pinned stays where they put it.
    finished: (sessionId) => {
      const entry = ledger.get(sessionId)
      if (!entry?.worker || entry.pinned || entry.deskMain) return
      ledger.archive(sessionId)
    },
    routed: (sessionId, at) => ledger.clearUnrouted(sessionId, at),
    bringsBack: (task) => ({ nextRun: runComing(task), steps: taskBoard.stepsRead(task.id) }),
  })
  // The task board's commands (application/task-commands.ts), made below; the runner asks them first.
  let taskCommands: TaskCommands | null = null
  // Set once the task commands exist; the chat and the hooks call it when the user writes.
  let userWrote: (sessionId: string) => void = () => {}
  // A brain project the cockpit has not opened yet gets its local entry and a cockpit-made folder.
  const ensureTaskProject = (space: BrainSpace, projectId: string): string | null => {
    // A task of the space runs in the space's own folder (decision space-level-tasks-allowed).
    if (projectId === SPACE_PROJECT_ID) { space.registry.ensureSpaceFolder(space.name); return null }
    const brainId = brainIdFromProjectId(projectId)
    if (!space.registry.get(projectId) && brainId) space.registry.ensureBrain(brainId, brainId)
    if (!space.registry.get(projectId)) return `project ${projectId} is not in space ${space.name}`
    if (!space.registry.get(projectId)!.path) space.registry.ensureCockpitFolder(projectId)
    return null
  }
  // The runner: the plan steps that are ready start in sessions of their own (application/task-runner.ts).
  // The owner's own idle session from before the switch to autonomous does not hold it up (domain/runner-busy.ts).
  // The task board asks the same two checks, so it names the reason the runner skips a task.
  // A working run of a session this cockpit does not have holds it too: someone works on it elsewhere (domain/runs.ts).
  // A request still queued for the task holds it too (domain/task-lease.ts): the runner never queues a second one.
  const runnerBusy = (taskId: string, runs: readonly RunFacts[] = []) => {
    const own = ledger.list().filter((e) => e.taskId === taskId)
    return sessionsBlockRunner(
      own.map((e) => ({ createdAt: e.createdAt, archived: Boolean(e.archivedAt), working: turns.get(e.sessionId)?.state === 'working' })),
      taskCommands?.autonomousAt(taskId) ?? null,
      spawns.pendingFor(taskId) !== null,
    ) || runsBlockRunner(runs, new Set(own.map((e) => e.sessionId)), Date.now())
  }
  // An undoable mode switch, or with you in a session: the owner works with the agent, which never goes on alone.
  const lastResults = new Map<string, string>()
  // Set once the turns and the session runtimes exist; turnEnded pokes it.
  let runRecords: RunRecords = { sync: async () => {}, poke: () => {}, every: () => () => {} }
  const runnerHeld = (taskId: string, requestedAt?: string | null) =>
    Boolean(taskCommands?.held(taskId) || taskCommands?.together(taskId) || workerHolds.holds(taskId, requestedAt))
  // What holds one of the runner's slots: a session in a turn on the task, here or in another cockpit's run (domain/runs.ts).
  // The board also reads the commands each one still runs.
  const taskSessions = (taskId: string) => ledger.list().filter((e) => e.taskId === taskId && !e.archivedAt)
    .map((e) => ({ sessionId: e.sessionId, working: turns.get(e.sessionId)?.state === 'working', commands: turns.get(e.sessionId)?.commands ?? [] }))
  // The task's own open session (domain/own-session.ts): autonomous continues it, with you opens it. Its context is read
  // from the provider's summary for that one session only.
  const contextTokensOf = (sessionId: string) => {
    const entry = ledger.get(sessionId)
    const projectPath = entry?.projectId ? spaces.resolve(entry.spaceId).registry.get(entry.projectId)?.path ?? null : null
    return providers.forSession(sessionId).summary(bridge.sessionRef(sessionId, projectPath)).contextTokens
  }
  const continueSession = createContinueSession({
    ledger,
    contextTokensOf,
    startFresh: (taskId) => taskCommands?.startFresh(taskId) ?? false,
    deliver: (sessionId, text) => deliver({ target: sessionId, text, origin: 'brief', from: null, caller: 'session', line: 'retry' }),
    runStarted: () => runRecords.poke(),
    now: () => Date.now(),
  })
  // One live session per task (application/task-lease.ts): the fencing of queued requests, a split's holder, put-away.
  const taskLease = taskLeaseHookups({
    pending: () => spawns.list(),
    sessions: () => ledger.list(),
    commands: () => taskCommands,
    closed: (request) => {
      const seen = request.taskId ? taskBoard.waitsSeen(request.spaceId ?? null, request.taskId) : null
      return seen !== null && !seen.open && Date.parse(seen.at) > Date.parse(request.createdAt)
    },
    working: (sessionId) => turns.get(sessionId)?.state === 'working',
    end: (sessionId, reason) => endAndPutAway(sessionId, reason),
    answered: (sessionId) => { void taskRouter.answered(sessionId) },
    revokeRunnerFor: (taskId, why) => { spawns.revokeRunnerFor(taskId, why) },
    deliver,
    contextTokensOf,
  })
  spawns.on('revoked', (id: string, why: string) => log(`[spawn] revoked ${id}: ${why}`))
  // Stop a session and put it away (a split undone, a task's session replaced by a new one).
  const endAndPutAway = async (sessionId: string, reason: string) => {
    bridge.killSession(sessionId)
    await chat.end(sessionId, reason)
    ledger.setTurnInFlight(sessionId, false)
    turns.forget(sessionId)
    sessionGone(sessionId)
    ledger.archive(sessionId)
  }
  // The sign-in check before a run (application/sign-in-gate.ts), on the cockpit's own sign-in records: the servers
  // a task's record names (needs) must have a working sign-in in its space, else the run waits and the owner is asked.
  const signInGate = createSignInGate({ snapshot: () => spacePlugins.snapshot(), connections: () => spacePlugins.connections() })
  const needsOf = (taskId: string) => jobStore.get(taskId)?.needs
  const taskRunner = createTaskRunner({
    spaces, brain: taskBrain, writer: sessionBrain, me: owner, log,
    signIn: {
      gaps: (space, taskId) => signInGate.gaps(space.id, needsOf(taskId)),
      ask: (brain, taskId, gaps, fallback) => signInGate.ask(brain, taskId, gaps, fallback),
      clear: (brain, taskId) => signInGate.clear(brain, taskId),
    },
    busy: runnerBusy,
    working: (taskId, runs) => liveFactsOf(taskSessions(taskId), runs, null, Date.now()).working,
    held: runnerHeld,
    scheduleFacts: (taskId) => scheduleFacts(taskId),
    brief: (taskId, lastRunStartedAt) => taskCommands?.briefOf(taskId, lastRunStartedAt),
    question: (taskId) => taskCommands?.questionOf(taskId),
    start: (space, step) => {
      const problem = ensureTaskProject(space, step.projectId)
      if (problem) return problem
      // The agent CLI the task names (brain schema 26); one this cockpit cannot run is said, not swapped for the default.
      const named = step.provider ? providers.get(step.provider) : undefined
      if (step.provider && !named) return `the task names the agent CLI "${step.provider}", which this cockpit does not know`
      if (named && named.runtime.problem()) return `the task runs on ${named.label}, which is not set up in this cockpit`
      spawns.add({
        projectId: step.projectId, prompt: stepPrompt(step, step.checkpoint), title: step.title, fromSessionId: null,
        origin: 'runner', taskId: step.id, ...(named ? { provider: named.id } : {}), ...(space.main ? {} : { spaceId: space.id }),
      })
      return null
    },
    ownSession: (taskId) => continueSession.toContinue(taskId),
    continuedFor: (taskId, requestedAt) => continueSession.continuedFor(taskId, requestedAt),
    resume: (sessionId, step) => continueSession.resume(sessionId, step),
    stepQuestions,
    handBacks,
    // A main task whose last step closed comes back to its owner for review (application/steps-done.ts).
    stepsDone: createStepsDone({ me: owner, takesOver: (spaceId, parentId, closedAt, autonomous) => handBacks.takesOver(spaceId, parentId, closedAt, autonomous), working: (taskId) => liveFactsOf(taskSessions(taskId), [], null, Date.now()).working, scheduleFacts: (taskId) => scheduleFacts(taskId), now: () => Date.now(), log }),
  })
  taskRunner.every(RUNNER_TICK_MS)
  setInterval(() => { void handBacks.tick() }, HAND_BACK_TICK_MS).unref?.()
  // Agent session or the user's conversation, by the session's task as it stands now (application/session-kind.ts).
  const sessionKind = createSessionKind({ ledger, spaces, brain: taskBrain })
  // The task's record here: its channels and a run waiting to start. Its next run is the task's schedule's, read with
  // the record's cursor and fired wake-up (next-step.ts).
  const jobFactsOf = (taskId: string): JobFacts[] => jobStore.list().filter((job) => job.taskId === taskId).map((job) => ({
    held: isHeld(job),
    channel: job.triggers.length > 0,
    runWaiting: jobStore.runs(job.id).some((run) => run.status === 'waiting'),
  }))
  // The next-step check: an autonomous task always has a next trigger (application/next-step.ts).
  const nextStep = createNextStepCheck({
    ledger, spaces, brain: taskBrain, owner, log, endTurnTool,
    jobsOf: jobFactsOf,
    scheduleFacts: (taskId) => scheduleFacts(taskId),
    runStartedAt: (sessionId) => {
      const entry = ledger.get(sessionId)
      const run = entry?.jobId ? jobStore.runs(entry.jobId).filter((r) => r.sessionId === sessionId && r.startedAt).at(-1) : undefined
      return run?.startedAt ?? entry?.createdAt ?? ''
    },
    working: (sessionId) => turns.get(sessionId)?.state === 'working',
    watched: (sessionId) => chat.sessionState(sessionId) === 'running' || bridge.sessionState(sessionId) === 'running',
    seen: (sessionId, since) => (ledger.get(sessionId)?.readAt ?? '') >= since,
    deliver: (sessionId, text) => delivered(sessionId, text, 'reminder', true),
    waiting: (sessionId) => flagged(sessionId),
    // Like a finished worker: one the user pinned or put on the desk stays.
    quiet: (sessionId) => {
      const entry = ledger.get(sessionId)
      if (!entry?.worker || entry.pinned || entry.deskMain) return
      // The session its task's next run continues stays: put away, no run could reach it.
      if (entry.jobId && jobRunner.continues(entry.jobId) === sessionId) return
      ledger.archive(sessionId)
    },
  })
  // Often enough that an answer left unseen is checked soon after its grace (UNSEEN_GRACE_MS); a tick without due sessions does nothing.
  setInterval(() => { void nextStep.tick() }, NEXT_STEP_TICK_MS).unref?.()
  // Weekly cycles (application/cycles.ts): the week's subject, and what the last cycle left carried over.
  const cycles = createCycles({ spaces, log, me: owner, brain: (space) => taskBrain(space) as ReturnType<typeof sessionClient> | null, timeZone: () => userTimeZone() })
  // A turn ended: whose turn it is goes into the task, and a step it finished may let the next one start.
  // `turn`: the end_turn call a chat session made and whether it was sent back already.
  const turnEnded = (sessionId: string, text: string, turn?: TurnEndFacts) => {
    const endedAt = new Date().toISOString()
    // The run keeps the result of the session's last call or handoff (application/run-records.ts).
    const handoff = parseHandoff(text)
    const result = resultOfTurn(turn?.call, handoff)
    if (result) lastResults.set(sessionId, result)
    runRecords.poke()
    void taskRouter.turnEnded(sessionId, text, turn?.call, { unsaid: turn ? !turn.said : false, ctx: turn?.ctx, ...(turn?.keepAsk ? { keepAsk: true } : {}) })
      .then(() => nextStep.turnEnded(sessionId, { endedAt, reminded: turn?.reminded ?? false })).then(() => taskRunner.tick())
      .then(() => taskBoard.refresh()).catch((err) => log(`[task] after turn: ${(err as Error).message}`))
  }
  // A session's terminal process ended, or the session was stopped, archived or deleted: the MCP sessions its
  // process held on the cockpit endpoint go.
  const sessionGone = (sessionId: string) => {
    void cockpitMcp.close(sessionId)
    // A session can sign out (or in) inside its CLI: the next start asks afresh.
    const entry = ledger.get(sessionId)
    if (entry) void refreshSignIns([spaces.resolve(entry.spaceId)], providers, entry.provider)
  }
  const sessionNamed = (sessionId: string, title: string) => {
    sessionTask.named(sessionId, title).catch((err) => log(`[task] naming the task of ${sessionId} failed: ${(err as Error).message}`))
  }
  // Sessions that had their name before their placeholder task: the task takes it now (once the brain answers).
  setTimeout(() => {
    for (const entry of ledger.list()) {
      const name = entry.title ?? entry.agentTitle
      if (entry.taskAuto && name) sessionNamed(entry.sessionId, name)
    }
  }, 15_000).unref?.()
  // A task run the client sends again under its opId is done once (application/recent-operations.ts).
  const runOperations = createRecentOperations<{ status: number; payload: unknown }>({ ...RECENT_OPERATIONS, now: () => Date.now() })
  watchSpawnInbox({ spawns, spawnToken, spaces, ledger, deliver, sessionNamed, ...taskLease.spawn, jobs: { jobs: { handle: (caller, input) => scheduleTool.handle(caller, input) }, callerOf: (id) => jobCaller(id) } })
  // A conversation runs in one process, in the terminal or the chat view (session-handoff.ts).
  const handoff = (): SessionHandoff => sessionHandoff
  // A session starting looks at its space's projects' .mcp.json again: the files it starts with follow (best effort, not awaited).
  const rediscoverProjectServers = (spaceId: string) => { void spacePlugins.rediscover(spaceId).catch((err: Error) => log(`plugins: project servers — ${err.message}`)) }
  const bridge = new PtyBridge({
    ledger, providers, spaces, sessionEnv, sessionTemp, handoff, rediscoverProjectServers, chatHolds: (sessionId) => chat.isRunning(sessionId),
    memory, sessionLimits: () => sessionLimits(readLimits()),
    onProcessEnd: (sessionId) => sessionGone(sessionId),
    // An agent session opens in a terminal only while the user has the fallback on.
    terminalFallback: () => readTerminalFallback().enabled,
    // The Shell plugin's terminal: while the plugin is on, on this machine, and remotely only after `eml-cockpit remote shell on`.
    shellRefusal: async (local) => {
      if (!(await pluginStates()).shell) return 'Shell is switched off (Settings › EML Plugins)'
      if (!local && !readRemoteAccess().shell) return 'The shell opens on this machine only (eml-cockpit remote shell on lets remote users open it)'
      return null
    },
  })
  // The cap on running sessions (Settings › Preferences › Sessions); 0: none.
  const running = (): number => chat.runningCount() + bridge.runningCount()
  const cap = () => readLimits().maxRunning
  const swept = bridge.sweepEmptySessions()
  if (swept > 0) process.stderr.write(`[pty] forgot ${swept} session(s) that never ran a turn\n`)
  const turns = new TurnTracker()
  // A session flagged for the user (a question, a failure) shows as a new result: its desk dot
  // clears once seen; the flag keeps it in Your turn (decision desk-dot-until-seen).
  const flagged = (sessionId: string) => { if (turns.get(sessionId)?.state !== 'working') turns.apply({ sessionId, state: 'done' }) }
  // The send_feedback tool: it goes out under the account, one op id per session and draft, so a send again after a
  // lost answer is the same send. Only the cockpit's own reasons come back to the session, never anything of the login.
  const feedbackToMakers = async (sessionId: string, draft: FeedbackDraft): Promise<FeedbackOutcome> => {
    try {
      await sendAccountFeedback(draft, feedbackOpId(sessionId, draft))
      return { sent: true }
    } catch (err) {
      if (!(err instanceof AccountApiError)) return { sent: false, why: 'the cockpit could not send it', unsure: true }
      return { sent: false, why: err.message, unsure: err.code === 'ACCOUNT_UNAVAILABLE' || err.status >= 500 }
    }
  }
  // The task_hold tool: the board's Park and Remove wait (application/task-commands.ts), as the cockpit's owner, in the
  // session's space; the journal names the session's agent. null: done; else why not, in words for the agent.
  const holdFor = async (sessionId: string, request: TaskHoldRequest): Promise<string | null> => {
    const entry = ledger.get(sessionId)
    if (!entry) return 'this session is not known to the cockpit'
    if (!taskCommands) return 'the cockpit is still starting; try again'
    const space = spaces.resolve(entry.spaceId ?? null)
    const agent = (await turnContexts.of(sessionId).catch(() => null))?.ctx.agent
    const submitted = await taskCommands.submit({
      opId: randomUUID(), spaceId: space.id, taskId: request.taskId, ...(agent ? { by: agent } : {}),
      ...(request.kind === 'park' ? { kind: 'park' as const, until: request.until } : { kind: 'remove_wait' as const, waitId: request.waitId }),
    })
    void taskBoard.refresh().catch(() => {})
    return submitted.ok ? null : submitted.message ?? HOLD_REFUSALS[submitted.refusal] ?? submitted.refusal.replace(/_/g, ' ')
  }
  // The link_folder tool: a mission's working folder in the session's space, as the Folder… dialog sets it
  // (http.ts linkMissionFolder). null: done; else why not, in words for the agent.
  const linkFolderFor = async (sessionId: string, request: LinkFolderRequest): Promise<string | null> => {
    const entry = ledger.get(sessionId)
    if (!entry) return 'this session is not known to the cockpit'
    const refused = await linkMissionFolder({ providers }, spaces.resolve(entry.spaceId ?? null), request.mission, request.path)
    if (!refused) log(`[link-folder] session ${sessionId.slice(0, 8)} linked a folder to mission ${request.mission}`)
    return refused
  }
  // The add_mcp_server tool: an MCP server for the calling session's own space, on there at once. The space comes from
  // the ledger, the agent from the session's turn context; nothing the call says picks either.
  const addMcpFor = async (sessionId: string, input: Record<string, unknown>) => {
    const entry = ledger.get(sessionId)
    if (!entry) return refusedAdd('REFUSED', 'this session is not known to the cockpit')
    const space = spaces.resolve(entry.spaceId ?? null)
    const agent = (await turnContexts.of(sessionId).catch(() => null))?.ctx.agent ?? space.agent ?? 'an agent'
    return addMcpForSession({ registry: pluginRegistry, service: spacePlugins }, { spaceId: space.id, spaceName: space.name, agent, sessionId }, input)
  }
  // The schedule tool (application/jobs.ts), for the session that calls it: its answer is the text the agent reads.
  const scheduleFor = async (sessionId: string, input: Record<string, unknown>): Promise<string> => {
    const caller = jobCaller(sessionId)
    if (!caller) return 'This session is not known to the cockpit, so it cannot schedule.'
    const answer: JobAnswer = await scheduleTool.handle(caller, input)
    return answer.status >= 400 ? `Not done: ${answer.text}` : answer.text
  }
  // When an end_turn call is read and the zone its check.when is read in.
  const callTime = () => ({ now: Date.now(), zone: userTimeZone() })
  // A call's check sets the wake-up of the session's task, check "none" removes it, a call without one keeps it
  // (application/turn-wake.ts). The wake-up is for the session's agent.
  const settleTurnWake: NonNullable<RecordEndTurnDeps['turnWake']> = (sessionId, { edit, turn }) =>
    turnWake.settle(sessionId, { edit, by: turn.ctx.agent })
  // The models each agent's last chat offered, for the launchers' picker (GET /api/providers/models).
  const reportedModels = new ReportedModels(CHAT_MODELS_FILE)
  // The threads agents write in (application/capture-threads.ts): a local space's only, as the bridge has no token for another.
  const threadClient = new ThreadClient(bridgeFiles())
  const threadCapture = new CaptureThreads({
    taskOf: (sessionId) => linkTarget(ledger.get(sessionId), spaces),
    link: (request) => threadClient.link(request),
    log,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
  })
  const threadReader = new ReadThread({ taskOf: (sessionId) => ledger.get(sessionId)?.taskId ?? null, read: (taskId) => threadClient.read(taskId), confirm: (taskId, ids) => threadClient.confirm(taskId, ids), reportsTurns: (sessionId) => ledger.get(sessionId)?.runtime === 'sdk', log })
  // The plan limits of each browser sign-in (application/plan-usage.ts): what sessions report, and idle reads in the
  // sign-in's folder for Settings. A session of a CLI runs on a subscription when its space runs that CLI on it.
  const sessionRunsOn = (cli: ProviderId, subscriptionId: string): boolean => spaces.list()
    .filter((space) => space.use?.[cli] === subscriptionId)
    .some((space) => ledger.list(undefined, space.ledgerKey)
      .some((session) => session.provider === cli && (bridge.isRunning(session.sessionId) || chat.isRunning(session.sessionId))))
  const signedInFolder = (subscriptionId: string, cli: ProviderId): string | null => {
    const folder = subscriptionFolderOf(COCKPIT_HOME, subscriptionId, cli)
    return fs.existsSync(folder) ? folder : null
  }
  const planUsage = createPlanUsage({
    subscriptions: subscriptionStore,
    readers: {
      claude: async (subscriptionId) => {
        const folder = signedInFolder(subscriptionId, 'claude')
        return folder ? readClaudePlanUsage(folder, baseAgentEnv()) : null
      },
      codex: async (subscriptionId) => {
        const folder = signedInFolder(subscriptionId, 'codex')
        // Right before Codex starts: never beside a Codex session on the same sign-in (its refresh tokens are single-use).
        if (!folder || sessionRunsOn('codex', subscriptionId)) return null
        return readCodexRateLimits(() => spawnAccountServer(folder))
      },
    },
    sessionRunsOn,
    now: () => Date.now(),
  })
  const chat = new ChatBridge({
    cockpitMessages,
    chatFiles,
    ledger, providers, spaces, sessionEnv, sessionTemp, rediscoverProjectServers,
    events: new InMemoryEventStore(),
    onTurn: (sessionId, state, settleMs) => turns.apply({ sessionId, state, settleMs }),
    onHelpers: (sessionId, helpers, workflows) => turns.waitOn(sessionId, helpers, workflows),
    // A task says when a command of its session still runs: the board is built again.
    onCommands: (sessionId, commands) => {
      turns.commandsOn(sessionId, commands)
      if (ledger.get(sessionId)?.taskId) void taskBoard.refresh().catch(() => {})
    },
    turnDone: turnEnded,
    worksAlone: (sessionId) => sessionKind.worksAlone(sessionId),
    turnContext: (sessionId) => turnContexts.of(sessionId),
    callTime,
    turnWake: settleTurnWake,
    answered: (sessionId, answer) => { void taskRouter.answered(sessionId, answer) },
    userWrote: (sessionId) => userWrote(sessionId),
    presence: (sessionId, client, seen) => handBacks.presence(sessionId, client, seen),
    handBacks,
    taskReads,
    journalNews,
    stepsRead,
    handoffBeforeStop: (sessionId) => sessionTask.handoffBeforeStop(sessionId),
    onExit: (sessionId) => { turns.forget(sessionId); line?.poke() },
    memory,
    limits: () => {
      const settings = readLimits()
      return { session: sessionLimits(settings), idleMs: idleMs(settings) }
    },
    overCap: (): boolean => cap() > 0 && running() > cap(),
    jobOf: (sessionId) => {
      const entry = ledger.get(sessionId)
      const job = entry ? recordOfSession(entry, jobStore) : undefined
      // A record has no name of its own: its task's, as the engine last read it.
      return job ? { id: job.id, name: jobRunner.nameOf(job.id), limited: job.limited === true } : null
    },
    clearJobProfile: (jobId) => clearJobProfile(jobStore, jobId),
    jobs: scheduleFor,
    readThread: (sessionId) => threadReader.read(sessionId),
    sendFeedback: feedbackToMakers,
    taskHold: holdFor,
    linkFolder: linkFolderFor,
    addMcp: addMcpFor,
    onSessionEvent: (sessionId, event) => { threadCapture.onEvent(sessionId, event); threadReader.onEvent(sessionId, event) },
    endTurnTool,
    modelsOffered: (provider, models) => reportedModels.remember(provider, models),
    onPlanUsage: (subscriptionId, provider, windows) => planUsage.record(subscriptionId, provider, windows),
    terminalRuns: (sessionId): boolean => bridge.isRunning(sessionId),
    terminalBusy: (sessionId): 'working' | 'waiting' | null => {
      const turn = turns.get(sessionId)
      return terminalBusyState({
        running: bridge.isRunning(sessionId),
        turn: turn ? { state: turn.state, since: Date.parse(turn.since) } : null,
        promptAt: bridge.promptAt(sessionId),
      })
    },
  }, handoff)
  const sessionHandoff = new SessionHandoff({ terminal: bridge, sdk: chat })
  // Turn state starts empty. A saved question or failure is not turned back into waiting: the desk dot
  // shows what is new until it is seen, the Inbox and Your turn hold what needs an answer, and only a
  // live prompt keeps a session waiting (decision desk-dot-until-seen).
  spawns.on('spawn', (request: SpawnRequest) => {
    if (request.fromSessionId) ledger.expectParent(request.id, request.fromSessionId)
    if (request.origin === 'split' || request.origin === 'task') ledger.expectOwn(request.id)
  })
  const startWorker = new StartWorker({
    chat, log,
    runsInChat: (request) => workerInChat(providers.get(request.provider ?? '') ?? providers.default(request.spaceId ?? null), request),
    freeMemory: () => platform.freeMemory(),
    atCap: (held) => cap() > 0 && running() + held >= cap(),
    canMakeRoom: () => chat.canStopOneForRoom(),
    makeRoom: () => chat.stopOneForRoom(),
  })
  // The one line of everything the cockpit starts on its own (application/start-line.ts).
  line = new StartLine({ room: startWorker, log })
  turns.on('turn', () => line.poke())
  spawns.on('spawn', () => line.poke())
  spawns.on('revoked', () => line.poke())
  // What waited before a restart is started under the session that asked for it.
  for (const request of spawns.list()) {
    if (ledger.has(request.id)) spawns.revoke(request.id, 'it was started before the restart')
    else if (request.stepOf) ledger.expectTaskParent(request.id, request.stepOf)
    if (request.fromSessionId && !ledger.has(request.id)) ledger.expectParent(request.id, request.fromSessionId)
  }
  const keptMessages = new WaitingMessageStore(undefined, log)
  setInterval(() => { spawns.touch(); keptMessages.touch() }, 60_000).unref()
  waitingMessages = new WaitingMessages({
    store: keptMessages, log,
    take: (one) => line.take(one),
    state: (sessionId) => {
      const entry = ledger.get(sessionId)
      if (!entry || entry.archivedAt || !sessionMessaging(providers.forSession(sessionId), entry).supported) return 'gone'
      if (bridge.isRunning(sessionId) || sessionHandoff.switching(sessionId)) return 'busy'
      return chat.isRunning(sessionId) ? 'running' : 'stopped'
    },
    returned: (address, message) => {
      const text = `Your message to session ${message.sessionId.slice(0, 8)} could not be handed over: it waited for a free place, and by then the session had been put away or takes no messages. It began: "${message.request.text.slice(0, 200)}". Send it to the session that works on it now, or tell your user.`
      void deliver({ target: address, text, origin: 'notice', from: null, caller: 'session', line: 'keep' }).catch((err: Error) => log(`[line] the sender was not told: ${err.message}`))
    },
    deliver: (request) => deliver(request),
    left: () => line.poke(),
    taskOf: (sessionId) => ledger.get(sessionId)?.taskId ?? null,
  })
  // Before anything can ask for a place: what waits is in the line from the first moment.
  let startedWorkers: WorkerStarter | null = null
  line.add(() => startedWorkers?.waiting() ?? spawns.list().filter((r) => unattended(r)).map(inLine), () => startedWorkers?.tick())
  line.add(() => waitingMessages.waiting(), () => void waitingMessages.tick().catch((err: Error) => log(`[line] messages: ${err.message}`)))
  // The local records of scheduled tasks and their runs (domain/job.ts, jobs.json version 2). A version 1 file
  // converted at this start keeps the spaces the cockpit has now: only those get the look for left-over schedules.
  const jobStore = new JobStore(undefined, spaces.list().map((space) => (space.main ? null : space.id)))
  // A ledger jobId names a record or a version 1 job that still waits; any other id is replaced at start by the
  // session's task id when it has one (application/session-job-repair.ts).
  const repaired = repairSessionJobIds(ledger, jobStore)
  if (repaired > 0) log(`[jobs] ${repaired} session(s) named a job that is neither a record nor a version 1 job that waits: they name their task now`)
  // What tells the user outside the cockpit: web push to every subscribed device (push-store.ts).
  const pushStore = new PushStore()
  const pushNotifier = new PushNotifier({
    devices: () => pushStore.devices(),
    send: (device, payload, options) => {
      const keys = pushStore.vapid()
      if (!keys) throw new Error('push key not stored')
      return sendPush(device, payload, keys, vapidSubject(device.origin), { ttlSeconds: 12 * 3600, ...options })
    },
    forget: (endpoint) => { pushStore.unsubscribe(endpoint) },
    log,
    now: () => Date.now(),
  })
  const notifier: Notifier = pushNotifier
  // A server that stops renewing a sign-in: the user hears it once, before a session needs it.
  onSignInRefused((connection) => pushNotifier.notify({
    kind: 'failed',
    title: `${connection.label} (${connection.plugin})`,
    body: 'The server refused to renew this sign-in. Sign in again in Settings › Plugins; sessions using it get no answer until then.',
    jobId: null,
    sessionId: null,
    spaceId: null,
  }))
  // Sign-ins running out soon are renewed ahead of use, also when no session reached them for days.
  const sweepRenewals = () => {
    void mcpRelay.renewDue().then((outcome) => {
      for (const [id, result] of Object.entries(outcome)) if (result !== 'renewed') log(`plugins: renewing ${id} — ${result}`)
    }).catch((err: Error) => log(`plugins: renewal sweep failed — ${err.message}`))
  }
  setInterval(sweepRenewals, 5 * 60_000).unref?.()
  sweepRenewals()
  const projectName = (spaceId: string | null, projectId: string | null) =>
    projectId ? spaces.resolve(spaceId).registry.get(projectId)?.displayName : undefined
  // Sessions tell what the review section shows: Needs you, Check this, a new result.
  notifySessions({ turns, notifier, facts: (sessionId) => sessionFacts({ ledger, turns, projectName }, sessionId) })
  const userTimeZone = () => jobStore.timeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const jobCaller = (sessionId: string): JobCaller | null => {
    const entry = ledger.get(sessionId)
    if (!entry) return null
    // A limited task's session reaches only its own task's schedule; one whose record is gone counts as limited (limited-job-scope.ts).
    const facts = sessionJobFacts(entry.jobId ?? null, recordOfSession(entry, jobStore))
    // Target self means the task the session works on.
    return { sessionId, spaceId: entry.spaceId ?? null, projectId: entry.projectId, toolProfile: entry.toolProfile, taskId: entry.taskId, ...facts }
  }
  // Tools lent to a job reach its sessions at their next start: stop them after the turn (lend-job-tool.ts).
  const sessionRuns = (sessionId: string) => chat.isRunning(sessionId) || bridge.isRunning(sessionId)
  const jobSessions: JobSessions = {
    sessionsOf: (jobId) => ledger.list().filter((entry) => recordOfSession(entry, jobStore)?.id === jobId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((entry) => entry.sessionId),
    runs: sessionRuns,
    turnOver: (sessionId) => new Promise<void>((resolve) => {
      const over = () => turns.get(sessionId)?.state !== 'working' || !sessionRuns(sessionId)
      if (over()) return resolve()
      const check = () => {
        if (!over()) return
        turns.off('turn', check)
        clearInterval(timer)
        resolve()
      }
      // The turn event is the signal; the look every few seconds covers a process that ended without one.
      const timer = setInterval(check, 5_000)
      timer.unref()
      turns.on('turn', check)
    }),
    stop: (sessionId) => chat.isRunning(sessionId) ? chat.end(sessionId, IDLE_STOP) : bridge.end(sessionId),
    deliver: (sessionId, text) => deliver({ target: sessionId, text, origin: 'notice', from: null, caller: 'session' }),
    timeZone: userTimeZone,
    log,
  }
  const onGrant = (job: Pick<Job, 'id' | 'grants'>, tool: GrantTool) => void lendJobTool(jobSessions, job, tool)
    .catch((err: unknown) => log(`[jobs] lending ${tool} to job ${job.id.slice(0, 8)} failed: ${(err as Error).message}`))
  const onGrantEnd = (job: Pick<Job, 'id'>, tools: GrantTool[]) => void takeBackJobTools(jobSessions, job, tools)
    .catch((err: unknown) => log(`[jobs] taking ${tools.join(', ')} back from job ${job.id.slice(0, 8)} failed: ${(err as Error).message}`))
  // What this cockpit's record says of a task's schedule: for the task runner's hold, the next-step check and the board.
  const scheduleFacts = (taskId: string): ScheduleFacts => scheduleFactsOf(jobStore.get(taskId), jobStore.runs(taskId))
  // The engine: it fires the schedules of the tasks this member owns (application/job-runner.ts).
  // Whether a space is shared: what the host knows, else the brain server asked again (team-space.ts); null: still unknown.
  const spaceKindOf = async (space: BrainSpace): Promise<boolean | null> => {
    if (space.shared === null) await loadSharedFlags([space])
    return space.shared
  }
  const runnerSpaceOf = (space: BrainSpace): RunnerSpace => ({ key: space.main ? null : space.id, name: space.name, shared: space.shared })
  const brainOfRunnerSpace = (space: RunnerSpace) => taskBrain(spaces.resolve(space.key))
  /** When the engine last asked the jobs migration to look through a space it holds (holdsFirstSight below). */
  let lookAskedAt = 0
  const LOOK_ASK_MS = 5 * 60_000
  const inTurn = (sessionId: string) => isInTurn({ turn: turns.get(sessionId), chatInTurn: chat.inTurn(sessionId), cutOff: Boolean(ledger.get(sessionId)?.turnInFlight), runs: sessionRuns(sessionId) })
  const jobRunner: JobRunner = new JobRunner({
    store: jobStore, log, timeZone: userTimeZone, me: owner,
    signIn: {
      gaps: (record) => signInGate.gaps(spaces.resolve(record.spaceId).id, record.needs),
      ask: async (space, task, gaps) => {
        const brain = brainOfRunnerSpace(space)
        if (!brain) throw new Error('its space has no agent')
        if (await signInGate.ask(brain, task.id, gaps, owner)) void taskBoard.refresh().catch(() => {})
      },
      clear: async (space, task) => {
        const brain = brainOfRunnerSpace(space)
        if (brain && await signInGate.clear(brain, task.id)) void taskBoard.refresh().catch(() => {})
      },
    },
    spaces: () => spaces.list().map(runnerSpaceOf),
    // A space the brain server said nothing of at boot is asked about again; until it answers nothing fires there.
    spaceKind: (space) => spaceKindOf(spaces.resolve(space.key)),
    members: async (space) => { const brain = brainOfRunnerSpace(space); return brain ? membersOf(brain) : null },
    // The space's open tasks, as the task runner lists them: two reads per space, none per task.
    openTasks: async (space) => {
      const brain = brainOfRunnerSpace(space)
      if (!brain) return null
      return openTasks<RunnerTask>(brain)
    },
    // A task's version 1 jobs move onto it first: the migration replaces its schedule with what its jobs say.
    waitsForMigration: (taskId) => jobStore.hasV1Jobs(taskId),
    migratingTasks: () => jobStore.v1TaskIds(),
    // In a home that was on version 1, until the migration has looked through a space the cockpit had at the
    // conversion for left-over schedules, none is taken up there by being seen. Each such space has its own look: one
    // an agent is bound to after the start's passes asks for a pass of the migration here (at most every few
    // minutes), so it is not held until the next start. A space added after the conversion is never held.
    holdsFirstSight: (space) => {
      const holds = jobStore.awaitsLeftoverLook(space.key)
      if (holds && Date.now() - lookAskedAt >= LOOK_ASK_MS) {
        lookAskedAt = Date.now()
        void jobMigration.run().catch((err: unknown) => log(`[jobs] migration failed: ${(err as Error).message}`))
      }
      return holds
    },
    task: async (space, taskId) => {
      const brain = brainOfRunnerSpace(space)
      if (!brain) throw new Error('its space has no agent')
      return taskById<RunnerTask>(brain, taskId)
    },
    // Another member's session works on it: only a shared space has one (domain/runs.ts).
    workingElsewhere: async (space, taskId) => {
      if (space.shared === false) return false
      const brain = brainOfRunnerSpace(space)
      if (!brain) return false
      const runs = runsOf(((await brain.get('/object/run')) as { objects?: Array<Record<string, unknown>> }).objects ?? []).filter((run) => run.task_id === taskId)
      return runsBlockRunner(runs, new Set(ledger.list().filter((e) => e.taskId === taskId).map((e) => e.sessionId)), Date.now())
    },
    // Linked: started for the task's record, so each of its launches gets the bridge's tools (withChannelTools).
    sessionsOf: (taskId) => sessionsOnTask(ledger.list(), taskId, inTurn, (sessionId) => turns.get(sessionId)?.since ?? null),
    contextTokensOf,
    toolProfileOf: (sessionId) => ledger.get(sessionId)?.toolProfile ?? null,
    editSchedule: async (space, taskId, edit, text) => {
      const brain = brainOfRunnerSpace(space)
      if (!brain) throw new Error('its space has no agent')
      await editTaskSchedule(brain, taskId, edit, text ? { text } : {})
      void taskBoard.refresh().catch(() => {})
    },
    remind: async (space, taskId, reminder) => {
      const brain = brainOfRunnerSpace(space)
      if (!brain) throw new Error('its space has no agent')
      await fireReminder(brain, taskId, { ...reminder, zone: userTimeZone(), now: new Date().toISOString() })
      void taskBoard.refresh().catch(() => {})
    },
    place: (run) => line.take(run),
    sessionRuns,
    onGrantEnd,
    sessionState: (sessionId) => {
      if (!ledger.has(sessionId)) return 'queued'
      if (inTurn(sessionId)) return 'working'
      return chat.isRunning(sessionId) || bridge.isRunning(sessionId) ? 'idle' : 'stopped'
    },
    statusSince: (sessionId, since) => {
      const entry = ledger.get(sessionId)
      const said = [entry?.attention, entry?.lastStatus].find((status) => status && status.at >= since)
      return said ? { kind: said.kind, reason: said.reason } : null
    },
    deliver: (sessionId, text, opts) => deliver({ target: sessionId, text, origin: 'schedule', from: null, caller: 'session', ...(opts?.keepAsk ? { keepAsk: true } : {}) }),
    // A new session of the task: in the record's project, else the task's own, with the record's limits. It is linked
    // to the task and to the record (the ledger's jobId is the record's id), so limits, grants and run records hold.
    projectOf: (record, task) => runProjectOf(record, task),
    startWorker: (record, task, sessionId, text) => {
      const space = spaces.resolve(record.spaceId)
      const projectId = runProjectOf(record, task)
      if (!projectId) return 'the task has no project to run in'
      const problem = ensureTaskProject(space, projectId)
      if (problem) return problem
      const parent = record.createdBy && ledger.has(record.createdBy) ? record.createdBy : null
      if (parent) ledger.expectParent(sessionId, parent)
      return startWorker.start({
        id: sessionId, projectId, prompt: text, title: jobRunner.nameOf(record.id).slice(0, 60), fromSessionId: parent, origin: 'job', jobId: record.id, taskId: record.taskId,
        createdAt: new Date().toISOString(),
        ...(record.provider ? { provider: record.provider } : {}),
        ...(record.toolProfile ? { toolProfile: record.toolProfile } : {}),
        ...(record.spaceId ? { spaceId: record.spaceId } : {}),
      })
    },
    notify: (input) => {
      log(`[jobs] tell: task=${input.jobId?.slice(0, 8) ?? '-'} kind=${input.kind}`)
      notifier.notify(withProject({ ledger, projectName }, input))
    },
    // In the review section, as "Needs you": the task's newest run session, else whoever set the record up.
    flag: (record, text) => {
      const own = jobSessions.sessionsOf(record.id)[0]
      const sessionId = [own, record.createdBy].find((id): id is string => !!id && ledger.has(id))
      if (!sessionId) return
      ledger.setAttention(sessionId, { kind: 'failed', reason: text.slice(0, 300) })
      flagged(sessionId)
    },
  })
  line.add(() => jobRunner.waiting(), () => void jobRunner.tick().catch((err: Error) => log(`[jobs] ${err.message}`)))
  // A task's status as its space's brain has it; null: no such task. Throws when the space has no brain to ask.
  const taskStatus = async (space: BrainSpace | undefined, taskId: string): Promise<string | null> => {
    const brain = space ? taskBrain(space) : null
    if (!brain) throw new Error('its space has no brain to ask')
    return (await taskById<{ status?: string }>(brain, taskId))?.status ?? null
  }
  // The user's per-machine settings of a scheduled task, on its record (application/task-record.ts).
  const taskRecords = createTaskRecords({
    store: jobStore, now: () => Date.now(),
    spaceKey: (spaceId) => { const space = spaces.get(spaceId); return space ? (space.main ? null : space.id) : undefined },
    taskStatus: (spaceId, taskId) => taskStatus(spaces.get(spaceId), taskId),
    held: (record) => jobRunner.held(record),
    sessionInfo: (sessionId) => {
      const entry = ledger.get(sessionId)
      return entry ? { projectId: entry.projectId, chat: entry.runtime === 'sdk', attention: entry.attention?.kind ?? null } : null
    },
    onGrant, onGrantEnd,
  })
  // Its first tick soon after the start, then every TEMP_TICK_MS; the running sessions' folders are measured every
  // TEMP_WATCH_MS for the size notice.
  const tempTick = () => { void tempCleanup.tick().catch((err: Error) => log(`temp: cleanup failed: ${err.message}`)) }
  setTimeout(tempTick, TEMP_FIRST_TICK_MS).unref()
  setInterval(tempTick, TEMP_TICK_MS).unref()
  setInterval(() => { void tempCleanup.watch().catch((err: Error) => log(`temp: size check failed: ${err.message}`)) }, TEMP_WATCH_MS).unref()
  // The schedule tool (application/jobs.ts): a session's tool, its CLI, the spawn inbox and POST /api/jobs all end here.
  const scheduleTool = new Jobs({
    store: jobStore, me: owner, defaultTimeZone: userTimeZone,
    brain: (spaceId) => taskBrain(spaces.resolve(spaceId)),
    agent: (spaceId) => spaces.resolve(spaceId).agent ?? null,
    engine: {
      runNow: (spaceId, task) => jobRunner.runNow(runnerSpaceOf(spaces.resolve(spaceId)), task as RunnerTask),
      paused: (taskId) => jobRunner.paused(taskId),
      resumed: (taskId) => jobRunner.resumed(taskId),
    },
    // A task's version 1 jobs move onto it first: the migration replaces its schedule with what its jobs say.
    moving: (taskId) => jobStore.hasV1Jobs(taskId),
    resolveProject: (spaceId, input) => resolveProject(spaces.resolve(spaceId), input),
    projectName: (spaceId, projectId) => {
      const project = spaces.resolve(spaceId).registry.get(projectId)
      return project ? project.customName ?? project.displayName : projectId
    },
    providerKnown: (id): id is ProviderId => providers.get(id) !== undefined,
    // The main space is local by construction; any other counts as shared until the brain server said otherwise.
    sharedSpace: (spaceId) => {
      const space = spaces.resolve(spaceId)
      return !space.main && space.shared !== false
    },
    onGrantEnd,
    changed: () => { void taskBoard.refresh().catch(() => {}) },
  })
  const turnWake = createTurnWake({
    where: (sessionId) => {
      const entry = ledger.get(sessionId)
      if (!entry) return null
      const space = spaces.resolve(entry.spaceId ?? null)
      return { taskId: entry.taskId ?? null, brain: taskBrain(space), agent: space.agent ?? null, spaceId: entry.spaceId ?? null, toolProfile: entry.toolProfile }
    },
    records: jobStore,
    moving: (taskId) => jobStore.hasV1Jobs(taskId),
    scheduleFacts,
    zone: userTimeZone, log,
    changed: () => { void taskBoard.refresh().catch(() => {}) },
  })
  // jobs.json version 1 → 2: the jobs of before brain schema 24 move onto their tasks (application/job-migration.ts).
  const jobMigration = createJobMigration({
    store: jobStore, spaces: () => spaces.list(), brain: taskBrain, me: owner, now: () => Date.now(), log,
    spaceKind: spaceKindOf,
    // As the brain server's control data has it: a brain that is not at schema 24 yet is not planned.
    brainSchema: (space) => { try { return brainSchemaVersion(space.id) } catch { return null } },
    // The channel bridge files its messages, wakes and drafts by job id: it follows a moved job's new id.
    renameInBridge: (from, to) => renameBridgeJob(bridgeFiles(), from, to),
    // Each real run's report is kept, appended to one file in the home; the user is told when a job did not move.
    saveReport: (markdown) => {
      fs.appendFileSync(JOBS_MIGRATION_REPORT_FILE, `${markdown}\n`, { mode: 0o600 })
      return JOBS_MIGRATION_REPORT_FILE
    },
    notify: (input) => notifier.notify(input),
    moveSessions: (from, to) => { for (const entry of ledger.list()) if (entry.jobId === from) ledger.setJobId(entry.sessionId, to) },
  })
  // The channel bridge's tokens, one per local space (job-contract-api.ts); a space added later gets one at the next start.
  const jobSpaceIds = () => jobSpaceIdsOf(spaces.list())
  ensureJobTokens(jobSpaceIds())
  // The channel bridge, once there are mailboxes for it to watch (channel-bridge.ts).
  // The bridge's accounts follow the channel plugins' switches and connections (no home space: one
  // account per connection, on in every space that picked it); the bridge reads them at start.
  const writeAccounts = async (): Promise<boolean> => {
    // A hand-written file the import could not take over is left as it is.
    if (!(await ownsBridgeAccounts(pluginStore))) return false
    const snapshot = await spacePlugins.snapshot()
    const { accounts, problems } = bridgeAccountsFor(snapshot.state, snapshot.manifests, await pluginStore.connections(), jobSpaceIds())
    for (const problem of problems) log(`plugins: ${problem}`)
    return writeBridgeAccounts(CHANNEL_BRIDGE_ACCOUNTS_FILE, accounts)
  }
  await writeAccounts().catch((err: Error) => log(`plugins: bridge accounts — ${err.message}`))
  let channelBridge = await startChannelBridge(url, log)
  let bridgeRestart: Promise<unknown> = Promise.resolve()
  channelsChanged = () => {
    bridgeRestart = bridgeRestart.then(async () => {
      if (!(await writeAccounts())) return
      channelBridge?.stop()
      channelBridge = await startChannelBridge(url, log)
      log('[bridge] restarted with its new accounts')
      // A bridge that was off when jobs moved onto their tasks is told their new ids now.
      await jobMigration.confirmRenames()
    }).catch((err: Error) => log(`plugins: bridge accounts — ${err.message}`))
  }
  // Notification types that don't mean "waiting" — logged so new ones can be classified.
  turns.on('notification', (type: string) => { if (type !== 'idle_prompt') log(`[turn] notification ${type}`) })
  // The Time plugin's clocks: the agent's from the turns, the user's from the browser's beats.
  const time = new TimeTracker((sessionId) => {
    const entry = ledger.get(sessionId)
    return entry ? { spaceId: entry.spaceId, projectId: entry.projectId, taskId: entry.taskId } : null
  }, async () => (await pluginStates()).time)
  turns.on('turn', (event: TurnEvent) => { void time.turn(event) })

  // Brain hygiene: the open space's banner offers a session (brain-hygiene.ts).
  const hygiene = new BrainHygiene({ spawns, log, isReady: () => signedInFor(main, providers.default(main.id)) })

  // Synced run records: one per session on a task, written when something happens in it (application/run-records.ts).
  runRecords = createRunRecords({
    spaces: () => spaces.list(),
    brain: taskBrain,
    me: owner,
    sessions: () => ledger.list().map((e) => ({
      sessionId: e.sessionId, taskId: e.taskId, spaceId: spaces.resolve(e.spaceId ?? null).id, createdAt: e.createdAt,
      archived: Boolean(e.archivedAt), jobId: e.jobId, worker: e.worker, parentSessionId: e.parentSessionId, runStartedAt: e.runStartedAt,
    })),
    turnOf: (sessionId) => turns.get(sessionId)?.state,
    processRuns: (sessionId) => chat.isRunning(sessionId) || bridge.isRunning(sessionId),
    resultOf: (sessionId) => lastResults.get(sessionId) ?? null,
    agentOf: (space) => space.agent,
    log,
  })
  turns.on('turn', () => runRecords.poke())
  // The first sync waits for sessions a restart brings back, so their runs are not ended as crashed first.
  setTimeout(() => { void runRecords.sync() }, RUN_FIRST_SYNC_MS).unref?.()
  runRecords.every(RUN_SYNC_MS)

  // New contacts: chats of a chat channel no task holds (application/contact-inbox.ts), read from the bridge.
  const chatClient = new ChatClient(bridgeFiles())
  const contactInbox = new ContactInbox({
    unlinked: () => chatClient.unlinked(),
    notify: (input) => notifier.notify(input),
    changed: () => { void taskBoard.refresh().catch(() => {}) },
    log,
  })
  // The task board (application/task-board.ts) and its commands with Undo (application/task-commands.ts).
  const taskBoard = createTaskBoard({
    contacts: (spaceIds) => contactInbox.items(spaceIds),
    unrouted: unroutedTurns,
    askedAt: (sessionId) => askedAt(ledger.get(sessionId)?.attention ?? null),
    spaces: () => spaces.list(),
    brain: taskBrain,
    viewer: owner,
    sessionsOn: taskSessions,
    snoozes: () => taskCommands?.snoozes() ?? [],
    pendingCommands: () => taskCommands?.pending() ?? [],
    ownSessionOf: (taskId) => continueSession.boardView(taskId),
    reopenedWith: (taskId) => taskCommands?.reopenedWith(taskId) ?? [],
    ledgerSessionsOn: (taskId) => ledger.list().filter((e) => e.taskId === taskId).map((e) => e.sessionId),
    replaced: (taskIds) => followReplacement.sweep(taskIds),
    runnerBusy, runnerHeld,
    places: () => lineView.places(),
    scheduleFacts: (taskId) => scheduleFacts(taskId),
    runnerStartedAt: (taskId) => taskRunner.startedAt(taskId),
    now: () => Date.now(),
    log,
    // The space's log head, straight from its brain (brain GET /head): what the board watches to refresh live.
    head: async (space, after, waitMs) => {
      const brain = new HttpClient({ url: space.url, token: space.token, timeoutMs: waitMs + 10_000 })
      const answer = await brain.get('/head', { ...(after !== null ? { after } : {}), wait: waitMs }) as { seq: number }
      return answer.seq
    },
  })
  // The links of the device-link sign-ins (WhatsApp), read in the same round: a link the phone ended asks to link again.
  const deviceLinks = new DeviceLinks({
    bridge: chatClient,
    connections: async () => {
      const manifests = await pluginRegistry.list()
      return (await pluginStore.connections()).filter((c) => manifests.find((m) => m.id === c.plugin)?.auth?.kind === 'device-link')
    },
    setSignInNeeded: async (id, needed) => { await pluginStore.updateConnections((all) => all.map((c) => (c.id === id ? { ...c, signInNeeded: needed } : c))) },
    log,
  })
  const contactPolling = contactInbox.start(() => deviceLinks.poll())
  const lineView = new LineView({
    list: () => line.list(),
    room: () => ({ reason: line.reason(), running: running() + line.given(), cap: cap() }),
    taskName: (taskId) => taskBoard.nameOf(taskId),
    title: (key) => spawns.list().find((r) => r.id === key)?.title ?? sessionName(keptMessages.list().find((m) => m.id === key)?.sessionId ?? key.replace(/^resume:/, '')),
    refresh: () => taskBoard.refreshViewed(TASK_BOARD_VIEWED_MS),
  })
  const sessionName = (sessionId: string): string | null => { const entry = ledger.get(sessionId); return entry?.title ?? entry?.agentTitle ?? null }
  setInterval(() => void lineView.check(), LINE_SHOWN_MS).unref()
  const taskCommandStore = new TaskCommandStore()
  taskCommands = createTaskCommands({
    store: taskCommandStore,
    viewer: owner,
    space: (spaceId) => spaces.get(spaceId),
    brain: taskBrain,
    agentsOf: async (space) => {
      const found = await taskBrain(space)?.get('/object/agent').catch(() => null) as { objects?: Array<{ id: string }> } | null
      return (found?.objects ?? []).map((a) => a.id)
    },
    ownSession: (taskId) => continueSession.ownSession(taskId)?.sessionId ?? null,
    sessionOpen: (sessionId) => { const entry = ledger.get(sessionId); return Boolean(entry && !entry.archivedAt) },
    sessionsSince: (taskId, since) => {
      const on = ledger.list().filter((e) => e.taskId === taskId && Date.parse(e.createdAt) >= Date.parse(since))
      return { total: on.length, open: on.filter((e) => !e.archivedAt).length }
    },
    // Send in a closed task's chat: the message goes to its newest session, or starts one when it has none.
    newestSessionOn: (taskId) => ledger.list().filter((e) => e.taskId === taskId)
      .sort((a, b) => Date.parse(b.lastAttached ?? b.createdAt) - Date.parse(a.lastAttached ?? a.createdAt))[0]?.sessionId ?? null,
    deliver: (sessionId, text, origin) => delivered(sessionId, text, origin),
    supersedeRunner: taskLease.supersedeRunner,
    startOnTask: async (spaceId, taskId, prompt, promptBy, opts) => {
      const { provider, ...where } = opts ?? {}
      const started = await startOnTask({ spaceId, taskId, prompt, promptBy, ...where, ...(provider ? { provider: provider as ProviderId } : {}) })
      return started.ok ? started.sessionId : null
    },
    // The New task window's project: a registry project of the space and its brain project.
    brainProject: (space, projectId) => {
      const project = space.registry.get(projectId)
      return project ? project.brainProjectId : (brainIdFromProjectId(projectId) ?? undefined)
    },
    endSession: (sessionId) => endAndPutAway(sessionId, 'new task undone'),
    setSameSession: (spaceId, taskId, same) => { taskRecords.setSameSession(spaceId, taskId, same) },
    // What the owner said on a task without an open session: a session of theirs beside it, no pane (as a goal check starts).
    startBeside: async (spaceId, taskId, prompt) => {
      const space = spaces.get(spaceId)
      if (!space) return { refusal: 'not_delivered', message: 'its space is gone' }
      const task = await taskBrain(space)?.get(`/engram/${encodeURIComponent(taskId)}`).catch(() => null) as { title?: string | null; scope?: string; status?: string } | null | undefined
      if (!task) return { refusal: 'not_delivered', message: 'the task cannot be read' }
      if (task.status !== 'planned' && task.status !== 'active') return { refusal: 'task_closed', message: 'the task is closed' }
      const project = projectToRunIn(space, task.scope ?? '')
      if ('problem' in project) return { refusal: 'no_project', message: project.problem }
      if (spawns.pendingFor(taskId)) return { refusal: 'not_delivered', message: 'a session is starting on it already' }
      // The user's own start waits for nobody and counts; only the machine's memory can refuse it.
      if (startWorker.lowMemory()) return { refusal: 'not_delivered', message: 'there is too little free memory at the moment; try again when a session has ended' }
      // Started here and now, not through the queue: what could not start is said to the page, and nothing starts later.
      const request: SpawnRequest = { id: randomUUID(), projectId: project.projectId, prompt, title: (task.title ?? taskId).slice(0, 60), promptBy: 'user', fromSessionId: null, origin: 'task', taskId, createdAt: new Date().toISOString(), ...(space.main ? {} : { spaceId: space.id }) }
      // Right before the start, with nothing awaited in between: one session on a task.
      if (spawns.pendingFor(taskId) || openSessionOn(taskId)) return { refusal: 'not_delivered', message: 'a session has just started on it; write in its chat' }
      ledger.expectOwn(request.id)
      const problem = startWorker.start(request)
      return problem ? { refusal: 'not_delivered', message: problem } : { sessionId: request.id }
    },
    say: async (sessionId, text) => {
      const outcome = await deliver({ target: sessionId, text, origin: 'user', from: null, caller: 'session' })
      return outcome === 'delivered' || outcome === 'resumed' ? 'delivered' : outcome === 'unknown' ? 'gone' : 'busy'
    },
    openSessionOn,
    requested: (taskId) => taskBoard.requested(taskId),
    startHold: (taskId) => taskBoard.startHold(taskId),
    hasOpenSteps: (taskId) => (taskBoard.stepsOf(taskId)?.open ?? 0) > 0,
    // End schedule: the task's record here ends with its schedule (application/end-task-record.ts).
    endRecord: (_spaceId, taskId) => endTaskRecord(jobStore, taskId, Date.now(), onGrantEnd),
    // A switch to autonomous at a time is an explicit act here: this cockpit keeps the task's record from now on.
    keepRecord: (spaceId, taskId) => {
      const space = spaces.get(spaceId)
      if (space) keepRecord(jobStore, { id: taskId, spaceId: space.main ? null : space.id }, new Date().toISOString())
    },
    // The schedule's controls on the task: Run now goes through the engine, Pause and Resume tell it at once.
    schedule: {
      runNow: async (spaceId, task) => {
        const space = spaces.get(spaceId)
        if (!space) return 'unknown_space'
        const result = await jobRunner.runNow(runnerSpaceOf(space), task as RunnerTask)
        return typeof result === 'string' ? result : ('started' as const)
      },
      listens: (taskId) => (jobStore.get(taskId)?.triggers.length ?? 0) > 0,
      heldAfterFailures: (taskId) => (jobStore.get(taskId)?.pausedReason ?? null) !== null,
      paused: (taskId) => jobRunner.paused(taskId),
      resumed: (taskId) => jobRunner.resumed(taskId),
      cronsEnded: (taskId) => endRunCount(jobStore, taskId, Date.now()),
    },
    changed: () => { void taskBoard.refresh().catch(() => {}) },
    now: () => Date.now(),
    log,
  })
  // The user wrote in a session on a closed task (a desk, outside the board): the task reopens first.
  userWrote = (sessionId) => {
    handBacks.userWrote(sessionId)
    const entry = ledger.get(sessionId)
    if (!entry?.taskId) return
    void taskCommands?.reopenByWriting(spaces.resolve(entry.spaceId).id, entry.taskId)
  }
  // A session of the user's own on a task, started from the page (a task row, Advance task): the host binds the
  // task and queues it; the page claims it and opens it in chat when that is the user's view (application/start-worker.ts).
  type StartInput = { spaceId: string; taskId: string; projectId?: string; prompt?: string; promptBy?: MessageOrigin; title?: string; deskId?: string; provider?: ProviderId; model?: string }
  // One start per task and prompt at a time (application/start-gate.ts): several clients asking at once get one session.
  const startGate = createStartGate<Awaited<ReturnType<typeof startOnTaskOnce>>>()
  const startOnTask = (input: StartInput) => startGate(`${input.spaceId}:${input.taskId}:${input.prompt ?? ''}`, () => startOnTaskOnce(input))
  const startOnTaskOnce = async (input: StartInput) => {
    const space = spaces.get(input.spaceId)
    if (!space) return { ok: false as const, refusal: 'unknown_space' as const }
    const task = await taskBrain(space)?.get(`/engram/${encodeURIComponent(input.taskId)}`).catch(() => null) as { title?: string | null; status?: string; scope?: string } | null | undefined
    if (!task) return { ok: false as const, refusal: 'unknown_task' as const }
    if (task.status !== 'planned' && task.status !== 'active') return { ok: false as const, refusal: 'task_closed' as const }
    const projectId = input.projectId ?? taskProjectId(task.scope)
    if (!projectId) return { ok: false as const, refusal: 'no_project' as const }
    const problem = ensureTaskProject(space, projectId)
    if (problem) return { ok: false as const, refusal: 'no_project' as const, message: problem }
    const title = input.title ?? task.title ?? input.taskId
    const request = spawns.add({
      projectId, title: title.slice(0, 60), fromSessionId: null, open: true, origin: 'task', taskId: input.taskId,
      prompt: input.prompt ?? `Work on task ${input.taskId} ("${title}") together with the user, who owns it. Start by saying where it stands and what you would do next.`,
      ...(input.promptBy ? { promptBy: input.promptBy } : {}),
      ...(input.deskId ? { deskId: input.deskId } : {}),
      // The agent picker's choice; without one the user's default.
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(space.main ? {} : { spaceId: space.id }),
    })
    return { ok: true as const, sessionId: request.id }
  }
  // What a split or a sort reads about a session.
  const splitSessionFacts = (sessionId: string) => {
    const entry = ledger.get(sessionId)
    return entry ? { spaceId: entry.spaceId, title: entry.title ?? entry.agentTitle ?? sessionId, taskId: entry.taskId } : null
  }
  // Sorting a drifted session (application/sort-session.ts).
  const sortSession = createSortSession({
    store: taskCommandStore,
    session: splitSessionFacts,
    space: (spaceId) => spaces.resolve(spaceId),
    brain: taskBrain,
    changed: () => { void taskBoard.refresh().catch(() => {}) },
    now: () => Date.now(),
    log,
    me: owner,
    scheduled: hasSchedule,
  })
  // The brief of a split the user starts: one short model call under the session's space (application/split-brief.ts).
  // The space's open tasks, for splitting onto one instead of making another.
  const openTasksOf = async (space: BrainSpace) => {
    const brain = taskBrain(space)
    if (!brain) return []
    const lists = await Promise.all(['planned', 'active'].map((status) => brain.get('/list', { type: 'task', status, limit: 200 }).catch(() => ({ engrams: [] }))))
    return lists.flatMap((l) => ((l as { engrams?: Array<{ id: string; title: string | null; scope: string }> }).engrams ?? []))
      .map((t) => ({ id: t.id, title: t.title ?? t.id, project: t.scope.startsWith('mission.') ? t.scope.slice('mission.'.length) : null }))
  }
  // A session's earlier conversation, read through its provider's chat runtime: only a provider with a chat
  // has one there. Null when it has none, or it could not be read.
  const earlierConversation = async (sessionId: string): Promise<RuntimeEvent[] | null> => {
    const entry = ledger.get(sessionId)
    const provider = entry ? providers.get(entry.provider) : undefined
    if (!entry || !provider?.capabilities.chat.supported || !provider.chatRuntime || !entry.projectId) return null
    const space = spaces.resolve(entry.spaceId)
    const projectPath = space.registry.get(entry.projectId)?.path
    if (!projectPath) return null
    return provider.chatRuntime.history(ledger.ref(sessionId, projectPath, ownRuntimeOf(space))).then((events) => cockpitMessages.mark(sessionId, events), () => null)
  }
  const splitBrief = createSplitBrief({
    transcript: earlierConversation,
    facts: async (sessionId) => {
      const entry = ledger.get(sessionId)
      if (!entry) return null
      const space = spaces.resolve(entry.spaceId)
      const task = entry.taskId
        ? await taskBrain(space)?.get(`/engram/${entry.taskId}`).catch(() => null) as { title?: string } | null | undefined
        : null
      return {
        sessionTitle: entry.title ?? entry.agentTitle ?? sessionId,
        taskTitle: task?.title ?? null,
        projects: space.registry.list().filter((p) => !p.hidden).map((p) => ({ id: p.projectId, name: p.displayName, brainProjectId: p.brainProjectId })),
        openTasks: await openTasksOf(space),
        hasTask: entry.taskId !== null,
      }
    },
    complete: async (sessionId, prompt) => {
      const configDir = folderFor(spaces.resolve(ledger.get(sessionId)?.spaceId ?? null), 'claude')
      if (!configDir) throw new Error('this space has no Claude Code sign-in')
      return claudeOneShot(configDir, prompt)
    },
    today: () => new Date().toISOString().slice(0, 10),
  })
  taskCommands.every(TASK_COMMAND_TICK_MS)
  taskBoard.every(TASK_BOARD_REFRESH_MS, TASK_BOARD_VIEWED_MS)
  taskBoard.watch({ viewedMs: TASK_BOARD_VIEWED_MS })

  // Split off a topic from a session (application/split-session.ts); its commands share the task commands' file.
  const splitSession = createSplitSession({
    store: taskCommandStore,
    session: splitSessionFacts,
    space: (spaceId) => spaces.resolve(spaceId),
    brain: taskBrain,
    brainProject: (space, projectId) => {
      const project = space.registry.get(projectId)
      return project ? project.brainProjectId : (brainIdFromProjectId(projectId) ?? undefined)
    },
    spawn: ({ fromSessionId, projectId, title, prompt, taskId, space }) => spawns.add({
      projectId, prompt, title: title.slice(0, 60), fromSessionId, open: true, origin: 'split',
      ...(taskId ? { taskId } : {}),
      ...(space.main ? {} : { spaceId: space.id }),
    }).id,
    endSession: (sessionId) => endAndPutAway(sessionId, 'split undone'),
    // Onto a task that has its session: the brief goes there (application/task-lease.ts).
    ...taskLease.split,
    changed: () => { void taskBoard.refresh().catch(() => {}) },
    now: () => Date.now(),
    log,
    me: owner,
    // A split set autonomous: its mode switch runs as a task command inside it.
    handOvers: taskCommands,
  })

  const brainMcp = createBrainMcpHandler({ spaces, agents, ledger, providers, serverVersion: ABOUT.version })
  // Answers in threads an agent wrote in, and messages in chats of a task (application/wake-for-answer.ts). A shared space has no bridge token, so it gets none.
  const localTask = async (spaceId: string, taskId: string): Promise<RunnerTask | null> => {
    const space = spaces.get(spaceId)
    const brain = space ? taskBrain(space) : null
    if (!brain) throw new Error('its space has no agent')
    return taskById<RunnerTask>(brain, taskId)
  }
  const answerProject = (task: RunnerTask, wake: AnswerWake): string | null =>
    runProjectOf(jobStore.get(task.id) ?? newRecord({ id: task.id, spaceId: null }, new Date().toISOString()), task) ?? (wake.sessionId ? ledger.get(wake.sessionId)?.projectId : null) ?? null
  const cannotStartForAnswer = (spaceId: string, task: RunnerTask, wake: AnswerWake): string | null => {
    const space = spaces.get(spaceId)
    const projectId = answerProject(task, wake)
    if (!space) return 'its space is gone'
    return projectId ? ensureTaskProject(space, projectId) : 'the task has no project to run in'
  }
  const startForAnswer = (spaceId: string, task: RunnerTask, wake: AnswerWake): string | null => {
    const projectId = answerProject(task, wake)
    const space = spaces.get(spaceId)
    if (!space || !projectId) return cannotStartForAnswer(spaceId, task, wake)
    // Started here and now, with nothing awaited in between: one session on a task, and a wake counts only once it runs.
    if (spawns.pendingFor(task.id)) return 'a session is starting on it already'
    return startWorker.start(answerSession({ id: randomUUID(), at: new Date().toISOString(), task, text: wake.text, channel: wake.channel, projectId, spaceId: space.main ? null : space.id, record: jobStore.get(task.id), sender: wake.sessionId ? ledger.get(wake.sessionId) : undefined }))
  }
  const answersBusy = new Set<string>()
  const waitingAnswers = new WaitingAnswers({
    log, take: (one) => line.take(one),
    wake: (wake, place) => wakeForAnswer<RunnerTask>({
      task: (space, taskId) => localTask(space, taskId),
      isOpen: isOpenTask,
      held: (task) => heldForAnswer(task, jobStore.get(task.id), (record) => jobRunner.held(record)),
      sessionsOf: (taskId) => answerSessions(sessionsOnTask(ledger.list(), taskId, () => false), jobStore.get(taskId)),
      deliver: (sessionId, text, channel) => deliver({ target: sessionId, text, origin: channel, from: null, caller: 'session', keepAsk: true }),
      running: sessionRuns,
      place,
      starting: (taskId) => spawns.pendingFor(taskId) !== null || spawns.list().some((request) => request.taskId === taskId),
      cannotStart: cannotStartForAnswer,
      start: startForAnswer,
      busy: answersBusy,
      seen: (taskId, key) => jobStore.seenKey(taskId, key, Date.now() - KEY_MEMORY_MS),
      remember: (taskId, key) => jobStore.rememberKey(taskId, key, new Date().toISOString(), Date.now() - KEY_MEMORY_MS),
      log,
    }, wake),
  })
  line.add(() => waitingAnswers.waiting(), () => void waitingAnswers.tick())

  // The cockpit's own session tools for terminal sessions (cockpit-mcp.ts). Which providers' terminal sessions it
  // serves is theirs to say (capability terminalTools): the others are refused with the provider's reason.
  const cockpitMcp = createCockpitMcpHandler({
    spaces, ledger,
    chatTurns: { said: (sessionId, turn) => chat.said(sessionId, turn), unseenNews: (sessionId, turn) => chat.unseenNews(sessionId, turn) },
    served: (sessionId) => notServed(ledger.get(sessionId), providers.forSession(sessionId)),
    turnOf: (sessionId) => turnContexts.of(sessionId),
    callTime,
    turnWake: settleTurnWake,
    jobs: scheduleFor,
    directory: (sessionId) => directoryEntries(hostDeps, sessionId),
    addressOf: (sessionId) => {
      const entry = ledger.get(sessionId)
      return entry ? sessionAddress(sessionId, entry.projectId) : null
    },
    deliver,
    receives: (sessionId) => sessionMessaging(providers.forSession(sessionId), ledger.get(sessionId)).supported,
    timeZone: () => zoneLabel(userTimeZone()),
    readTree: (sessionId) => taskReads.tree(sessionId),
    readThread: (sessionId) => threadReader.read(sessionId),
    sendFeedback: feedbackToMakers,
    taskHold: holdFor,
    linkFolder: linkFolderFor,
    addMcp: addMcpFor,
    serverVersion: ABOUT.version,
  })

  // A plugin server that needs its caller hears who calls from the relay, which checks the session first (plugin-caller.ts).
  mcpRelay.onCaller(pluginCaller({ spaces, ledger }))
  // The routes a plugin's process calls back for its caller (chats-api.ts, session-files-api.ts) verify its assertion
  // and take each one once, across all of them.
  const pluginAssertion = (assertion: string | undefined, pluginId: string) => verifyCaller(assertion, callerSigner.publicKey, pluginId)
  const seenAssertions = new SeenAssertions()
  // A session's WhatsApp tools (chats-api.ts): for the session a verified caller assertion names, in its space and for
  // its task; the ledger must still put the session there; never in a shared space.
  const chatTools = new ChatTools({
    bridge: chatClient,
    callerOf: chatCaller({ spaces, ledger }),
  })
  // A new contact for the page (contacts-api.ts): see it, start a session for it, add it to a task, or ignore it.
  const contactsApi: ContactsApiDeps = {
    chats: chatClient,
    entry: (ref) => contactInbox.entry(ref),
    localSpace: (spaceId) => spaces.get(spaceId)?.shared === false,
    task: async (spaceId, taskId) => {
      try {
        const task = await localTask(spaceId, taskId)
        return !task ? 'unknown' : isOpenTask({ status: task.status ?? '' }) ? 'open' : 'closed'
      } catch {
        return 'unavailable'
      }
    },
    start: async (spaceId, input, prompt) => {
      const space = spaces.get(spaceId)
      const projectId = space ? await resolveProject(space, input) : null
      if (!space || !projectId) return { error: 'No such project in this space' }
      const request = spawns.add({ projectId, prompt, promptBy: 'whatsapp', title: 'WhatsApp contact', fromSessionId: null, open: true, ...(space.main ? {} : { spaceId: space.id }) })
      return { sessionId: request.id }
    },
    changed: () => { void contactInbox.poll() },
  }

  // A space switches the subscriptions it runs on (Settings › Spaces, the first run's sign-in): its chats move along.
  const spaceUse = hostSpaceUse({
    spaces: () => spaces,
    store: subscriptionStore,
    providers,
    ledger,
    running: (sessionId) => bridge.isRunning(sessionId) || chat.isRunning(sessionId),
    plugins: async (spaceId) => (await spacePlugins.snapshot()).filesFor(spaceId),
    log,
  })
  // The first run's sign-in (onboarding.ts): the agent signs in for a browser subscription of its own, in its account
  // folder; once it is signed in, the main space runs Claude Code on it.
  const firstRun = brain.onboarding === 'pending' ? hostFirstRunSignIn({
    main: () => spaces.main,
    claude: () => providers.get('claude'),
    store: subscriptionStore,
    subscriptions,
    async setMainUse(use) { await spaceUse.apply(spaces.main.id, use) },
    log,
  }) : undefined
  // A Claude Code sign-in from the page: the first run's is settled first, so the carry reads the main space's new folder.
  const afterSignIn = (provider: ProviderId) => {
    void refreshSignIns(spaces.list(), providers, provider)
    if (provider !== 'claude') return
    void (firstRun?.settle() ?? Promise.resolve(false))
      .catch((err: Error) => { log(`first run: sign-in not settled — ${err.message}`); return false })
      .finally(carryOutside)
  }

  const hostDeps: HostDeps =
    { accountGate, spaces, bridge, chat, chatFiles, turns, time, providers, reportedModels, memoryUnavailable: memory.unavailable,
      agentTemp: { read: () => readAgentTempSettings(), write: (patch) => writeAgentTempSettings(patch), root: sessionTempRoot, cleanup: tempCleanup }, hookToken, turnHookConfig: CLAUDE_TURN_HOOK_CONFIG, spaceSkills, spaceUse, spawns, workers: startWorker, waitingLine: () => lineView.rows(), place: (request: SpawnRequest) => line.take(inLine(request)), spawnToken, outsideToken: loadMessageToken(MESSAGE_TOKEN_FILE), deliver, hygiene, agents, agentAdmin, subscriptions, setupToken, planUsage, runtimeMigration, signedIn: afterSignIn, firstRun, brainMcp, mcpUrl, hooksUrl, cockpitMcp, sessionGone, sessionTask, sessionNamed, answered: (sessionId: string) => { void taskRouter.answered(sessionId) },
      taskLease: taskLease.spawn, runOperations, tasks: { board: taskBoard, commands: taskCommands, split: splitSession, brief: splitBrief, sort: sortSession, records: taskRecords, startOnTask },
      jobs: { tool: scheduleTool, zones: jobStore, spawnToken, callerOf: jobCaller },
      channelBridge: bridgeFiles(),
      contacts: contactsApi,
      deviceLinks,
      chats: { tools: chatTools, pluginOf: (key) => pluginKeys.pluginOf(key), callerOf: pluginAssertion, seen: seenAssertions, newSendId: () => randomUUID() },
      sessionFiles: { files: chatFiles, pluginOf: (key) => pluginKeys.pluginOf(key), callerOf: pluginAssertion, seen: seenAssertions, sessionIn: sessionInSpace({ spaces, ledger }) },
      replyTexts: async (sessionId) => {
        const events = await earlierConversation(sessionId)
        return events ? events.flatMap((event) => (event.kind === 'text' ? [event.text] : [])) : null
      },
      push: { store: pushStore, notifier: pushNotifier },
      // The channel bridge: a message for a task goes to a session by the four-line order, never skipped (application/job-runner.ts wake).
      jobContract: { store: jobStore, spaceIds: jobSpaceIds, wake: (record, channel, text, key) => jobRunner.wake(record, channel, text, key), held: (record) => jobRunner.held(record),
        // Someone answered in a Slack thread an agent wrote in for a task; the task needs no record.
        wakeForAnswer: (wake) => waitingAnswers.ask(wake),
        closedTasks: (space, taskIds) => closedTasks(taskIds, (id) => localTask(space, id), (task) => isOpenTask({ status: task.status ?? '' })),
      },
    }
  const host = createHostServer(hostDeps, origins)

  await new Promise<void>((resolve, reject) => {
    host.once('error', (err: NodeJS.ErrnoException) => reject(portError(err, hostPort)))
    host.listen(hostPort, '127.0.0.1', resolve)
  })
  log(`cockpit: ${url}`)
  // The week's cycle in each space; checked hourly, the week turns at the user's midnight.
  cycles.every(60 * 60_000)
  // Workers a restart cut off mid-turn carry on, once the host answers their hooks.
  void recoverWorkers({
    interrupted: () => interruptedWorkers(ledger.list()),
    markRetried: (sessionId) => ledger.markTurnRetried(sessionId),
    giveUp: (sessionId, kind, reason) => {
      giveUpTurn(ledger, sessionId, kind, reason)
      flagged(sessionId)
    },
    deliver: (sessionId, text) => deliver({ target: sessionId, text, origin: 'restart', from: null, caller: 'session' }),
    waitForRoom: () => waitForRoom(() => line.takeAhead()),
    log,
  }).then((recovered) => { if (recovered > 0) log(`[worker] ${recovered} worker(s) continue after the restart`) })
  // A worker no tab takes starts without a pane (worker-start.ts).
  const workers = new WorkerStarter({
    spawns, log, stale: taskLease.spawn.stale, locked: accountGate.locked,
    switching: (request) => spaces.resolve(request.spaceId ?? null).switching === true,
    bridge: {
      startWorker: (request) => startWorker.start(request),
      place: (request) => line.take(inLine(request)),
      sweepIdleWorkers: (quietMs, turnOf) => bridge.sweepIdleWorkers(quietMs, turnOf) + chat.sweepIdle(),
    },
    idleMs: () => idleMs(readLimits()),
    turnOf: (sessionId) => {
      const turn = turns.get(sessionId)
      return { state: turn?.state ?? 'idle', since: turn ? Date.parse(turn.since) : null }
    },
  })
  workers.start()
  startedWorkers = workers
  line.start()
  // A jobs.json that could not be parsed, or whose version this cockpit does not know, is set aside, never
  // overwritten, and the user is told once (job-store.ts).
  try {
    const aside = jobStore.setAsideUnreadable()
    const why = jobStore.notUsable()
    if (aside && why) notifier.notify(jobsSetAsideNotice(why, aside))
  } catch (err) {
    log(`[jobs] jobs.json ${jobStore.notUsable() === 'unknown-version' ? 'has an unknown version' : 'could not be read'} and could not be set aside: ${(err as Error).message}`)
  }
  jobRunner.start()
  // Brain schema 23: waits held back in held-waits.json move into their tasks' waits, once.
  void taskRouter.adoptHeldWaits()
  // Brain schema 24: the jobs of a version 1 jobs.json move onto their tasks, once (application/job-migration.ts).
  // What a brain did not take (it was not up or not migrated yet, or a write failed) is tried again for as long as
  // jobs wait, and the user is told of a space whose schedules do not fire meanwhile (application/job-migration-watch.ts).
  createMigrationWatch({
    run: () => jobMigration.run(),
    pending: () => pendingSpaces(Object.values(jobStore.pendingV1()?.jobs ?? {}), spaces.list().map(runnerSpaceOf)),
    notify: (input) => notifier.notify(input),
    now: () => Date.now(),
    log,
    later: (fn, ms) => { setTimeout(fn, ms).unref?.() },
  }).start()
  // What a session said in a turn that ended while the host went down, or whose route failed, reaches its task now
  // (application/unrouted-turns.ts): first once the brain and the resumed sessions have settled, then every minute.
  const routeLeftovers = () => routeUnrouted({ ledger, router: taskRouter, working: (sessionId) => turns.get(sessionId)?.state === 'working', log })
    .then((tried) => (tried > 0 ? taskBoard.refresh() : undefined)).catch((err) => log(`[router] left-over turns: ${(err as Error).message}`))
  setTimeout(() => { void routeLeftovers() }, UNROUTED_FIRST_MS).unref?.()
  setInterval(() => { void routeLeftovers() }, UNROUTED_TICK_MS).unref?.()
  log(`host: v${ABOUT.version}`)

  if (brain.onboarding === 'pending') {
    startOnboarding({
      projects: main.registry, spawns, spaceName: main.name, log,
      // Ready once the main space runs on its browser subscription, signed in (the first run's sign-in settled).
      isClaudeReady: () => (firstRun ? firstRun.settle() : Promise.resolve(false)),
      ensureTask: () => {
        const brain = taskBrain(main)
        if (!brain) return Promise.reject(new Error('the main space has no agent'))
        return ensureOnboardingTask(brain, owner, main.agent)
      },
    })
    log('first run: the getting-started task and its session open once Claude Code is signed in')
  }

  // After a first-run setup the setup page is already open and reloads itself.
  if (brain.reused) openBrowser(url)

  const shutdown = shutDownOnSignal({
    stop: () => {
      workers.stop()
      line.stop()
      jobRunner.stop()
      contactPolling.stop()
      channelBridge?.stop()
      try { bridge.dispose() } catch { /* best-effort */ }
      try { host.close() } catch { /* best-effort */ }
    },
    drain: () => chat.dispose(),
    last: () => server.proc.kill('SIGTERM'),
    exit: (code) => process.exit(code),
    log,
  })
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
}

// The temp cleanup (application/temp-cleanup.ts): its first tick after the host starts, how often it runs, and how
// often the running sessions' folders are measured.
const TEMP_FIRST_TICK_MS = 2 * 60_000
const TEMP_TICK_MS = 30 * 60_000
const TEMP_WATCH_MS = 10 * 60_000
// A space whose outside servers Claude Code could not tell yet (or whose folder is signed out) is carried over, or
// repaired, at a try this much later.
const OUTSIDE_CARRY_RETRY_MS = 10 * 60_000
// Left-over turns (application/unrouted-turns.ts): the first look after the host starts, then how often.
const UNROUTED_FIRST_MS = 20_000
const UNROUTED_TICK_MS = 60_000
// Between two workers resumed after a restart: each one's start (agent CLI, MCP servers) settles first.
// How often the task runner looks for plan steps that are ready, besides after every turn.
const RUNNER_TICK_MS = 60_000
/** Fine enough for the settle of a few seconds; a tick without unread hand-backs does nothing. */
const HAND_BACK_TICK_MS = 2_000
// How often the next-step check looks at sessions it put off (an answer not seen yet, a pane still open).
const NEXT_STEP_TICK_MS = 10_000
// Run records: a sync writes only what changed; the first waits for the sessions a restart brings back.
const RUN_SYNC_MS = 60_000
const RUN_FIRST_SYNC_MS = 30_000
/** Pending task board commands are applied once their undo window is over. */
const TASK_COMMAND_TICK_MS = 1000
/**
 * The task board refreshes this often while a page looks at it, and not at all while none does: a safety net, as
 * changes arrive within a second through its watch on the brains' log heads.
 */
const TASK_BOARD_REFRESH_MS = 60_000
// How often the board is checked against the waiting line.
const LINE_SHOWN_MS = 5_000
const TASK_BOARD_VIEWED_MS = 120_000
const RECOVERY_GAP_MS = 10_000
// Waiting longer than this for room, the worker goes anyway: a full machine must not hold it forever.
const RECOVERY_WAIT_MS = 10 * 60_000
let recoveries = 0

async function waitForRoom(take: () => Place | null): Promise<Place | null> {
  const pause = () => new Promise<void>((resolve) => { setTimeout(resolve, RECOVERY_GAP_MS).unref() })
  if (recoveries++ > 0) await pause()
  const until = Date.now() + RECOVERY_WAIT_MS
  let place = take()
  while (!place && Date.now() < until) {
    await pause()
    place = take()
  }
  return place
}

async function runDiagnoseCommand(argv: string[]): Promise<boolean> {
  if (argv[0] !== 'diagnose') return false
  const { diagnose } = await import('./diagnostics/diagnose.js')
  process.stdout.write(`${await diagnose()}\n`)
  return true
}

runServiceCommand(process.argv.slice(2))
  .then(async (handled) => handled || runRemoteCommand(process.argv.slice(2)))
  .then(async (handled) => handled || runDiagnoseCommand(process.argv.slice(2)))
  .then(async (handled) => handled || runUpgradeAgentsCommand(process.argv.slice(2)))
  .then(async (handled) => handled || runMigrateRuntimesCommand(process.argv.slice(2)))
  .then(async (handled) => handled || runAgentCommand(process.argv.slice(2)))
  .then((handled) => { if (!handled) return main() })
  .catch((e) => { log(`cockpit host error: ${e.message}`); process.exit(1) })
