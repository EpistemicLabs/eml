import { homeSpaceRuntime } from '../../src/domain/agent-runtime.js'
import type { FolderSet } from '../../src/domain/folder-set.js'

/**
 * A fake space with the runtime every space has (agent-runtime.ts): its login's ('home'), following the space's
 * login and login problem as they are now, or the own runtime given. The home runtime is the domain's own
 * (homeSpaceRuntime), which reads no paths, so the home a test sets before it loads the modules is still the one they read.
 */
export function withRuntime<S extends { login: FolderSet; loginProblem: string | null }>(space: S, own?: object | null): S & { runtime: object } {
  const home = homeSpaceRuntime(space)
  return Object.assign(space, { runtime: own ? { kind: 'own' as const, ...own } : home })
}
