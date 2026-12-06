import type { ThreadFile } from '@engramprotocol/channel-bridge-sdk'
import type { NewFile } from './thread-store'

/** Where the files of chat messages are kept, owner-only. */
export interface MediaFiles {
  save(accountId: string, file: ThreadFile): Promise<NewFile>
  /** The file's bytes; null when it is gone. */
  read(path: string): Promise<Uint8Array | null>
  /** Every file saved before the time. */
  list(before: string): Promise<string[]>
  remove(path: string): Promise<void>
  /** Removes the files of every account not listed. */
  keepOnly(accountIds: readonly string[]): Promise<void>
}
