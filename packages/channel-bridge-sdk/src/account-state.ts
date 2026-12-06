/**
 * What one account keeps between starts, by key: a chat channel's sign-in keys. The bridge stores it owner-only and
 * never logs it. A `set` is all or nothing: after a failure none of its entries is written.
 */
export interface AccountState {
  /** The values of those of the keys that are set. */
  get(keys: readonly string[]): Promise<Record<string, Uint8Array>>
  /** Writes every entry at once; `null` deletes the key. */
  set(entries: Readonly<Record<string, Uint8Array | null>>): Promise<void>
  /** Deletes everything the account keeps. */
  clear(): Promise<void>
}
