/**
 * The plugin catalogue of the cockpit: what a space's sessions can load and why one entry is on or off.
 *
 * Domain layer: rules only, no I/O.
 */

/**
 * How a space's Claude Code signs in, as far as the servers of Claude Code's own config go: with the account of its
 * Claude folder (signed in or not), with a subscription's token, with an API endpoint, or with nothing. A claude.ai
 * connector and a Claude Code plugin's server load only on an account.
 */
export type ClaudeSide =
  | { kind: 'account'; signedIn: boolean; label: string | null }
  | { kind: 'token' }
  | { kind: 'api' }
  | { kind: 'none' }
