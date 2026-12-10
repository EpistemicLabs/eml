import { PROVIDER_IDS, type ProviderId } from './agent-provider.js'
import { SUBSCRIPTION_ID } from './subscription.js'

/** The subscription each CLI runs on in one space. Null means no selection. */
export type SpaceUse = Record<ProviderId, string | null>

/** An absent selection leaves older homes on the agent's stored choice until migration. */
export function parseSpaceUse(raw: unknown): SpaceUse | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const values = raw as Record<string, unknown>
  return Object.fromEntries(PROVIDER_IDS.map((provider) => {
    const id = values[provider]
    return [provider, typeof id === 'string' && SUBSCRIPTION_ID.test(id) ? id : null]
  })) as SpaceUse
}
