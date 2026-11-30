import { inOrder, type InLine } from '../domain/waiting-line.js'
import type { Place } from './start-line.js'
import type { AnswerWake, AnswerWakeOutcome } from './wake-for-answer.js'

export interface WaitingAnswersDeps {
  take(one: InLine): Place | null
  /** Hand the answer over (application/wake-for-answer.ts), with `place` for a session that does not run. */
  wake(wake: AnswerWake, place: () => Place | null): Promise<AnswerWakeOutcome>
  log: (line: string) => void
  now?: () => number
}

/**
 * The answers in threads that found no place: each keeps its turn in the line, one per task, the newest the bridge
 * asked with. In memory only: the bridge holds the answer and asks again, also after a restart, and is answered
 * delivered once a session has it.
 */
export class WaitingAnswers {
  private readonly waits = new Map<string, { wake: AnswerWake; since: number }>()
  private passing: Promise<void> | null = null
  private readonly now: () => number

  constructor(private deps: WaitingAnswersDeps) {
    this.now = deps.now ?? Date.now
  }

  async ask(wake: AnswerWake): Promise<AnswerWakeOutcome> {
    const since = this.waits.get(wake.taskId)?.since ?? this.now()
    let full = false
    const outcome = await this.deps.wake(wake, () => {
      const place = this.deps.take({ key: `answer:${wake.taskId}`, since, kind: 'answer' })
      full = place === null
      return place
    })
    // Anything but the lack of a place is the bridge's to try again: it holds nobody up.
    if (full && outcome === 'retry') this.waits.set(wake.taskId, { wake, since })
    else this.waits.delete(wake.taskId)
    return outcome
  }

  waiting(): InLine[] {
    return [...this.waits].map(([taskId, { since }]) => ({ key: `answer:${taskId}`, since, kind: 'answer' as const, taskId }))
  }

  /** Those whose turn may have come; a pass under way is joined. */
  tick(): Promise<void> {
    if (!this.passing) this.passing = this.pass().finally(() => { this.passing = null })
    return this.passing
  }

  private async pass(): Promise<void> {
    for (const { key } of inOrder(this.waiting())) {
      const taskId = key.slice('answer:'.length)
      const waits = this.waits.get(taskId)
      if (!waits) continue
      await this.ask(waits.wake).catch((err: Error) => {
        this.waits.delete(taskId)
        this.deps.log(`[line] an answer for ${taskId.slice(0, 8)} could not be handed over: ${err.message}`)
      })
    }
  }
}
