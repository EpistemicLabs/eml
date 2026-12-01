/** What the cockpit adds to a prompt: there at once, or after a read. */
export type PromptAddition = string | null | Promise<string | null>

/**
 * Keeps prompts in the order they were sent while what the cockpit adds to one is still being read. A prompt with
 * nothing to wait for, and none ahead of it, goes at once.
 */
export class PromptOrder {
  private tail: Promise<void> | null = null

  send(added: PromptAddition, push: (added: string | null) => void): void {
    if (!this.tail && !(added instanceof Promise)) return push(added)
    // A read that failed takes nothing from the prompt but its addition.
    const ready = Promise.resolve(added).catch(() => null)
    const turn = (this.tail ?? Promise.resolve()).then(async () => push(await ready)).catch(() => {})
    this.tail = turn
    void turn.then(() => { if (this.tail === turn) this.tail = null })
  }

  /** Once every prompt sent so far is on its way: a stop must reach the turn the last one starts. */
  async settled(): Promise<void> {
    while (this.tail) await this.tail
  }
}
