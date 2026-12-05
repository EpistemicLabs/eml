// What the cockpit's own rehype steps share: the HAST node as they read and write it, and the name a step must carry.

/** A HAST node as the cockpit's rehype steps read and write it. */
export type HastNode = { type: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[]; value?: string };

/**
 * The attacher, named after its step and the input it was made for. Streamdown reuses one processor for every render
 * whose plugins have the same function names, so a step made for other input must have another name: otherwise one
 * message would be rendered with what another message's step was made for.
 */
export function namedStep<T extends (...args: never[]) => unknown>(attacher: T, step: string, input: unknown): T {
  Object.defineProperty(attacher, 'name', { value: `${step} ${typeof input === 'string' ? input : JSON.stringify(input)}` });
  return attacher;
}
