import type { SessionRuntime } from '../../src/domain/session-runtime.js'

/** A session runtime that does nothing: for a test that only needs a session to have started. */
export function idleRuntime(): SessionRuntime {
  const none = { state: 'none' as const, files: [], insertions: 0, deletions: 0 }
  return {
    send: () => {},
    interrupt: async () => {},
    answerPermission: () => {},
    setMode: async () => {},
    setModel: async () => {},
    setEffort: async () => {},
    stopAgent: async () => {},
    toolServers: async () => [],
    setToolServerEnabled: async () => {},
    reconnectToolServer: async () => {},
    signInToolServer: async () => null,
    finishToolServerSignIn: async () => {},
    previewFileRestore: async () => none,
    restoreFiles: async () => none,
    withdraw: async () => false,
    close: async () => {},
  }
}
