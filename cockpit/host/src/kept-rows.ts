import * as fs from 'node:fs'
import * as path from 'node:path'

/** What waited while the host was down for longer than this does not start any more: nobody expects it by then. */
export const KEPT_DOWN_MS = 24 * 60 * 60 * 1000

/**
 * A file of what waits in the line: a list, rewritten whole through a temporary file, owner-only. The host touches it
 * while it runs, so its age is how long the host was down. A file that cannot be parsed, or is that old, is set aside,
 * never overwritten; one that cannot be opened is left alone (`load` throws).
 */
export class KeptRows<T> {
  constructor(readonly file: string, private isRow: (row: unknown) => row is T, private log: (line: string) => void, private now: () => number = Date.now) {}

  load(): T[] {
    let raw: string
    let touched: number
    try {
      raw = fs.readFileSync(this.file, 'utf8')
      touched = fs.statSync(this.file).mtimeMs
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
    let rows: unknown
    try { rows = JSON.parse(raw) } catch { rows = null }
    // Never what the parser says: it quotes the text.
    if (!Array.isArray(rows)) return this.aside('unreadable', 'could not be read')
    if (rows.length > 0 && this.now() - touched > KEPT_DOWN_MS) return this.aside('old', `holds ${rows.length} from before the cockpit was down for more than a day`)
    return rows.filter(this.isRow)
  }

  save(rows: readonly T[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(rows, null, 2), { mode: 0o600 })
    fs.renameSync(`${this.file}.tmp`, this.file)
  }

  /** The host runs: what waits here is not old. */
  touch(): void {
    const at = new Date(this.now())
    try { fs.utimesSync(this.file, at, at) } catch { /* nothing kept yet */ }
  }

  private aside(kind: string, why: string): T[] {
    const aside = `${this.file}.${kind}-${this.now()}`
    fs.renameSync(this.file, aside)
    this.log(`[line] ${path.basename(this.file)} ${why}: set aside as ${path.basename(aside)}`)
    return []
  }
}
