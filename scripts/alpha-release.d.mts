// The types of what scripts/alpha-release.mjs exports, for the tests that import it (cockpit/host/tests/alpha-release.test.ts).

/** The next alpha version: X.Y.Z-alpha.N, N one above the highest tag of X.Y.Z and never below the one in package.json. */
export function nextAlphaVersion(packageVersion: string, tags: readonly string[]): string

/** One bullet per first-parent commit: a merged pull request by its title (null: the merge subject stays). */
export function noteLines(commits: ReadonlyArray<{ subject: string }>, prTitle: (number: number) => string | null | undefined): string[]

/** A merged pull request's title as `gh` reads it; null without `gh` or the pull request. */
export function prTitleFromGh(number: number): string | null

/** The notes of an alpha with these bullets. */
export function renderNotes(version: string, lines: readonly string[]): string

/** A notes file committed for the version, with "(Experimental)" in its title. */
export function keepCommittedNotes(version: string, committed: string): string
