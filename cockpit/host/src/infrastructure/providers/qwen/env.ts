import type { Platform } from '../../../domain/platform.js'
import { platform } from '../../platform/index.js'

/**
 * The environment a Qwen Code process starts with, in a terminal and in the chat alike (LaunchSpec.envOnly; the host
 * narrows what it builds to it, domain/agent-provider.ts confineEnv). Qwen Code hands its whole environment to every
 * stdio MCP server it starts (it takes out only its own internal tokens), and no setting narrows that; so the
 * process gets only the names below, each with the reason it is there. Anything else the host or the session would
 * add (the host's own environment, another CLI's variables, a variable added to every session later) stays out
 * until it is named here.
 */

/** What Qwen Code needs of the system. A stdio server it starts keeps these: they hold nothing of the session. */
export const QWEN_SYSTEM_ENV: Readonly<Record<string, string>> = {
  PATH: 'finds node, git and the tools its shell commands run',
  HOME: 'the user\'s home, which Qwen Code and the tools it runs resolve paths against',
  USER: 'who runs it, for tools that ask',
  LOGNAME: 'the same, for tools that ask by this name',
  SHELL: 'the user\'s shell, which its shell tool runs commands in',
  TMPDIR: 'its temp folder: the agent\'s own (shared.ts agentTempEnv) or the session\'s (application/session-temp.ts)',
  TMP: 'the same, for tools that read this name',
  TEMP: 'the same, for tools that read this name',
  TZ: 'the user\'s time zone',
  LANG: 'the locale; the host sets a UTF-8 one when it has none (pty-bridge.ts baseAgentEnv)',
  LANGUAGE: 'the locale\'s language list',
  LC_ALL: 'the locale, over every other locale variable',
  LC_CTYPE: 'the character set',
  LC_MESSAGES: 'the language of messages',
  SSL_CERT_FILE: 'a company\'s certificate bundle, to reach the model endpoint',
  SSL_CERT_DIR: 'the same as a folder',
  NODE_EXTRA_CA_CERTS: 'the same for node, which Qwen Code runs on',
  HTTP_PROXY: 'the proxy to reach the model endpoint',
  HTTPS_PROXY: 'the same for https',
  NO_PROXY: 'what goes around the proxy (the host\'s own endpoints on 127.0.0.1)',
  http_proxy: 'HTTP_PROXY as some tools spell it',
  https_proxy: 'HTTPS_PROXY as some tools spell it',
  no_proxy: 'NO_PROXY as some tools spell it',
  TERM: 'how the terminal draws (pty-bridge.ts)',
  COLORTERM: 'the same: true colour',
  FORCE_COLOR: 'the same: colour without asking the terminal',
  COLORFGBG: 'the same: a dark or light background',
}

/**
 * Qwen Code's own and the session's. The process needs them; a stdio server Qwen Code starts gets each of them
 * blanked unless its entry names it (plugin-servers.ts), so nothing of the session reaches it.
 */
export const QWEN_SESSION_ENV: Readonly<Record<string, string>> = {
  QWEN_HOME: 'its config folder: settings.json, the chats, its own state (the login\'s or the agent\'s own)',
  QWEN_CODE_SYSTEM_SETTINGS_PATH: 'the space\'s system settings file, with the skills switched off in the space (system-settings.ts)',
  QWEN_CODE_SYSTEM_DEFAULTS_PATH: 'the machine\'s system defaults, which Qwen Code would look for beside the space\'s settings file otherwise (system-settings.ts)',
  OPENAI_BASE_URL: 'the model endpoint of the login (settings.ts)',
  OPENAI_MODEL: 'the model set for it',
  OPENAI_API_KEY: 'the endpoint\'s key, when it has one',
  COCKPIT_MCP_TOKEN: 'the space\'s per-boot MCP token, which Qwen Code sends as a header to the host\'s brain and cockpit endpoints (settings.json expands it)',
  COCKPIT_SESSION_ID: 'the session\'s id: the same headers, and the turn and task hooks name the session by it (turn-hook.ts, task-hook.ts)',
  COCKPIT_SESSION_ADDRESS: 'its address, which it names when it messages another session (session-message-cli.ts)',
  COCKPIT_URL: 'the host, which the task hook and the cockpit\'s CLIs below ask (task-hook.ts, host-request.ts)',
  COCKPIT_SPAWN_TOKEN: 'the per-boot token those send the host',
  COCKPIT_SPAWN_DIR: 'where a request goes when the session cannot reach the host (spawn-inbox.ts)',
  COCKPIT_TASKS_DIR: 'the home of a task\'s files (skill task-run)',
  COCKPIT_HOME: 'the cockpit\'s home, for the diagnostics (diagnose-cli.ts)',
  COCKPIT_TITLE_JS: 'the CLI the session names itself with (session-greeting.ts)',
  COCKPIT_MESSAGE_JS: 'the CLI that sends a message to a stopped session (session-message-cli.ts)',
  COCKPIT_SESSIONS_JS: 'the CLI that finds a session by what the user calls it (session-directory-cli.ts)',
  COCKPIT_SCHEDULE_JS: 'the schedule CLI (skill schedule)',
  COCKPIT_DIAGNOSE_JS: 'the diagnostics CLI (skill report-issue)',
  EML_HOOK_CONFIG: 'the space\'s EML hook config, which the EML hooks read (shared.ts EML_HOOK_CONFIG_ENV)',
  EML_MISSION_SCOPE: 'the session\'s mission, whose notes and mission block the EML hooks show',
  NODE_OPTIONS: 'the heap cap the cockpit sets for the session\'s Qwen Code (session-limits.ts), not for the servers it starts',
}

/** Every name a Qwen Code process may get on every system. */
export const QWEN_ENV: readonly string[] = [...Object.keys(QWEN_SYSTEM_ENV), ...Object.keys(QWEN_SESSION_ENV)]

/**
 * Every name a Qwen Code process may get here: QWEN_ENV and what the platform hands every session of the system's
 * (Platform.sessionEnvKeys: on Windows SystemRoot, without which node fails at crypto and DNS, the user's folders,
 * the shell, temp). A stdio server it starts keeps these too: they hold nothing of the session.
 */
export function qwenEnv(os: Pick<Platform, 'sessionEnvKeys'> = platform): readonly string[] {
  return [...new Set([...QWEN_ENV, ...os.sessionEnvKeys])]
}

/**
 * What a stdio server's entry sets so that it inherits nothing of the session from Qwen Code. Each name is set to ''
 * rather than left out: Qwen Code (0.29) starts a stdio server with its own environment, less its internal tokens,
 * overlaid by the entry's env, so a name the entry leaves out is inherited with the session's value.
 */
export function blankedSessionEnv(): Record<string, string> {
  return Object.fromEntries(Object.keys(QWEN_SESSION_ENV).map((name) => [name, '']))
}
