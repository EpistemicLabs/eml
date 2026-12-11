/** The value as a plain JSON object, or null for anything else (an array, null, a scalar). */
export const asObject = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null)
