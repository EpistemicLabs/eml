import type { AccountState } from '@engramprotocol/channel-bridge-sdk'

/** WhatsApp's keys of a linked device, as WhatsApp's library keeps them. `me` is set once the device is linked. */
export type WhatsAppCreds = Record<string, unknown> & { me?: { id: string; lid?: string } | null; advSecretKey?: string }

/** The signal keys by type and id; a value of null or undefined deletes the key. */
export type WhatsAppKeys = Record<string, Record<string, unknown>>

/**
 * The keys of one account on its account state: the creds under `creds`, each signal key under `key:<type>:<id>`.
 * Nothing of it is ever logged.
 */
export interface WhatsAppAuth {
  /** null before a link attempt made any. */
  creds: WhatsAppCreds | null
  saveCreds(creds: WhatsAppCreds): Promise<void>
  readonly keys: {
    get(type: string, ids: readonly string[]): Promise<Record<string, unknown>>
    /** One transaction of the library: all of it is written, or none. */
    set(data: WhatsAppKeys): Promise<void>
  }
  /** Deletes everything the account keeps. */
  clear(): Promise<void>
}

const CREDS = 'creds'
const keyName = (type: string, id: string) => `key:${type}:${id}`

/** Whether the keys belong to a linked device. WhatsApp leaves `registered` false after a QR link, so only `me` tells. */
export function isLinked(creds: Pick<WhatsAppCreds, 'me'> | null): boolean {
  return Boolean(creds?.me)
}

export async function loadWhatsAppAuth(state: AccountState): Promise<WhatsAppAuth> {
  const stored = (await state.get([CREDS]))[CREDS]
  const auth: WhatsAppAuth = {
    creds: stored ? credsOf(decode(stored)) : null,
    async saveCreds(creds) {
      await state.set({ [CREDS]: encode(creds) })
      auth.creds = creds
    },
    keys: {
      async get(type, ids) {
        const found = await state.get(ids.map((id) => keyName(type, id)))
        const values: Record<string, unknown> = {}
        for (const id of ids) {
          const value = found[keyName(type, id)]
          if (value !== undefined) values[id] = decode(value)
        }
        return values
      },
      async set(data) {
        const entries: Record<string, Uint8Array | null> = {}
        for (const [type, values] of Object.entries(data)) {
          for (const [id, value] of Object.entries(values)) entries[keyName(type, id)] = value === null || value === undefined ? null : encode(value)
        }
        await state.set(entries)
      },
    },
    async clear() {
      await state.clear()
      auth.creds = null
    },
  }
  return auth
}

/** Stored creds are an object this module wrote; anything else counts as none. */
function credsOf(value: unknown): WhatsAppCreds | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as WhatsAppCreds) : null
}

/** JSON in which bytes stay bytes: a Buffer or Uint8Array is written as `{ type: 'Buffer', data: <base64> }`. */
function encode(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value, (_key, item: unknown) => {
    if (item instanceof Uint8Array) return { type: 'Buffer', data: Buffer.from(item).toString('base64') }
    // JSON.stringify turns a Buffer into { type: 'Buffer', data: number[] } before the replacer sees it.
    if (isBufferJson(item) && Array.isArray(item.data)) return { type: 'Buffer', data: Buffer.from(item.data).toString('base64') }
    return item
  }))
}

function decode(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes), (_key, item: unknown) => (isBufferJson(item) && typeof item.data === 'string' ? Buffer.from(item.data, 'base64') : item))
}

function isBufferJson(item: unknown): item is { type: 'Buffer'; data: unknown } {
  return item !== null && typeof item === 'object' && (item as { type?: unknown }).type === 'Buffer' && 'data' in item
}
