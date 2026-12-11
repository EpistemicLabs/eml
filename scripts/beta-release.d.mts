// The types of what scripts/beta-release.mjs exports, for the tests that import it (cockpit/host/tests/beta-release.test.ts).

/** The alpha tag a beta is cut from by default: the newest of X.Y.Z when the newest alpha base is X.Y.(Z+1). */
export function newestAlphaTag(tags: readonly string[]): string

/** Throws unless the tag is an existing alpha tag of a base below the newest alpha base. */
export function assertPromotable(alphaTag: string, tags: readonly string[]): void

/** The beta of an alpha tag: X.Y.Z-beta.M, M one above the highest beta tag of X.Y.Z. */
export function betaVersion(alphaTag: string, tags: readonly string[]): string

/** The highest beta tag below the version; null for the first beta. */
export function previousBetaTag(tags: readonly string[], version: string): string | null

/** What git and GitHub know about the repository, for resolveBeta. */
export interface Repo {
  commitOf(tag: string): string
  isAncestor(ancestor: string, descendant: string): boolean
  isPrerelease(tag: string): boolean
  hasFile(sha: string, file: string): boolean
}

/** The beta to build from the requested alpha tag (empty: the default); throws when that tag may not be promoted. */
export function resolveBeta(requested: string, tags: readonly string[], repo: Repo): { tag: string; sha: string; version: string }

/** The notes of a beta built from the alpha tag, with these bullets. */
export function renderBetaNotes(version: string, alphaTag: string, lines: readonly string[]): string
