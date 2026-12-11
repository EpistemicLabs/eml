/**
 * What differs between the operating systems the host runs on, behind one port.
 * Code outside the
 * adapters asks the platform and never checks `process.platform` itself — a
 * test keeps it that way (tests/platform.test.ts).
 *
 * Domain layer: the interface only. Adapters live in infrastructure/platform/;
 * a method joins it when some code needs that difference, not before.
 */

import type { SessionMemory } from './session-memory.js'

export type PlatformOs = 'darwin' | 'linux' | 'win32'

export interface Platform {
  readonly os: PlatformOs

  /** An executable's file name: `codex` → `codex.exe` on Windows. */
  exe(name: string): string

  /**
   * The platform part of an agent CLI's release name: `darwin-arm64`,
   * `linux-x64`, `win32-x64`. `musl`: say `linux-x64-musl` on a musl Linux.
   */
  runtimeKey(opts?: { musl?: boolean }): string

  /** Free memory in bytes; null where the system's number says little (macOS counts file cache as used). */
  freeMemory(): number | null

  /** The memory ceilings of sessions (session-memory.ts); `service`: the host runs as the autostart service. */
  sessionMemory(opts: { service: boolean; log: (line: string) => void }): SessionMemory

  /** Variables a session inherits from the host on top of the common ones (pty-bridge.ts). */
  readonly sessionEnvKeys: readonly string[]
  /**
   * Where the sessions of the cockpit home `home` keep their own temp folders (domain/session-temp.ts), one folder per
   * home: Linux under the user's cache folder, macOS and Windows inside the system's temp space, which the OS cleans.
   */
  sessionTempRoot(home: string): string
  /**
   * What the temp cleanup (domain/temp-cleanup.ts) needs of the OS to move and delete those folders; null where the
   * folders sit in the system's temp space, which the OS cleans (macOS, Windows): there the cockpit only reports.
   */
  readonly tempCleanup: TempCleanupOs | null
  /** The LANG a session gets when the host has no locale at all; null: none needed. */
  readonly fallbackLang: string | null
  /** The user's own shell as their terminal app starts it (the Shell plugin). */
  userShell(): { bin: string; args: string[] }

  /** Open a URL in the user's browser, best-effort (no browser: nothing happens). */
  openUrl(url: string): void
  /** Show a file in the OS file manager (selected where the OS can). */
  revealFile(file: string): Promise<void>

  /**
   * Point the directory link `link` at the directory `target`, replacing what
   * is there: macOS, Linux a relative symlink swapped in by one atomic rename;
   * Windows a junction (no admin rights needed), removed and created anew.
   */
  switchDirLink(target: string, link: string): void
  /** Whether a file can be linked without admin rights (Windows: no — see ManagedRuntime.bin). */
  readonly linksFiles: boolean

  /** The least environment a downloaded binary needs to start: system paths, the user's home, temp. */
  minimalEnv(): Record<string, string>
  /** The system's tar (macOS, Linux, Windows 10 and later ship one). */
  tarBin(): string

  /** How to run npm: the program and the arguments before npm's own. */
  npm(): { program: string; args: string[] }
  /** Folders a host started by a service (minimal PATH) still searches for tools such as gh. */
  readonly toolDirs: readonly string[]

  /** Check a downloaded binary's code signature, where the OS has one; elsewhere the checksum is the check. */
  verifyCodeSignature(bin: string, teamId: string, publisher: string): Promise<void>

  /** The TCP ports the user's processes listen on (the Worktrees plugin); null where the host cannot tell. */
  listeningPorts(): Promise<ListeningPort[] | null>
}

export interface TempCleanupOs {
  /**
   * The folders right below `root` that a process of this user works in, holds a file open in, or has its temp
   * variables (TMPDIR, CLAUDE_CODE_TMPDIR) point into; null when the OS could not be asked.
   */
  inUse(root: string): Promise<Set<string> | null>
  /** Remove a folder and all in it for good, never following a link and never leaving its file system. */
  remove(dir: string): Promise<void>
}

export interface ListeningPort {
  port: number
  /** The address it listens on: 127.0.0.1, ::1, * … */
  address: string
  pid: number
  command: string
  /** The process's working folder; null when it could not be read. */
  cwd: string | null
  /** When the process started; null when it could not be read. */
  startedAt: string | null
  /** The full command line, as the OS reports it (may hold secrets: redact before showing it). */
  commandLine: string | null
  /** Resident memory in bytes; null when it could not be read. */
  memory: number | null
  /** Its parent, the parent's parent … up to the first process; empty when unknown. */
  ancestors: number[]
}
