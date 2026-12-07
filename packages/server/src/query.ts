/** The query parameters of a request, by name. */
export type Query = Record<string, string | undefined>

/**
 * The query string of a request URL as form encoding defines it (what URLSearchParams writes):
 * a + is a space, an = inside a value stays, the last of a repeated name wins.
 */
export function parseQuery(url: string | undefined): Query {
  if (!url) return {}
  const idx = url.indexOf('?')
  if (idx === -1) return {}
  const params: Query = {}
  for (const [k, v] of new URLSearchParams(url.slice(idx + 1))) params[k] = v
  return params
}
