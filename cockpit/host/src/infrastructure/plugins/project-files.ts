import * as fs from 'node:fs'

/**
 * A project's file is untrusted input: its text is read only when it is a plain file (no symlink, directory, FIFO or
 * device) of at most `maxBytes`. It is opened without following a link and without waiting for a writer, and read no
 * further than the cap. Anything else, or a file that cannot be read, gives null.
 */
export function readProjectFile(file: string, maxBytes: number): string | null {
  let fd: number | null = null
  try {
    if (!fs.lstatSync(file).isFile()) return null
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0))
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.size > maxBytes) return null
    const buffer = Buffer.alloc(opened.size)
    const read = fs.readSync(fd, buffer, 0, opened.size, 0)
    return buffer.toString('utf8', 0, read)
  } catch {
    return null
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }
}
