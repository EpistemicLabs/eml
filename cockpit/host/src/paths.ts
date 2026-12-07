import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { isAppVersion } from './domain/app-version.js'
import { HOME_LOGIN_ID, type SessionLogin } from './domain/login.js'

/**
 * Central path resolution. The host runs from its own package directory: the
 * bundled brain server + core (dist/*.cjs), the built frontend (ui/) and the
 * migrations are produced by scripts/build.mjs and shipped with the package. Only
 * the MCP server is a real dependency (@engramprotocol/mcp-server, published).
 * Runtime state lives under ~/.eml-cockpit/ (EML_COCKPIT_HOME; persistent,
 * self-custody, chmod-locked).
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

// This package's own root (src/ and dist/ both sit one level below it).
export const HOST_ROOT = path.resolve(__dirname, '..')

export const SERVER_JS = path.join(HOST_ROOT, 'dist', 'server.cjs')     // brain server + core, bundled
export const CORE_INDEX = path.join(HOST_ROOT, 'dist', 'core.cjs')      // core for provisioning, bundled
export const CORE_LOG = path.join(HOST_ROOT, 'dist', 'core-log.cjs')    // core's op-log tools (move, verify) for the agent upgrade, bundled
// Preload for the brain server: exits it when the host is gone (brain-watchdog.ts).
export const BRAIN_WATCHDOG_JS = path.join(HOST_ROOT, 'dist', 'brain-watchdog.js')
// The channel bridge, bundled: its process, and the MCP server that gives a job's session its tools.
export const CHANNEL_BRIDGE_JS = path.join(HOST_ROOT, 'dist', 'channel-bridge.cjs')
export const CHANNEL_BRIDGE_MCP_JS = path.join(HOST_ROOT, 'dist', 'channel-bridge-mcp.cjs')
// The official plugins' manifests (plugins/<id>/plugin.json): the repo's own folder in a dev
// checkout, the copy scripts/build.mjs puts next to dist/ in the package.
const REPO_ROOT = path.resolve(HOST_ROOT, '..', '..')
export const OFFICIAL_PLUGINS_DIR = fs.existsSync(path.join(REPO_ROOT, 'pnpm-workspace.yaml')) && fs.existsSync(path.join(REPO_ROOT, 'plugins'))
  ? path.join(REPO_ROOT, 'plugins')
  : path.join(HOST_ROOT, 'plugins')
// CLI a greeted session runs to name itself (session-title-cli.ts, session-greeting.ts).
export const SESSION_TITLE_CLI_JS = path.join(HOST_ROOT, 'dist', 'session-title-cli.js')
// CLI a session runs to message another one (session-message-cli.ts).
export const SESSION_MESSAGE_CLI_JS = path.join(HOST_ROOT, 'dist', 'session-message-cli.js')
// CLI a session runs to find another one by name or description (session-directory-cli.ts).
export const SESSION_DIRECTORY_CLI_JS = path.join(HOST_ROOT, 'dist', 'session-directory-cli.js')
// CLI a session runs to schedule jobs when it has no schedule tool (schedule-cli.ts, skill schedule).
export const SCHEDULE_CLI_JS = path.join(HOST_ROOT, 'dist', 'schedule-cli.js')
// CLI a session runs for the cockpit's redacted diagnostics (diagnose-cli.ts, skill report-issue).
export const DIAGNOSE_CLI_JS = path.join(HOST_ROOT, 'dist', 'diagnose-cli.js')
// Skills that only make sense inside the cockpit (schedule, task-run, brain-hygiene, report-issue).
export const COCKPIT_SKILLS_DIR = path.join(HOST_ROOT, 'skills')
const MCP_ROOT = path.dirname(require.resolve('@engramprotocol/mcp-server/package.json'))
export const MCP_CLI_JS = path.join(MCP_ROOT, 'dist', 'cli.js')
// EML skills (consolidate, checkpoint, getting-started) shipped with the mcp-server package.
export const MCP_SKILLS_DIR = path.join(MCP_ROOT, 'templates', 'skills')

// Frontend: in the workspace checkout serve the frontend package's own dist/ so a
// plain `vite build` reaches the running host without re-assembling the package;
// in the installed package (frontend is a devDependency, not present) serve the
// copy that scripts/build.mjs put into ui/.
export const FRONTEND_DIST = (() => {
  try {
    return path.join(path.dirname(require.resolve('@engramprotocol/cockpit-frontend/package.json')), 'dist')
  } catch {
    return path.join(HOST_ROOT, 'ui')
  }
})()

// The cockpit home: all app state, one folder per cockpit (dev and real brain
// run side by side with different EML_COCKPIT_HOMEs). Nothing is read from the
// user's own ~/.claude or ~/.eml — the app brings and keeps everything here.
export const COCKPIT_HOME = process.env.EML_COCKPIT_HOME
  ? path.resolve(process.env.EML_COCKPIT_HOME)
  : path.join(os.homedir(), '.eml-cockpit')
export const DATA_DIR = path.join(COCKPIT_HOME, 'data')          // control.db + brains/
export const BACKUPS_DIR = path.join(COCKPIT_HOME, 'backups')    // manual backups; pre-migration/ from the brain server
export const MIGRATION_REPORTS_DIR = path.join(DATA_DIR, 'migration-reports') // one JSON per attempted brain migration
export const CONFIG_DIR = path.join(COCKPIT_HOME, 'claude-config') // isolated CLAUDE_CONFIG_DIR
// A space's own agent (domain/agent-runtime.ts): <AGENTS_DIR>/<agent id>/agent.json and what it names.
export const AGENTS_DIR = path.join(COCKPIT_HOME, 'agents')
export const CODEX_CONFIG_DIR = path.join(COCKPIT_HOME, 'codex-config') // isolated CODEX_HOME
// The cockpit's own Codex CLI + its versions (providers/codex/runtime.ts).
export const CODEX_RUNTIME_DIR = path.join(COCKPIT_HOME, 'codex')
export const QWEN_CONFIG_DIR = path.join(COCKPIT_HOME, 'qwen-config') // isolated QWEN_HOME
// The cockpit's own Qwen Code + its versions (providers/qwen/runtime.ts).
export const QWEN_RUNTIME_DIR = path.join(COCKPIT_HOME, 'qwen')
// The API key of the Qwen Code endpoint (providers/qwen/settings.ts): owner-only, outside QWEN_HOME.
export const QWEN_API_KEY_FILE = path.join(COCKPIT_HOME, 'qwen-api-key')
// Logins the user adds (domain/login.ts): <LOGINS_DIR>/<login id>/ with one config folder per agent CLI and
// its Qwen key. The home login keeps the folders above.
export const LOGINS_DIR = path.join(COCKPIT_HOME, 'logins')
export const loginConfigDirs = (loginId: string): Record<'claude' | 'codex' | 'qwen', string> =>
  loginId === HOME_LOGIN_ID
    ? { claude: CONFIG_DIR, codex: CODEX_CONFIG_DIR, qwen: QWEN_CONFIG_DIR }
    : { claude: path.join(LOGINS_DIR, loginId, 'claude-config'), codex: path.join(LOGINS_DIR, loginId, 'codex-config'), qwen: path.join(LOGINS_DIR, loginId, 'qwen-config') }
/** A login by its id as sessions and providers see it: its folders, and its label when known (else the id). */
export const loginById = (id: string, label: string = id): SessionLogin => ({ id, label, configDirs: loginConfigDirs(id) })
export const loginQwenApiKeyFile = (loginId: string) =>
  loginId === HOME_LOGIN_ID ? QWEN_API_KEY_FILE : path.join(LOGINS_DIR, loginId, 'qwen-api-key')
// The cockpit's own Claude Code binary + its versions (providers/claude/runtime.ts).
export const CLAUDE_RUNTIME_DIR = path.join(COCKPIT_HOME, 'claude')
// The installed app (app-update.ts): app/versions/<v>/node_modules/eml-cockpit
// is one installed host, app/current the symlink to the one that runs.
export const APP_DIR = path.join(COCKPIT_HOME, 'app')

/**
 * A file of this host addressed through app/current instead of app/versions/<v>,
 * so a path written into a session's config survives an update. Hook texts are
 * the case: an agent CLI stores them (Codex trusts a hook by its exact text), and
 * a version folder is removed two updates later — a hook naming it then fails on
 * every turn. Unchanged when the host does not run from an installed version
 * (a checkout, a dev cockpit).
 */
export function stableAppPath(file: string): string {
  const versions = path.join(APP_DIR, 'versions')
  let realVersions: string
  try { realVersions = fs.realpathSync(versions) } catch { return file }
  let real: string
  try { real = fs.realpathSync(file) } catch { real = file }
  const rel = path.relative(realVersions, real)
  const [version, ...rest] = rel.split(path.sep)
  if (rel.startsWith('..') || path.isAbsolute(rel) || !isAppVersion(version) || rest.length === 0) return file
  return path.join(APP_DIR, 'current', ...rest)
}

// What the EML hook commands name (shared.ts, emlHookCommand): the mcp-server CLI
// through app/current, and node through a link the host keeps at <home>/bin/node
// (ensureHookNode) — both stay the same text across cockpit and node updates.
export const HOOK_MCP_CLI_JS = stableAppPath(MCP_CLI_JS)
// The turn-state hook (turn-hook.ts), named the same way.
export const HOOK_TURN_JS = stableAppPath(path.join(HOST_ROOT, 'dist', 'turn-hook.js'))
// The hook that lets SendMessage reach a stopped session (send-message-hook.ts), named the same way.
export const HOOK_SEND_MESSAGE_JS = stableAppPath(path.join(HOST_ROOT, 'dist', 'send-message-hook.js'))
// The hook that adds stopped sessions to ListAgents (list-agents-hook.ts), named the same way.
export const HOOK_LIST_AGENTS_JS = stableAppPath(path.join(HOST_ROOT, 'dist', 'list-agents-hook.js'))
// The hook that gives a session its task at start (task-hook.ts), named the same way.
export const HOOK_TASK_JS = stableAppPath(path.join(HOST_ROOT, 'dist', 'task-hook.js'))
export const HOOK_NODE = path.join(COCKPIT_HOME, 'bin', 'node')
export const CONFIG_FILE = path.join(COCKPIT_HOME, 'config')     // { token } chmod 600 (local loopback token)
// Optional setup-token of the home login, injected in token mode into the sessions of an
// agent without a runtime of its own (an agent's own runs on its subscriptions). chmod 600, never sent back to the browser.
export const CLAUDE_LOGIN_FILE = path.join(COCKPIT_HOME, 'claude-login')
// The subscriptions and APIs agents run on (domain/subscription.ts), with their tokens and keys: chmod 600, never
// sent to the page (infrastructure/subscription-store.ts).
export const SUBSCRIPTIONS_FILE = path.join(COCKPIT_HOME, 'subscriptions.json')
// Agent settings (sign-in mode: Claude Code login by default, or the setup-token).
export const AGENTS_FILE = path.join(COCKPIT_HOME, 'agents.json')
// The models each agent's last chat offered, for the launchers' picker (reported-models.ts).
export const CHAT_MODELS_FILE = path.join(COCKPIT_HOME, 'chat-models.json')
// How much a session may hold: memory ceiling, idle stop, running cap (session-limits.ts).
export const LIMITS_FILE = path.join(COCKPIT_HOME, 'limits.json')
// Whether new sessions keep their temp files in a folder of their own, and how the cleanup treats them
// (domain/session-temp.ts). chmod 600.
export const AGENT_TEMP_FILE = path.join(COCKPIT_HOME, 'agent-temp.json')
// What the temp cleanup moved, restored and deleted, one JSON line each (domain/temp-cleanup.ts TempLogEntry). chmod 600.
export const AGENT_TEMP_LOG_FILE = path.join(COCKPIT_HOME, 'agent-temp-log.jsonl')
// What waits for a place: messages for stopped sessions, and sessions to start (kept-rows.ts). chmod 600.
export const WAITING_MESSAGES_FILE = path.join(COCKPIT_HOME, 'waiting-messages.json')
// Which messages in a session's chat the cockpit wrote (cockpit-message-store.ts). chmod 700.
export const COCKPIT_MESSAGES_DIR = path.join(COCKPIT_HOME, 'cockpit-messages')
// Files of any type attached to chat messages, one folder per session (chat-files.ts). chmod 700.
export const CHAT_FILES_DIR = path.join(COCKPIT_HOME, 'chat-files')
/** The reads of a task's steps that went with a session's messages (steps-read-store.ts). */
export const STEPS_READ_DIR = path.join(COCKPIT_HOME, 'steps-reads')
export const WAITING_STARTS_FILE = path.join(COCKPIT_HOME, 'waiting-starts.json')
// Remote access through tailscale serve (remote-access.ts): allowed origins and users. chmod 600.
export const REMOTE_FILE = path.join(COCKPIT_HOME, 'remote.json')
export const ACCOUNT_FILE = path.join(COCKPIT_HOME, 'account')     // { url, email, session } chmod 600 — the EML account's session (account.ts)
/** The EML account service; the dev cockpit points EML_ACCOUNT_URL at a locally started one. */
export const ACCOUNT_URL = (process.env.EML_ACCOUNT_URL || 'https://account.eml-cockpit.com').replace(/\/+$/, '')
// EML client config the session hooks read (brain URL + token of this boot).
export const EML_HOOK_DIR = path.join(COCKPIT_HOME, 'eml')
// Per brain space (brain-space.ts): the files a space's sessions start with —
// mcp.json + settings.json under claude-config/spaces/<id>/, the EML hook
// config (with its logs/ and state/) under eml/spaces/<id>/.
export const spaceConfigDir = (spaceId: string) => path.join(CONFIG_DIR, 'spaces', spaceId)
export const spaceEmlDir = (spaceId: string) => path.join(EML_HOOK_DIR, 'spaces', spaceId)
// Pre-spaces locations of those files (one brain per home); removed on boot.
export const LEGACY_EML_HOOK_CONFIG = path.join(EML_HOOK_DIR, 'config')
// The turn-state hook's config (URL + per-boot token) for Claude Code — written by
// the Claude provider, named in every space's settings.json.
export const CLAUDE_TURN_HOOK_CONFIG = path.join(CONFIG_DIR, 'turn-hook.json')
// Worker requests as files, for sessions whose sandbox has no network (spawn-inbox.ts).
export const SPAWN_INBOX_DIR = path.join(COCKPIT_HOME, 'spawn-inbox')
// What an outside service presents to send a session a message (message-token.ts).
export const MESSAGE_TOKEN_FILE = path.join(COCKPIT_HOME, 'message-token')
// Jobs and their runs: what the cockpit wakes sessions for on a schedule (job-store.ts).
export const JOBS_FILE = path.join(COCKPIT_HOME, 'jobs.json')
// The reports of the migration of the jobs of before brain schema 24, one per run, next to the backup of jobs.json.
export const JOBS_MIGRATION_REPORT_FILE = path.join(COCKPIT_HOME, 'jobs-migration-report.md')
// Web push: the server's key pair and the devices that subscribed (push-store.ts).
export const PUSH_FILE = path.join(COCKPIT_HOME, 'push.json')
// The channel bridge's own folder: its database, its tokens and the accounts it watches.
export const CHANNEL_BRIDGE_HOME = path.join(COCKPIT_HOME, 'channel-bridge')
// The mailboxes the bridge watches; without this file the bridge does not start.
export const CHANNEL_BRIDGE_ACCOUNTS_FILE = path.join(CHANNEL_BRIDGE_HOME, 'accounts.json')
// One token per space for the channel bridge's /v1 requests (job-tokens.ts): <dir>/<brain id>.
export const JOB_TOKENS_DIR = path.join(COCKPIT_HOME, 'job-tokens')
// The user's own plugins and what they need: custom MCP servers (custom.json); owner-only.
export const PLUGINS_HOME = path.join(COCKPIT_HOME, 'plugins')
export const CUSTOM_PLUGINS_FILE = path.join(PLUGINS_HOME, 'custom.json')
// v0.17 task runs: the home of a task's files when its project has no folder of its own.
export const TASKS_DIR = path.join(COCKPIT_HOME, 'tasks')
// Cockpit folders: made for brain projects that have no folder of their own
// ("Start session" without picking one): <COCKPIT_FOLDERS_DIR>/<brain id>.
// The directory keeps its pre-0.17.4 name "workspaces" so existing projects
// keep their paths.
export const COCKPIT_FOLDERS_DIR = path.join(COCKPIT_HOME, 'workspaces')
