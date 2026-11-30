import type { InLine, LinePlace, LineRoom, LineRow } from '../domain/waiting-line.js'
import { placesByTask } from '../domain/waiting-line.js'

export interface LineViewDeps {
  list(): InLine[]
  room(): LineRoom
  /** The task's name as people read it; null when it is not known. */
  taskName(taskId: string): string | null
  /** The title of a queued start or of a session, by the entry's key. */
  title(key: string): string | null
  /** Read the board again, when a page looks at it; false when it could not be read. */
  refresh(): Promise<boolean>
}

/** The waiting line (application/start-line.ts) as the board and Settings show it. */
export class LineView {
  private shown = ''

  constructor(private deps: LineViewDeps) {}

  /** Where each task stands, read once for a whole board; the room is asked only when something waits. */
  places(): ReadonlyMap<string, LinePlace> {
    const line = this.deps.list()
    return line.length === 0 ? new Map() : placesByTask(line, this.deps.room())
  }

  rows(): LineRoom & { waiting: LineRow[] } {
    return {
      ...this.deps.room(),
      waiting: this.deps.list().map(({ key, kind, taskId }) => ({ key, kind, name: (taskId ? this.deps.taskName(taskId) : null) ?? this.deps.title(key) })),
    }
  }

  /** The board is read again when what it says of the line changed; tried again when that failed. */
  async check(): Promise<void> {
    const line = this.deps.list()
    const now = line.length === 0 ? '' : JSON.stringify([line.map((one) => one.key), this.deps.room()])
    if (now !== this.shown && await this.deps.refresh()) this.shown = now
  }
}
