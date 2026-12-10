import { createHash } from 'node:crypto'
import * as path from 'node:path'
import { PROVIDER_IDS, type ProviderId } from '../../src/domain/agent-provider.js'
import type { AgentRecordV2 } from '../../src/domain/agent-runtime.js'
import {
  accountFolderOf,
  migratedChoices,
  type HomeSession,
  type HomeSpace,
  type MigrationAccount,
  type MigrationHome,
  type MigrationOp,
  type MigrationPlan,
  type MovedAccount,
} from '../../src/domain/runtime-migration.js'
import type { SpaceUse } from '../../src/domain/space-use.js'
import { OWN, accountName, type Subscription } from '../../src/domain/subscription.js'

// The planner of v0.28.0-alpha.1's step to account folders, as that version shipped it. This version plans no such
// step any more (domain/runtime-migration.ts planSubscriptionFolders replaced it), but it still resumes and undoes the
// runs alpha.1 left: the tests make those runs with this planner, so they hold the ops alpha.1 wrote.

type BrowserProvider = 'claude' | 'codex'
const BROWSER_CLIS: BrowserProvider[] = ['claude', 'codex']

const STEP_BUCKETS = ['subscription', 'account-folder', 'mkdir', 'main-folder', 'copy-config', 'move-session', 'record', 'space-use', 'ledger'] as const

/**
 * The step to subscriptions per space, planned from the home as it is (application/runtime-migration.ts applies it):
 * every browser sign-in an agent (v2 record) keeps in its main folder, or in a login's folder one of its spaces ran on,
 * moves by rename into agents/<id>/accounts/<sub>/<cli>-config, with every chat in it; the agent gets a fresh main
 * folder (its user config copied, never a credential), which serves its setup-token and API spaces only. Each space
 * that has no choice yet gets one per CLI.
 *
 * What moves is read from the record and the spaces' choices: an account of the record whose folder is the main folder
 * or a login's, and, for a space without a choice whose agent ran a CLI on its own sign-in, the folder that space ran
 * in. Only then is the CLI asked who is signed in there (`probe`): an account it names becomes a subscription (one
 * there by email is reused); one it can't name (no answer, no email) is moved anyway under a placeholder subscription
 * named at the next sign-in; none leaves the folder as it is. The fresh main folder is never probed: on macOS it still
 * answers through the keychain entry of the folder that left. A folder another agent has is not moved: the space gets
 * the same subscription with an empty account folder, to sign in once. An account folder that is there already takes
 * the chats; the old sign-in stays in the main folder, unused.
 *
 * Chats of the agent's spaces end up in the folder their choice names: those that ran in a moved folder and run on a
 * setup-token, an API or nothing go back to the fresh main folder.
 */
export function planSpaceSubscriptions(
  home: MigrationHome,
  subscriptions: Subscription[],
  probe: (cli: BrowserProvider, folder: string) => MigrationAccount | null | undefined,
  since: string,
): MigrationPlan {
  const buckets = new Map<string, MigrationOp[]>(STEP_BUCKETS.map((b) => [b, []]))
  const push = (op: MigrationOp) => buckets.get(op.op)!.push(op)
  const known = new Map(subscriptions.map((sub) => [sub.id, sub]))
  const held = new Map(home.held.map((h) => [h.space, h]))
  const existing = new Set(home.existing)
  const mainSpace = home.spaces.find((space) => space.main)?.id
  const notes: string[] = []
  const accounts: MovedAccount[] = []
  const owners = new Map<string, string>()
  for (const { record } of home.agents) {
    if (record?.version !== 2) continue
    for (const cli of PROVIDER_IDS) {
      for (const { configDir } of [...Object.values(record.accounts?.[cli] ?? {}), ...(record.harnesses[cli] ? [record.harnesses[cli]] : [])]) {
        if (!owners.has(configDir)) owners.set(configDir, record.agentId)
      }
    }
  }
  const loginFolder = (cli: ProviderId, dir: string) => home.logins.some((login) => login.configDirs[cli] === dir)
  const subscriptionFor = (cli: BrowserProvider, folder: string, account: MigrationAccount | undefined): Subscription => {
    const email = account?.email?.toLowerCase() ?? null
    const id = 'sub-' + createHash('sha256').update(`${cli}:${email ?? folder}`).digest('hex').slice(0, 12)
    const previous = [...known.values()].find((sub) => sub.cli === cli && sub.kind === 'signin' && (sub.id === id || (email !== null && sub.who?.toLowerCase() === email)))
    if (previous) return previous
    const named = accountName(cli, account ?? null)
    const subscription: Subscription = { id, cli, kind: 'signin', label: named.label, who: named.who, name: named.name, since }
    known.set(id, subscription)
    push({ op: 'subscription', subscription })
    return subscription
  }

  /** Folders renamed by this plan, of every agent: where their content is once the renames ran. */
  const renamed = new Map<string, string>()
  const where = (dir: string) => renamed.get(dir) ?? dir
  const stepped = new Set(home.stepped ?? [])
  // First every agent's account folders, so that a chat is read where any agent's rename put its folder.
  const planned = home.agents.flatMap((homeAgent) => {
    const record = homeAgent.record
    if (record?.version !== 2) return []
    const id = record.agentId
    const spaces = home.spaces.filter((space) => space.agent === id && !space.onboarding)
    const nextAccounts: NonNullable<AgentRecordV2['accounts']> = Object.fromEntries(Object.entries(record.accounts ?? {}).map(([cli, map]) => [cli, { ...map }]))
    const harnesses = { ...record.harnesses }
    /** The choice each space without one gets, and the folder its chats are in now per CLI. */
    const chosen = new Map<string, SpaceUse>()
    const sourceOf = (space: HomeSpace, cli: ProviderId, session?: HomeSession): string | undefined => {
      const main = record.harnesses[cli]?.configDir
      if (space.use) {
        const sub = space.use[cli]
        return (sub ? record.accounts?.[cli]?.[sub]?.configDir : undefined) ?? main
      }
      // After the step a space without a choice runs on the agent's record: in its main folder.
      if (stepped.has(id)) return main
      const heldSpace = held.get(space.id)
      const loginId = heldSpace?.logins[1] ?? space.login ?? home.defaultLogin
      const alternate = heldSpace || (loginId !== record.login && loginFolder(cli, main ?? '')) ? home.logins.find((login) => login.id === (session?.loginId ?? loginId)) : undefined
      return alternate?.configDirs[cli] ?? main
    }

    for (const cli of BROWSER_CLIS) {
      const main = record.harnesses[cli]?.configDir
      if (!main) continue
      // The folders whose sign-in moves, with the subscription each becomes.
      const sources = new Map<string, string>()
      for (const [sub, { configDir }] of Object.entries(record.accounts?.[cli] ?? {})) {
        if (configDir === main || loginFolder(cli, configDir)) sources.set(configDir, sub)
      }
      for (const space of spaces) {
        if (space.use) continue
        const use = chosen.get(space.id) ?? { claude: null, codex: null, qwen: null }
        chosen.set(space.id, use)
        const heldSpace = held.get(space.id)
        const loginId = heldSpace?.logins[1] ?? space.login ?? home.defaultLogin
        const alternate = !stepped.has(id) && (heldSpace || (loginId !== record.login && loginFolder(cli, main)))
        const legacy = alternate ? migratedChoices(home.choices, loginId).use : record.use
        const selected = legacy[cli]
        const folder = sourceOf(space, cli)
        if (selected && selected !== OWN && known.get(selected)?.cli === cli) { use[cli] = selected; continue }
        // Once the step ran for the agent, its main folder is fresh: on macOS it would still answer through the
        // keychain entry of the folder that left. The space runs on nothing until one is picked.
        if (selected !== OWN || !folder || stepped.has(id)) continue
        const adopted = sources.get(folder)
        if (adopted) { use[cli] = adopted; continue }
        const account = probe(cli, folder)
        if (account === null) continue
        const subscription = subscriptionFor(cli, folder, account)
        sources.set(folder, subscription.id)
        use[cli] = subscription.id
      }
      for (const [folder, sub] of sources) {
        const target = accountFolderOf(home.agentsDir, id, sub, cli)
        if (folder === target) continue
        const name = known.get(sub)?.name ?? sub
        const entry = { agent: id, agentName: homeAgent.name, cli, subscription: sub, name, from: folder, to: target }
        nextAccounts[cli] = { ...nextAccounts[cli], [sub]: { configDir: target } }
        if (owners.has(folder) && owners.get(folder) !== id) {
          if (!existing.has(target)) push({ op: 'mkdir', agent: id, provider: cli, dir: target })
          accounts.push({ ...entry, moved: false, signInNeeded: true })
          notes.push(`${homeAgent.name}: the ${cli === 'claude' ? 'Claude Code' : 'Codex'} folder ${folder} belongs to agent "${owners.get(folder)}"; sign in once more to “${name}”.`)
          continue
        }
        if (existing.has(target)) {
          accounts.push({ ...entry, moved: false, signInNeeded: false })
          notes.push(`${homeAgent.name}: the account folder ${target} is there already; the chats move there, and the old sign-in stays in its main folder, unused.`)
          continue
        }
        push({ op: 'account-folder', agent: id, provider: cli, subscription: sub, from: folder, to: target })
        renamed.set(folder, target)
        accounts.push({ ...entry, moved: true, signInNeeded: cli === 'claude' && home.os === 'darwin' })
        if (folder === main) {
          const fresh = path.join(home.agentsDir, id, `${cli}-config`)
          push({ op: 'main-folder', agent: id, provider: cli, dir: fresh, account: target })
          push({ op: 'copy-config', provider: cli, from: target, to: fresh })
          harnesses[cli] = { configDir: fresh }
        }
      }
    }
    return [{ record, spaces, chosen, nextAccounts, harnesses, sourceOf }]
  })

  // Then every chat of each agent's spaces to the folder its space's choice names, read where the renames put it.
  for (const { record, spaces, chosen, nextAccounts, harnesses, sourceOf } of planned) {
    for (const space of spaces) {
      const use = space.use ?? chosen.get(space.id) ?? { claude: null, codex: null, qwen: null }
      const from: Partial<Record<ProviderId, string>> = {}
      const to: Partial<Record<ProviderId, string>> = {}
      for (const cli of PROVIDER_IDS) {
        const sub = use[cli]
        const target = (sub ? nextAccounts[cli]?.[sub]?.configDir : undefined) ?? harnesses[cli]?.configDir
        from[cli] = sourceOf(space, cli)
        to[cli] = target
        if (!target) continue
        for (const session of home.sessions.filter((item) => (item.spaceId ?? mainSpace) === space.id && item.provider === cli)) {
          const source = sourceOf(space, cli, session)
          if (source && where(source) !== target) push({ op: 'move-session', ...session, from: where(source), to: target })
          if (session.loginId !== null) push({ op: 'ledger', sessionId: session.sessionId, loginId: null })
        }
      }
      if (!space.use) push({ op: 'space-use', space: space.id, use, before: from, after: to })
    }
    const next: AgentRecordV2 = { ...record, harnesses, ...(Object.keys(nextAccounts).length > 0 ? { accounts: nextAccounts } : {}) }
    if (JSON.stringify(next) !== JSON.stringify(record)) push({ op: 'record', record: next })
  }

  return {
    ops: STEP_BUCKETS.flatMap((b) => buckets.get(b)!),
    agents: [], held: [], orphans: [], problems: [], waits: [], notes,
    ...(accounts.length > 0 ? { accounts } : {}),
  }
}

