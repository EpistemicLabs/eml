import { open, type FileHandle } from 'node:fs/promises'
import { vi } from 'vitest'

/** Counts the file handles opened for reading (each is checked with stat) and how many are still open. */
export async function trackHandles(probePath: string): Promise<{ opened(): number; open(): number; restore(): void }> {
  const probe = await open(probePath)
  const prototype = Object.getPrototypeOf(probe) as FileHandle
  await probe.close()
  const seen = new Set<FileHandle>()
  const original = prototype.stat
  const spy = vi.spyOn(prototype, 'stat').mockImplementation(function (this: FileHandle, ...args: Parameters<FileHandle['stat']>) {
    seen.add(this)
    return original.apply(this, args) as ReturnType<FileHandle['stat']>
  } as FileHandle['stat'])
  return {
    opened: () => seen.size,
    open: () => [...seen].filter((handle) => handle.fd !== -1).length,
    restore: () => spy.mockRestore(),
  }
}
